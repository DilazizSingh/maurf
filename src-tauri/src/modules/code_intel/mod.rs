//! Code intelligence: a local symbol index (tree-sitter) behind references,
//! go-to-definition, call/type relationships and import diagnostics. The
//! shared file watcher keeps it current (`live`), unsaved editor buffers are
//! indexed in place of the disk copy, and it is saved between runs (`store`).
//! On top of it sit the detected architecture (`arch`), the project graph
//! (`graph`, `project`), architecture summaries (`summary`) and the code picked
//! for each prompt (`chunk`, `rank`, `context`).
//! Nothing leaves the machine; files the AI read policy refuses are never indexed.

pub mod arch;
pub mod chunk;
pub mod context;
pub mod graph;
pub mod index;
pub mod live;
pub mod parse;
pub mod project;
pub mod query;
pub mod rank;
mod store;
pub mod summary;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use self::graph::Graph;
use self::index::{Buffers, Index};
use self::query::{FileGroup, Hit, Mode, QueryResult, RawHit, Report, Resolver};
use crate::modules::fs::{ai::authorized, display_path, to_canon};
use crate::modules::shell::redact::redact;
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};


/// Roots the watcher cannot fully cover are re-checked (a walk plus re-parsing
/// only what changed) when a query finds the index older than this.
const FRESH: Duration = Duration::from_secs(3);
const MAX_ROOTS: usize = 2;
const BUILD_WAIT: Duration = Duration::from_secs(90);
/// How long a query waits for a running update before answering from the previous index.
const UPDATE_WAIT: Duration = Duration::from_secs(2);
const MAX_HITS: usize = 2_000;
const PREVIEW_CHARS: usize = 160;
const CORRUPT_NOTICE: &str = "The saved index was damaged, so it was rebuilt from your files.";

enum Work {
    /// First use: the saved copy, reconciled with the tree.
    Load,
    /// A full walk that still reuses unchanged files.
    Full,
    /// From scratch (manual Re-index).
    Rebuild,
    Update(BTreeSet<String>),
}

struct Slot {
    root: PathBuf,
    key: String,
    index: Option<Arc<Index>>,
    building: bool,
    checked: Instant,
    used: Instant,
    /// Directories (rel) reported changed and not applied yet.
    pending: BTreeSet<String>,
    full: bool,
    scratch: bool,
    /// Directories (rel) registered with the shared watcher.
    watched: BTreeSet<String>,
    /// Every indexed directory is watched: no query-time re-walk needed.
    covered: bool,
    notice: Option<&'static str>,
    /// Changed since the copy on disk was written.
    unsaved: bool,
    changed: Instant,
    saved: Option<Instant>,
    /// Built on first use; may be behind `index` until it is asked for again or edits pause.
    graph: Option<Arc<Graph>>,
    graph_unsaved: bool,
    graph_saved: Option<Instant>,
}

impl Slot {
    fn new(root: &Path) -> Slot {
        Slot {
            root: root.to_path_buf(),
            key: to_canon(root),
            index: None,
            building: false,
            checked: Instant::now(),
            used: Instant::now(),
            pending: BTreeSet::new(),
            full: false,
            scratch: false,
            watched: BTreeSet::new(),
            covered: false,
            notice: None,
            unsaved: false,
            changed: Instant::now(),
            saved: None,
            graph: None,
            graph_unsaved: false,
            graph_saved: None,
        }
    }

    fn queued(&self) -> bool {
        self.full || self.scratch || !self.pending.is_empty()
    }

    fn status(&self) -> IndexStatus {
        IndexStatus {
            key: self.key.clone(),
            state: match (&self.index, self.building || self.queued()) {
                (None, _) => "building",
                (Some(_), true) => "indexing",
                (Some(_), false) => "ready",
            },
            files: self.index.as_ref().map_or(0, |i| i.files.len()),
            truncated: self.index.as_ref().is_some_and(|i| i.truncated),
            pending: self.pending.len(),
            live: self.covered,
            notice: self.notice,
        }
    }
}

#[derive(Default)]
pub struct CodeIntelState {
    slots: Mutex<Vec<Slot>>,
    done: Condvar,
    buffers: Mutex<Buffers>,
    app: OnceLock<tauri::AppHandle>,
    worker: Mutex<Option<mpsc::Sender<live::Msg>>>,
    graphing: Mutex<()>,
    summaries: Mutex<()>,
}

