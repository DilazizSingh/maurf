//! Microcontroller projects: which kind of firmware project is open (shared
//! state every embedded feature reads) and the external toolchains that build
//! it. Toolchains belong to the user's projects; Maurf runs them as processes
//! in the background and downloads arduino-cli only when asked.

pub mod agent;
pub mod arduino;
pub mod build;
pub mod choice;
pub mod crash;
pub mod create;
pub mod detect;
pub mod install;
pub mod library;
pub mod monitor;
pub mod platformio;
pub mod ports;
pub mod secrets;
pub mod serial;
pub mod target;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

pub use detect::EmbeddedProject;

use crate::modules::fs::{blocking, to_canon, watch::FsWatchState};
use crate::modules::proc::capture::Killer;
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};

/// Payload: the open project, or null.
const PROJECT_EVENT: &str = "embedded:project";
/// Payload: `Progress`.
const PROGRESS_EVENT: &str = "embedded:progress";
/// Payload: `ports::Ports`.
const PORTS_EVENT: &str = "embedded:ports";
/// Payload: the toolbar's `target::Target`, or null.
const TARGET_EVENT: &str = "embedded:target";
/// Payload: whether embedded mode (the toolbar) is on for the open folder.
const MODE_EVENT: &str = "embedded:mode";
/// How often the port list is re-read while the toolbar or a firmware project is open.
const PORT_POLL: Duration = Duration::from_secs(1);
const SETTINGS_FILE: &str = "embedded.json";
const CLI_TASK: &str = "arduino-cli";
const INDEX_TASK: &str = "index";
/// Job slot of a library install, update or removal.
const LIB_TASK: &str = "library";

/// Official board manager indexes (docs.espressif.com, github.com/esp8266/Arduino).
pub const ESP32_INDEX: &str = "https://espressif.github.io/arduino-esp32/package_esp32_index.json";
pub const ESP8266_INDEX: &str = "https://arduino.esp8266.com/stable/package_esp8266com_index.json";

#[derive(Default)]
pub struct EmbeddedState {
    open: Mutex<Open>,
    tap: OnceLock<u64>,
    /// The one toolchain job at a time: a core download, the CLI update, or a build or upload.
    job: Mutex<Option<Job>>,
    ports: Mutex<ports::Ports>,
    /// Stops the port watcher; set while a firmware project is open.
    port_watch: Mutex<Option<Arc<AtomicBool>>>,
    /// The sketch root and source fingerprint of the last good Arduino build.
    last_build: Mutex<Option<(String, u64)>>,
    /// The AI agent's approvals and attempts.
    agent: agent::AgentState,
}

impl EmbeddedState {
    /// A firmware project is open.
    pub fn is_open(&self) -> bool {
        lock(&self.open).project.is_some()
    }

    /// The main window's open folder, firmware or not.
    pub fn open_root(&self) -> Option<PathBuf> {
        lock(&self.open).root.clone()
    }
}

#[derive(Default)]
struct Open {
    root: Option<PathBuf>,
    watched: Vec<PathBuf>,
    project: Option<EmbeddedProject>,
    /// The editor's active file, reported by the main window.
    file: Option<PathBuf>,
    /// What Verify and Upload act on.
    target: Option<target::Target>,
    /// The toolbar is on screen, so ports are watched without a project too.
    toolbar: bool,
    /// Embedded mode of the open folder (`choice::mode_for`).
    mode: bool,
}

struct Job {
    task: String,
    cancelled: Arc<AtomicBool>,
    kill: Option<Killer>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------------------------------------------------------------- project

/// Directories whose listing decides the project kind.
fn watch_dirs_for(root: &Path) -> Vec<PathBuf> {
    [root.to_path_buf(), root.join(".cargo")].into_iter().filter(|d| d.is_dir()).collect()
}

/// Makes `root` the open folder (or re-reads it), keeps its watches in step,
/// and tells every window when the project changed.
fn apply(app: &AppHandle, root: Option<PathBuf>, force_emit: bool) -> Option<EmbeddedProject> {
    let project = root.as_deref().and_then(detect::detect);
    let want = root.as_deref().map(watch_dirs_for).unwrap_or_default();
    let mode = mode_now(app, &mode_key(root.as_deref()), project.as_ref());
    let state = app.state::<EmbeddedState>();
    let (gone, added, changed, mode_changed) = {
        let mut open = lock(&state.open);
        let gone: Vec<PathBuf> = open.watched.iter().filter(|d| !want.contains(d)).cloned().collect();
        let added: Vec<PathBuf> = want.iter().filter(|d| !open.watched.contains(d)).cloned().collect();
        let changed = open.project != project;
        let mode_changed = open.mode != mode;
        open.root = root;
        open.watched = want;
        open.project = project.clone();
        open.mode = mode;
        (gone, added, changed, mode_changed)
    };
    let fs = app.state::<FsWatchState>();
    fs.unwatch_dirs(app, &gone);
    if let Err(e) = fs.watch_dirs(app, added) {
        log::debug!("embedded: could not watch the project folder: {e}");
    }
    if changed || force_emit {
        let _ = app.emit(PROJECT_EVENT, &project);
    }
    if mode_changed || force_emit {
        let _ = app.emit(MODE_EVENT, mode);
    }
    retarget(app);
    project
}

/// Where a folder's embedded mode is remembered: its path, or "" with no folder open.
fn mode_key(root: Option<&Path>) -> String {
    root.map(to_canon).unwrap_or_default()
}

fn mode_now(app: &AppHandle, key: &str, project: Option<&EmbeddedProject>) -> bool {
    let stored = config_dir(app).ok().and_then(|c| choice::mode_get(&c, key));
    choice::mode_for(stored, load_settings(app).auto_mode, project)
}

/// Re-decides the open folder's mode, after `on` is remembered for it; tells every window when it changed.
fn update_mode(app: &AppHandle, on: Option<bool>) -> Result<bool, String> {
    let state = app.state::<EmbeddedState>();
    let (key, project) = {
        let open = lock(&state.open);
        (mode_key(open.root.as_deref()), open.project.clone())
    };
    if let Some(on) = on {
        choice::mode_set(&config_dir(app)?, &key, on)?;
    }
    let mode = mode_now(app, &key, project.as_ref());
    let changed = {
        let mut open = lock(&state.open);
        let changed = open.mode != mode;
        open.mode = mode;
        changed
    };
    if changed {
        let _ = app.emit(MODE_EVENT, mode);
    }
    Ok(mode)
}

/// Embedded mode of the open folder (the toolbar above the editor). `on` turns
/// it on or off and is remembered for the folder; returns the current value.
#[tauri::command]
pub async fn embedded_mode(app: AppHandle, on: Option<bool>) -> Result<bool, String> {
    blocking(move || update_mode(&app, on)).await
}

/// Re-decides the toolbar target from the open project and active file, tells
/// every window when it changed, and keeps the port watch in step.
fn retarget(app: &AppHandle) -> Option<target::Target> {
    let state = app.state::<EmbeddedState>();
    let (project, file) = {
        let open = lock(&state.open);
        (open.project.clone(), open.file.clone())
    };
    // Reads the file (for the hints) without holding the lock.
    let target = target::resolve(project.as_ref(), file.as_deref());
    let (changed, watch) = {
        let mut open = lock(&state.open);
        if open.project != project || open.file != file {
            // A newer report is deciding; it emits its own target.
            return open.target.clone();
        }
        let changed = open.target != target;
        open.target = target.clone();
        (changed, open.toolbar || open.project.is_some())
    };
    if changed {
        let _ = app.emit(TARGET_EVENT, &target);
    }
    set_port_watch(app, watch);
    target
}

/// What Verify and Upload act on right now.
pub fn current_target(app: &AppHandle) -> Option<target::Target> {
    lock(&app.state::<EmbeddedState>().open).target.clone()
}

/// The main window reports its active editor file and whether the toolbar is
/// shown; returns the target. A few stat calls and one small read.
#[tauri::command]
pub async fn embedded_focus(app: AppHandle, file: Option<String>, toolbar: bool, workspace: Option<WorkspaceEnv>) -> Result<Option<target::Target>, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let file = file
            .filter(|f| !f.is_empty() && !workspace.is_wsl())
            .and_then(|f| crate::modules::fs::ai::authorized(&app.state::<WorkspaceRegistry>(), &resolve_path(&f, &workspace)).ok())
            .filter(|p| p.is_file());
        {
            let state = app.state::<EmbeddedState>();
            let mut open = lock(&state.open);
            open.file = file;
            open.toolbar = toolbar;
        }
        Ok(retarget(&app))
    })
    .await
}

