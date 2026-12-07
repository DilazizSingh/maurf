//! Agent action history: one record per agent task, kept after the chat moves
//! on, so past work can be searched and read back.
//!
//! Layout: `<app data>/agent-history/<id>.json` per task plus `index.json`
//! (short summaries, newest first) so listing never parses every record.
//! Every text field is redacted before it is written, outputs and diffs are
//! capped, protected files (keys, `.env`, ...) get no diff, and retention
//! keeps the newest `MAX_ENTRIES` tasks of the last `MAX_AGE_MS`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::modules::agent_checkpoints::original_before;
use crate::modules::ai_models::scores;
use crate::modules::fs::file::write_atomic;
use crate::modules::fs::read_policy::readable;
use crate::modules::line_diff::unified;
use crate::modules::shell::redact::{redact, secret_kind};
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const DIR: &str = "agent-history";
const INDEX: &str = "index.json";
const MAX_ENTRIES: usize = 500;
const MAX_AGE_MS: u64 = 90 * 24 * 60 * 60 * 1000;
const MAX_EVENTS: usize = 400;
const MAX_TEXT: usize = 4000;
const MAX_ARGS: usize = 2000;
const MAX_FILES: usize = 200;
const MAX_DIFF_LINES: usize = 400;
const MAX_DIFF_FILE_BYTES: usize = 2 * 1024 * 1024;

/// Saves are read-modify-write of the index: one at a time.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Event {
    /// "text" (the agent wrote) or "tool" (a tool call).
    pub kind: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub args: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub result: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms: Option<u64>,
    /// "approved" or "rejected" when the user was asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct FileChange {
    pub path: String,
    pub added: usize,
    pub removed: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub diff: String,
    /// Why there is no diff, or that it was cut short.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Entry {
    pub id: String,
    pub session: String,
    pub goal: String,
    pub model_id: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub root: Option<String>,
    pub started_at: u64,
    #[serde(default)]
    pub ended_at: Option<u64>,
    pub state: String,
    #[serde(default)]
    pub error: Option<String>,
    /// The agent's last words: what it reported when it settled.
    #[serde(default)]
    pub outcome: Option<String>,
    #[serde(default)]
    pub events: Vec<Event>,
    /// Filled in by Rust from the task's checkpoints; ignored from the app.
    #[serde(default)]
    pub files: Vec<FileChange>,
    /// Input only: the task's files and checkpoints, to build `files`.
    #[serde(default, skip_serializing)]
    pub files_changed: Vec<String>,
    #[serde(default, skip_serializing)]
    pub checkpoints: Vec<String>,
    /// Input only: the model that changed files last, for the scoreboard.
    #[serde(default, skip_serializing)]
    pub changed_by: Option<scores::Model>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Summary {
    pub id: String,
    pub session: String,
    pub goal: String,
    pub model_id: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub root: Option<String>,
    pub started_at: u64,
    #[serde(default)]
    pub ended_at: Option<u64>,
    pub state: String,
    #[serde(default)]
    pub error: Option<String>,
    pub files: Vec<String>,
    pub tools: usize,
    pub rejected: usize,
}