impl CodeIntelState {
    fn lock(&self) -> MutexGuard<'_, Vec<Slot>> {
        self.slots.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn buffers(&self) -> MutexGuard<'_, Buffers> {
        self.buffers.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The index for `root`, built or brought up to date on this thread when
    /// needed. While another thread updates it, waits briefly, then answers
    /// with the previous index (`is_stale` reports that).
    pub fn get(&self, root: &Path) -> Option<Arc<Index>> {
        let start = Instant::now();
        let mut slots = self.lock();
        loop {
            let pos = match slots.iter().position(|s| s.root == root) {
                Some(pos) => pos,
                None => {
                    if slots.len() >= MAX_ROOTS {
                        let old = slots
                            .iter()
                            .enumerate()
                            .filter(|(_, s)| !s.building)
                            .min_by_key(|(_, s)| s.used)
                            .map(|(i, _)| i);
                        if let Some(old) = old {
                            let gone = slots.remove(old);
                            self.unwatch(&gone.root, &gone.watched);
                        }
                    }
                    slots.push(Slot::new(root));
                    slots.len() - 1
                }
            };
            let slot = &mut slots[pos];
            slot.used = Instant::now();
            if slot.building {
                let wait = if slot.index.is_some() { UPDATE_WAIT } else { BUILD_WAIT };
                let Some(left) = (start + wait).checked_duration_since(Instant::now()) else {
                    return slot.index.clone();
                };
                slots = self.done.wait_timeout(slots, left).unwrap_or_else(|e| e.into_inner()).0;
                continue;
            }
            let work = if slot.index.is_none() {
                Work::Load
            } else if slot.scratch {
                Work::Rebuild
            } else if slot.full || (!slot.covered && slot.pending.is_empty() && slot.checked.elapsed() >= FRESH) {
                Work::Full
            } else if !slot.pending.is_empty() {
                Work::Update(std::mem::take(&mut slot.pending))
            } else {
                return slot.index.clone();
            };
            if !matches!(work, Work::Update(_)) {
                slot.pending.clear();
            }
            (slot.full, slot.scratch, slot.building) = (false, false, true);
            let prev = slot.index.clone();
            drop(slots);
            self.emit(root);
            let buffers = self.buffers().clone();
            let corrupt = || {
                if let Some(slot) = self.lock().iter_mut().find(|s| s.root == root) {
                    slot.notice = Some(CORRUPT_NOTICE);
                }
                self.emit(root);
            };
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                run(root, prev.as_deref(), work, &buffers, &corrupt)
            }));
            let (built, changed) = outcome.unwrap_or((None, false));
            slots = self.lock();
            let result = built.map(Arc::new).or(prev);
            let mut queued = false;
            if let Some(slot) = slots.iter_mut().find(|s| s.root == root) {
                slot.building = false;
                slot.checked = Instant::now();
                slot.index = result.clone();
                if changed {
                    slot.unsaved = true;
                    slot.changed = Instant::now();
                }
                queued = slot.queued();
            }
            self.done.notify_all();
            drop(slots);
            self.track(root);
            if queued {
                // Asked for while this ran (a Re-index, a burst): the worker picks it up.
                self.kick();
            }
            return result;
        }
    }

    /// An update is running or queued: the index may not show the latest changes.
    pub fn is_stale(&self, root: &Path) -> bool {
        self.lock().iter().find(|s| s.root == root).is_some_and(|s| s.building || s.queued())
    }

    fn status(&self, root: &Path) -> IndexStatus {
        self.lock()
            .iter()
            .find(|s| s.root == root)
            .map_or_else(|| Slot::new(root).status(), Slot::status)
    }
}

/// Does `work`; returns the new index (None: keep the previous one) and
/// whether it differs from what is saved on disk.
fn run(root: &Path, prev: Option<&Index>, work: Work, buffers: &Buffers, corrupt: &dyn Fn()) -> (Option<Index>, bool) {
    let saved;
    let (built, base) = match work {
        Work::Load => match store::load(root) {
            store::Loaded::Index(index) => {
                saved = index;
                (index::build(root, Some(&saved), buffers), Some(&saved))
            }
            store::Loaded::Corrupt => {
                store::remove(root);
                corrupt();
                (index::build(root, None, buffers), None)
            }
            store::Loaded::Missing => (index::build(root, None, buffers), None),
        },
        Work::Rebuild => (index::build(root, None, buffers), None),
        Work::Full => (index::build(root, prev, buffers), prev),
        Work::Update(dirs) => match prev.map(|p| index::update(p, &dirs, buffers)) {
            Some(index::Update::Unchanged) => return (None, false),
            Some(index::Update::Changed(built)) => (built, prev),
            Some(index::Update::Rebuild) | None => (index::build(root, prev, buffers), prev),
        },
    };
    let changed = !base.is_some_and(|b| b.same_files(&built));
    (Some(built), changed)
}

