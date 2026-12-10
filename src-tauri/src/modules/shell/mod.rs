pub mod background;
pub mod detect;
pub mod diagnose;
pub mod live;
pub mod redact;
pub mod ringbuffer;
pub mod session;

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::Manager;

use crate::modules::agent_confine;
use crate::modules::proc::capture::{self, Killer, Limits, Tap};
#[cfg(windows)]
use crate::modules::workspace::validate_wsl_distro_name;
use crate::modules::workspace::{authorize_spawn_cwd, WorkspaceEnv, WorkspaceRegistry};

use background::{BackgroundLogResponse, BackgroundProc, BackgroundProcInfo};
use session::{SessionRunOutput, ShellSession};

const DEFAULT_TIMEOUT_SECS: u64 = 30;
const MAX_TIMEOUT_SECS: u64 = 300;
const MAX_OUTPUT_BYTES: usize = 256 * 1024;

#[derive(Serialize)]
pub struct CommandOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub truncated: bool,
}

/// Runs a one-shot command via the user's login shell. Output is capped and
/// the process is force-killed on timeout. We deliberately do NOT pipe into
/// the user's interactive PTY — that would fight their input. AI tool calls
/// are presented in chat as their own structured result.
#[tauri::command]
pub async fn shell_run_command(
    app: tauri::AppHandle,
    command: String,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
    workspace: Option<WorkspaceEnv>,
) -> Result<CommandOutput, String> {
    let trimmed = command.trim().to_string();
    if trimmed.is_empty() {
        return Err("empty command".into());
    }
    if let Some(why) = crate::modules::embedded::agent::refusal(&app, &trimmed) {
        return Err(why);
    }
    let workspace = WorkspaceEnv::from_option(workspace);
    let dur = clamp_timeout(timeout_secs);

    // Authorization canonicalizes the cwd and the run blocks until exit, so
    // both belong on the blocking pool, never on an async worker.
    tauri::async_runtime::spawn_blocking(move || {
        authorize_spawn_cwd(
            &app.state::<WorkspaceRegistry>(),
            cwd.as_deref(),
            &workspace,
        )?;
        let cwd_path = cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        run_blocking(trimmed, cwd_path, workspace, dur, None)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn clamp_timeout(timeout_secs: Option<u64>) -> Duration {
    Duration::from_secs(
        timeout_secs
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(1, MAX_TIMEOUT_SECS),
    )
}

/// Hooks for a streamed run: `tap` sees output as it arrives, `on_spawn` gets
/// the killer for the whole process tree.
pub struct Live {
    pub tap: Tap,
    pub on_spawn: Box<dyn FnOnce(Killer) + Send>,
}

pub(crate) fn run_blocking_inner(
    command: String,
    cwd: Option<String>,
    workspace: WorkspaceEnv,
    dur: Duration,
    live: Option<Live>,
) -> Result<CommandOutput, String> {
    run_blocking(command, cwd, workspace, dur, live)
}

fn run_blocking(
    command: String,
    cwd: Option<String>,
    workspace: WorkspaceEnv,
    dur: Duration,
    live: Option<Live>,
) -> Result<CommandOutput, String> {
    run_command(&mut oneshot(&command, &workspace, cwd)?, dur, live)
}

fn oneshot(command: &str, workspace: &WorkspaceEnv, cwd: Option<String>) -> Result<Command, String> {
    let mut cmd = build_oneshot_command(command, workspace, cwd.as_deref())?;
    if let (WorkspaceEnv::Local, Some(dir)) = (workspace, cwd) {
        agent_confine::prepare(&mut cmd, &dir);
        cmd.current_dir(dir);
    }
    Ok(cmd)
}

/// Runs a build or test command without anyone at the keyboard (`CI` is set).
/// `run_id` cancels it like a live run; `wanted` is asked once that works.
/// Blocks until it ends; nothing it started outlives it.
pub(crate) fn run_check(
    app: &tauri::AppHandle,
    run_id: &str,
    command: &str,
    workspace: &WorkspaceEnv,
    cwd: String,
    timeout: Duration,
    wanted: impl FnOnce() -> bool + Send + 'static,
) -> Result<CommandOutput, String> {
    let mut cmd = oneshot(command, workspace, Some(cwd))?;
    cmd.env("CI", "true");
    let (key, registry) = (run_id.to_string(), app.clone());
    let on_spawn = Box::new(move |kill: Killer| {
        let shell = registry.state::<ShellState>();
        shell.runs.lock().unwrap().insert(key.clone(), kill);
        if !wanted() {
            shell.cancel_run(&key);
        }
    });
    let out = run_command(&mut cmd, timeout, Some(Live { tap: Arc::new(|_| {}), on_spawn }));
    app.state::<ShellState>().runs.lock().unwrap().remove(run_id);
    out
}

fn run_command(cmd: &mut Command, dur: Duration, live: Option<Live>) -> Result<CommandOutput, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::modules::proc::hide_console(cmd);

    let limits = Limits {
        stdout: MAX_OUTPUT_BYTES,
        stderr: MAX_OUTPUT_BYTES,
        stop_on_stdout_cap: false,
    };
    let captured = match live {
        Some(live) => capture::run_tree(cmd, dur, limits, live.tap, live.on_spawn),
        None => capture::run(cmd, dur, limits),
    }
    .map_err(|e| {
        log::warn!("shell_run_command failed: {e}");
        e.to_string()
    })?;

    Ok(CommandOutput {
        stdout: String::from_utf8_lossy(&captured.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&captured.stderr).into_owned(),
        exit_code: captured.exit_code,
        timed_out: captured.timed_out,
        truncated: captured.stdout_truncated || captured.stderr_truncated,
    })
}

// ──────────────────────────────────────────────────────────────────────────
// Persistent agent shell state + background process state.
// ──────────────────────────────────────────────────────────────────────────

pub struct ShellState {
    sessions: RwLock<HashMap<u32, Arc<ShellSession>>>,
    bg: RwLock<HashMap<u32, Arc<BackgroundProc>>>,
    /// Live runs by the caller's run id (the chat tool-call id).
    runs: Mutex<HashMap<String, Killer>>,
    next_session_id: AtomicU32,
    next_bg_id: AtomicU32,
}

impl Default for ShellState {
    fn default() -> Self {
        Self {
            sessions: RwLock::new(HashMap::new()),
            bg: RwLock::new(HashMap::new()),
            runs: Mutex::new(HashMap::new()),
            next_session_id: AtomicU32::new(1),
            next_bg_id: AtomicU32::new(1),
        }
    }
}

#[tauri::command]
pub async fn shell_session_open(
    app: tauri::AppHandle,
    cwd: Option<String>,
    workspace: Option<WorkspaceEnv>,
) -> Result<u32, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    // wsl_home spawns wsl.exe on Windows and authorization hits the disk.
    let registry_app = app.clone();
    let (initial, workspace) = tauri::async_runtime::spawn_blocking(move || {
        authorize_spawn_cwd(
            &registry_app.state::<WorkspaceRegistry>(),
            cwd.as_deref(),
            &workspace,
        )?;
        let initial = match cwd.as_deref().filter(|s| !s.is_empty()) {
            Some(c) => c.to_string(),
            None => {
                if let WorkspaceEnv::Wsl { distro } = &workspace {
                    crate::modules::workspace::wsl_home(distro.clone())?
                } else {
                    crate::modules::fs::to_canon(
                        dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")),
                    )
                }
            }
        };
        Ok::<_, String>((initial, workspace))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(register_session(&app, initial, workspace))
}

fn register_session(app: &tauri::AppHandle, initial: String, workspace: WorkspaceEnv) -> u32 {
    let state = app.state::<ShellState>();
    let session = Arc::new(ShellSession::new(initial, workspace));
    let id = state.next_session_id.fetch_add(1, Ordering::Relaxed);
    state.sessions.write().unwrap().insert(id, session);
    id
}

#[tauri::command]
pub async fn shell_session_run(
    app: tauri::AppHandle,
    id: u32,
    command: String,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
    workspace: Option<WorkspaceEnv>,
) -> Result<SessionRunOutput, String> {
    let session = app
        .state::<ShellState>()
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| "no shell session".to_string())?;
    if let Some(why) = crate::modules::embedded::agent::refusal(&app, &command) {
        return Err(why);
    }
    let dur = clamp_timeout(timeout_secs);
    tauri::async_runtime::spawn_blocking(move || {
        let effective_workspace = workspace
            .clone()
            .unwrap_or_else(|| session.workspace.clone());
        authorize_spawn_cwd(
            &app.state::<WorkspaceRegistry>(),
            cwd.as_deref(),
            &effective_workspace,
        )?;
        session.run(command, cwd, workspace, dur, None)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `shell_session_run`, streaming redacted output to `on_output` while it runs.
/// `run_id` lets `shell_run_cancel` kill the run's whole process tree.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn shell_session_run_live(
    app: tauri::AppHandle,
    id: u32,
    command: String,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
    workspace: Option<WorkspaceEnv>,
    run_id: String,
    on_output: Channel<String>,
) -> Result<SessionRunOutput, String> {
    let session = app
        .state::<ShellState>()
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| "no shell session".to_string())?;
    if let Some(why) = crate::modules::embedded::agent::refusal(&app, &command) {
        return Err(why);
    }
    let dur = clamp_timeout(timeout_secs);
    tauri::async_runtime::spawn_blocking(move || {
        let effective_workspace = workspace
            .clone()
            .unwrap_or_else(|| session.workspace.clone());
        authorize_spawn_cwd(
            &app.state::<WorkspaceRegistry>(),
            cwd.as_deref(),
            &effective_workspace,
        )?;
        let stream = live::LiveStream::start(on_output, session.sentinel().to_string())?;
        let cancelled = Arc::new(AtomicBool::new(false));
        let (flag, key, registry) = (cancelled.clone(), run_id.clone(), app.clone());
        let on_spawn = Box::new(move |kill: Killer| {
            let cancel: Killer = Arc::new(move || {
                flag.store(true, Ordering::Release);
                kill();
            });
            registry.state::<ShellState>().runs.lock().unwrap().insert(key, cancel);
        });
        let result = session.run(
            command,
            cwd,
            workspace,
            dur,
            Some(Live {
                tap: stream.tap(),
                on_spawn,
            }),
        );
        app.state::<ShellState>().runs.lock().unwrap().remove(&run_id);
        drop(stream); // flushes the last output before the result returns
        let mut out = result?;
        out.cancelled = cancelled.load(Ordering::Acquire);
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Saves a run's shown (already redacted) output to a temp log and returns the
/// command that prints it, for "show in terminal".
#[tauri::command]
pub fn shell_write_run_log(run_id: String, text: String) -> Result<String, String> {
    let name: String = run_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    let dir = std::env::temp_dir().join("maurf-runs");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}.log", if name.is_empty() { "run" } else { &name }));
    std::fs::write(&path, redact::redact(&text).as_bytes()).map_err(|e| e.to_string())?;
    Ok(print_file_command(&path.to_string_lossy()))
}

/// `type` is understood by both cmd and PowerShell, the Windows terminal shells.
fn print_file_command(path: &str) -> String {
    if cfg!(windows) {
        format!("type \"{path}\"")
    } else {
        format!("cat '{}'", path.replace('\'', r"'\''"))
    }
}

/// Kills a live run and everything it started. Unknown or finished ids are a no-op.
#[tauri::command]
pub fn shell_run_cancel(state: tauri::State<ShellState>, run_id: String) {
    state.cancel_run(&run_id);
}

#[tauri::command]
pub fn shell_session_close(state: tauri::State<ShellState>, id: u32) -> Result<(), String> {
    state.sessions.write().unwrap().remove(&id);
    Ok(())
}

#[tauri::command]
pub async fn shell_bg_spawn(
    app: tauri::AppHandle,
    command: String,
    cwd: Option<String>,
    workspace: Option<WorkspaceEnv>,
    session: Option<String>,
) -> Result<u32, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    tauri::async_runtime::spawn_blocking(move || {
        authorize_spawn_cwd(
            &app.state::<WorkspaceRegistry>(),
            cwd.as_deref(),
            &workspace,
        )?;
        if let Some(why) = session.as_deref().and_then(|chat| agent_confine::refuse_cwd(chat, cwd.as_deref())) {
            return Err(why);
        }
        if let Some(why) = crate::modules::embedded::agent::refusal(&app, &command) {
            return Err(why);
        }
        let proc = background::spawn(command, cwd, workspace, session)?;
        let state = app.state::<ShellState>();
        let id = state.next_bg_id.fetch_add(1, Ordering::Relaxed);
        state.bg.write().unwrap().insert(id, proc);
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stops the process tree and starts the same command again under the same handle.
#[tauri::command]
pub async fn shell_bg_restart(app: tauri::AppHandle, handle: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ShellState>();
        let old = state
            .bg
            .read()
            .unwrap()
            .get(&handle)
            .cloned()
            .ok_or_else(|| "no background handle".to_string())?;
        old.kill();
        let _ = old.child.wait();
        authorize_spawn_cwd(
            &app.state::<WorkspaceRegistry>(),
            old.cwd.as_deref(),
            &old.workspace,
        )?;
        let fresh = background::spawn(
            old.command.clone(),
            old.cwd.clone(),
            old.workspace.clone(),
            old.session.clone(),
        )?;
        state.bg.write().unwrap().insert(handle, fresh);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stops every background process a chat session started (its Stop button).
#[tauri::command]
pub fn shell_bg_kill_session(state: tauri::State<ShellState>, session: String) {
    state.kill_bg_where(|p| p.session.as_deref() == Some(session.as_str()));
}

/// Stops every background process running inside `root` (a closed project).
#[tauri::command]
pub async fn shell_bg_kill_under(app: tauri::AppHandle, root: String) -> Result<(), String> {
    // is_under canonicalizes, which touches the disk.
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<ShellState>().stop_under(&root);
    })
    .await
    .map_err(|e| e.to_string())
}

impl ShellState {
    pub(crate) fn cancel_run(&self, run_id: &str) {
        let kill = self.runs.lock().unwrap().remove(run_id);
        if let Some(kill) = kill {
            kill();
        }
    }

    /// Stops what runs in `root` before that folder is deleted.
    pub(crate) fn stop_under(&self, root: &str) {
        self.kill_bg_where(|p| p.is_under(root));
    }

    fn kill_bg_where(&self, pred: impl Fn(&BackgroundProc) -> bool) {
        let doomed: Vec<_> = self
            .bg
            .read()
            .unwrap()
            .values()
            .filter(|p| !p.exited.load(Ordering::Acquire) && pred(p))
            .cloned()
            .collect();
        for p in doomed {
            p.kill();
        }
    }

    /// App exit: destructors are not guaranteed, so kill every tree explicitly.
    pub fn kill_all(&self) {
        self.kill_bg_where(|_| true);
        let runs: Vec<_> = self.runs.lock().unwrap().drain().map(|(_, k)| k).collect();
        for kill in runs {
            kill();
        }
    }
}

#[tauri::command]
pub fn shell_bg_logs(
    state: tauri::State<ShellState>,
    handle: u32,
    since_offset: Option<u64>,
) -> Result<BackgroundLogResponse, String> {
    let proc = state
        .bg
        .read()
        .unwrap()
        .get(&handle)
        .cloned()
        .ok_or_else(|| "no background handle".to_string())?;
    Ok(proc.read_logs(since_offset.unwrap_or(0)))
}

#[tauri::command]
pub fn shell_bg_kill(state: tauri::State<ShellState>, handle: u32) -> Result<(), String> {
    if let Some(proc) = state.bg.read().unwrap().get(&handle).cloned() {
        proc.kill();
    }
    Ok(())
}

#[tauri::command]
pub fn shell_bg_list(state: tauri::State<ShellState>) -> Result<Vec<BackgroundProcInfo>, String> {
    let map = state.bg.read().unwrap();
    let mut out = Vec::with_capacity(map.len());
    for (id, p) in map.iter() {
        out.push(p.info(*id));
    }
    out.sort_by_key(|i| i.handle);
    Ok(out)
}

pub(crate) fn build_oneshot_command(
    command: &str,
    #[cfg_attr(not(windows), allow(unused_variables))] workspace: &WorkspaceEnv,
    #[cfg_attr(not(windows), allow(unused_variables))] cwd: Option<&str>,
) -> Result<Command, String> {
    #[cfg(windows)]
    if let WorkspaceEnv::Wsl { distro } = workspace {
        validate_wsl_distro_name(distro)?;
        let mut cmd = Command::new("wsl.exe");
        cmd.arg("-d").arg(distro);
        if let Some(cwd) = cwd.filter(|s| !s.is_empty()) {
            cmd.arg("--cd").arg(cwd);
        }
        cmd.arg("--exec").arg("sh").arg("-lc").arg(command);
        return Ok(cmd);
    }
    #[cfg(unix)]
    {
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c").arg(command);
        for (key, value) in crate::modules::workspace::appimage_env_overrides() {
            match value {
                Some(v) => {
                    cmd.env(key, v);
                }
                None => {
                    cmd.env_remove(key);
                }
            }
        }
        Ok(cmd)
    }
    #[cfg(windows)]
    {
        let shell = crate::modules::pty::shell_init::windows_shell_path();
        let mut cmd = Command::new(&shell);
        let is_cmd = shell
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("cmd.exe"))
            .unwrap_or(false);
        if is_cmd {
            cmd.arg("/C").arg(command);
        } else {
            cmd.arg("-NoProfile").arg("-Command").arg(command);
        }
        Ok(cmd)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn run(cmd: &str, timeout_secs: u64) -> CommandOutput {
        run_blocking_inner(
            cmd.into(),
            None,
            WorkspaceEnv::Local,
            Duration::from_secs(timeout_secs),
            None,
        )
        .expect("run")
    }

    #[test]
    fn run_blocking_captures_stdout_and_zero_exit() {
        let out = run("printf 'hello\\n'", 5);
        assert_eq!(out.stdout, "hello\n");
        assert_eq!(out.exit_code, Some(0));
        assert!(!out.timed_out);
        assert!(!out.truncated);
    }

    #[test]
    fn run_blocking_captures_stderr_and_nonzero_exit() {
        let out = run("printf 'oops\\n' >&2; exit 3", 5);
        assert!(out.stderr.contains("oops"));
        assert_eq!(out.exit_code, Some(3));
    }

    #[test]
    fn run_blocking_times_out_long_running_command() {
        let out = run("sleep 10", 1);
        assert!(out.timed_out);
        assert_eq!(out.exit_code, None);
    }

    #[test]
    fn run_blocking_truncates_huge_output() {
        let big = MAX_OUTPUT_BYTES + 4096;
        let out = run(&format!("head -c {big} /dev/zero"), 10);
        assert!(out.truncated);
        assert!(out.stdout.len() <= MAX_OUTPUT_BYTES);
    }

    #[test]
    fn build_oneshot_command_uses_sh_minus_c_on_unix() {
        let cmd = build_oneshot_command("echo hi", &WorkspaceEnv::Local, None).unwrap();
        assert_eq!(cmd.get_program(), "/bin/sh");
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["-c", "echo hi"]);
    }
}

/// Run and test commands found in the project files at `root`.
#[tauri::command]
pub async fn project_detect_commands(
    root: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<detect::ProjectCommands, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    tauri::async_runtime::spawn_blocking(move || {
        detect::detect(&crate::modules::workspace::resolve_path(&root, &workspace))
    })
    .await
    .map_err(|e| e.to_string())
}
