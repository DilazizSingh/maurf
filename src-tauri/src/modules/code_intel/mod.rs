//! Code intelligence: a local symbol index (tree-sitter) behind references,
//! go-to-definition, call/type relationships and import diagnostics. Nothing
//! leaves the machine; files the AI read policy refuses are never indexed.

pub mod index;
pub mod parse;
pub mod query;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use self::index::Index;
use self::query::{FileGroup, Hit, Mode, QueryResult, RawHit, Report, Resolver};
use crate::modules::fs::{ai::authorized, display_path, to_canon};
use crate::modules::shell::redact::redact;
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};

/// An index younger than this is used as is; older ones are re-checked
/// (a walk plus re-parsing only the files that changed).
const FRESH: Duration = Duration::from_secs(3);
const MAX_ROOTS: usize = 2;
const BUILD_WAIT: Duration = Duration::from_secs(90);
const MAX_HITS: usize = 2_000;
const PREVIEW_CHARS: usize = 160;

struct Slot {
    root: PathBuf,
    index: Option<Arc<Index>>,
    building: bool,
    checked: Instant,
    used: Instant,
}

#[derive(Default)]
pub struct CodeIntelState {
    slots: Mutex<Vec<Slot>>,
    done: Condvar,
}

impl CodeIntelState {
    /// The index for `root`, built or refreshed on this thread when needed.
    /// While another thread refreshes, the previous index is returned.
    pub fn get(&self, root: &Path) -> Option<Arc<Index>> {
        let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        let deadline = Instant::now() + BUILD_WAIT;
        loop {
            let pos = match slots.iter().position(|s| s.root == root) {
                Some(pos) => pos,
                None => {
                    if slots.len() >= MAX_ROOTS {
                        if let Some(old) = slots
                            .iter()
                            .enumerate()
                            .filter(|(_, s)| !s.building)
                            .min_by_key(|(_, s)| s.used)
                            .map(|(i, _)| i)
                        {
                            slots.remove(old);
                        }
                    }
                    slots.push(Slot {
                        root: root.to_path_buf(),
                        index: None,
                        building: false,
                        checked: Instant::now(),
                        used: Instant::now(),
                    });
                    slots.len() - 1
                }
            };
            let slot = &mut slots[pos];
            slot.used = Instant::now();
            if slot.building {
                if let Some(index) = &slot.index {
                    return Some(Arc::clone(index));
                }
                let left = deadline.checked_duration_since(Instant::now())?;
                slots = self.done.wait_timeout(slots, left).unwrap_or_else(|e| e.into_inner()).0;
                continue;
            }
            if let Some(index) = slot.index.as_ref().filter(|_| slot.checked.elapsed() < FRESH) {
                return Some(Arc::clone(index));
            }
            slot.building = true;
            let prev = slot.index.clone();
            drop(slots);
            let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| index::build(root, prev.as_deref())));
            slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
            let result = built.ok().map(Arc::new).or(prev);
            if let Some(slot) = slots.iter_mut().find(|s| s.root == root) {
                slot.building = false;
                slot.checked = Instant::now();
                slot.index = result.clone();
            }
            self.done.notify_all();
            return result;
        }
    }

    fn peek(&self, root: &Path) -> (bool, Option<Arc<Index>>) {
        let slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        slots
            .iter()
            .find(|s| s.root == root)
            .map_or((false, None), |s| (s.building, s.index.clone()))
    }
}

/// Canonical, authorized project root for a command.
fn authorize_root(app: &tauri::AppHandle, root: &str, workspace: &WorkspaceEnv) -> Result<PathBuf, String> {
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

/// Groups hits by file and fills each with its source line (read once per file).
fn group(index: &Index, hits: Vec<RawHit>, root_display: &str, workspace: &WorkspaceEnv) -> Vec<FileGroup> {
    let mut by_file: BTreeMap<u32, Vec<RawHit>> = BTreeMap::new();
    for hit in hits {
        by_file.entry(hit.file).or_default().push(hit);
    }
    let mut groups: Vec<FileGroup> = by_file
        .into_iter()
        .map(|(f, hits)| {
            let rel = index.file(f).rel.clone();
            let abs = index.root.join(&rel);
            let text = std::fs::read_to_string(&abs).unwrap_or_default();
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    pub state: &'static str,
    pub files: usize,
    pub truncated: bool,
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
        let (building, index) = app.state::<CodeIntelState>().peek(&root);
        if !building && index.is_none() {
            let handle = app.clone();
            let root = root.clone();
            let _ = std::thread::Builder::new()
                .name("code-intel-warm".into())
                .spawn(move || handle.state::<CodeIntelState>().get(&root));
        }
        Ok(IndexStatus {
            state: if index.is_some() { "ready" } else { "building" },
            files: index.as_ref().map_or(0, |i| i.files.len()),
            truncated: index.is_some_and(|i| i.truncated),
        })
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
        let index = app
            .state::<CodeIntelState>()
            .get(&root_path)
            .ok_or("the code index is still building; try again shortly")?;
        let at = path
            .as_deref()
            .and_then(|p| rel_in(&root_path, p, &workspace))
            .and_then(|rel| index.by_rel.get(&rel).copied())
            .zip(line.map(|l| l.saturating_sub(1)));
        Ok(run_query(&index, mode, &symbol, at, limit, &root, &workspace))
    })
    .await
}

pub fn run_query(
    index: &Index,
    mode: Mode,
    symbol: &str,
    at: Option<(u32, u32)>,
    limit: Option<usize>,
    root_display: &str,
    workspace: &WorkspaceEnv,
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
        groups: group(index, hits, root_display, workspace),
        total,
        approximate,
        truncated: total > cap,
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
        let index = app
            .state::<CodeIntelState>()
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