/// Where one-file builds keep their hidden sketches.
fn files_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("embedded").join("files"))
}

/// The folder a target builds from: its project, or a file's hidden sketch.
fn build_root(app: &AppHandle, t: &target::Target) -> Option<PathBuf> {
    match (&t.project, &t.file) {
        (Some(p), _) => Some(PathBuf::from(project_root(p))),
        (None, Some(file)) => Some(target::sketch_root(&files_dir(app).ok()?, file)),
        _ => None,
    }
}

fn project_root(p: &EmbeddedProject) -> &str {
    match p {
        EmbeddedProject::Arduino { root, .. } | EmbeddedProject::Platformio { root, .. } | EmbeddedProject::Rust { root, .. } => root,
    }
}

/// A file's local includes are followed inside the open folder when the file is in it, else its own folder.
fn include_bound(app: &AppHandle, file: &Path) -> PathBuf {
    let root = lock(&app.state::<EmbeddedState>().open).root.clone();
    match root {
        Some(root) if std::fs::canonicalize(file).is_ok_and(|f| f.starts_with(&root)) => root,
        _ => file.parent().map(Path::to_path_buf).unwrap_or_default(),
    }
}

// ---------------------------------------------------------------- ports

/// Watches serial ports only while the toolbar or a firmware project is open.
fn set_port_watch(app: &AppHandle, on: bool) {
    let state = app.state::<EmbeddedState>();
    let mut watch = lock(&state.port_watch);
    match (on, watch.as_ref()) {
        (true, None) => {
            let stop = Arc::new(AtomicBool::new(false));
            let (handle, flag) = (app.clone(), stop.clone());
            if std::thread::Builder::new().name("embedded-ports".into()).spawn(move || watch_ports(&handle, &flag)).is_ok() {
                *watch = Some(stop);
            }
        }
        (false, Some(stop)) => {
            stop.store(true, Ordering::Relaxed);
            *watch = None;
        }
        _ => {}
    }
}

fn publish_ports(app: &AppHandle, list: Vec<ports::Port>) {
    let snapshot = ports::Ports { hint: ports::hint(&list), ports: list };
    let state = app.state::<EmbeddedState>();
    *lock(&state.ports) = snapshot.clone();
    let _ = app.emit(PORTS_EVENT, &snapshot);
}

/// arduino-cli's board matches, when it has cores to match against. Skipped
/// before its serial-discovery tool is installed, which it would download.
fn board_matches(app: &AppHandle) -> Option<Vec<(String, Vec<ports::BoardMatch>)>> {
    let cli = cli_path(app).ok()?;
    let dirs = arduino::dirs(&cli).ok()?;
    if !dirs.data.join("packages").join("builtin").join("tools").join("serial-discovery").is_dir() {
        return None;
    }
    arduino::board_list(&cli).ok()
}

/// Listing ports takes milliseconds and opens nothing; arduino-cli runs only
/// when the set changes, so a plugged-in board shows within about two seconds.
fn watch_ports(app: &AppHandle, stop: &AtomicBool) {
    let mut seen = None;
    while !stop.load(Ordering::Relaxed) {
        let mut found = ports::scan();
        let key = ports::key(&found);
        if seen.as_ref() != Some(&key) {
            seen = Some(key);
            {
                // Keep the last known board names until arduino-cli answers again.
                let state = app.state::<EmbeddedState>();
                let old = lock(&state.ports);
                for p in &mut found {
                    if let Some(o) = old.ports.iter().find(|o| o.address == p.address && o.vid == p.vid && o.pid == p.pid) {
                        p.boards = o.boards.clone();
                    }
                }
            }
            publish_ports(app, found.clone());
            if found.iter().any(|p| p.usb) {
                if let Some(matches) = board_matches(app) {
                    ports::merge(&mut found, matches);
                    if !stop.load(Ordering::Relaxed) {
                        publish_ports(app, found);
                    }
                }
            }
        }
        std::thread::sleep(PORT_POLL);
    }
}

