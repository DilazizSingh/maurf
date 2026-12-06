//! Keeping the index current. The shared file watcher reports touched
//! directories through a tap; one worker thread debounces them and applies
//! incremental updates. Maurf's own writes and unsaved editor buffers are
//! queued directly, so a query right after them already sees them. The worker
//! also saves the index once changes go quiet.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager};

use super::index::{abs, content_hash, MAX_FILE_BYTES};
use super::{state, store, CodeIntelState, Index};
use crate::modules::fs::file::ReadResult;
use crate::modules::fs::watch::FsWatchState;
use crate::modules::fs::{ai, blocking, to_canon};
use crate::modules::line_diff;
use crate::modules::shell::redact::redact_code;
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};

pub const STATUS_EVENT: &str = "code-intel:status";
/// The git watcher's budget too, so one repository's directories are mostly shared.
const MAX_WATCH_DIRS: usize = 2048;
/// A burst touching more directories than this (a checkout, a pull, a code
/// generator) is answered with one full walk, which still reuses unchanged files.
const MAX_PENDING_DIRS: usize = 256;
const DEBOUNCE: Duration = Duration::from_millis(200);
const MAX_WINDOW: Duration = Duration::from_millis(1500);
const TICK: Duration = Duration::from_secs(5);
/// Saved once changes have been quiet this long, and at most this often (the
/// file is a few KB per source file; a startup reconcile covers anything newer).
const SAVE_QUIET: Duration = Duration::from_secs(4);
const SAVE_EVERY: Duration = Duration::from_secs(300);
const MAX_BUFFERS_BYTES: usize = 32 * 1024 * 1024;
const MAX_SNAPSHOTS: usize = 100;
const SNAPSHOT_LIMIT: u64 = 10 * 1024 * 1024;
const DIFF_LINES: usize = 200;

pub enum Msg {
    Touched(Vec<String>),
    Kick,
}

impl CodeIntelState {
    /// Registers the index's directories with the shared watcher (shallowest
    /// first, within budget) and reports the status.
    pub(super) fn track(&self, root: &Path) {
        let Some(app) = self.app.get() else { return };
        // Network and WSL shares get no dependable change events: those keep
        // the query-time re-check.
        let watchable = self.start_worker(app) && !to_canon(root).starts_with("//");
        let (added, gone) = {
            let mut slots = self.lock();
            let Some(slot) = slots.iter_mut().find(|s| s.root == root) else { return };
            let Some(index) = slot.index.clone() else { return };
            let mut dirs: Vec<&String> = index.walk.dirs.iter().collect();
            dirs.sort_by_key(|d| if d.is_empty() { 0 } else { d.split('/').count() });
            let want: BTreeSet<String> = if watchable {
                dirs.into_iter().take(MAX_WATCH_DIRS).cloned().collect()
            } else {
                BTreeSet::new()
            };
            slot.covered = watchable && want.len() == index.walk.dirs.len();
            let added: Vec<PathBuf> = want.difference(&slot.watched).map(|d| abs(root, d)).collect();
            let gone: Vec<PathBuf> = slot.watched.difference(&want).map(|d| abs(root, d)).collect();
            slot.watched = want;
            (added, gone)
        };
        let fs = app.state::<FsWatchState>();
        fs.unwatch_dirs(app, &gone);
        if let Err(e) = fs.watch_dirs(app, added) {
            log::debug!("code index: could not watch the project: {e}");
            if let Some(slot) = self.lock().iter_mut().find(|s| s.root == root) {
                slot.covered = false;
            }
        }
        self.emit(root);
    }

    pub(super) fn unwatch(&self, root: &Path, watched: &BTreeSet<String>) {
        if let Some(app) = self.app.get() {
            let dirs: Vec<PathBuf> = watched.iter().map(|d| abs(root, d)).collect();
            app.state::<FsWatchState>().unwatch_dirs(app, &dirs);
        }
    }

    pub(super) fn emit(&self, root: &Path) {
        if let Some(app) = self.app.get() {
            let _ = app.emit(STATUS_EVENT, self.status(root));
        }
    }

