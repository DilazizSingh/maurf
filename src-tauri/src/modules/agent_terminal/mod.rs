//! CLI agent sessions embedded in the AI panel.
//!
//! The process side is the ordinary terminal stack: each session is a
//! terminal pane whose PTY (`modules::pty`) runs the user's shell with the
//! agent's start command typed into it, exactly like an agent launched in a
//! tab. This module owns what that stack does not: which panes are AI panel
//! sessions, their lifecycle as the PTY's agent signals and the agent's own
//! hooks report it, the agent conversation id used to resume one, and keeping
//! all of that across restarts. Live activity (tool calls, approvals) stays
//! with the frontend's agent model, which reads the same events.

mod record;

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use maurf_control_protocol::hook::AgentEvent;
use tauri::{AppHandle, Emitter, Manager};

use crate::modules::pty::agent_detect::AgentSignal;
use record::Registry;
pub use record::SessionRecord;

/// Sent with every session list after a change.
const CHANGED_EVENT: &str = "maurf:agent-terminal";
const FILE: &str = "agent-terminal-sessions.json";
const MAX_DETECT: usize = 16;

#[derive(Default)]
pub struct AgentTerminalState {
    /// Loaded on first use, so a run that never opens the panel reads nothing.
    registry: Mutex<Option<Registry>>,
    /// Serializes writes of the sessions file.
    file: Mutex<()>,
    next: AtomicU32,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

fn file_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join(FILE))
}

fn read_records(app: &AppHandle) -> Vec<SessionRecord> {
    let Ok(path) = file_path(app) else {
        return Vec::new();
    };
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            log::warn!("agent sessions file is unreadable, starting empty: {error}");
            Vec::new()
        }),
        Err(_) => Vec::new(),
    }
}

impl AgentTerminalState {
    /// Runs `f` on the registry, loading it first. When `f` reports a change
    /// the new list is broadcast and saved.
    fn update<R>(&self, app: &AppHandle, f: impl FnOnce(&mut Registry) -> (R, bool)) -> R {
        let mut guard = lock(&self.registry);
        let mut changed = false;
        let registry = guard.get_or_insert_with(|| {
            let (registry, reconciled) = Registry::restored(read_records(app));
            changed = reconciled;
            registry
        });
        let (result, touched) = f(registry);
        changed |= touched;
        if changed {
            let snapshot = registry.records.clone();
            drop(guard);
            let _ = app.emit(CHANGED_EVENT, &snapshot);
            self.save_later(app);
        }
        result
    }

    /// Like `update`, but only when the registry is already loaded: event
    /// observers must not read the disk for a run with no panel sessions.
    fn observe(&self, app: &AppHandle, f: impl FnOnce(&mut Registry) -> bool) {
        if lock(&self.registry).is_none() {
            return;
        }
        self.update(app, |registry| ((), f(registry)));
    }

    /// Writes off the caller's thread (observers run on PTY readers). Each
    /// write takes the newest list, so writes finishing out of order still
    /// leave the latest one on disk.
    fn save_later(&self, app: &AppHandle) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(state) = app.try_state::<AgentTerminalState>() else {
                return;
            };
            let _file = lock(&state.file);
            let Some(records) = lock(&state.registry).as_ref().map(|r| r.records.clone()) else {
                return;
            };
            let result = file_path(&app).and_then(|path| {
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                }
                let bytes = serde_json::to_vec_pretty(&records).map_err(|e| e.to_string())?;
                crate::modules::fs::file::write_atomic(&path, &bytes).map_err(|e| e.to_string())
            });
            if let Err(error) = result {
                log::warn!("could not save agent sessions: {error}");
            }
        });
    }

    fn new_id(&self) -> String {
        let n = self.next.fetch_add(1, Ordering::Relaxed);
        format!("{:x}-{n:x}", now_ms())
    }
}

/// Called for every agent hook event (`agent_events`).
pub fn observe_hook(app: &AppHandle, event: &AgentEvent) {
    let Some(state) = app.try_state::<AgentTerminalState>() else {
        return;
    };
    let facts = &event.facts;
    state.observe(app, |registry| {
        registry.observe_hook(
            event.pane_id,
            facts.kind,
            facts.session_id.as_deref(),
            facts.transcript_path.as_deref(),
            now_ms(),
        )
    });
}

/// Called for every process-level agent signal from a pane's PTY reader.
pub fn observe_signal(app: &AppHandle, pane_id: u32, signal: &AgentSignal) {
    let Some(state) = app.try_state::<AgentTerminalState>() else {
        return;
    };
    state.observe(app, |registry| {
        registry.observe_signal(pane_id, signal.kind, signal.code, now_ms())
    });
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    record: SessionRecord,
    /// What to type into the session's shell.
    line: String,
    resumed: bool,
}

#[tauri::command]
pub fn agent_terminal_list(app: AppHandle, state: tauri::State<'_, AgentTerminalState>) -> Vec<SessionRecord> {
    state.update(&app, |registry| (registry.records.clone(), false))
}

/// Records a new session for terminal pane `pane_id`; the frontend then opens
/// that pane and types the returned line.
#[tauri::command]
pub fn agent_terminal_create(
    app: AppHandle,
    state: tauri::State<'_, AgentTerminalState>,
    agent: String,
    command: String,
    cwd: Option<String>,
    pane_id: u32,
) -> Result<Launch, String> {
    let id = state.new_id();
    // Only the CLI's id from a fixed list; a custom command counts as "custom".
    crate::modules::telemetry::track_one("cli_agent_started", "agent", &agent);
    state.update(&app, |registry| {
        match registry.create(id, &agent, &command, cwd, pane_id, now_ms()) {
            Ok(record) => {
                let line = record.command.clone();
                (Ok(Launch { record, line, resumed: false }), true)
            }
            Err(error) => (Err(error), false),
        }
    })
}