#[tauri::command]
pub fn embedded_ports(state: tauri::State<'_, EmbeddedState>) -> ports::Ports {
    lock(&state.ports).clone()
}

/// Re-detects when the open folder (or its `.cargo`) changes on disk.
fn ensure_tap(app: &AppHandle) {
    let state = app.state::<EmbeddedState>();
    state.tap.get_or_init(|| {
        let handle = app.clone();
        app.state::<FsWatchState>().add_tap(Arc::new(move |dirs: &[String]| {
            let root = {
                let state = handle.state::<EmbeddedState>();
                let open = lock(&state.open);
                match &open.root {
                    Some(root) if open.watched.iter().any(|w| dirs.contains(&to_canon(w))) => root.clone(),
                    _ => return,
                }
            };
            let handle = handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = handle.state::<EmbeddedState>();
                if lock(&state.open).root.as_ref() == Some(&root) {
                    apply(&handle, Some(root), false);
                }
            });
        }))
    });
}

/// The main window reports its open folder here (null when none). Detection
/// runs off the UI thread and is a few file checks.
#[tauri::command]
pub async fn embedded_open(app: AppHandle, root: Option<String>, workspace: Option<WorkspaceEnv>) -> Result<Option<EmbeddedProject>, String> {
    blocking(move || {
        let root = match root.filter(|r| !r.is_empty()) {
            None => None,
            Some(r) => {
                let workspace = WorkspaceEnv::from_option(workspace);
                let path = crate::modules::fs::ai::authorized(&app.state::<WorkspaceRegistry>(), &resolve_path(&r, &workspace))?;
                path.is_dir().then_some(path)
            }
        };
        ensure_tap(&app);
        Ok(apply(&app, root, true))
    })
    .await
}

/// The open embedded project, for windows that did not open it (Settings).
#[tauri::command]
pub fn embedded_project(state: tauri::State<'_, EmbeddedState>) -> Option<EmbeddedProject> {
    lock(&state.open).project.clone()
}

// ---------------------------------------------------------------- settings

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EmbeddedSettings {
    /// Passed to arduino-cli as `--additional-urls`.
    pub board_manager_urls: Vec<String>,
    /// Embedded mode turns on by itself for Arduino and PlatformIO projects.
    pub auto_mode: bool,
    /// Serial Monitor defaults for projects that have not saved their own.
    pub serial_baud: u32,
    pub serial_ending: String,
    pub serial_timestamps: bool,
}

impl Default for EmbeddedSettings {
    fn default() -> Self {
        Self {
            board_manager_urls: vec![ESP32_INDEX.into(), ESP8266_INDEX.into()],
            auto_mode: true,
            serial_baud: 115_200,
            serial_ending: "\n".into(),
            serial_timestamps: false,
        }
    }
}

/// Trimmed, de-duplicated http(s) or file URLs; arduino-cli takes them comma-joined.
fn normalize_urls(urls: Vec<String>) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for url in urls.iter().map(|u| u.trim()).filter(|u| !u.is_empty()) {
        let parsed = reqwest::Url::parse(url).map_err(|_| format!("Not a valid URL: {url}"))?;
        if !matches!(parsed.scheme(), "https" | "http" | "file") || url.contains([',', ' ', '\t']) {
            return Err(format!("Not a board manager URL: {url}"));
        }
        if !out.iter().any(|u| u == url) {
            out.push(url.to_string());
        }
    }
    Ok(out)
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(SETTINGS_FILE))
}

pub fn load_settings(app: &AppHandle) -> EmbeddedSettings {
    settings_path(app)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn embedded_settings_get(app: AppHandle) -> Result<EmbeddedSettings, String> {
    blocking(move || Ok(load_settings(&app))).await
}

/// The saved settings with `patch` (some of their camelCase fields) applied.
fn patched(current: &EmbeddedSettings, patch: serde_json::Map<String, serde_json::Value>) -> Result<EmbeddedSettings, String> {
    let mut merged = serde_json::to_value(current).map_err(|e| e.to_string())?;
    if let Some(fields) = merged.as_object_mut() {
        fields.extend(patch);
    }
    let mut settings: EmbeddedSettings = serde_json::from_value(merged).map_err(|_| "Not valid embedded settings.".to_string())?;
    settings.board_manager_urls = normalize_urls(settings.board_manager_urls)?;
    if !choice::valid_baud(settings.serial_baud) || !choice::valid_ending(&settings.serial_ending) {
        return Err("Not valid serial settings.".into());
    }
    Ok(settings)
}

/// Saves the fields `settings` names; the others keep their saved values.
#[tauri::command]
pub async fn embedded_settings_set(app: AppHandle, settings: serde_json::Map<String, serde_json::Value>) -> Result<EmbeddedSettings, String> {
    blocking(move || {
        let settings = patched(&load_settings(&app), settings)?;
        let path = settings_path(&app).ok_or("no settings folder")?;
        std::fs::create_dir_all(path.parent().ok_or("no settings folder")?).map_err(|e| e.to_string())?;
        let json = serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?;
        crate::modules::fs::file::write_atomic(&path, &json).map_err(|e| e.to_string())?;
        // The auto setting can turn the open folder's mode on or off.
        let _ = update_mode(&app, None);
        Ok(settings)
    })
    .await
}

// ---------------------------------------------------------------- jobs

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    task: &'a str,
    done: u64,
    /// None while the size is unknown.
    total: Option<u64>,
}

fn emit_progress(app: &AppHandle, task: &str, done: u64, total: Option<u64>) {
    let _ = app.emit(PROGRESS_EVENT, Progress { task, done, total });
}

/// Holds the job slot; dropping it frees the slot.
struct JobGuard {
    app: AppHandle,
    cancelled: Arc<AtomicBool>,
}