    /// Queues touched directories (canonical) on the roots that index them and
    /// returns the roots with work waiting.
    fn mark(&self, touched: &[String]) -> Vec<PathBuf> {
        let mut slots = self.lock();
        let mut due = Vec::new();
        for slot in slots.iter_mut() {
            if let Some(index) = &slot.index {
                let base = slot.key.trim_end_matches('/');
                for dir in touched {
                    let rel = if dir == base {
                        ""
                    } else {
                        match dir.strip_prefix(base).and_then(|r| r.strip_prefix('/')) {
                            Some(rel) => rel,
                            None => continue,
                        }
                    };
                    // The shared watcher also reports what only the explorer
                    // watches (an ignored build tree): not this index's business.
                    if index.walk.dirs.contains(rel) {
                        slot.pending.insert(rel.to_string());
                    }
                }
                if slot.pending.len() > MAX_PENDING_DIRS {
                    slot.pending.clear();
                    slot.full = true;
                }
            }
            if slot.queued() {
                due.push(slot.root.clone());
            }
        }
        due
    }

    /// Maurf changed `path` (a save, an agent edit, an accepted diff, an
    /// unsaved buffer): queue its directory now rather than after the watcher's delay.
    pub fn note_path(&self, path: &Path) {
        let Some(dir) = path.parent().and_then(|d| std::fs::canonicalize(d).ok()) else { return };
        if !self.mark(&[to_canon(&dir)]).is_empty() {
            self.kick();
        }
    }

    /// Has the worker look for queued work.
    pub(super) fn kick(&self) {
        if let Some(tx) = self.worker.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            let _ = tx.send(Msg::Kick);
        }
    }

    /// The worker thread and its tap on the shared watcher, started once.
    fn start_worker(&self, app: &tauri::AppHandle) -> bool {
        let mut worker = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        if worker.is_some() {
            return true;
        }
        let (tx, rx) = mpsc::channel();
        let tap_tx = tx.clone();
        let fs = app.state::<FsWatchState>();
        let tap = fs.add_tap(Arc::new(move |dirs: &[String]| {
            let _ = tap_tx.send(Msg::Touched(dirs.to_vec()));
        }));
        let handle = app.clone();
        match std::thread::Builder::new()
            .name("code-intel-live".into())
            .stack_size(2 * 1024 * 1024)
            .spawn(move || run_worker(handle, rx))
        {
            Ok(_) => {
                *worker = Some(tx);
                true
            }
            Err(e) => {
                fs.remove_tap(tap);
                log::debug!("code index: no watcher thread: {e}");
                false
            }
        }
    }

    /// Writes indexes whose changes have gone quiet.
    fn save_quiet(&self) {
        let due: Vec<Arc<Index>> = {
            let mut slots = self.lock();
            slots
                .iter_mut()
                .filter(|s| {
                    s.unsaved
                        && !s.building
                        && s.changed.elapsed() >= SAVE_QUIET
                        && s.saved.is_none_or(|t| t.elapsed() >= SAVE_EVERY)
                })
                .filter_map(|s| {
                    s.unsaved = false;
                    s.saved = Some(Instant::now());
                    s.index.clone()
                })
                .collect()
        };
        for index in due {
            if let Err(e) = store::save(&index) {
                log::debug!("code index: save failed: {e}");
            }
        }
        self.save_graphs(SAVE_QUIET, SAVE_EVERY);
    }
}

