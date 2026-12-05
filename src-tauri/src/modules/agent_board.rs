//! The coordinator's task board: a goal split into subtasks, each assigned to
//! a specialist role, with dependencies (B waits for A) and results passed on.
//!
//! The app runs the agents; this module decides what may run. Limits are
//! enforced here, not in a prompt: at most `MAX_SUBTASKS` subtasks per board,
//! `MAX_RUNNING` at once, `MAX_TOTAL_STEPS` tool calls across them, and one
//! level of delegation (a subtask's chat can never coordinate its own board).
//! Boards are saved to `<app data>/agent-boards/<session>.json`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::modules::fs::file::write_atomic;
use crate::modules::shell::redact::redact;

const DIR: &str = "agent-boards";
pub const MAX_SUBTASKS: usize = 8;
pub const MAX_RUNNING: usize = 3;
pub const MAX_TOTAL_STEPS: u32 = 150;
/// Tool calls one subtask may make; the app stops a subtask that goes past it.
pub const MAX_SUBTASK_STEPS: u32 = 40;
const MAX_TEXT: usize = 3000;
const MAX_PROMPT: usize = 8000;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Subtask {
    pub id: String,
    pub title: String,
    pub role: String,
    pub prompt: String,
    pub deps: Vec<String>,
    /// pending, running, done, failed, skipped or cancelled.
    pub state: String,
    pub child: Option<String>,
    pub workspace: Option<String>,
    pub result: Option<String>,
    pub files: Vec<String>,
    pub steps: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Board {
    pub session: String,
    pub goal: String,
    /// running, done or cancelled.
    pub state: String,
    pub created_ms: u64,
    pub steps: u32,
    pub subtasks: Vec<Subtask>,
    pub limits: Limits,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub struct Limits {
    pub max_subtasks: usize,
    pub max_running: usize,
    pub max_total_steps: u32,
    pub max_subtask_steps: u32,
}

const LIMITS: Limits = Limits {
    max_subtasks: MAX_SUBTASKS,
    max_running: MAX_RUNNING,
    max_total_steps: MAX_TOTAL_STEPS,
    max_subtask_steps: MAX_SUBTASK_STEPS,
};

#[derive(Deserialize, Debug, Clone)]
pub struct NewSubtask {
    pub id: String,
    pub title: String,
    pub role: String,
    pub prompt: String,
    #[serde(default)]
    pub depends_on: Vec<String>,
}

/// A subtask cleared to start, with the prompt its agent gets.
#[derive(Serialize, Debug)]
pub struct Start {
    pub id: String,
    pub title: String,
    pub role: String,
    pub prompt: String,
    /// Workspaces of finished dependencies: the new one starts from their work.
    pub overlays: Vec<String>,
}

#[derive(Default)]
pub struct BoardState {
    boards: Mutex<Option<HashMap<String, Board>>>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn valid_id(id: &str, max: usize) -> bool {
    !id.is_empty() && id.len() <= max && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn clean(text: &str, max: usize) -> String {
    redact(&text.chars().take(max).collect::<String>()).into_owned()
}

fn done(s: &Subtask) -> bool {
    matches!(s.state.as_str(), "done" | "failed" | "skipped" | "cancelled")
}

/// Validates a plan: size, ids, roles, dependencies, and no cycles.
pub fn plan(session: &str, goal: &str, items: Vec<NewSubtask>, roles: &[String], boards: &HashMap<String, Board>) -> Result<Board, String> {
    if boards.values().any(|b| b.subtasks.iter().any(|s| s.child.as_deref() == Some(session))) {
        return Err("a subtask's agent cannot delegate further (one level of delegation)".into());
    }
    if boards.get(session).is_some_and(|b| b.state == "running") {
        return Err("this chat already runs a plan; wait for it or stop it first".into());
    }
    if items.is_empty() || items.len() > MAX_SUBTASKS {
        return Err(format!("a plan has 1 to {MAX_SUBTASKS} subtasks"));
    }
    let ids: HashSet<&str> = items.iter().map(|s| s.id.as_str()).collect();
    if ids.len() != items.len() {
        return Err("subtask ids must be unique".into());
    }
    for s in &items {
        if !valid_id(&s.id, 32) {
            return Err(format!("subtask id {:?}: letters, digits, - and _ only", s.id));
        }
        if s.title.trim().is_empty() || s.prompt.trim().is_empty() {
            return Err(format!("subtask {}: title and prompt are required", s.id));
        }
        if !roles.contains(&s.role) {
            return Err(format!("subtask {}: unknown role {:?} (available: {})", s.id, s.role, roles.join(", ")));
        }
        if let Some(d) = s.depends_on.iter().find(|d| !ids.contains(d.as_str()) || *d == &s.id) {
            return Err(format!("subtask {}: depends on unknown subtask {d:?}", s.id));
        }
    }
    // Kahn: every subtask must become startable.
    let mut left: Vec<&NewSubtask> = items.iter().collect();
    let mut resolved: HashSet<&str> = HashSet::new();
    while !left.is_empty() {
        let before = left.len();
        left.retain(|s| {
            let ready = s.depends_on.iter().all(|d| resolved.contains(d.as_str()));
            if ready {
                resolved.insert(s.id.as_str());
            }
            !ready
        });
        if left.len() == before {
            return Err("the dependencies form a cycle".into());
        }
    }
    Ok(Board {
        session: session.into(),
        goal: clean(goal, MAX_TEXT),
        state: "running".into(),
        created_ms: now_ms(),
        steps: 0,
        limits: LIMITS,
        subtasks: items
            .into_iter()
            .map(|s| Subtask {
                id: s.id,
                title: clean(s.title.trim(), 200),
                role: s.role,
                prompt: s.prompt.chars().take(MAX_PROMPT).collect(),
                deps: s.depends_on,
                state: "pending".into(),
                child: None,
                workspace: None,
                result: None,
                files: Vec::new(),
                steps: 0,
            })
            .collect(),
    })
}

fn compose(b: &Board, s: &Subtask) -> String {
    let mut out = format!(
        "{}\n\n---\nYou are one of several specialist agents working on a shared goal, coordinated by a main agent.\nShared goal: {}\nYour subtask ({}): {}\n",
        s.prompt.trim(),
        b.goal,
        s.id,
        s.title
    );
    let deps: Vec<&Subtask> = b.subtasks.iter().filter(|d| s.deps.contains(&d.id)).collect();
    if !deps.is_empty() {
        out.push_str("\nResults from the subtasks this one depends on (their changes are already in your working copy):\n");
        for d in deps {
            out.push_str(&format!("- {} ({}): {}\n", d.title, d.role, d.result.as_deref().unwrap_or("(no report)")));
            if !d.files.is_empty() {
                out.push_str(&format!("  Files changed: {}\n", d.files.join(", ")));
            }
        }
    }
    out.push_str("\nWork only on your subtask, in this working copy. Do not redo the other subtasks. Finish with a short report: what you changed (files), and anything the next agent or the user must know.");
    out
}

/// Marks what can start now as running, within the limits, and returns it.
pub fn start(b: &mut Board) -> Vec<Start> {
    if b.state != "running" {
        return Vec::new();
    }
    // A failed dependency blocks its dependents for good.
    loop {
        let blocked: Vec<(usize, String)> = b
            .subtasks
            .iter()
            .enumerate()
            .filter(|(_, s)| s.state == "pending")
            .filter_map(|(i, s)| {
                let bad = b.subtasks.iter().find(|d| s.deps.contains(&d.id) && matches!(d.state.as_str(), "failed" | "skipped" | "cancelled"))?;
                Some((i, bad.title.clone()))
            })
            .collect();
        if blocked.is_empty() {
            break;
        }
        for (i, dep) in blocked {
            b.subtasks[i].state = "skipped".into();
            b.subtasks[i].result = Some(format!("Skipped: “{dep}” did not finish."));
        }
    }
    if b.steps >= MAX_TOTAL_STEPS {
        for s in b.subtasks.iter_mut().filter(|s| s.state == "pending") {
            s.state = "skipped".into();
            s.result = Some(format!("Skipped: the plan used its {MAX_TOTAL_STEPS} tool calls."));
        }
    }
    let running = b.subtasks.iter().filter(|s| s.state == "running").count();
    let ready: Vec<usize> = (0..b.subtasks.len())
        .filter(|&i| {
            let s = &b.subtasks[i];
            s.state == "pending" && s.deps.iter().all(|d| b.subtasks.iter().any(|x| &x.id == d && x.state == "done"))
        })
        .take(MAX_RUNNING.saturating_sub(running))
        .collect();
    let mut out = Vec::new();
    for i in ready {
        let prompt = compose(b, &b.subtasks[i]);
        let overlays = b.subtasks[i]
            .deps
            .iter()
            .filter_map(|d| b.subtasks.iter().find(|x| &x.id == d)?.workspace.clone())
            .collect();
        let s = &mut b.subtasks[i];
        s.state = "running".into();
        out.push(Start { id: s.id.clone(), title: s.title.clone(), role: s.role.clone(), prompt, overlays });
    }
    if b.subtasks.iter().all(done) {
        b.state = "done".into();
    }
    out
}

pub fn finish(b: &mut Board, id: &str, ok: bool, result: &str, files: Vec<String>, steps: u32) -> Result<(), String> {
    let s = b.subtasks.iter_mut().find(|s| s.id == id).ok_or("unknown subtask")?;
    if s.state != "running" {
        return Ok(()); // already cancelled
    }
    s.state = if ok { "done" } else { "failed" }.into();
    s.result = Some(clean(result, MAX_TEXT));
    s.files = files.into_iter().take(200).collect();
    s.steps = steps;
    b.steps = b.steps.saturating_add(steps);
    if b.subtasks.iter().all(done) {
        b.state = "done".into();
    }
    Ok(())
}

pub fn cancel(b: &mut Board) {
    for s in b.subtasks.iter_mut().filter(|s| !done(s)) {
        s.state = "cancelled".into();
    }
    if b.state == "running" {
        b.state = "cancelled".into();
    }
}

// ---- storage + commands ------------------------------------------------------

fn board_path(data: &Path, session: &str) -> Result<PathBuf, String> {
    if !valid_id(session, 128) {
        return Err("invalid session id".into());
    }
    Ok(data.join(DIR).join(format!("{session}.json")))
}

fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Runs `f` on the boards (loaded from disk the first time), saving `session`'s after.
fn with_boards<T>(app: &tauri::AppHandle, session: &str, f: impl FnOnce(&mut HashMap<String, Board>) -> Result<T, String>) -> Result<T, String> {
    let data = data_root(app)?;
    let path = board_path(&data, session)?;
    let state = app.state::<BoardState>();
    let mut guard = state.boards.lock().map_err(|e| e.to_string())?;
    let boards = guard.get_or_insert_with(|| {
        fs::read_dir(data.join(DIR))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| serde_json::from_slice::<Board>(&fs::read(e.path()).ok()?).ok())
            .map(|mut b| {
                // The app closed while these ran: their agents are gone.
                if b.state == "running" {
                    cancel(&mut b);
                }
                (b.session.clone(), b)
            })
            .collect()
    });
    let out = f(boards)?;
    if let Some(b) = boards.get(session) {
        let bytes = serde_json::to_vec(b).map_err(|e| e.to_string())?;
        fs::create_dir_all(data.join(DIR)).map_err(|e| e.to_string())?;
        write_atomic(&path, &bytes).map_err(|e| e.to_string())?;
    }
    Ok(out)
}

fn get_mut<'a>(boards: &'a mut HashMap<String, Board>, session: &str) -> Result<&'a mut Board, String> {
    boards.get_mut(session).ok_or_else(|| "no plan for this chat".to_string())
}

#[tauri::command]
pub async fn agent_board_plan(
    app: tauri::AppHandle,
    session: String,
    goal: String,
    subtasks: Vec<NewSubtask>,
    roles: Vec<String>,
) -> Result<Board, String> {
    with_boards(&app, &session.clone(), |boards| {
        let b = plan(&session, &goal, subtasks, &roles, boards)?;
        boards.insert(session, b.clone());
        Ok(b)
    })
}

#[tauri::command]
pub async fn agent_board_start(app: tauri::AppHandle, session: String) -> Result<(Board, Vec<Start>), String> {
    with_boards(&app, &session.clone(), |boards| {
        let b = get_mut(boards, &session)?;
        let started = start(b);
        Ok((b.clone(), started))
    })
}

#[tauri::command]
pub async fn agent_board_attach(app: tauri::AppHandle, session: String, id: String, child: String, workspace: Option<String>) -> Result<Board, String> {
    with_boards(&app, &session.clone(), |boards| {
        let b = get_mut(boards, &session)?;
        let s = b.subtasks.iter_mut().find(|s| s.id == id).ok_or("unknown subtask")?;
        s.child = Some(child);
        s.workspace = workspace;
        Ok(b.clone())
    })
}

#[tauri::command]
pub async fn agent_board_finish(
    app: tauri::AppHandle,
    session: String,
    id: String,
    ok: bool,
    result: String,
    files: Vec<String>,
    steps: u32,
) -> Result<Board, String> {
    with_boards(&app, &session.clone(), |boards| {
        let b = get_mut(boards, &session)?;
        finish(b, &id, ok, &result, files, steps)?;
        Ok(b.clone())
    })
}

#[tauri::command]
pub async fn agent_board_cancel(app: tauri::AppHandle, session: String) -> Result<Option<Board>, String> {
    with_boards(&app, &session.clone(), |boards| {
        Ok(boards.get_mut(&session).map(|b| {
            cancel(b);
            b.clone()
        }))
    })
}

#[tauri::command]
pub async fn agent_board_get(app: tauri::AppHandle, session: String) -> Result<Option<Board>, String> {
    with_boards(&app, &session.clone(), |boards| Ok(boards.get(&session).cloned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sub(id: &str, role: &str, deps: &[&str]) -> NewSubtask {
        NewSubtask {
            id: id.into(),
            title: format!("Do {id}"),
            role: role.into(),
            prompt: format!("prompt {id}"),
            depends_on: deps.iter().map(|d| d.to_string()).collect(),
        }
    }

    fn roles() -> Vec<String> {
        vec!["frontend".into(), "backend".into(), "testing".into()]
    }

    #[test]
    fn validates_plans() {
        let none = HashMap::new();
        let ok = |items| plan("s", "goal", items, &roles(), &none);
        assert!(ok(vec![sub("a", "backend", &[]), sub("b", "frontend", &["a"])]).is_ok());
        assert!(ok(vec![]).is_err());
        assert!(ok((0..MAX_SUBTASKS + 1).map(|i| sub(&format!("t{i}"), "backend", &[])).collect()).is_err());
        assert!(ok(vec![sub("a", "nope", &[])]).unwrap_err().contains("unknown role"));
        assert!(ok(vec![sub("a", "backend", &["x"])]).unwrap_err().contains("unknown subtask"));
        assert!(ok(vec![sub("a", "backend", &["a"])]).is_err());
        assert!(ok(vec![sub("a", "backend", &["b"]), sub("b", "backend", &["a"])]).unwrap_err().contains("cycle"));
        assert!(ok(vec![sub("a", "backend", &[]), sub("a", "backend", &[])]).unwrap_err().contains("unique"));
    }

    #[test]
    fn a_subtask_chat_cannot_coordinate() {
        let mut boards = HashMap::new();
        let mut b = plan("parent", "g", vec![sub("a", "backend", &[])], &roles(), &boards).unwrap();
        b.subtasks[0].child = Some("child".into());
        boards.insert("parent".into(), b);
        assert!(plan("child", "g", vec![sub("x", "backend", &[])], &roles(), &boards).unwrap_err().contains("one level"));
        assert!(plan("parent", "g", vec![sub("x", "backend", &[])], &roles(), &boards).unwrap_err().contains("already runs"));
    }

    #[test]
    fn runs_in_dependency_order_within_limits_and_passes_results() {
        let items = vec![
            sub("api", "backend", &[]),
            sub("ui", "frontend", &["api"]),
            sub("t1", "testing", &[]),
            sub("t2", "testing", &[]),
            sub("t3", "testing", &[]),
        ];
        let mut b = plan("s", "Ship login", items, &roles(), &HashMap::new()).unwrap();
        let first: Vec<String> = start(&mut b).into_iter().map(|s| s.id).collect();
        assert_eq!(first, ["api", "t1", "t2"]); // MAX_RUNNING, ui waits for api
        assert!(start(&mut b).is_empty());
        b.subtasks[0].workspace = Some("ws-api".into());
        finish(&mut b, "api", true, "Added POST /login", vec!["src/api.rs".into()], 7).unwrap();
        let next = start(&mut b);
        assert_eq!(next.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["ui"]);
        assert!(next[0].prompt.contains("Added POST /login") && next[0].prompt.contains("src/api.rs"));
        assert!(next[0].prompt.contains("Ship login"));
        assert_eq!(next[0].overlays, ["ws-api"]);
        assert_eq!(b.steps, 7);
        for id in ["t1", "t2", "ui"] {
            finish(&mut b, id, true, "ok", vec![], 1).unwrap();
        }
        assert_eq!(start(&mut b).iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["t3"]);
        finish(&mut b, "t3", true, "ok", vec![], 1).unwrap();
        assert_eq!(b.state, "done");
    }

    #[test]
    fn failures_block_dependents_and_the_step_budget_stops_the_rest() {
        let mut b = plan("s", "g", vec![sub("a", "backend", &[]), sub("b", "frontend", &["a"]), sub("c", "testing", &["b"])], &roles(), &HashMap::new()).unwrap();
        start(&mut b);
        finish(&mut b, "a", false, "boom", vec![], 3).unwrap();
        assert!(start(&mut b).is_empty());
        assert_eq!(b.subtasks.iter().map(|s| s.state.as_str()).collect::<Vec<_>>(), ["failed", "skipped", "skipped"]);
        assert_eq!(b.state, "done");

        let mut b = plan("s", "g", vec![sub("a", "backend", &[]), sub("b", "backend", &["a"])], &roles(), &HashMap::new()).unwrap();
        start(&mut b);
        finish(&mut b, "a", true, "ok", vec![], MAX_TOTAL_STEPS).unwrap();
        assert!(start(&mut b).is_empty());
        assert_eq!(b.subtasks[1].state, "skipped");

        let mut b = plan("s", "g", vec![sub("a", "backend", &[])], &roles(), &HashMap::new()).unwrap();
        start(&mut b);
        cancel(&mut b);
        assert_eq!((b.state.as_str(), b.subtasks[0].state.as_str()), ("cancelled", "cancelled"));
        // A late finish of a cancelled subtask changes nothing.
        finish(&mut b, "a", true, "late", vec![], 1).unwrap();
        assert_eq!(b.subtasks[0].state, "cancelled");
    }

    #[test]
    fn results_are_redacted() {
        let mut b = plan("s", "g", vec![sub("a", "backend", &[])], &roles(), &HashMap::new()).unwrap();
        start(&mut b);
        finish(&mut b, "a", true, "set API_KEY=sk-live-1234567890abcdef", vec![], 1).unwrap();
        assert!(!b.subtasks[0].result.as_deref().unwrap().contains("sk-live-1234567890abcdef"));
    }
}