impl JobGuard {
    fn begin(app: &AppHandle, task: &str) -> Result<Self, String> {
        let state = app.state::<EmbeddedState>();
        let mut job = lock(&state.job);
        if let Some(running) = job.as_ref() {
            return Err(if running.task == build::BUILD_TASK {
                "A build or upload is still running. Stop it first.".into()
            } else if running.task == LIB_TASK {
                "A library is still being installed or removed. Wait for it first.".into()
            } else {
                "A board download is still running. Wait for it or cancel it first.".into()
            });
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        *job = Some(Job { task: task.into(), cancelled: cancelled.clone(), kill: None });
        Ok(Self { app: app.clone(), cancelled })
    }

    /// Registers how to stop the running process; stops it at once if Cancel came first.
    fn set_kill(&self, kill: Killer) {
        if self.cancelled.load(Ordering::SeqCst) {
            kill();
        }
        if let Some(job) = lock(&self.app.state::<EmbeddedState>().job).as_mut() {
            job.kill = Some(kill);
        }
    }

    fn was_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        *lock(&self.app.state::<EmbeddedState>().job) = None;
    }
}

#[tauri::command]
pub fn embedded_cancel(state: tauri::State<'_, EmbeddedState>, task: String) {
    if let Some(job) = lock(&state.job).as_ref().filter(|j| j.task == task) {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(kill) = &job.kill {
            kill();
        }
    }
}

fn managed_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("embedded").join("arduino-cli"))
}

fn cli_path(app: &AppHandle) -> Result<PathBuf, String> {
    arduino::locate(&managed_dir(app)?).map(|(p, _)| p).ok_or_else(|| "Arduino CLI is not installed. Install it in Settings > Embedded.".into())
}

// ---------------------------------------------------------------- arduino-cli

