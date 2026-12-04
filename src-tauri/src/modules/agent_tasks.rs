//! Saved agent task state, so a stopped, failed or interrupted task (the app
//! closed mid-run) can be resumed from its last completed step.
//!
//! One small JSON file per chat in `<app data>/agent-tasks/`. Free text (goal,
//! step labels, errors) is redacted before it is written, and no tool output
//! is kept, only what ran and whether it worked. Each save also fingerprints
//! the files the task changed; on resume `agent_task_check` compares them with
//! the disk and reports what someone else changed in between.

use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::modules::fs::file::write_atomic;
use crate::modules::shell::redact::redact;
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const DIR: &str = "agent-tasks";
const MAX_FILES: usize = 500;
const MAX_TOOLS: usize = 200;
const MAX_PLAN: usize = 100;
const MAX_TEXT: usize = 2000;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct PlanStep {
    pub title: String,
    pub status: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ToolRun {
    pub name: String,
    pub label: String,
    pub ok: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Fingerprint {
    pub path: String,
    /// None: the file did not exist.
    pub size: Option<u64>,
    pub hash: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct TaskRecord {
    pub id: String,
    pub goal: String,
    pub root: Option<String>,
    pub model_id: String,
    pub started_at: u64,
    pub ended_at: Option<u64>,
    pub state: String,
    pub step: Option<String>,
    pub error: Option<String>,
    pub files_changed: Vec<String>,
    pub checkpoints: Vec<String>,
    pub plan: Vec<PlanStep>,
    pub tools: Vec<ToolRun>,
    /// Filled in by Rust on save; ignored when sent from the app.
    #[serde(default)]
    pub fingerprints: Vec<Fingerprint>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct FileDrift {
    pub path: String,
    /// "modified", "deleted" or "created".
    pub change: &'static str,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn task_path(root: &Path, session: &str) -> Result<PathBuf, String> {
    if !valid_id(session) {
        return Err("invalid session id".into());
    }
    Ok(root.join(DIR).join(format!("{session}.json")))
}

fn clean(text: &str) -> String {
    let t: String = text.chars().take(MAX_TEXT).collect();
    redact(&t).into_owned()
}

fn fingerprint(path: &str, host: &Path) -> Fingerprint {
    let mut fp = Fingerprint { path: path.into(), size: None, hash: None };
    let Ok(meta) = fs::metadata(host) else { return fp };
    if !meta.is_file() {
        return fp;
    }
    fp.size = Some(meta.len());
    if let Ok(mut f) = fs::File::open(host) {
        let mut h = DefaultHasher::new();
        let mut buf = vec![0u8; 64 * 1024];
        while let Ok(n) = f.read(&mut buf) {
            if n == 0 {
                fp.hash = Some(h.finish());
                break;
            }
            buf[..n].hash(&mut h);
        }
    }
    fp
}

/// Redacts and caps the record, fingerprints its files, and writes it.
fn save(root: &Path, session: &str, mut t: TaskRecord, resolve: &dyn Fn(&str) -> PathBuf) -> Result<(), String> {
    let path = task_path(root, session)?;
    t.goal = clean(&t.goal);
    t.step = t.step.as_deref().map(clean);
    t.error = t.error.as_deref().map(clean);
    t.files_changed.truncate(MAX_FILES);
    t.plan.truncate(MAX_PLAN);
    for s in &mut t.plan {
        s.title = clean(&s.title);
    }
    let skip = t.tools.len().saturating_sub(MAX_TOOLS);
    t.tools.drain(..skip);
    for r in &mut t.tools {
        r.label = clean(&r.label);
    }
    t.fingerprints = t.files_changed.iter().map(|p| fingerprint(p, &resolve(p))).collect();
    fs::create_dir_all(path.parent().unwrap_or(root)).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&t).map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes).map_err(|e| e.to_string())
}

fn load(root: &Path, session: &str) -> Result<Option<TaskRecord>, String> {
    match fs::read(task_path(root, session)?) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Files whose content differs from when the task last saved.
fn check(root: &Path, session: &str, resolve: &dyn Fn(&str) -> PathBuf) -> Result<Vec<FileDrift>, String> {
    let Some(t) = load(root, session)? else { return Ok(Vec::new()) };
    Ok(t.fingerprints
        .iter()
        .filter_map(|old| {
            let now = fingerprint(&old.path, &resolve(&old.path));
            let change = match (old.size.is_some(), now.size.is_some()) {
                (true, false) => "deleted",
                (false, true) => "created",
                (true, true) if now != *old => "modified",
                _ => return None,
            };
            Some(FileDrift { path: old.path.clone(), change })
        })
        .collect())
}

fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn resolver(workspace: Option<WorkspaceEnv>) -> impl Fn(&str) -> PathBuf {
    let ws = WorkspaceEnv::from_option(workspace);
    move |p: &str| resolve_path(p, &ws)
}

#[tauri::command]
pub async fn agent_task_save(
    app: tauri::AppHandle,
    session: String,
    task: TaskRecord,
    workspace: Option<WorkspaceEnv>,
) -> Result<(), String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || save(&root, &session, task, &resolver(workspace))).await
}

#[tauri::command]
pub async fn agent_task_load(app: tauri::AppHandle, session: String) -> Result<Option<TaskRecord>, String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || load(&root, &session)).await
}