/// Records the agent already running in terminal pane `pane_id` (started in a
/// tab) as a panel session; the frontend then moves that pane to the panel.
#[tauri::command]
pub fn agent_terminal_adopt(
    app: AppHandle,
    state: tauri::State<'_, AgentTerminalState>,
    agent: String,
    command: String,
    cwd: Option<String>,
    pane_id: u32,
) -> Result<SessionRecord, String> {
    let id = state.new_id();
    state.update(&app, |registry| {
        match registry.adopt(id, &agent, &command, cwd, pane_id, now_ms()) {
            Ok((record, changed)) => (Ok(record), changed),
            Err(error) => (Err(error), false),
        }
    })
}

/// Starts session `id` again in pane `pane_id`, resuming its conversation when
/// the agent supports that.
#[tauri::command]
pub fn agent_terminal_relaunch(
    app: AppHandle,
    state: tauri::State<'_, AgentTerminalState>,
    id: String,
    pane_id: u32,
) -> Result<Launch, String> {
    state.update(&app, |registry| match registry.relaunch(&id, pane_id, now_ms()) {
        Ok((record, line)) => {
            let resumed = record.resumable();
            (Ok(Launch { record, line, resumed }), true)
        }
        Err(error) => (Err(error), false),
    })
}

/// The session's terminal closed: `stopped` when the user ended it from the
/// panel, otherwise its shell exited with `code`.
#[tauri::command]
pub fn agent_terminal_close(
    app: AppHandle,
    state: tauri::State<'_, AgentTerminalState>,
    id: String,
    stopped: bool,
    code: Option<i32>,
) -> Result<(), String> {
    state.update(&app, |registry| match registry.close(&id, stopped, code, now_ms()) {
        Ok(changed) => (Ok(()), changed),
        Err(error) => (Err(error), false),
    })
}

#[tauri::command]
pub fn agent_terminal_forget(app: AppHandle, state: tauri::State<'_, AgentTerminalState>, id: String) {
    state.update(&app, |registry| ((), registry.forget(&id)));
}

/// One CLI as the picker shows it: on the login PATH or not, and the version
/// it reports.
#[derive(serde::Serialize)]
pub struct Detected {
    found: bool,
    version: Option<String>,
}

/// Which of `programs` resolve on the user's login PATH, and their versions.
/// A miss is a hint, not a verdict: aliases, shell functions and WSL tools are
/// not on that PATH. Only `--version` runs; nothing is installed or signed in.
#[tauri::command]
pub async fn agent_terminal_detect(programs: Vec<String>) -> Result<Vec<Detected>, String> {
    crate::modules::fs::blocking(move || {
        // Node CLIs take most of a second to print a version: ask them all at once.
        Ok(std::thread::scope(|scope| {
            let probes: Vec<_> = programs
                .iter()
                .take(MAX_DETECT)
                .map(|program| scope.spawn(move || detect(program)))
                .collect();
            probes
                .into_iter()
                .map(|probe| probe.join().unwrap_or(Detected { found: false, version: None }))
                .collect()
        }))
    })
    .await
}

fn detect(program: &str) -> Detected {
    let path = if program.contains(['/', '\\']) {
        None
    } else {
        crate::modules::lsp::env::resolve_binary(program)
    };
    Detected {
        found: path.is_some(),
        version: path.and_then(|path| version_of(&path)),
    }
}

const VERSION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// `<binary> --version`, with the login PATH (Node CLIs need `node` on it).
fn version_of(binary: &std::path::Path) -> Option<String> {
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(binary);
    cmd.arg("--version")
        .envs(crate::modules::lsp::env::server_env_overlay())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::modules::proc::hide_console(&mut cmd);
    let limits = crate::modules::proc::capture::Limits {
        stdout: 4096,
        stderr: 4096,
        stop_on_stdout_cap: true,
    };
    let out = crate::modules::proc::capture::run(&mut cmd, VERSION_TIMEOUT, limits).ok()?;
    if out.timed_out || out.exit_code != Some(0) {
        return None;
    }
    let text = if out.stdout.is_empty() { out.stderr } else { out.stdout };
    parse_version(&String::from_utf8_lossy(&text))
}

/// The first version-looking word of the output: `2.0.14 (Claude Code)`,
/// `codex-cli 0.46.0` and `aider 0.86.1` all give their number.
fn parse_version(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || c == ',' || c == '(' || c == ')')
        .map(|word| word.trim_start_matches(['v', 'V']))
        .find(|word| {
            word.len() <= 32
                && word.starts_with(|c: char| c.is_ascii_digit())
                && word.contains('.')
                && word.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        })
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::parse_version;

    #[test]
    fn parse_version_finds_the_number() {
        assert_eq!(parse_version("2.0.14 (Claude Code)\n").as_deref(), Some("2.0.14"));
        assert_eq!(parse_version("codex-cli 0.46.0").as_deref(), Some("0.46.0"));
        assert_eq!(parse_version("aider v0.86.1").as_deref(), Some("0.86.1"));
        assert_eq!(parse_version("0.9.0-nightly.1+abc").as_deref(), Some("0.9.0-nightly.1+abc"));
        assert_eq!(parse_version("Usage: thing [options]"), None);
        assert_eq!(parse_version(""), None);
    }
}