/// The app handle the watcher, events and buffer bookkeeping need.
fn state(app: &tauri::AppHandle) -> tauri::State<'_, CodeIntelState> {
    let state = app.state::<CodeIntelState>();
    let _ = state.app.set(app.clone());
    state
}

/// Canonical, authorized project root for a command.
pub(super) fn authorize_root(app: &tauri::AppHandle, root: &str, workspace: &WorkspaceEnv) -> Result<PathBuf, String> {
    let root = authorized(&app.state::<WorkspaceRegistry>(), &resolve_path(root, workspace))?;
    if !root.is_dir() {
        return Err("code index root must be a directory".into());
    }
    Ok(root)
}

fn rel_in(root: &Path, path: &str, workspace: &WorkspaceEnv) -> Option<String> {
    let canonical = std::fs::canonicalize(resolve_path(path, workspace)).ok()?;
    canonical.strip_prefix(root).ok().map(to_canon)
}

fn clip(text: &str) -> String {
    let text = text.trim();
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(PREVIEW_CHARS).collect();
    let rest = chars.count();
    let head = redact(&head).into_owned();
    if rest == 0 {
        head
    } else {
        format!("{head}…")
    }
}

/// Groups hits by file and fills each with its source line (read once per
/// file, from the unsaved buffer when that is what was indexed).
fn group(
    index: &Index,
    hits: Vec<RawHit>,
    root_display: &str,
    workspace: &WorkspaceEnv,
    buffers: &Buffers,
) -> Vec<FileGroup> {
    let mut by_file: BTreeMap<u32, Vec<RawHit>> = BTreeMap::new();
    for hit in hits {
        by_file.entry(hit.file).or_default().push(hit);
    }
    let mut groups: Vec<FileGroup> = by_file
        .into_iter()
        .map(|(f, hits)| {
            let entry = index.file(f);
            let rel = entry.rel.clone();
            let abs = index.root.join(&rel);
            let text = entry
                .buffer
                .then(|| buffers.get(&to_canon(&abs)).map(|t| t.to_string()))
                .flatten()
                .unwrap_or_else(|| std::fs::read_to_string(&abs).unwrap_or_default());
            let lines: Vec<&str> = text.lines().collect();
            FileGroup {
                path: display_path(&abs, &index.root, root_display, workspace),
                rel,
                hits: hits
                    .into_iter()
                    .map(|h| Hit {
                        line: h.line + 1,
                        col: h.col,
                        preview: lines.get(h.line as usize).map(|l| clip(l)).unwrap_or_default(),
                        kind: h.kind,
                        approximate: h.approximate,
                        context: h.context,
                    })
                    .collect(),
            }
        })
        .collect();
    // Exact matches first, then by path.
    groups.sort_by_key(|g| (g.hits.iter().all(|h| h.approximate), g.rel.clone()));
    groups
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    /// Canonical root, so the UI can drop events for a root it no longer shows.
    pub key: String,
    /// building (no index yet) | indexing (changes being applied) | ready
    pub state: &'static str,
    pub files: usize,
    pub truncated: bool,
    /// Changed directories waiting to be applied.
    pub pending: usize,
    /// Changes are picked up as they happen (the watcher covers the tree).
    pub live: bool,
    pub notice: Option<&'static str>,
}

/// Starts the index in the background on a separate thread when none exists.
fn warm(app: &tauri::AppHandle, root: &Path) {
    let handle = app.clone();
    let root = root.to_path_buf();
    let _ = std::thread::Builder::new()
        .name("code-intel-warm".into())
        .spawn(move || handle.state::<CodeIntelState>().get(&root));
}

/// Reports the index state and starts a background build when none exists.
#[tauri::command]
pub async fn code_index_status(
    app: tauri::AppHandle,
    root: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<IndexStatus, String> {
    crate::modules::fs::blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let root = authorize_root(&app, &root, &workspace)?;
        let state = state(&app);
        let cold = state.lock().iter().find(|s| s.root == root).is_none_or(|s| s.index.is_none() && !s.building);
        if cold {
            warm(&app, &root);
        }
        Ok(state.status(&root))
    })
    .await
}

