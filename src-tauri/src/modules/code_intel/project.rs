//! The project graph kept next to the index, and the commands the docked
//! Project view and the agent tools ask. The graph is built on first use,
//! starting from the saved copy; after that the index worker refreshes it once
//! changes go quiet, so it never competes with typing.

use std::path::{Path, PathBuf};
use std::sync::{Arc, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager};

use super::arch::Arch;
use super::graph::{self, Answer, Graph, Op};
use super::index::Index;
use super::summary::{self, Cache, Export, Job, View};
use super::{authorize_root, state, CodeIntelState};
use crate::modules::fs::index::FileIndexState;
use crate::modules::fs::{blocking, display_path, to_canon};
use crate::modules::workspace::WorkspaceEnv;

const REFRESH_QUIET: Duration = Duration::from_secs(3);
const BUILDING: &str = "the project graph is still building; try again shortly";

impl CodeIntelState {
    fn current_graph(&self, root: &Path, index: &Arc<Index>) -> Option<Arc<Graph>> {
        let slots = self.lock();
        let graph = slots.iter().find(|s| s.root == root)?.graph.clone()?;
        Arc::ptr_eq(&graph.index, index).then_some(graph)
    }

    /// The graph of the current index, updated on this thread when it is behind.
    pub fn graph(&self, root: &Path) -> Option<Arc<Graph>> {
        let index = self.get(root)?;
        if let Some(graph) = self.current_graph(root, &index) {
            return Some(graph);
        }
        // One build at a time; whoever waited usually finds it done.
        let _building = self.graphing.lock().unwrap_or_else(|e| e.into_inner());
        let index = self.get(root)?;
        if let Some(graph) = self.current_graph(root, &index) {
            return Some(graph);
        }
        let prev = self.lock().iter().find(|s| s.root == root).and_then(|s| s.graph.clone());
        let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let saved = if prev.is_none() { graph::load(root) } else { None };
            Graph::build(index, prev.as_deref(), saved.as_ref())
        }));
        let Ok(built) = built.map(Arc::new) else { return prev };
        if let Some(slot) = self.lock().iter_mut().find(|s| s.root == root) {
            slot.graph_unsaved |= built.relinked > 0;
            slot.graph = Some(Arc::clone(&built));
        }
        Some(built)
    }

    /// Brings graphs someone has asked for up to date once edits pause.
    pub(super) fn refresh_graphs(&self) {
        let behind: Vec<PathBuf> = self
            .lock()
            .iter()
            .filter(|s| !s.building && !s.queued() && s.changed.elapsed() >= REFRESH_QUIET)
            .filter(|s| match (&s.graph, &s.index) {
                (Some(graph), Some(index)) => !Arc::ptr_eq(&graph.index, index),
                _ => false,
            })
            .map(|s| s.root.clone())
            .collect();
        for root in behind {
            self.graph(&root);
        }
    }

    /// Writes graphs whose changes have gone quiet, as rarely as the index.
    pub(super) fn save_graphs(&self, quiet: Duration, every: Duration) {
        let due: Vec<Arc<Graph>> = self
            .lock()
            .iter_mut()
            .filter(|s| {
                s.graph_unsaved && s.changed.elapsed() >= quiet && s.graph_saved.is_none_or(|t| t.elapsed() >= every)
            })
            .filter_map(|s| {
                s.graph_unsaved = false;
                s.graph_saved = Some(Instant::now());
                s.graph.clone()
            })
            .collect();
        for graph in due {
            if let Err(e) = graph.save() {
                log::debug!("project graph: save failed: {e}");
            }
        }
    }

    /// Held from reading the saved summaries to writing them back.
    fn summaries(&self) -> MutexGuard<'_, ()> {
        self.summaries.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Runs `work` with the graph of an authorized root, off the async workers.
