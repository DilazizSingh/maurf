//! The end of a plan: the finished agents' work is merged into one working
//! copy, and the project's own build and test commands are run there. The
//! project itself changes only when the user applies the result.
//!
//! When agents overlap or a check fails, the plan waits for the user: check
//! again, plan again, or finish as it is.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::modules::agent_board::{self, data_root, finished, update_board, Board};
use crate::modules::agent_guard::{assess, ActionInput, Strictness};
use crate::modules::agent_workspace as copies;
use crate::modules::shell::diagnose::strip_ansi;
use crate::modules::shell::redact::redact;
use crate::modules::shell::{run_check, ShellState};
use crate::modules::workspace::{authorize_spawn_cwd, WorkspaceEnv, WorkspaceRegistry};

const CHECK_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MAX_OUTPUT: usize = 6000;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Merge {
    /// merging, checking, ask (may the checks run?), passed, unchecked, failed,
    /// conflicts, error or cancelled.
    pub state: String,
    /// The merged copy; `None` when the agents worked in the project itself.
    pub workspace: Option<String>,
    pub files: Vec<String>,
    /// Files in which the agents' changes overlap.
    pub conflicts: Vec<String>,
    pub checks: Vec<Check>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Check {
    pub command: String,
    /// waiting, running, passed, failed or cancelled.
    pub state: String,
    /// The end of what it printed, without secrets.
    pub output: String,
    pub ms: u64,
}

impl Merge {
    pub fn needs_user(&self) -> bool {
        matches!(self.state.as_str(), "ask" | "failed" | "conflicts" | "error")
    }

    pub fn cancel(&mut self) {
        if matches!(self.state.as_str(), "merging" | "checking" | "ask") {
            self.state = "cancelled".into();
        }
        for c in self.checks.iter_mut().filter(|c| matches!(c.state.as_str(), "waiting" | "running")) {
            c.state = "cancelled".into();
        }
    }
}

fn run_id(session: &str) -> String {
    format!("merge-{session}")
}

/// Kills the check a cancelled plan is running.
pub fn stop(app: &AppHandle, session: &str) {
    app.state::<ShellState>().cancel_run(&run_id(session));
}

/// One merged copy per plan: merging again replaces it.
fn copy_id(b: &Board) -> String {
    let chat: String = b.session.chars().rev().take(36).collect();
    format!("merge-{:x}-{chat}", b.created_ms)
}

/// `Err` once the plan was stopped: nothing more is done for it.
fn report(app: &AppHandle, session: &str, f: impl FnOnce(&mut Board, &mut Merge)) -> Result<Board, String> {
    let (b, ()) = update_board(app, session, |b| {
        if b.state != "merging" {
            return Err("the plan was stopped".into());
        }
        let mut m = b.merge.take().unwrap_or_default();
        f(b, &mut m);
        b.merge = Some(m);
        Ok(())
    })?;
    Ok(b)
}

/// The end of a command's output, for people and for the next plan.
fn tail(stdout: &str, stderr: &str) -> String {
    let all = format!("{stdout}\n{stderr}");
    let clean = redact(strip_ansi(&all).trim()).into_owned();
    let skip = clean.chars().count().saturating_sub(MAX_OUTPUT);
    clean.chars().skip(skip).collect()
}

/// Packages installed in the project, lent to the merged copy while its checks
/// run: they are too big to copy. Dropping this takes the links away.
/// shortcut: packages of a monorepo that import each other through
/// node_modules see the project's version, install in the copy when that bites.
struct Modules(Vec<PathBuf>);

impl Modules {
    fn lend(root: &Path, copy: &Path) -> Self {
        let mut links = Vec::new();
        for (rel, _) in copies::walk(copy).unwrap_or_default().into_iter().filter(|(rel, _)| rel == "package.json" || rel.ends_with("/package.json")) {
            let dir = rel.trim_end_matches("package.json");
            let (from, to) = (root.join(dir).join("node_modules"), copy.join(dir).join("node_modules"));
            if from.is_dir() && to.symlink_metadata().is_err() {
                match link_dir(&from, &to) {
                    Ok(()) => links.push(to),
                    Err(e) => log::warn!("agent merge: node_modules not linked: {e}"),
                }
            }
        }
        Self(links)
    }
}

impl Drop for Modules {
    fn drop(&mut self) {
        for link in &self.0 {
            // Only ever the link: a real folder is not empty, and not a file.
            let _ = if cfg!(windows) { std::fs::remove_dir(link) } else { std::fs::remove_file(link) };
        }
    }
}

#[cfg(unix)]
fn link_dir(from: &Path, to: &Path) -> Result<(), String> {
    std::os::unix::fs::symlink(from, to).map_err(|e| e.to_string())
}

/// A junction: symlinks need a privilege most Windows users don't have.
#[cfg(windows)]
fn link_dir(from: &Path, to: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let native = |p: &Path| p.to_string_lossy().replace('/', "\\");
    let (from, to) = (native(from), native(to));
    // cmd.exe would expand or split these, even quoted.
    if [&from, &to].iter().any(|p| p.contains(['%', '"', '\n', '\r'])) {
        return Err(format!("unsupported characters in {from}"));
    }
    let mut cmd = std::process::Command::new("cmd.exe");
    cmd.args(["/D", "/V:OFF", "/C"]).raw_arg(format!("mklink /J \"{to}\" \"{from}\""));
    crate::modules::proc::hide_console(&mut cmd);
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

/// Merges and verifies. Blocks for as long as the checks take.
fn run(app: &AppHandle, session: &str, strictness: Strictness, env: &WorkspaceEnv) -> Result<Board, String> {
    let (board, ()) = update_board(app, session, |b| {
        if b.state != "merging" || b.merge.is_some() {
            return Err("there is nothing to merge".into());
        }
        b.merge = Some(Merge { state: "merging".into(), ..Default::default() });
        Ok(())
    })?;
    let failed = |e: String| {
        report(app, session, |_, m| {
            m.state = "error".into();
            m.error = Some(e);
        })
    };
    let merged = if board.shared.is_some() {
        authorize_spawn_cwd(&app.state::<WorkspaceRegistry>(), Some(&board.root), env).map(|_| {
            let files: BTreeSet<String> = finished(&board).flat_map(|s| s.files.iter().cloned()).collect();
            (board.root.clone(), Merge { files: files.into_iter().collect(), ..Default::default() })
        })
    } else {
        merge_copies(app, &board)
    };
    let (dir, merge) = match merged {
        Ok(merged) => merged,
        Err(e) => return failed(e),
    };
    let risky = |command: &String| {
        let input = ActionInput {
            tool: "bash_run".into(),
            command: Some(command.clone()),
            root: Some(dir.clone()),
            cwd: Some(dir.clone()),
            strictness,
            ..Default::default()
        };
        assess(&input, |_| true).ask
    };
    let state = if !merge.conflicts.is_empty() {
        "conflicts"
    } else if merge.files.is_empty() || board.checks.is_empty() {
        "unchecked"
    } else if !board.reviewed && board.checks.iter().any(risky) {
        "ask"
    } else {
        "checking"
    };
    let checks = board.checks.iter().map(|c| Check { command: c.clone(), state: "waiting".into(), ..Default::default() }).collect();
    let b = report(app, session, |b, m| {
        *m = Merge { state: state.into(), checks, ..merge };
        if state == "unchecked" {
            b.state = "done".into();
        }
    })?;
    if state != "checking" {
        return Ok(b);
    }
    let _modules = board.shared.is_none().then(|| Modules::lend(Path::new(&board.root), Path::new(&dir)));
    for (i, command) in board.checks.iter().enumerate() {
        report(app, session, |_, m| m.checks[i].state = "running".into())?;
        let started = Instant::now();
        let (handle, id) = (app.clone(), session.to_string());
        let wanted = move || agent_board::read(&handle, |all| all.get(&id).is_some_and(|b| b.state == "merging")).unwrap_or(false);
        let out = run_check(app, &run_id(session), command, env, dir.clone(), CHECK_TIMEOUT, wanted);
        let (ok, output) = match out {
            Ok(o) if o.timed_out => (false, format!("{}\n(stopped after {} minutes)", tail(&o.stdout, &o.stderr), CHECK_TIMEOUT.as_secs() / 60)),
            Ok(o) => (o.exit_code == Some(0), tail(&o.stdout, &o.stderr)),
            Err(e) => (false, e),
        };
        report(app, session, |_, m| {
            let c = &mut m.checks[i];
            c.state = if ok { "passed" } else { "failed" }.into();
            c.output = output;
            c.ms = started.elapsed().as_millis() as u64;
        })?;
    }
    report(app, session, |b, m| {
        let ok = m.checks.iter().all(|c| c.state == "passed");
        m.state = if ok { "passed" } else { "failed" }.into();
        if ok {
            b.state = "done".into();
        }
    })
}

/// Every finished agent's changes in one new copy of the project.
fn merge_copies(app: &AppHandle, b: &Board) -> Result<(String, Merge), String> {
    let data = data_root(app)?;
    let root = copies::authorized_root(app, &b.root)?;
    let sources: Vec<String> = finished(b).filter_map(|s| s.workspace.clone()).collect();
    let (ws, files) = copies::merge(&data, &root, &copy_id(b), &sources)?;
    copies::grant(app, &ws)?;
    Ok((ws.path, Merge { workspace: Some(ws.id), files, conflicts: ws.conflicts, ..Default::default() }))
}

/// Merges a plan whose agents are through and runs its checks. Progress comes
/// as `agent-board` events. A plan the user did not review asks before checks
/// that `strictness` (their safety setting) calls risky.
#[tauri::command]
pub async fn agent_board_merge(app: AppHandle, session: String, strictness: Strictness, workspace: Option<WorkspaceEnv>) -> Result<Board, String> {
    let env = WorkspaceEnv::from_option(workspace);
    crate::modules::fs::blocking(move || run(&app, &session, strictness, &env)).await
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn lent_modules_stay_whole() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, copy) = (tmp.path().join("my project"), tmp.path().join("copy"));
        for dir in ["", "packages/ui/"] {
            fs::create_dir_all(root.join(dir).join("node_modules/pkg")).unwrap();
            fs::write(root.join(dir).join("node_modules/pkg/index.js"), "x").unwrap();
            fs::create_dir_all(copy.join(dir)).unwrap();
            fs::write(copy.join(dir).join("package.json"), "{}").unwrap();
        }
        let lent = |dir: &str| copy.join(dir).join("node_modules/pkg/index.js").is_file();
        let kept = || ["", "packages/ui"].iter().all(|dir| root.join(dir).join("node_modules/pkg/index.js").is_file());
        {
            let _modules = Modules::lend(&root, &copy);
            assert!(lent("") && lent("packages/ui"));
            assert!(copies::walk(&copy).unwrap().len() == 2, "never part of the changes");
        }
        assert!(!copy.join("node_modules").exists() && kept());
        // The app died while they were lent; the copy is cleaned up later.
        std::mem::forget(Modules::lend(&root, &copy));
        fs::remove_dir_all(&copy).unwrap();
        assert!(!copy.exists() && kept());
    }

    #[test]
    fn output_keeps_its_end_without_colors_or_secrets() {
        let out = tail(&format!("{}\x1b[31mred\x1b[0m", "x".repeat(MAX_OUTPUT * 2)), "API_KEY=sk-live-1234567890abcdef\nlast");
        assert!(out.ends_with("last") && out.contains("red") && out.chars().count() == MAX_OUTPUT);
        assert!(!out.contains("\x1b") && !out.contains("sk-live-1234567890abcdef"));
    }

    #[test]
    fn stopping_settles_the_merge() {
        let check = |state: &str| Check { state: state.into(), ..Default::default() };
        let mut m = Merge { state: "checking".into(), checks: vec![check("passed"), check("running"), check("waiting")], ..Default::default() };
        assert!(!m.needs_user());
        m.cancel();
        assert_eq!((m.state.as_str(), m.checks[0].state.as_str(), m.checks[2].state.as_str()), ("cancelled", "passed", "cancelled"));
    }
}
