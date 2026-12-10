//! Run File: runs the file open in the editor in a dedicated terminal tab.
//! `resolve` decides the command. The tab's PTY starts the bundled maurf-cli
//! with `--maurf-run`, which prints the command, runs it through the platform
//! shell, then prints its exit code and duration (crates/maurf-cli/src/run.rs).

pub mod resolve;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::modules::fs::{blocking, to_canon};
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};
use resolve::{Overrides, Plan};

const FILE: &str = "run.json";
/// Every window: the run settings changed.
const SETTINGS_EVENT: &str = "run:settings";
/// Files whose arguments are remembered.
const MAX_REMEMBERED: usize = 200;
/// Prepared runs a terminal has not picked up yet.
const MAX_PENDING: usize = 16;
const MAX_TEMPLATE: usize = 2000;
const MAX_ARGS: usize = 4000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cwd {
    #[default]
    File,
    Root,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WhenRunning {
    #[default]
    Restart,
    Ask,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RunSettings {
    /// Save the file first when it has unsaved changes.
    pub save_first: bool,
    pub cwd: Cwd,
    pub when_running: WhenRunning,
    pub commands: BTreeMap<String, String>,
    pub tools: BTreeMap<String, String>,
}

impl Default for RunSettings {
    fn default() -> Self {
        Self {
            save_first: true,
            cwd: Cwd::File,
            when_running: WhenRunning::Restart,
            commands: BTreeMap::new(),
            tools: BTreeMap::new(),
        }
    }
}

impl RunSettings {
    fn overrides(&self) -> Overrides {
        Overrides { commands: self.commands.clone(), tools: self.tools.clone() }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Stored {
    #[serde(flatten)]
    settings: RunSettings,
    /// Project root -> its own commands and tool paths.
    projects: BTreeMap<String, Overrides>,
    /// Most recent first: file, arguments.
    args: Vec<(String, String)>,
}

/// A run the next terminal opened with its id starts.
#[derive(Debug, Clone)]
pub struct Launch {
    pub cli: PathBuf,
    pub cwd: PathBuf,
    /// One line for `cmd.exe /d /s /c` or `/bin/sh -c`.
    pub line: String,
    /// Printed before the run.
    pub show: String,
    /// Printed after a failing run.
    pub hint: Option<String>,
}

#[derive(Default)]
pub struct RunState {
    pending: Mutex<HashMap<u32, Launch>>,
    next: AtomicU32,
    /// Serializes read-modify-write of run.json.
    file: Mutex<()>,
}

impl RunState {
    pub fn take(&self, id: u32) -> Option<Launch> {
        lock(&self.pending).remove(&id)
    }

    fn put(&self, launch: Launch) -> u32 {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let mut pending = lock(&self.pending);
        if pending.len() >= MAX_PENDING {
            if let Some(oldest) = pending.keys().min().copied() {
                pending.remove(&oldest);
            }
        }
        pending.insert(id, launch);
        id
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

fn load(dir: &Path) -> Stored {
    std::fs::read(dir.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(dir: &Path, stored: &Stored) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(stored).map_err(|e| e.to_string())?;
    crate::modules::fs::file::write_atomic(&dir.join(FILE), &json).map_err(|e| e.to_string())
}

/// Commands per extension and tool paths as the user may store them.
fn clean_overrides(o: Overrides) -> Overrides {
    let commands = o
        .commands
        .into_iter()
        .filter_map(|(ext, cmd)| {
            let ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
            let cmd = cmd.replace(['\r', '\n'], " ").trim().to_string();
            let ok = !ext.is_empty() && ext.len() <= 16 && ext.chars().all(|c| c.is_ascii_alphanumeric() || "_+-".contains(c));
            (ok && !cmd.is_empty() && cmd.len() <= MAX_TEMPLATE).then_some((ext, cmd))
        })
        .collect();
    let tools = o
        .tools
        .into_iter()
        .filter_map(|(id, path)| {
            let path = path.trim().to_string();
            (resolve::tool(&id).is_some() && !path.is_empty() && path.len() <= 1024 && !path.contains(['\r', '\n'])).then_some((id, path))
        })
        .collect();
    Overrides { commands, tools }
}

fn clean_args(args: &str) -> String {
    let args = args.replace(['\r', '\n'], " ");
    args.trim().chars().take(MAX_ARGS).collect()
}

/// The open folder, when the file is inside it.
fn root_for(app: &AppHandle, file: &Path) -> Option<PathBuf> {
    let root = app.state::<crate::modules::embedded::EmbeddedState>().open_root()?;
    file.starts_with(&root).then_some(root)
}

fn authorized_file(app: &AppHandle, path: &str, workspace: &WorkspaceEnv) -> Result<PathBuf, String> {
    if workspace.is_wsl() {
        return Err("Run File doesn't support WSL folders yet.".into());
    }
    let path = crate::modules::fs::ai::authorized(&app.state::<WorkspaceRegistry>(), &resolve_path(path, workspace))?;
    if !path.is_file() {
        return Err("Run File runs files, not folders.".into());
    }
    Ok(path)
}

/// The first line of a file that starts with `#!` (macOS and Linux only).
fn shebang_line(file: &Path) -> Option<String> {
    if cfg!(windows) {
        return None;
    }
    use std::io::Read;
    let mut head = [0u8; 256];
    let n = std::fs::File::open(file).ok()?.read(&mut head).ok()?;
    let text = String::from_utf8_lossy(&head[..n]);
    text.starts_with("#!").then(|| text.lines().next().unwrap_or_default().to_string())
}

fn merged(stored: &Stored, root: Option<&Path>) -> Overrides {
    let global = stored.settings.overrides();
    match root.and_then(|r| stored.projects.get(&to_canon(r))) {
        Some(project) => project.over(&global),
        None => global,
    }
}

fn remembered_args(stored: &Stored, file: &str) -> Option<String> {
    stored.args.iter().find(|(f, _)| f == file).map(|(_, a)| a.clone())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub runnable: bool,
    /// Runs by opening the default browser.
    pub browser: bool,
    /// The arguments last used with Run File with Arguments.
    pub args: Option<String>,
    /// The open folder's run command (Run Project), when one was found.
    pub project: Option<String>,
    pub save_first: bool,
    pub when_running: WhenRunning,
}

/// Whether the file has a run command. Looks no program up, so it is cheap
/// enough to ask whenever the active file changes.
#[tauri::command]
pub async fn run_check(app: AppHandle, path: String, workspace: Option<WorkspaceEnv>) -> Result<Check, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let dir = config_dir(&app)?;
        let stored = load(&dir);
        let file = authorized_file(&app, &path, &workspace);
        let root = file.as_ref().ok().and_then(|f| root_for(&app, f)).or_else(|| {
            app.state::<crate::modules::embedded::EmbeddedState>().open_root()
        });
        let project = root
            .as_deref()
            .and_then(|r| crate::modules::shell::detect::detect(r).run.into_iter().next())
            .map(|c| c.command);
        let kind = file.as_ref().ok().and_then(|f| {
            let overrides = merged(&stored, root_for(&app, f).as_deref());
            resolve::kind(f, &overrides, cfg!(windows), shebang_line(f).as_deref())
        });
        Ok(Check {
            runnable: kind.is_some(),
            browser: kind == Some(true),
            args: file.ok().and_then(|f| remembered_args(&stored, &to_canon(f))),
            project,
            save_first: stored.settings.save_first,
            when_running: stored.settings.when_running,
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Prepared {
    /// Open a terminal with `pty_open { run: id }`.
    Terminal { id: u32, cwd: String },
    /// Opened in the default browser.
    Opened,
    /// Nothing ran; `url` is the official download page of a missing tool.
    Problem { message: String, url: Option<String> },
}

fn bundled_cli() -> Result<PathBuf, String> {
    crate::modules::control::find_bundled_cli().ok_or_else(|| "Maurf's run helper (maurf-cli) is missing. Reinstall Maurf to use Run File.".to_string())
}

/// The platform's own separators: the command line is read by cmd.exe and
/// programs like `cl`, not by Maurf.
fn native(path: &str) -> PathBuf {
    PathBuf::from(if cfg!(windows) { path.replace('/', "\\") } else { path.to_string() })
}

fn out_dir(file: &str) -> PathBuf {
    let hash = Sha256::digest(file.as_bytes());
    let name: String = hash.iter().take(8).map(|b| format!("{b:02x}")).collect();
    std::env::temp_dir().join("maurf-run").join(name)
}

/// Resolves the command for a file and holds it for the Run terminal. HTML
/// opens in the default browser instead. `args` (Run File with Arguments)
/// are remembered for the file.
#[tauri::command]
pub async fn run_prepare(
    app: AppHandle,
    path: String,
    args: Option<String>,
    workspace: Option<WorkspaceEnv>,
) -> Result<Prepared, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let file = authorized_file(&app, &path, &workspace)?;
        let root = root_for(&app, &file);
        let file_text = to_canon(&file);
        let dir = config_dir(&app)?;
        let state = app.state::<RunState>();
        let stored = {
            let _guard = lock(&state.file);
            let mut stored = load(&dir);
            if let Some(args) = &args {
                let args = clean_args(args);
                stored.args.retain(|(f, _)| f != &file_text);
                stored.args.insert(0, (file_text.clone(), args));
                stored.args.truncate(MAX_REMEMBERED);
                save(&dir, &stored)?;
            }
            stored
        };
        let overrides = merged(&stored, root.as_deref());
        let file_path = native(&file_text);
        let root_path = root.as_deref().map(|r| native(&to_canon(r)));
        let out = out_dir(&file_text);
        let search = crate::modules::lsp::env::server_env_overlay().get("PATH").cloned().or_else(|| std::env::var("PATH").ok());
        let file_dir = file_path.parent().map(Path::to_path_buf).unwrap_or_default();
        let find = |name: &str| which::which_in(name, search.as_ref(), &file_dir).ok();
        let env = resolve::Env {
            windows: cfg!(windows),
            msvc_dev: std::env::var_os("VSCMD_VER").is_some() || std::env::var_os("VCToolsInstallDir").is_some(),
            find: &find,
        };
        let shebang = shebang_line(&file);
        let args = args.as_deref().map(clean_args).unwrap_or_default();
        let request = resolve::Request {
            file: &file_path,
            root: root_path.as_deref(),
            out_dir: &out,
            args: &args,
            overrides: &overrides,
            shebang: shebang.as_deref(),
        };
        let (line, hint) = match resolve::plan(&request, &env) {
            Ok(Plan::Line { line, hint }) => (line, hint),
            Ok(Plan::Browser) => {
                use tauri_plugin_opener::OpenerExt;
                app.opener().open_path(&file_text, None::<&str>).map_err(|e| e.to_string())?;
                return Ok(Prepared::Opened);
            }
            Err(e) => {
                let url = match &e {
                    resolve::Error::Missing(t) => Some(t.url.to_string()),
                    _ => None,
                };
                return Ok(Prepared::Problem { message: e.message(), url });
            }
        };
        std::fs::create_dir_all(&out).map_err(|e| format!("could not create the build folder: {e}"))?;
        let cwd = match (stored.settings.cwd, &root_path) {
            (Cwd::Root, Some(root)) => root.clone(),
            _ => file_dir,
        };
        let launch = Launch { cli: bundled_cli()?, cwd: cwd.clone(), show: line.clone(), line, hint: hint.map(String::from) };
        let id = state.put(launch);
        log::info!("run prepared id={id} ext={}", resolve::ext_of(&file_path));
        Ok(Prepared::Terminal { id, cwd: to_canon(&cwd) })
    })
    .await
}

/// Run Project: the open folder's first detected run command, the same
/// detection the AI agent's `run_app` uses.
#[tauri::command]
pub async fn run_project_prepare(app: AppHandle) -> Result<Prepared, String> {
    blocking(move || {
        let root = app
            .state::<crate::modules::embedded::EmbeddedState>()
            .open_root()
            .ok_or("Open a folder to run its project.")?;
        let Some(found) = crate::modules::shell::detect::detect(&root).run.into_iter().next() else {
            return Ok(Prepared::Problem { message: "No run command was found for this project.".into(), url: None });
        };
        let cwd = native(&to_canon(&root));
        let launch = Launch { cli: bundled_cli()?, cwd: cwd.clone(), show: found.command.clone(), line: found.command, hint: None };
        let id = app.state::<RunState>().put(launch);
        log::info!("run prepared id={id} (project)");
        Ok(Prepared::Terminal { id, cwd: to_canon(&cwd) })
    })
    .await
}

/// Stop: ends the run's whole process tree in the pane. Its exit arrives as
/// any terminal's does.
#[tauri::command]
pub fn run_stop(state: tauri::State<'_, crate::modules::pty::PtyState>, pane_id: u32) -> bool {
    state.kill_run(pane_id)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub root: String,
    pub overrides: Overrides,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    id: &'static str,
    label: &'static str,
    detail: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    settings: RunSettings,
    project: Option<ProjectView>,
    /// Built-in commands: id = extension, detail = what it runs.
    builtins: Vec<Row>,
    /// Interpreters and compilers: detail = download page.
    tools: Vec<Row>,
}

#[tauri::command]
pub async fn run_settings_get(app: AppHandle) -> Result<SettingsView, String> {
    blocking(move || {
        let stored = load(&config_dir(&app)?);
        let root = app.state::<crate::modules::embedded::EmbeddedState>().open_root().map(to_canon);
        let project = root.map(|root| ProjectView { overrides: stored.projects.get(&root).cloned().unwrap_or_default(), root });
        let windows = cfg!(windows);
        let builtins = resolve::builtin_exts(windows)
            .into_iter()
            .map(|ext| Row { id: ext, label: ext, detail: resolve::builtin_description(ext, windows) })
            .collect();
        let tools = resolve::TOOLS.iter().map(|t| Row { id: t.id, label: t.label, detail: t.url }).collect();
        Ok(SettingsView { settings: stored.settings, project, builtins, tools })
    })
    .await
}

#[tauri::command]
pub async fn run_settings_set(app: AppHandle, settings: RunSettings, project: Option<ProjectView>) -> Result<(), String> {
    blocking(move || {
        let dir = config_dir(&app)?;
        let state = app.state::<RunState>();
        {
            let _guard = lock(&state.file);
            let mut stored = load(&dir);
            let o = clean_overrides(settings.overrides());
            stored.settings = RunSettings { commands: o.commands, tools: o.tools, ..settings };
            if let Some(p) = project.filter(|p| !p.root.is_empty() && p.root.len() <= 4096) {
                let o = clean_overrides(p.overrides);
                if o == Overrides::default() {
                    stored.projects.remove(&p.root);
                } else {
                    stored.projects.insert(p.root, o);
                }
            }
            save(&dir, &stored)?;
        }
        let _ = app.emit(SETTINGS_EVENT, ());
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_settings_round_trip_with_defaults() {
        let s: Stored = serde_json::from_str("{}").unwrap();
        assert!(s.settings.save_first);
        assert_eq!(s.settings.cwd, Cwd::File);
        let s: Stored = serde_json::from_str(r#"{"cwd":"root","whenRunning":"ask","commands":{"py":"x"},"args":[["a","b"]]}"#).unwrap();
        assert_eq!(s.settings.cwd, Cwd::Root);
        assert_eq!(s.settings.when_running, WhenRunning::Ask);
        assert_eq!(s.settings.commands["py"], "x");
        assert_eq!(remembered_args(&s, "a").as_deref(), Some("b"));
    }

    #[test]
    fn overrides_are_cleaned() {
        let mut o = Overrides::default();
        o.commands.insert(".PY".into(), "python ${file}\n".into());
        o.commands.insert("bad ext".into(), "x".into());
        o.commands.insert("js".into(), "  ".into());
        o.tools.insert("python".into(), " /usr/bin/python3 ".into());
        o.tools.insert("nope".into(), "/x".into());
        let o = clean_overrides(o);
        assert_eq!(o.commands.len(), 1);
        assert_eq!(o.commands["py"], "python ${file}");
        assert_eq!(o.tools.len(), 1);
        assert_eq!(o.tools["python"], "/usr/bin/python3");
        assert_eq!(clean_args(" a\nb "), "a b");
    }

    #[test]
    fn pending_runs_are_bounded() {
        let state = RunState::default();
        let launch = Launch { cli: "c".into(), cwd: ".".into(), line: "x".into(), show: "x".into(), hint: None };
        let ids: Vec<u32> = (0..MAX_PENDING + 2).map(|_| state.put(launch.clone())).collect();
        assert!(state.take(ids[0]).is_none());
        assert!(state.take(*ids.last().unwrap()).is_some());
        assert!(state.take(*ids.last().unwrap()).is_none());
    }
}