#[derive(Deserialize, Debug, Default)]
pub struct Filter {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub since: Option<u64>,
    #[serde(default)]
    pub file: Option<String>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 200 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn clean(text: &str, max: usize) -> String {
    let mut t: String = text.chars().take(max).collect();
    if t.len() < text.len() {
        t.push('…');
    }
    redact(&t).into_owned()
}

fn read_index(dir: &Path) -> Vec<Summary> {
    fs::read(dir.join(INDEX)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// The task's diff per changed file: its state before the task's first
/// checkpoint of it, against the disk now.
fn file_changes(data: &Path, e: &Entry, resolve: &dyn Fn(&str) -> PathBuf) -> Vec<FileChange> {
    e.files_changed
        .iter()
        .take(MAX_FILES)
        .map(|path| {
            let host = resolve(path);
            let mut fc = FileChange { path: path.clone(), ..Default::default() };
            if readable(&host).is_err() {
                fc.note = Some("protected file: no diff kept".into());
                return fc;
            }
            let Some(before) = original_before(data, &e.session, Some(&e.checkpoints), path) else {
                fc.note = Some("original not recorded".into());
                return fc;
            };
            let after = fs::read(&host).ok();
            let (before, after) = (before.unwrap_or_default(), after.clone().unwrap_or_default());
            if before.len().max(after.len()) > MAX_DIFF_FILE_BYTES || before.contains(&0) || after.contains(&0) {
                fc.note = Some("binary or large file: no diff kept".into());
                return fc;
            }
            let d = unified(&String::from_utf8_lossy(&before), &String::from_utf8_lossy(&after), MAX_DIFF_LINES);
            fc.added = d.added;
            fc.removed = d.removed;
            fc.diff = redact(&d.text).into_owned();
            if d.truncated {
                fc.note = Some("diff cut short".into());
            }
            fc
        })
        .collect()
}

fn summarize(e: &Entry) -> Summary {
    let tools: Vec<&Event> = e.events.iter().filter(|v| v.kind == "tool").collect();
    Summary {
        id: e.id.clone(),
        session: e.session.clone(),
        goal: e.goal.chars().take(300).collect(),
        model_id: e.model_id.clone(),
        role: e.role.clone(),
        root: e.root.clone(),
        started_at: e.started_at,
        ended_at: e.ended_at,
        state: e.state.clone(),
        error: e.error.as_deref().map(|s| s.chars().take(300).collect()),
        files: e.files.iter().map(|f| f.path.clone()).collect(),
        tools: tools.len(),
        rejected: tools.iter().filter(|v| v.approval.as_deref() == Some("rejected")).count(),
    }
}

fn save(data: &Path, mut e: Entry, resolve: &dyn Fn(&str) -> PathBuf) -> Result<(), String> {
    if !valid_id(&e.id) || !valid_id(&e.session) {
        return Err("invalid history id".into());
    }
    e.goal = clean(&e.goal, MAX_TEXT);
    e.error = e.error.as_deref().map(|s| clean(s, MAX_TEXT));
    e.outcome = e.outcome.as_deref().map(|s| clean(s, MAX_TEXT));
    let skip = e.events.len().saturating_sub(MAX_EVENTS);
    e.events.drain(..skip);
    for v in &mut e.events {
        v.text = clean(&v.text, MAX_TEXT);
        // What project memory refused to keep is not kept here either.
        let refused = v.name.starts_with("memory_") && secret_kind(&v.args).is_some();
        v.args = if refused { "<REDACTED>".into() } else { clean(&v.args, MAX_ARGS) };
        v.result = clean(&v.result, MAX_ARGS);
    }
    e.files = file_changes(data, &e, resolve);

    let _guard = LOCK.lock().map_err(|err| err.to_string())?;
    let dir = data.join(DIR);
    fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let bytes = serde_json::to_vec(&e).map_err(|err| err.to_string())?;
    write_atomic(&dir.join(format!("{}.json", e.id)), &bytes).map_err(|err| err.to_string())?;

    let mut index = read_index(&dir);
    index.retain(|s| s.id != e.id);
    index.push(summarize(&e));
    index.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    let cutoff = now_ms().saturating_sub(MAX_AGE_MS);
    let mut kept = Vec::with_capacity(index.len());
    for (i, s) in index.into_iter().enumerate() {
        if i < MAX_ENTRIES && s.started_at >= cutoff {
            kept.push(s);
        } else if valid_id(&s.id) {
            let _ = fs::remove_file(dir.join(format!("{}.json", s.id)));
        }
    }
    let bytes = serde_json::to_vec(&kept).map_err(|err| err.to_string())?;
    write_atomic(&dir.join(INDEX), &bytes).map_err(|err| err.to_string())
}

fn matches(s: &Summary, f: &Filter) -> bool {
    let has = |hay: &str, needle: &str| hay.to_lowercase().contains(needle);
    if let Some(st) = f.state.as_deref().filter(|s| !s.is_empty()) {
        if s.state != st {
            return false;
        }
    }
    if f.since.is_some_and(|t| s.started_at < t) {
        return false;
    }
    if let Some(file) = f.file.as_deref().map(str::to_lowercase).filter(|s| !s.is_empty()) {
        if !s.files.iter().any(|p| has(p, &file)) {
            return false;
        }
    }
    if let Some(q) = f.query.as_deref().map(str::to_lowercase).filter(|s| !s.is_empty()) {
        let hit = has(&s.goal, &q)
            || has(&s.model_id, &q)
            || s.role.as_deref().is_some_and(|r| has(r, &q))
            || s.error.as_deref().is_some_and(|r| has(r, &q))
            || s.files.iter().any(|p| has(p, &q));
        if !hit {
            return false;
        }
    }
    true
}

fn list(data: &Path, f: &Filter) -> Vec<Summary> {
    read_index(&data.join(DIR)).into_iter().filter(|s| matches(s, f)).collect()
}

fn get(data: &Path, id: &str) -> Result<Option<Entry>, String> {
    if !valid_id(id) {
        return Err("invalid history id".into());
    }
    match fs::read(data.join(DIR).join(format!("{id}.json"))) {
        Ok(b) => Ok(serde_json::from_slice(&b).ok()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

fn clear(data: &Path) -> Result<(), String> {
    let _guard = LOCK.lock().map_err(|err| err.to_string())?;
    match fs::remove_dir_all(data.join(DIR)) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err.to_string()),
        _ => Ok(()),
    }
}

fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn agent_history_save(app: tauri::AppHandle, mut entry: Entry, workspace: Option<WorkspaceEnv>) -> Result<(), String> {
    let data = data_root(&app)?;
    let ws = WorkspaceEnv::from_option(workspace);
    crate::modules::fs::blocking(move || {
        if let Some(model) = entry.changed_by.take() {
            if let Err(e) = scores::record_task(&data, &entry.id, model, &entry.events) {
                log::warn!("could not update the model scoreboard: {e}");
            }
        }
        save(&data, entry, &|p: &str| resolve_path(p, &ws))
    })
    .await
}

#[tauri::command]
pub async fn agent_history_list(app: tauri::AppHandle, filter: Option<Filter>) -> Result<Vec<Summary>, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || Ok(list(&data, &filter.unwrap_or_default()))).await
}

#[tauri::command]
pub async fn agent_history_get(app: tauri::AppHandle, id: String) -> Result<Option<Entry>, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || get(&data, &id)).await
}

