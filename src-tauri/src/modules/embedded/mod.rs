//! Microcontroller projects: which kind of firmware project is open (shared
//! state every embedded feature reads) and the external toolchains that build
//! it. Toolchains belong to the user's projects; Maurf runs them as processes
//! in the background and downloads arduino-cli only when asked.

pub mod arduino;
pub mod build;
pub mod choice;
pub mod crash;
pub mod detect;
pub mod install;
pub mod monitor;
pub mod platformio;
pub mod ports;
pub mod serial;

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
/// How often the port list is re-read while a firmware project is open.
const PORT_POLL: Duration = Duration::from_secs(1);
const SETTINGS_FILE: &str = "embedded.json";
const CLI_TASK: &str = "arduino-cli";
const INDEX_TASK: &str = "index";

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
}

#[derive(Default)]
struct Open {
    root: Option<PathBuf>,
    watched: Vec<PathBuf>,
    project: Option<EmbeddedProject>,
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
    let state = app.state::<EmbeddedState>();
    let (gone, added, changed) = {
        let mut open = lock(&state.open);
        let gone: Vec<PathBuf> = open.watched.iter().filter(|d| !want.contains(d)).cloned().collect();
        let added: Vec<PathBuf> = want.iter().filter(|d| !open.watched.contains(d)).cloned().collect();
        let changed = open.project != project;
        *open = Open { root, watched: want, project: project.clone() };
        (gone, added, changed)
    };
    let fs = app.state::<FsWatchState>();
    fs.unwatch_dirs(app, &gone);
    if let Err(e) = fs.watch_dirs(app, added) {
        log::debug!("embedded: could not watch the project folder: {e}");
    }
    if changed || force_emit {
        let _ = app.emit(PROJECT_EVENT, &project);
    }
    set_port_watch(app, project.is_some());
    project
}

// ---------------------------------------------------------------- ports

/// Watches serial ports only while a firmware project is open.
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
}

impl Default for EmbeddedSettings {
    fn default() -> Self {
        Self { board_manager_urls: vec![ESP32_INDEX.into(), ESP8266_INDEX.into()] }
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

#[tauri::command]
pub async fn embedded_settings_set(app: AppHandle, settings: EmbeddedSettings) -> Result<EmbeddedSettings, String> {
    blocking(move || {
        let settings = EmbeddedSettings { board_manager_urls: normalize_urls(settings.board_manager_urls)? };
        let path = settings_path(&app).ok_or("no settings folder")?;
        std::fs::create_dir_all(path.parent().ok_or("no settings folder")?).map_err(|e| e.to_string())?;
        let json = serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?;
        crate::modules::fs::file::write_atomic(&path, &json).map_err(|e| e.to_string())?;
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

fn choice_place(app: &AppHandle) -> Result<(PathBuf, String, Option<PathBuf>), String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(match open_project(app)? {
        EmbeddedProject::Arduino { root, .. } => {
            let yaml = choice::sketch_yaml(&root);
            (config, root, Some(yaml))
        }
        EmbeddedProject::Platformio { root, .. } | EmbeddedProject::Rust { root, .. } => (config, root, None),
    })
}

/// The open project's board (or environment) and port.
#[tauri::command]
pub async fn embedded_choice_get(app: AppHandle) -> Result<choice::ChoiceInfo, String> {
    blocking(move || {
        let (config, root, yaml) = choice_place(&app)?;
        Ok(choice::get(&config, &root, yaml.as_deref()))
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

/// Verify or Upload in the background; Stop is `embedded_cancel("build")`.
#[tauri::command]
pub async fn embedded_run(app: AppHandle, action: build::Action, board: Option<String>, port: Option<String>) -> Result<build::Outcome, String> {
    blocking(move || build::run(&app, build::Request { action, board, port })).await
}

#[tauri::command]
pub async fn serial_open(app: AppHandle, port: String, options: serial::Options) -> Result<serial::Status, String> {
    if !choice::valid(&port) || !choice::valid_baud(options.baud) {
        return Err("Pick a port and baud rate.".into());
    }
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

#[tauri::command]
pub async fn serial_settings_get(app: AppHandle) -> Result<choice::SerialSettings, String> {
    blocking(move || {
        let (config, root, yaml) = choice_place(&app)?;
        let chosen = choice::get(&config, &root, yaml.as_deref()).board;
        let baud = monitor_speed(&open_project(&app)?, chosen.as_deref());
        Ok(choice::serial_get(&config, &root, baud))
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