#[tauri::command]
pub async fn arduino_cli_status(app: AppHandle) -> Result<Option<arduino::CliInfo>, String> {
    blocking(move || Ok(arduino::info(&managed_dir(&app)?))).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliUpdate {
    info: arduino::CliInfo,
    /// False when the newest release was already installed.
    updated: bool,
}

/// Installs or updates Maurf's own arduino-cli to the newest official release.
#[tauri::command]
pub async fn arduino_cli_install(app: AppHandle) -> Result<CliUpdate, String> {
    let job = JobGuard::begin(&app, CLI_TASK)?;
    emit_progress(&app, CLI_TASK, 0, None);
    let dir = managed_dir(&app)?;
    let latest = install::latest_version().await?;
    let probe = dir.clone();
    let current = blocking(move || Ok(arduino::info(&probe))).await?;
    if let Some(info) = current.filter(|c| c.version == latest) {
        return Ok(CliUpdate { info, updated: false });
    }
    let last = Mutex::new(Instant::now() - Duration::from_secs(1));
    let path = install::install(&dir, &latest, &job.cancelled, |done, total| {
        let mut last = lock(&last);
        if last.elapsed() >= Duration::from_millis(120) || Some(done) == total {
            *last = Instant::now();
            emit_progress(&app, CLI_TASK, done, total);
        }
    })
    .await
    .map_err(|e| if job.was_cancelled() { "Cancelled".into() } else { e })?;
    log::info!("embedded: installed arduino-cli {latest}");
    let info = arduino::CliInfo { path: path.to_string_lossy().into_owned(), version: latest, managed: true };
    Ok(CliUpdate { info, updated: true })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreList {
    platforms: Vec<arduino::Platform>,
    /// Why the index refresh failed (an unreachable board manager URL); the list is still the last known one.
    warning: Option<String>,
}

/// Installed and available board platforms; `refresh` downloads fresh indexes first.
#[tauri::command]
pub async fn arduino_cores(app: AppHandle, refresh: bool) -> Result<CoreList, String> {
    let cli = cli_path(&app)?;
    let urls = load_settings(&app).board_manager_urls;
    let mut warning = None;
    // A refresh while cores install would race on the same index files; skip it then.
    if refresh {
        if let Ok(job) = JobGuard::begin(&app, INDEX_TASK) {
            let (c, u) = (cli.clone(), urls.clone());
            let result = blocking(move || arduino::update_index(&c, &u)).await;
            drop(job);
            warning = result.err();
        }
    }
    let platforms = blocking(move || arduino::search(&cli, &urls)).await?;
    Ok(CoreList { platforms, warning })
}

/// Installs, upgrades or removes a board platform, reporting download progress
/// under the platform id. `version` (the one being installed) sizes the bar.
#[tauri::command]
pub async fn arduino_core(app: AppHandle, action: String, id: String, version: Option<String>) -> Result<Vec<String>, String> {
    if !arduino::valid_platform_id(&id) {
        return Err("invalid board platform id".into());
    }
    let cli = cli_path(&app)?;
    let urls = load_settings(&app).board_manager_urls;
    let job = JobGuard::begin(&app, &id)?;
    emit_progress(&app, &id, 0, None);
    let handle = app.clone();
    blocking(move || {
        let done = Arc::new(AtomicBool::new(false));
        let plan = match (action.as_str(), version.as_deref(), arduino::dirs(&cli)) {
            ("install" | "upgrade", Some(v), Ok(dirs)) => Some((arduino::planned_downloads(&dirs.data, &dirs.downloads, &id, v), dirs.downloads)),
            _ => None,
        };
        if let Some((plan, downloads)) = plan.filter(|(p, _)| !p.is_empty()) {
            let total = plan.iter().map(|a| a.size).sum::<u64>();
            let (app, id, done) = (handle.clone(), id.clone(), done.clone());
            let _ = std::thread::Builder::new().name("embedded-progress".into()).spawn(move || {
                while !done.load(Ordering::Relaxed) {
                    emit_progress(&app, &id, arduino::downloaded(&downloads, &plan).min(total), Some(total));
                    std::thread::sleep(Duration::from_millis(400));
                }
            });
        }
        let result = arduino::core_op(&cli, &action, &id, &urls, |kill| job.set_kill(kill));
        done.store(true, Ordering::Relaxed);
        result.map_err(|e| if job.was_cancelled() { "Cancelled".into() } else { e })
    })
    .await
}

/// The boards of the installed cores, for the board selector.
#[tauri::command]
pub async fn arduino_boards(app: AppHandle) -> Result<Vec<arduino::Board>, String> {
    blocking(move || arduino::boards(&cli_path(&app)?)).await
}

// ---------------------------------------------------------------- build and upload

fn open_project(app: &AppHandle) -> Result<EmbeddedProject, String> {
    let state = app.state::<EmbeddedState>();
    let project = lock(&state.open).project.clone();
    project.ok_or_else(|| "Open a firmware project first.".into())
}

/// Where the toolbar target keeps its board, port and serial settings: a
/// sketch in its sketch.yaml, anything else in Maurf's config by project root
/// or file. With no target, under "" (the last board and port used).
fn choice_place(app: &AppHandle) -> Result<(PathBuf, String, Option<PathBuf>), String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(match current_target(app) {
        Some(target::Target { project: Some(EmbeddedProject::Arduino { root, .. }), .. }) => {
            let yaml = choice::sketch_yaml(&root);
            (config, root, Some(yaml))
        }
        Some(t) => (config, t.key, None),
        None => (config, String::new(), None),
    })
}

/// The target's board (or environment) and port. A sketch or file without a
/// board yet gets the last board used.
#[tauri::command]
pub async fn embedded_choice_get(app: AppHandle) -> Result<choice::ChoiceInfo, String> {
    blocking(move || {
        let (config, root, yaml) = choice_place(&app)?;
        let mut info = choice::get(&config, &root, yaml.as_deref());
        let fqbn_kind = !matches!(current_target(&app).and_then(|t| t.project), Some(EmbeddedProject::Platformio { .. } | EmbeddedProject::Rust { .. }));
        if info.board.is_none() && fqbn_kind {
            info.board = info.recent_boards.first().cloned();
        }
        Ok(info)
    })
    .await
}

#[tauri::command]
pub async fn embedded_choice_set(app: AppHandle, board: Option<String>, port: Option<String>) -> Result<choice::ChoiceInfo, String> {
    blocking(move || {
        let (config, root, yaml) = choice_place(&app)?;
        choice::set(&config, &root, yaml.as_deref(), choice::Choice { board, port })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    #[serde(flatten)]
    outcome: build::Outcome,
    /// Headers the build could not find, so the UI can offer the library that provides them.
    missing_headers: Vec<String>,
    /// A toolchain to install first: "cli" (Arduino CLI), "core" (a board platform) or "platformio".
    setup: Option<&'static str>,
}

fn needs_setup(setup: &'static str, message: &str) -> RunResult {
    let outcome = build::Outcome { ok: false, message: message.into(), ..Default::default() };
    RunResult { outcome, missing_headers: Vec::new(), setup: Some(setup) }
}

/// What has to be installed before the target can build, checked before the job starts.
fn missing_setup(app: &AppHandle, t: &target::Target, board: Option<&str>) -> Option<RunResult> {
    match &t.project {
        Some(EmbeddedProject::Rust { .. }) => None,
        Some(EmbeddedProject::Platformio { .. }) => platformio::locate().is_none().then(|| needs_setup("platformio", "Install PlatformIO Core to build this project.")),
        _ => {
            let Ok(cli) = cli_path(app) else {
                return Some(needs_setup("cli", "Install Arduino CLI to build for boards."));
            };
            if board.is_some_and(|b| !b.is_empty()) {
                return None;
            }
            // No board yet: an empty board list means no platform is installed.
            let none = arduino::boards(&cli).map(|b| b.is_empty()).unwrap_or(false);
            none.then(|| needs_setup("core", "Install a board platform to build for it."))
        }
    }
}

/// arduino-cli's words for a board whose platform is not installed.
fn platform_missing(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    m.contains("platform not installed") || (m.contains("platform") && m.contains("not found"))
}

/// Verify or Upload of the toolbar target in the background; Stop is `embedded_cancel("build")`.
#[tauri::command]
pub async fn embedded_run(app: AppHandle, action: build::Action, board: Option<String>, port: Option<String>) -> Result<RunResult, String> {
    blocking(move || {
        let t = current_target(&app).ok_or("Open a .ino, .cpp, or .c file to build for a board.")?;
        if let Some(setup) = missing_setup(&app, &t, board.as_deref()) {
            return Ok(setup);
        }
        let tool = match action {
            build::Action::Verify => "verify",
            build::Action::Upload => "upload",
        };
        crate::modules::telemetry::track_one("firmware_tool", "tool", tool);
        let req = build::Request { action, board, port };
        let outcome = match (&t.project, &t.file) {
            (Some(project), _) => build::run_project(&app, project, req)?,
            (None, Some(file)) => {
                let file = PathBuf::from(file);
                build::run_file(&app, &file, &include_bound(&app, &file), req)?
            }
            (None, None) => return Err("Open a .ino, .cpp, or .c file to build for a board.".into()),
        };
        let arduino = !matches!(t.project, Some(EmbeddedProject::Platformio { .. } | EmbeddedProject::Rust { .. }));
        if arduino && !outcome.ok && !outcome.cancelled && platform_missing(&outcome.message) {
            return Ok(needs_setup("core", "This board's platform is not installed yet."));
        }
        let missing_headers = if outcome.ok { Vec::new() } else { library::missing_headers(&outcome.problems) };
        Ok(RunResult { outcome, missing_headers, setup: None })
    })
    .await
}

#[tauri::command]
pub async fn serial_open(app: AppHandle, port: String, options: serial::Options) -> Result<serial::Status, String> {
    if !choice::valid(&port) || !choice::valid_baud(options.baud) {
        return Err("Pick a port and baud rate.".into());
    }
    crate::modules::telemetry::track_one("firmware_tool", "tool", "serial_monitor");
    blocking(move || serial::open(&app, &port, options)).await
}

/// The monitor's newest lines in text or hex; later lines follow that choice.
#[tauri::command]
pub async fn serial_snapshot(app: AppHandle, hex: bool) -> Result<serial::Snapshot, String> {
    blocking(move || Ok(serial::snapshot(&app, hex))).await
}

#[tauri::command]
pub fn serial_clear(app: AppHandle) {
    serial::clear(&app);
}

#[tauri::command]
pub async fn serial_save_log(app: AppHandle, path: String, timestamps: bool, offset_minutes: i32) -> Result<(), String> {
    blocking(move || serial::save_log(&app, Path::new(&path), timestamps, offset_minutes)).await
}

#[tauri::command]
pub async fn serial_export_csv(app: AppHandle, path: String) -> Result<(), String> {
    blocking(move || serial::export_csv(&app, Path::new(&path))).await
}

/// PlatformIO's monitor_speed for the chosen (or default) environment.
fn monitor_speed(project: &EmbeddedProject, chosen: Option<&str>) -> Option<u32> {
    let EmbeddedProject::Platformio { root, environments, default_envs } = project else {
        return None;
    };
    let env = chosen.or(default_envs.first().map(String::as_str)).or(environments.first().map(String::as_str))?;
    let ini = std::fs::read_to_string(Path::new(root).join("platformio.ini")).ok()?;
    build::pio_values(&ini, env, &["monitor_speed"]).trim().parse().ok()
}

/// The Serial Monitor defaults from Settings > Embedded.
fn serial_defaults(app: &AppHandle) -> choice::SerialSettings {
    let s = load_settings(app);
    choice::SerialSettings { baud: s.serial_baud, ending: s.serial_ending, timestamps: s.serial_timestamps, ..Default::default() }
}

#[tauri::command]
pub async fn serial_settings_get(app: AppHandle) -> Result<choice::SerialSettings, String> {
    blocking(move || {
        let (config, root, yaml) = choice_place(&app)?;
        let chosen = choice::get(&config, &root, yaml.as_deref()).board;
        let baud = current_target(&app).and_then(|t| t.project).and_then(|p| monitor_speed(&p, chosen.as_deref()));
        Ok(choice::serial_get(&config, &root, baud, serial_defaults(&app)))
    })
    .await
}

#[tauri::command]
pub async fn serial_settings_set(app: AppHandle, settings: choice::SerialSettings) -> Result<(), String> {
    blocking(move || {
        let (config, root, _) = choice_place(&app)?;
        choice::serial_set(&config, &root, settings)
    })
    .await
}

#[tauri::command]
pub async fn serial_close(app: AppHandle) -> Result<(), String> {
    blocking(move || {
        serial::close(&app);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn serial_write(app: AppHandle, data: String) -> Result<(), String> {
    blocking(move || serial::write(&app, &data)).await
}

#[tauri::command]
pub fn serial_status(app: AppHandle) -> serial::Status {
    serial::status(&app)
}

// ---------------------------------------------------------------- PlatformIO

#[tauri::command]
pub async fn platformio_status() -> Result<Option<platformio::PioInfo>, String> {
    blocking(|| Ok(platformio::info())).await
}

/// `pio boards` takes seconds; the list only changes when PlatformIO updates.
static PIO_BOARDS: Mutex<Option<Vec<create::PioBoard>>> = Mutex::new(None);

fn pio_board_list() -> Result<Vec<create::PioBoard>, String> {
    if let Some(boards) = lock(&PIO_BOARDS).clone() {
        return Ok(boards);
    }
    let pio = platformio::locate().ok_or("PlatformIO Core was not found. Install it to start a PlatformIO project.")?;
    let boards = create::pio_boards(&pio)?;
    *lock(&PIO_BOARDS) = Some(boards.clone());
    Ok(boards)
}

/// The boards a PlatformIO project can start from, with the frameworks Maurf has templates for.
#[tauri::command]
pub async fn platformio_boards() -> Result<Vec<create::PioBoard>, String> {
    blocking(pio_board_list).await
}

// ---------------------------------------------------------------- libraries

/// Which library manager serves the open project.
enum LibScope {
    /// A sketch, or no firmware project: arduino-cli's index and the sketchbook's libraries.
    Arduino { root: Option<PathBuf>, fqbn: Option<String> },
    /// platformio.ini `lib_deps` of one environment.
    Pio { root: PathBuf, env: String },
    Cargo,
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

/// The chosen PlatformIO environment, else the default one, else the first.
fn pio_env(config: &Path, project: &EmbeddedProject) -> Option<String> {
    let EmbeddedProject::Platformio { root, environments, default_envs } = project else {
        return None;
    };
    let chosen = choice::get(config, root, None).board.filter(|c| environments.contains(c));
    chosen.or_else(|| default_envs.first().cloned()).or_else(|| environments.first().cloned())
}

fn lib_scope(app: &AppHandle) -> Result<LibScope, String> {
    let project = lock(&app.state::<EmbeddedState>().open).project.clone();
    Ok(match project {
        None => LibScope::Arduino { root: None, fqbn: None },
        Some(EmbeddedProject::Arduino { root, .. }) => {
            let fqbn = choice::get(&config_dir(app)?, &root, Some(&choice::sketch_yaml(&root))).board;
            LibScope::Arduino { root: Some(root.into()), fqbn }
        }
        Some(p @ EmbeddedProject::Platformio { .. }) => {
            let env = pio_env(&config_dir(app)?, &p).ok_or("This PlatformIO project has no environment in platformio.ini.")?;
            let EmbeddedProject::Platformio { root, .. } = p else { unreachable!() };
            LibScope::Pio { root: root.into(), env }
        }
        Some(EmbeddedProject::Rust { .. }) => LibScope::Cargo,
    })
}

async fn scope(app: &AppHandle) -> Result<LibScope, String> {
    let app = app.clone();
    blocking(move || lib_scope(&app)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryList {
    /// "arduino", "platformio" or "cargo".
    kind: &'static str,
    /// The PlatformIO environment whose lib_deps are shown.
    env: Option<String>,
    libraries: Vec<library::Library>,
}

/// Installed libraries, the ones the open project uses first.
#[tauri::command]
pub async fn embedded_libraries(app: AppHandle) -> Result<LibraryList, String> {
    match scope(&app).await? {
        LibScope::Cargo => Ok(LibraryList { kind: "cargo", env: None, libraries: Vec::new() }),
        LibScope::Pio { root, env } => {
            let e = env.clone();
            let mut libraries = blocking(move || Ok(library::pio_installed(&root, &e))).await?;
            library::pio_latest(&mut libraries).await;
            Ok(LibraryList { kind: "platformio", env: Some(env), libraries })
        }
        LibScope::Arduino { root, fqbn } => {
            blocking(move || {
                let cli = cli_path(&app)?;
                // A board whose core was removed makes `--fqbn` fail; the user's libraries still list.
                let mut libraries = library::arduino_installed(&cli, fqbn.as_deref()).or_else(|_| library::arduino_installed(&cli, None))?;
                let includes = root.as_deref().map(library::project_includes).unwrap_or_default();
                library::mark_used(&mut libraries, &includes);
                Ok(LibraryList { kind: "arduino", env: None, libraries })
            })
            .await
        }
    }
}

/// Searches the Arduino library index, or the PlatformIO registry for a PlatformIO
/// project; `header` looks for the libraries that provide a header file.
#[tauri::command]
pub async fn embedded_library_search(app: AppHandle, query: String, header: bool) -> Result<Vec<library::Library>, String> {
    let query: String = query.trim().chars().take(200).collect();
    match scope(&app).await? {
        LibScope::Cargo => Ok(Vec::new()),
        LibScope::Pio { root, env } => {
            if query.is_empty() {
                return Ok(Vec::new());
            }
            let mut found = library::pio_search(&query, header).await?;
            let installed = blocking(move || Ok(library::pio_installed(&root, &env))).await?;
            library::merge_installed(&mut found, &installed);
            Ok(found)
        }
        LibScope::Arduino { .. } => {
            blocking(move || {
                let cli = cli_path(&app)?;
                let mut found = library::arduino_search(&cli, &query, header)?;
                library::merge_installed(&mut found, &library::arduino_installed(&cli, None).unwrap_or_default());
                Ok(found)
            })
            .await
        }
    }
}

/// What installing a library would also install (Arduino index only; pio resolves its own).
#[tauri::command]
pub async fn embedded_library_deps(app: AppHandle, name: String, version: Option<String>) -> Result<Vec<library::Dep>, String> {
    if !library::valid_name(&name) || version.as_deref().is_some_and(|v| !library::valid_version(v)) {
        return Err("Not a valid library name or version.".into());
    }
    match scope(&app).await? {
        LibScope::Arduino { .. } => blocking(move || library::arduino_deps(&cli_path(&app)?, &name, version.as_deref())).await,
        _ => Ok(Vec::new()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryOp {
    /// install, update or remove.
    action: String,
    name: String,
    version: Option<String>,
    /// PlatformIO registry owner.
    owner: Option<String>,
    /// The lib_deps entry to remove (PlatformIO).
    spec: Option<String>,
    /// Arduino: install the library's dependencies too.
    deps: bool,
}

fn pio_path() -> Result<PathBuf, String> {
    platformio::locate().ok_or_else(|| "PlatformIO Core was not found. Install it, then try again.".into())
}

/// Install, update or remove a library in the background; `embedded_cancel("library")` stops it.
#[tauri::command]
pub async fn embedded_library(app: AppHandle, op: LibraryOp) -> Result<Vec<String>, String> {
    let scope = scope(&app).await?;
    blocking(move || {
        let job = JobGuard::begin(&app, LIB_TASK)?;
        let result = match scope {
            LibScope::Cargo => Err("Cargo manages this project's crates in Cargo.toml.".into()),
            LibScope::Arduino { .. } => library::arduino_op(&cli_path(&app)?, &op.action, &op.name, op.version.as_deref(), op.deps, |k| job.set_kill(k)),
            LibScope::Pio { root, env } => {
                let plain = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || "_.-".contains(c));
                if op.owner.as_deref().is_some_and(|o| !plain(o)) || op.version.as_deref().is_some_and(|v| !library::valid_version(v)) {
                    return Err("Not a valid library.".into());
                }
                let spec = match (op.action.as_str(), &op.owner, &op.version) {
                    ("remove", _, _) => op.spec.clone().ok_or("Pick a library from lib_deps.")?,
                    (_, Some(owner), Some(v)) => format!("{owner}/{}@^{v}", op.name),
                    (_, Some(owner), None) => format!("{owner}/{}", op.name),
                    _ => op.spec.clone().unwrap_or_else(|| op.name.clone()),
                };
                library::pio_op(&pio_path()?, &root, &env, &op.action, &spec, |k| job.set_kill(k)).map(|()| Vec::new())
            }
        };
        agent::forget_facts(&app);
        result.map_err(|e| if job.was_cancelled() { "Cancelled".into() } else { e })
    })
    .await
}

/// Installs a library from a .zip file: into the sketchbook, or the PlatformIO project's lib_deps.
#[tauri::command]
pub async fn embedded_library_zip(app: AppHandle, path: String) -> Result<Vec<String>, String> {
    let scope = scope(&app).await?;
    blocking(move || {
        let zip = PathBuf::from(&path);
        let job = JobGuard::begin(&app, LIB_TASK)?;
        let result = match scope {
            LibScope::Cargo => Err("Cargo manages this project's crates in Cargo.toml.".into()),
            LibScope::Arduino { .. } => library::arduino_zip(&cli_path(&app)?, &zip, |k| job.set_kill(k)),
            LibScope::Pio { root, env } => {
                if !zip.is_file() || !zip.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip")) {
                    return Err("Pick a library .zip file.".into());
                }
                let spec = format!("file://{}", zip.to_string_lossy().replace('\\', "/"));
                library::pio_op(&pio_path()?, &root, &env, "install", &spec, |k| job.set_kill(k)).map(|()| Vec::new())
            }
        };
        result.map_err(|e| if job.was_cancelled() { "Cancelled".into() } else { e })
    })
    .await
}

// ---------------------------------------------------------------- examples and new projects

/// The board examples and new sketches are for: the open sketch's, else the last one used.
fn current_board(app: &AppHandle) -> Option<String> {
    let config = config_dir(app).ok()?;
    let project = lock(&app.state::<EmbeddedState>().open).project.clone();
    let sketch_board = match project {
        Some(EmbeddedProject::Arduino { root, .. }) => choice::get(&config, &root, Some(&choice::sketch_yaml(&root))).board,
        _ => None,
    };
    sketch_board.or_else(|| choice::get(&config, "", None).recent_boards.into_iter().next())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExampleList {
    /// The board the list is filtered for.
    board: Option<String>,
    groups: Vec<create::ExampleGroup>,
    /// Why only the built-in examples are listed (no arduino-cli yet).
    warning: Option<String>,
}

/// Built-in starters, then the examples of installed libraries, grouped by library.
#[tauri::command]
pub async fn embedded_examples(app: AppHandle) -> Result<ExampleList, String> {
    blocking(move || {
        let board = current_board(&app);
        let mut groups = vec![create::builtin_examples(board.as_deref().is_some_and(create::fqbn_has_wifi))];
        let listed = cli_path(&app).and_then(|cli| create::list_examples(&cli, board.as_deref()).or_else(|_| create::list_examples(&cli, None)));
        let warning = match listed {
            Ok(more) => {
                groups.extend(more);
                None
            }
            Err(e) => Some(e),
        };
        Ok(ExampleList { board, groups, warning })
    })
    .await
}

/// Copies an example (or a built-in starter) into a new sketch folder in the sketchbook.
#[tauri::command]
pub async fn embedded_open_example(app: AppHandle, path: String) -> Result<create::Created, String> {
    blocking(move || {
        let board = current_board(&app);
        let cli = cli_path(&app).ok();
        let book = create::sketchbook(cli.as_deref());
        if let Some(id) = path.strip_prefix(create::TEMPLATE_PREFIX) {
            return create::template_example(id, &book, board.as_deref());
        }
        // Only folders arduino-cli itself lists as examples are copied.
        let cli = cli.ok_or("Arduino CLI is not installed. Install it in Settings > Embedded.")?;
        let listed = |fqbn: Option<&str>| create::list_examples(&cli, fqbn).unwrap_or_default().into_iter().flat_map(|g| g.examples).any(|e| e.path == path);
        if !listed(None) && !listed(board.as_deref()) {
            return Err("That example is no longer installed. Refresh the list.".into());
        }
        create::copy_example(Path::new(&path), &book, board.as_deref())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewDefaults {
    sketchbook: String,
    pio_projects: String,
    board: Option<String>,
}

#[tauri::command]
pub async fn embedded_new_defaults(app: AppHandle) -> Result<NewDefaults, String> {
    blocking(move || {
        let cli = cli_path(&app).ok();
        Ok(NewDefaults {
            sketchbook: create::sketchbook(cli.as_deref()).to_string_lossy().into_owned(),
            pio_projects: create::pio_projects().to_string_lossy().into_owned(),
            board: current_board(&app),
        })
    })
    .await
}

/// Creates a sketch or PlatformIO project from a starter template, with its board chosen.
#[tauri::command]
pub async fn embedded_new_project(app: AppHandle, project: create::NewProject) -> Result<create::Created, String> {
    blocking(move || {
        let config = config_dir(&app)?;
        match project.kind.as_str() {
            "arduino" => {
                let made = create::create_sketch(&project.parent, &project.name, &project.board, project.template)?;
                let yaml = choice::sketch_yaml(&made.root);
                // Also puts the board first in the recent list.
                choice::set(&config, &made.root, Some(&yaml), choice::Choice { board: Some(project.board), port: None })?;
                Ok(made)
            }
            "platformio" => {
                let boards = pio_board_list()?;
                let board = boards.iter().find(|b| b.id == project.board).ok_or("Pick a board.")?;
                let made = create::create_pio(&project.parent, &project.name, board, project.framework.as_deref().unwrap_or("arduino"), project.template)?;
                choice::set(&config, &made.root, None, choice::Choice { board: Some(board.id.clone()), port: None })?;
                Ok(made)
            }
            _ => Err("Unknown project kind.".into()),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_urls_are_the_official_esp_indexes() {
        assert_eq!(EmbeddedSettings::default().board_manager_urls, [ESP32_INDEX, ESP8266_INDEX]);
        let parsed: EmbeddedSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, EmbeddedSettings::default());
    }

    #[test]
    fn a_settings_patch_keeps_the_other_fields_and_is_checked() {
        let saved = EmbeddedSettings { auto_mode: false, serial_baud: 9600, ..EmbeddedSettings::default() };
        let patch = |v: serde_json::Value| v.as_object().unwrap().clone();
        let got = patched(&saved, patch(serde_json::json!({ "boardManagerUrls": [" https://a.example/i.json "] }))).unwrap();
        assert_eq!(got.board_manager_urls, ["https://a.example/i.json"]);
        assert_eq!((got.auto_mode, got.serial_baud), (false, 9600));
        let got = patched(&saved, patch(serde_json::json!({ "autoMode": true, "serialEnding": "
" }))).unwrap();
        assert_eq!((got.auto_mode, got.serial_ending.as_str(), got.serial_baud), (true, "
", 9600));
        assert!(patched(&saved, patch(serde_json::json!({ "serialBaud": 10 }))).is_err());
        assert!(patched(&saved, patch(serde_json::json!({ "serialEnding": "x" }))).is_err());
        assert!(patched(&saved, patch(serde_json::json!({ "autoMode": "yes" }))).is_err());
    }

    #[test]
    fn urls_are_trimmed_deduplicated_and_checked() {
        let got = normalize_urls(vec![" https://a.example/i.json ".into(), "".into(), "https://a.example/i.json".into(), "file:///C:/idx/package_x_index.json".into()]).unwrap();
        assert_eq!(got, ["https://a.example/i.json", "file:///C:/idx/package_x_index.json"]);
        assert!(normalize_urls(vec!["https://a.example/a.json,https://b.example/b.json".into()]).is_err());
        assert!(normalize_urls(vec!["javascript:alert(1)".into()]).is_err());
        assert!(normalize_urls(vec!["not a url".into()]).is_err());
        assert_eq!(normalize_urls(vec![]).unwrap(), Vec::<String>::new());
    }

    #[test]
    fn watch_dirs_include_cargo_only_when_present() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(watch_dirs_for(tmp.path()), [tmp.path().to_path_buf()]);
        std::fs::create_dir(tmp.path().join(".cargo")).unwrap();
        assert_eq!(watch_dirs_for(tmp.path()).len(), 2);
    }
}
