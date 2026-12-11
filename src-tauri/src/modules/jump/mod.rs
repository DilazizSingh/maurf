//! Backend of the jump palette (Jump to workspace, tab or agent): ranking its
//! candidates and listing the git worktrees of the open spaces' repositories.
//! The candidates themselves (tabs, spaces, sessions) are frontend state and
//! arrive with each query.

mod rank;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::modules::git::worktree;
use crate::modules::workspace::{WorkspaceEnv, WorkspaceRegistry};
use rank::{Candidate, Ranked};

/// Far above any real window's tabs, spaces and folders together.
const MAX_CANDIDATES: usize = 5000;
const MAX_QUERY: usize = 256;
const MAX_ROOTS: usize = 32;

#[tauri::command]
pub async fn jump_rank(query: String, candidates: Vec<Candidate>) -> Result<Vec<Ranked>, String> {
    if candidates.len() > MAX_CANDIDATES || query.len() > MAX_QUERY {
        return Err("jump_rank: request too large".into());
    }
    // A few thousand short strings score in well under a millisecond.
    Ok(rank::rank(&query, &candidates))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoRoot {
    root: String,
    workspace: Option<WorkspaceEnv>,
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JumpWorktree {
    /// The root it was listed for, as sent.
    root: String,
    path: String,
    branch: Option<String>,
    is_main: bool,
}

/// The worktrees of every root that is in a git repository; roots that are
/// not are skipped. Each worktree appears once, under the first root that
/// listed it.
#[tauri::command]
pub async fn jump_worktrees(app: AppHandle, roots: Vec<RepoRoot>) -> Result<Vec<JumpWorktree>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<WorkspaceRegistry>();
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        // shortcut: one `git worktree list` after another; parallelize if
        // people keep dozens of repositories open.
        for RepoRoot { root, workspace } in roots.into_iter().take(MAX_ROOTS) {
            let workspace = WorkspaceEnv::from_option(workspace);
            let Ok(entries) = worktree::list(&registry, &root, &workspace) else {
                continue;
            };
            out.extend(listed(&root, entries, &mut seen));
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}

fn listed(
    root: &str,
    entries: Vec<worktree::WorktreeEntry>,
    seen: &mut std::collections::HashSet<String>,
) -> Vec<JumpWorktree> {
    entries
        .into_iter()
        .filter(|e| !e.bare && e.exists && seen.insert(e.path.clone()))
        .map(|e| JumpWorktree {
            root: root.to_string(),
            path: e.path,
            branch: e.branch,
            is_main: e.is_main,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worktrees_appear_once_and_skip_bare_or_missing_ones() {
        let text = "worktree /r\nHEAD 1\nbranch refs/heads/main\n\n\
                    worktree /r-wt\nHEAD 2\nbranch refs/heads/feature\n\n\
                    worktree /gone\nHEAD 3\nbranch refs/heads/old\nprunable gitdir file points to non-existent location\n";
        let mut entries = worktree::parse_worktree_list(text);
        for entry in &mut entries {
            entry.exists = entry.path != "/gone";
        }
        let mut seen = std::collections::HashSet::new();
        let first = listed("/r", entries.clone(), &mut seen);
        assert_eq!(
            first.iter().map(|w| (w.path.as_str(), w.branch.as_deref())).collect::<Vec<_>>(),
            [("/r", Some("main")), ("/r-wt", Some("feature"))]
        );
        assert!(listed("/r-wt", entries, &mut seen).is_empty());
    }
}