fn run_worker(app: tauri::AppHandle, rx: mpsc::Receiver<Msg>) {
    let state = app.state::<CodeIntelState>();
    loop {
        let first = match rx.recv_timeout(TICK) {
            Ok(msg) => msg,
            Err(RecvTimeoutError::Timeout) => {
                state.refresh_graphs();
                state.save_quiet();
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let mut touched = Vec::new();
        let mut take = |msg: Msg| {
            if let Msg::Touched(dirs) = msg {
                touched.extend(dirs);
            }
        };
        take(first);
        let deadline = Instant::now() + MAX_WINDOW;
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(left.min(DEBOUNCE)) {
                Ok(msg) => take(msg),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        for root in state.mark(&touched) {
            state.get(&root);
        }
        state.save_quiet();
    }
}

/// The editor's unsaved text for `path`, or None once it is saved, reverted
/// or closed. Indexed and shown to the agent in place of the disk copy.
/// Files outside the workspace or refused by the AI read policy (secrets) and
/// oversized buffers are never held.
#[tauri::command]
pub async fn code_buffer_set(
    app: tauri::AppHandle,
    path: String,
    content: Option<String>,
    workspace: Option<WorkspaceEnv>,
) -> Result<(), String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let Ok(file) = ai::authorized(&app.state::<WorkspaceRegistry>(), &resolve_path(&path, &workspace)) else {
            return Ok(());
        };
        let key = to_canon(&file);
        let state = state(&app);
        let moved = {
            let mut buffers = state.buffers();
            let room = MAX_BUFFERS_BYTES.saturating_sub(buffers.iter().filter(|(k, _)| **k != key).map(|(_, t)| t.len()).sum());
            match content.filter(|t| t.len() as u64 <= MAX_FILE_BYTES && t.len() <= room) {
                Some(text) if buffers.get(&key).is_some_and(|t| **t == *text) => false,
                Some(text) => {
                    buffers.insert(key, Arc::from(text));
                    true
                }
                None => buffers.remove(&key).is_some(),
            }
        };
        if moved {
            state.note_path(&file);
        }
        Ok(())
    })
    .await
}

/// Unsaved editor changes to `path` as a unified diff against the disk copy,
/// so the agent's file reads show what is on screen as well.
#[tauri::command]
pub async fn code_buffer_diff(
    app: tauri::AppHandle,
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<Option<String>, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let registry = app.state::<WorkspaceRegistry>();
        let Ok(file) = ai::authorized(&registry, &resolve_path(&path, &workspace)) else { return Ok(None) };
        let Some(buffer) = state(&app).buffers().get(&to_canon(&file)).cloned() else { return Ok(None) };
        let Ok(ReadResult::Text { content: disk, .. }) = ai::read_file(&registry, &file, MAX_FILE_BYTES) else {
            return Ok(None);
        };
        let diff = line_diff::unified(&disk, &buffer, DIFF_LINES);
        Ok((diff.added + diff.removed > 0).then_some(diff.text))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSnapshot {
    pub path: String,
    /// Content hash (hex); None when the file cannot be read for the AI.
    pub hash: Option<String>,
    pub text: Option<String>,
    /// The text is the editor's unsaved buffer.
    pub buffer: bool,
}

/// What each file holds right now (the unsaved buffer when there is one),
/// hashed so the chat can tell when an attached file has changed. Literal
/// secrets are masked in the text.
#[tauri::command]
pub async fn ai_context_snapshot(
    app: tauri::AppHandle,
    paths: Vec<String>,
    text: bool,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<ContextSnapshot>, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let registry = app.state::<WorkspaceRegistry>();
        let state = state(&app);
        Ok(paths
            .into_iter()
            .take(MAX_SNAPSHOTS)
            .map(|path| {
                let current = ai::authorized(&registry, &resolve_path(&path, &workspace)).ok().and_then(|file| {
                    let buffer = state.buffers().get(&to_canon(&file)).cloned();
                    match buffer {
                        Some(buffer) => Some((buffer.to_string(), true)),
                        None => match ai::read_file(&registry, &file, SNAPSHOT_LIMIT) {
                            Ok(ReadResult::Text { content, .. }) => Some((content, false)),
                            _ => None,
                        },
                    }
                });
                ContextSnapshot {
                    path,
                    hash: current.as_ref().map(|(t, _)| format!("{:016x}", content_hash(t.as_bytes()))),
                    buffer: current.as_ref().is_some_and(|(_, b)| *b),
                    text: current.filter(|_| text).map(|(t, _)| redact_code(&t).into_owned()),
                }
            })
            .collect())
    })
    .await
}