async fn with_graph<T: Send + 'static>(
    app: tauri::AppHandle,
    root: String,
    workspace: Option<WorkspaceEnv>,
    work: impl FnOnce(&tauri::AppHandle, &Graph) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    blocking(move || {
        let root = authorize_root(&app, &root, &WorkspaceEnv::from_option(workspace))?;
        let graph = state(&app).graph(&root).ok_or(BUILDING)?;
        work(&app, &graph)
    })
    .await
}

#[derive(Serialize)]
pub struct ProjectArchitecture {
    #[serde(flatten)]
    arch: Arch,
    nodes: usize,
    edges: usize,
    truncated: bool,
}

#[tauri::command]
pub async fn project_architecture(
    app: tauri::AppHandle,
    root: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<ProjectArchitecture, String> {
    with_graph(app, root, workspace, |_, g| {
        Ok(ProjectArchitecture {
            arch: g.arch.clone(),
            nodes: g.node_count(),
            edges: g.edge_count(),
            truncated: g.truncated,
        })
    })
    .await
}

/// `node` is an id from an earlier answer, a path, a symbol or, to search, any text.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn project_graph(
    app: tauri::AppHandle,
    root: String,
    op: Op,
    node: String,
    to: Option<String>,
    depth: Option<u32>,
    limit: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<Answer, String> {
    with_graph(app, root, workspace, move |_, g| g.run(op, &node, to.as_deref(), depth, limit)).await
}

/// The same answers as compact text for the agent; without `op`, the
/// architecture of the project or of the folder `node`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn project_graph_text(
    app: tauri::AppHandle,
    root: String,
    op: Option<Op>,
    node: Option<String>,
    to: Option<String>,
    depth: Option<u32>,
    limit: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<String, String> {
    with_graph(app, root, workspace, move |_, g| {
        let node = node.unwrap_or_default();
        match op {
            Some(op) => Ok(g.run(op, &node, to.as_deref(), depth, limit)?.text()),
            None => {
                let scope = if node.trim().is_empty() { String::new() } else { g.info(g.resolve(&node)?).rel };
                summary::level(g, &scope)?;
                Ok(summary::structural(g, &scope, true))
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn project_summary(
    app: tauri::AppHandle,
    root: String,
    scope: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<View, String> {
    with_graph(app, root, workspace, move |_, g| summary::view(g, &Cache::load(&g.index.root), &scope)).await
}

/// The model requests for one scope, or for everything out of date. Nothing is
/// sent from here: the app makes the calls after the user presses Generate.
#[tauri::command]
pub async fn project_summary_plan(
    app: tauri::AppHandle,
    root: String,
    scope: Option<String>,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<Job>, String> {
    with_graph(app, root, workspace, move |_, g| summary::plan(g, &Cache::load(&g.index.root), scope.as_deref())).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn project_summary_store(
    app: tauri::AppHandle,
    root: String,
    scope: String,
    hash: String,
    text: String,
    model: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<(), String> {
    with_graph(app, root, workspace, move |app, g| {
        let state = state(app);
        let _held = state.summaries();
        let mut cache = Cache::load(&g.index.root);
        summary::record(g, &mut cache, &scope, &hash, &text, &model)?;
        cache.save(&g.index.root)
    })
    .await
}

#[derive(Serialize)]
pub struct Exported {
    status: Export,
    path: String,
}

#[tauri::command]
pub async fn project_summary_export(
    app: tauri::AppHandle,
    root: String,
    overwrite: bool,
    workspace: Option<WorkspaceEnv>,
) -> Result<Exported, String> {
    let shown = root.clone();
    let env = WorkspaceEnv::from_option(workspace.clone());
    with_graph(app, root, workspace, move |app, g| {
        let state = state(app);
        let _held = state.summaries();
        let root = &g.index.root;
        let mut cache = Cache::load(root);
        let status = summary::export(g, &mut cache, overwrite)?;
        let path = display_path(&root.join(summary::FILE), root, &shown, &env);
        if status == Export::Written {
            cache.save(root)?;
            app.state::<FileIndexState>().note_change(&to_canon(root));
            let _ = app.emit("fs:file-written", serde_json::json!({ "path": path }));
        }
        Ok(Exported { status, path })
    })
    .await
}