/// Manual fallback: rebuilds the index from scratch in the background. The
/// previous index keeps answering until the new one is ready.
#[tauri::command]
pub async fn code_reindex(app: tauri::AppHandle, root: String, workspace: Option<WorkspaceEnv>) -> Result<IndexStatus, String> {
    crate::modules::fs::blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let root = authorize_root(&app, &root, &workspace)?;
        let state = state(&app);
        let building = match state.lock().iter_mut().find(|s| s.root == root) {
            Some(slot) => {
                slot.scratch = true;
                slot.notice = None;
                slot.building
            }
            None => false,
        };
        // A running build hands the queued rebuild to the worker when it ends.
        if !building {
            warm(&app, &root);
        }
        Ok(state.status(&root))
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn code_query(
    app: tauri::AppHandle,
    root: String,
    mode: Mode,
    symbol: String,
    path: Option<String>,
    line: Option<u32>,
    limit: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<QueryResult, String> {
    crate::modules::fs::blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let root_path = authorize_root(&app, &root, &workspace)?;
        let symbol = symbol.trim().to_string();
        if symbol.is_empty() || symbol.len() > 200 {
            return Err("symbol name is required".into());
        }
        let state = state(&app);
        let index = state
            .get(&root_path)
            .ok_or("the code index is still building; try again shortly")?;
        let at = path
            .as_deref()
            .and_then(|p| rel_in(&root_path, p, &workspace))
            .and_then(|rel| index.by_rel.get(&rel).copied())
            .zip(line.map(|l| l.saturating_sub(1)));
        let buffers = state.buffers().clone();
        let mut result = run_query(&index, mode, &symbol, at, limit, &root, &workspace, &buffers);
        result.stale = state.is_stale(&root_path);
        Ok(result)
    })
    .await
}

#[allow(clippy::too_many_arguments)]
pub fn run_query(
    index: &Index,
    mode: Mode,
    symbol: &str,
    at: Option<(u32, u32)>,
    limit: Option<usize>,
    root_display: &str,
    workspace: &WorkspaceEnv,
    buffers: &Buffers,
) -> QueryResult {
    let resolver = Resolver::new(index);
    let targets = resolver.targets(symbol, at);
    let mut hits = query::run(&resolver, mode, &targets.syms);
    let total = hits.len();
    let approximate = hits.iter().filter(|h| h.approximate).count();
    let cap = limit.unwrap_or(500).clamp(1, MAX_HITS);
    // Keep exact hits when trimming.
    hits.sort_by_key(|h| h.approximate);
    hits.truncate(cap);
    hits.sort_by_key(|h| (h.file, h.line, h.col));
    QueryResult {
        mode,
        symbol: symbol.to_string(),
        targets: targets.syms.iter().take(20).map(|&s| resolver.info(s)).collect(),
        ambiguous: !targets.exact,
        groups: group(index, hits, root_display, workspace, buffers),
        total,
        approximate,
        truncated: total > cap,
        stale: false,
    }
}

#[tauri::command]
pub async fn code_import_report(
    app: tauri::AppHandle,
    root: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<Report, String> {
    crate::modules::fs::blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let root = authorize_root(&app, &root, &workspace)?;
        let index = state(&app)
            .get(&root)
            .ok_or("the code index is still building; try again shortly")?;
        let report = index.report.get_or_init(|| Arc::new(query::report(&index)));
        Ok((**report).clone())
    })
    .await
}

#[derive(Deserialize)]
pub struct Location {
    pub path: String,
    /// 1-based.
    pub line: u32,
    pub col: Option<u32>,
}

/// Groups locations found elsewhere (a language server) with line previews,
/// so every reference list renders the same way.
#[tauri::command]
pub async fn code_preview(
    app: tauri::AppHandle,
    root: String,
    locations: Vec<Location>,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<FileGroup>, String> {
    crate::modules::fs::blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let registry = app.state::<WorkspaceRegistry>();
        let root_path = authorize_root(&app, &root, &workspace).ok();
        let mut by_path: BTreeMap<String, Vec<Location>> = BTreeMap::new();
        for loc in locations.into_iter().take(MAX_HITS) {
            by_path.entry(loc.path.clone()).or_default().push(loc);
        }
        let mut groups = Vec::new();
        for (path, mut locs) in by_path {
            let Ok(file) = authorized(&registry, &resolve_path(&path, &workspace)) else { continue };
            let text = std::fs::read_to_string(&file).unwrap_or_default();
            let lines: Vec<&str> = text.lines().collect();
            locs.sort_by_key(|l| (l.line, l.col));
            locs.dedup_by_key(|l| (l.line, l.col));
            let rel = root_path
                .as_ref()
                .and_then(|r| file.strip_prefix(r).ok())
                .map_or_else(|| to_canon(&file), to_canon);
            groups.push(FileGroup {
                path,
                rel,
                hits: locs
                    .into_iter()
                    .map(|l| Hit {
                        line: l.line,
                        col: l.col.unwrap_or(0),
                        preview: lines.get(l.line.saturating_sub(1) as usize).map(|t| clip(t)).unwrap_or_default(),
                        kind: "reference",
                        approximate: false,
                        context: None,
                    })
                    .collect(),
            });
        }
        Ok(groups)
    })
    .await
}