#[tauri::command]
pub async fn agent_task_check(
    app: tauri::AppHandle,
    session: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<FileDrift>, String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || check(&root, &session, &resolver(workspace))).await
}

#[tauri::command]
pub async fn agent_task_delete(app: tauri::AppHandle, session: String) -> Result<(), String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || match fs::remove_file(task_path(&root, &session)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(p: &str) -> PathBuf {
        PathBuf::from(p)
    }

    fn record(files: Vec<String>) -> TaskRecord {
        TaskRecord {
            id: "u1".into(),
            goal: "deploy with API_KEY=sk-live-1234567890abcdef".into(),
            state: "stopped".into(),
            files_changed: files,
            tools: vec![ToolRun { name: "bash_run".into(), label: "Running export TOKEN=abc".into(), ok: true }],
            plan: vec![PlanStep { title: "Step one".into(), status: "completed".into() }],
            ..Default::default()
        }
    }

    #[test]
    fn saves_round_trip_without_secrets() {
        let tmp = tempfile::tempdir().unwrap();
        save(tmp.path(), "s1", record(vec![]), &id).unwrap();
        let raw = fs::read_to_string(tmp.path().join(DIR).join("s1.json")).unwrap();
        assert!(!raw.contains("sk-live-1234567890abcdef"), "{raw}");
        let back = load(tmp.path(), "s1").unwrap().unwrap();
        assert_eq!(back.state, "stopped");
        assert_eq!(back.plan[0].title, "Step one");
        assert!(load(tmp.path(), "nope").unwrap().is_none());
        assert!(save(tmp.path(), "../x", record(vec![]), &id).is_err());
    }

    #[test]
    fn check_reports_files_changed_since_the_save() {
        let tmp = tempfile::tempdir().unwrap();
        let proj = tmp.path().join("p");
        fs::create_dir_all(&proj).unwrap();
        let (a, b, c, d) = ["a", "b", "c", "d"].map(|n| proj.join(n).to_string_lossy().into_owned()).into();
        fs::write(&a, "same").unwrap();
        fs::write(&b, "before").unwrap();
        fs::write(&c, "gone soon").unwrap();
        save(tmp.path(), "s1", record(vec![a.clone(), b.clone(), c.clone(), d.clone()]), &id).unwrap();
        assert!(check(tmp.path(), "s1", &id).unwrap().is_empty());

        fs::write(&b, "after!").unwrap();
        fs::remove_file(&c).unwrap();
        fs::write(&d, "new").unwrap();
        let drift = check(tmp.path(), "s1", &id).unwrap();
        assert_eq!(
            drift,
            vec![
                FileDrift { path: b, change: "modified" },
                FileDrift { path: c, change: "deleted" },
                FileDrift { path: d, change: "created" },
            ]
        );
    }

    #[test]
    fn tool_history_keeps_the_latest() {
        let tmp = tempfile::tempdir().unwrap();
        let mut r = record(vec![]);
        r.tools = (0..MAX_TOOLS + 5).map(|i| ToolRun { name: format!("t{i}"), ..Default::default() }).collect();
        save(tmp.path(), "s1", r, &id).unwrap();
        let back = load(tmp.path(), "s1").unwrap().unwrap();
        assert_eq!(back.tools.len(), MAX_TOOLS);
        assert_eq!(back.tools[0].name, "t5");
    }
}