#[tauri::command]
pub async fn agent_history_clear(app: tauri::AppHandle) -> Result<(), String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || clear(&data)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, started: u64) -> Entry {
        Entry {
            id: id.into(),
            session: "s1".into(),
            goal: "fix login, token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB".into(),
            model_id: "m".into(),
            started_at: started,
            state: "done".into(),
            events: vec![Event {
                kind: "tool".into(),
                name: "bash_run".into(),
                args: r#"{"command":"export API_KEY=sk-live-1234567890abcdef"}"#.into(),
                result: "Bearer abcdefghijklmnopqrstuvwxyz".into(),
                ok: Some(true),
                ms: Some(12),
                exit_code: Some(0),
                approval: Some("rejected".into()),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    fn id(p: &str) -> PathBuf {
        PathBuf::from(p)
    }

    #[test]
    fn a_secret_project_memory_refused_is_not_recorded() {
        let tmp = tempfile::tempdir().unwrap();
        let mut e = entry("a", now_ms());
        e.events[0].name = "memory_add".into();
        e.events[0].args = r#"{"text":"The password is hunter2hunter2"}"#.into();
        save(tmp.path(), e, &id).unwrap();
        assert!(!fs::read_to_string(tmp.path().join(DIR).join("a.json")).unwrap().contains("hunter2"));
    }

    #[test]
    fn saves_redacted_lists_filters_and_clears() {
        let tmp = tempfile::tempdir().unwrap();
        let now = now_ms();
        save(tmp.path(), entry("a", now - 10), &id).unwrap();
        save(tmp.path(), entry("b", now), &id).unwrap();
        let raw = fs::read_to_string(tmp.path().join(DIR).join("a.json")).unwrap();
        for secret in ["ghp_abcdefghijklmnopqrstuvwxyz0123456789AB", "sk-live-1234567890abcdef", "abcdefghijklmnopqrstuvwxyz"] {
            assert!(!raw.contains(secret), "{raw}");
        }
        let all = list(tmp.path(), &Filter::default());
        assert_eq!(all.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        assert_eq!((all[0].tools, all[0].rejected), (1, 1));
        assert!(list(tmp.path(), &Filter { state: Some("failed".into()), ..Default::default() }).is_empty());
        assert_eq!(list(tmp.path(), &Filter { since: Some(now), ..Default::default() }).len(), 1);
        assert_eq!(list(tmp.path(), &Filter { query: Some("LOGIN".into()), ..Default::default() }).len(), 2);
        // Saving the same task again replaces it.
        save(tmp.path(), entry("a", now - 10), &id).unwrap();
        assert_eq!(list(tmp.path(), &Filter::default()).len(), 2);
        assert_eq!(get(tmp.path(), "a").unwrap().unwrap().events[0].exit_code, Some(0));
        assert!(get(tmp.path(), "../x").is_err());
        clear(tmp.path()).unwrap();
        assert!(list(tmp.path(), &Filter::default()).is_empty());
    }

    #[test]
    fn retention_drops_old_and_excess_entries() {
        let tmp = tempfile::tempdir().unwrap();
        save(tmp.path(), entry("old", 1), &id).unwrap();
        assert!(list(tmp.path(), &Filter::default()).is_empty());
        assert!(!tmp.path().join(DIR).join("old.json").exists());
        let now = now_ms();
        for i in 0..MAX_ENTRIES + 3 {
            save(tmp.path(), entry(&format!("t{i}"), now - 1000 + i as u64), &id).unwrap();
        }
        let all = list(tmp.path(), &Filter::default());
        assert_eq!(all.len(), MAX_ENTRIES);
        assert!(!tmp.path().join(DIR).join("t0.json").exists());
    }

    #[test]
    fn diffs_files_from_the_task_checkpoint() {
        let tmp = tempfile::tempdir().unwrap();
        let proj = tmp.path().join("p");
        fs::create_dir_all(&proj).unwrap();
        let file = proj.join("a.txt").to_string_lossy().into_owned();
        fs::write(&file, "one\ntwo\n").unwrap();
        crate::modules::agent_checkpoints::record_for_test(tmp.path(), "s1", "c1", &[file.clone()]);
        fs::write(&file, "one\nTWO\n").unwrap();
        let mut e = entry("d", now_ms());
        e.files_changed = vec![file.clone()];
        e.checkpoints = vec!["c1".into()];
        save(tmp.path(), e, &id).unwrap();
        let back = get(tmp.path(), "d").unwrap().unwrap();
        assert_eq!(back.files.len(), 1);
        assert_eq!((back.files[0].added, back.files[0].removed), (1, 1));
        assert!(back.files[0].diff.contains("-two\n+TWO\n"), "{}", back.files[0].diff);
    }
}
