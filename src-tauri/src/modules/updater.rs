//! In-app updates. A release is announced by a small JSON manifest on GitHub
//! Releases or Maurf's own server (format in RELEASING.md). A package is installed only when its
//! minisign (Ed25519) signature checks out against the key built into the app
//! (tauri.conf.json > plugins.updater.pubkey), its SHA-256 matches the
//! manifest, it came over HTTPS and it is newer than this build. Nothing
//! installs until the user confirms; the frontend saves its state first.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

/// `owner/repo` of the GitHub Releases that carry the manifests. The release
/// workflow sets it; local builds keep the placeholder and never check.
const REPO: &str = match option_env!("MAURF_UPDATE_REPO") {
    Some(repo) => repo,
    None => "OWNER/REPO",
};
/// Base URL of the manifests on Maurf's own server, for example https://maurf.com/downloads (the
/// release workflow's RELEASES_URL). When set it replaces GitHub Releases, so the code repository can be private.
const SERVER: Option<&str> = option_env!("MAURF_UPDATE_URL");
const EVENT: &str = "maurf:update";
const FIRST_CHECK: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const SETTINGS: &str = "updater.json";

#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    #[default]
    Stable,
    Beta,
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub auto_check: bool,
    pub auto_download: bool,
    pub channel: Channel,
    /// Automatic checks stay quiet about this version.
    pub skipped: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self { auto_check: true, auto_download: true, channel: Channel::Stable, skipped: None }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Ready,
    Installing,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    version: String,
    notes: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    current: String,
    phase: Phase,
    release: Option<Release>,
    downloaded: u64,
    total: Option<u64>,
    error: Option<String>,
    settings: Settings,
    /// False in builds without a signing key or release repository.
    enabled: bool,
}

#[derive(Default)]
pub struct UpdaterState(Mutex<Inner>);

#[derive(Default)]
struct Inner {
    phase: Phase,
    update: Option<Update>,
    /// The verified package, kept on disk instead of in memory until the restart.
    package: Option<PathBuf>,
    downloaded: u64,
    total: Option<u64>,
    error: Option<String>,
    settings: Option<Settings>,
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(SETTINGS))
}

fn load_settings(app: &AppHandle) -> Settings {
    settings_path(app)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = settings_path(app).ok_or("no settings directory")?;
    std::fs::create_dir_all(path.parent().ok_or("no settings directory")?).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    crate::modules::fs::file::write_atomic(&path, &json).map_err(|e| e.to_string())
}

impl Inner {
    fn settings(&mut self, app: &AppHandle) -> &Settings {
        self.settings.get_or_insert_with(|| load_settings(app))
    }
}

fn enabled(app: &AppHandle) -> bool {
    let key = app.config().plugins.0.get("updater").and_then(|u| u["pubkey"].as_str()).unwrap_or("");
    (REPO != "OWNER/REPO" || server(SERVER).is_some()) && !key.trim().is_empty()
}

/// The configured server base, without a trailing slash; empty counts as unset (the workflow passes "" when
/// RELEASES_URL is not set).
fn server(base: Option<&str>) -> Option<&str> {
    base.map(|u| u.trim().trim_end_matches('/')).filter(|u| !u.is_empty())
}

fn endpoints(channel: Channel) -> Vec<Url> {
    endpoints_from(server(SERVER), channel)
}

fn endpoints_from(server: Option<&str>, channel: Channel) -> Vec<Url> {
    let (stable, beta) = match server {
        // The workflow writes the newest stable manifest to update.json and the newest prerelease one to beta/.
        Some(base) => (format!("{base}/update.json"), format!("{base}/beta/update.json")),
        // GitHub's "latest" skips prereleases, so the workflow also keeps the newest
        // prerelease manifest on this fixed tag. Beta takes the newer of the two.
        None => (
            format!("https://github.com/{REPO}/releases/latest/download/update.json"),
            format!("https://github.com/{REPO}/releases/download/beta-channel/update.json"),
        ),
    };
    let urls = match channel {
        Channel::Stable => vec![stable],
        Channel::Beta => vec![stable, beta],
    };
    // Manifests only over HTTPS, like the packages they point to.
    urls.iter().filter_map(|u| Url::parse(u).ok()).filter(|u| u.scheme() == "https").collect()
}

fn snapshot(app: &AppHandle, s: &mut Inner) -> Snapshot {
    Snapshot {
        current: app.package_info().version.to_string(),
        phase: s.phase,
        release: s.update.as_ref().map(|u| Release { version: u.version.clone(), notes: u.body.clone().unwrap_or_default() }),
        downloaded: s.downloaded,
        total: s.total,
        error: s.error.clone(),
        settings: s.settings(app).clone(),
        enabled: enabled(app),
    }
}

/// Applies `f` and tells every window.
fn change(app: &AppHandle, f: impl FnOnce(&mut Inner)) {
    let state = app.state::<UpdaterState>();
    let snap = {
        let mut s = state.0.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut s);
        snapshot(app, &mut s)
    };
    let _ = app.emit(EVENT, snap);
}

fn newer(a: &str, b: &str) -> bool {
    matches!((semver::Version::parse(a), semver::Version::parse(b)), (Ok(a), Ok(b)) if a > b)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The manifest's SHA-256 for the package the updater picked for this machine.
fn published_sha256(update: &Update) -> Option<String> {
    sha256_for(&update.raw_json, &update.download_url)
}

fn sha256_for(manifest: &serde_json::Value, url: &Url) -> Option<String> {
    manifest["platforms"]
        .as_object()?
        .values()
        .find(|p| p["url"].as_str().and_then(|u| Url::parse(u).ok()).as_ref() == Some(url))?["sha256"]
        .as_str()
        .map(str::to_ascii_lowercase)
}

fn reason(e: &tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error as E;
    match e {
        E::Reqwest(_) | E::Network(_) => "Could not reach the update server. Check your connection and try again.".into(),
        E::ReleaseNotFound => "No release was found on the update server.".into(),
        E::TargetNotFound(_) | E::TargetsNotFound(_) => {
            "No update package matches this installation. If a package manager installed Maurf, update it there.".into()
        }
        e => e.to_string(),
    }
}

async fn find(app: &AppHandle, channel: Channel) -> Result<Option<Update>, tauri_plugin_updater::Error> {
    let (mut best, mut failure, mut reached) = (None::<Update>, None, false);
    for url in endpoints(channel) {
        let handle = app.clone();
        let updater = app
            .updater_builder()
            .endpoints(vec![url])?
            .timeout(Duration::from_secs(30))
            // Windows only: the installer replaces the exe after this process exits.
            .on_before_exit(move || before_installer_exit(&handle))
            .build()?;
        match updater.check().await {
            Ok(found) => {
                reached = true;
                if let Some(u) = found.filter(|u| best.as_ref().is_none_or(|b| newer(&u.version, &b.version))) {
                    best = Some(u);
                }
            }
            Err(e) => failure = Some(e),
        }
    }
    // A missing beta manifest must not hide a stable release.
    match failure {
        Some(e) if !reached => Err(e),
        _ => Ok(best),
    }
}

fn before_installer_exit(app: &AppHandle) {
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
    let _ = app.save_window_state(StateFlags::all() & !StateFlags::VISIBLE);
    crate::shutdown(app);
    app.cleanup_before_exit();
}

async fn check(app: &AppHandle, manual: bool) {
    if !enabled(app) {
        if manual {
            change(app, |s| s.error = Some("This build has no update source. Official releases check for updates.".into()));
        }
        return;
    }
    let mut go = false;
    change(app, |s| {
        // Once an update is downloading or downloaded, it owns the state.
        let open = matches!(s.phase, Phase::Idle | Phase::UpToDate) || (manual && s.phase == Phase::Available);
        if open {
            go = true;
            s.phase = Phase::Checking;
            s.error = None;
        }
    });
    if !go {
        return;
    }
    let settings = load_settings(app);
    let found = find(app, settings.channel).await;
    let mut fetch = false;
    change(app, |s| match found {
        Ok(Some(u)) if manual || settings.skipped.as_deref() != Some(u.version.as_str()) => {
            log::info!("update available: {}", u.version);
            s.update = Some(u);
            s.phase = Phase::Available;
            fetch = settings.auto_download;
        }
        Ok(_) => {
            s.update = None;
            s.phase = Phase::UpToDate;
        }
        Err(e) => {
            // Offline is normal; only a check the user asked for reports it.
            log::info!("update check failed: {e}");
            s.phase = if s.update.is_some() { Phase::Available } else { Phase::Idle };
            if manual {
                s.error = Some(reason(&e));
            }
        }
    });
    if fetch {
        download(app).await;
    }
}

async fn download(app: &AppHandle) {
    let mut job = None;
    change(app, |s| {
        if s.phase == Phase::Available {
            job = s.update.clone();
            s.phase = Phase::Downloading;
            (s.downloaded, s.total, s.error) = (0, None, None);
        }
    });
    let Some(update) = job else { return };
    let result = fetch(app, &update).await;
    change(app, |s| match result {
        Ok(path) => {
            log::info!("update {} downloaded and verified", update.version);
            s.package = Some(path);
            s.phase = Phase::Ready;
        }
        Err(e) => {
            log::warn!("update download failed: {e}");
            s.phase = Phase::Available;
            s.error = Some(e);
        }
    });
}

async fn fetch(app: &AppHandle, update: &Update) -> Result<PathBuf, String> {
    if update.download_url.scheme() != "https" {
        return Err("Refused an update that is not served over HTTPS.".into());
    }
    let expected = published_sha256(update).ok_or("Refused an update without a published checksum.")?;
    let (mut got, mut shown) = (0u64, Instant::now());
    // `download` refuses bytes whose signature does not match the built-in key.
    let bytes = update
        .download(
            |chunk, total| {
                got += chunk as u64;
                if shown.elapsed() >= Duration::from_millis(200) {
                    shown = Instant::now();
                    change(app, |s| (s.downloaded, s.total) = (got, total));
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("The update could not be downloaded or verified: {}", reason(&e)))?;
    if hex(&Sha256::digest(&bytes)) != expected {
        return Err("The downloaded update does not match its published checksum, so it was discarded.".into());
    }
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("update");
    let path = dir.join(format!("maurf-{}.package", update.version));
    crate::modules::fs::blocking(move || {
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        crate::modules::fs::file::write_atomic(&path, &bytes).map_err(|e| e.to_string())?;
        Ok(path)
    })
    .await
}

/// Reads the package back and checks it again: it sat on disk since the download.
fn verified_package(update: &Update, path: &Path) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if published_sha256(update).as_deref() != Some(hex(&Sha256::digest(&bytes)).as_str()) {
        let _ = std::fs::remove_file(path);
        return Err("the downloaded package changed on disk".into());
    }
    Ok(bytes)
}

/// Background checks: shortly after startup, then every few hours.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        // A package left from an update that was installed (or abandoned).
        if let Ok(dir) = app.path().app_cache_dir() {
            let _ = std::fs::remove_dir_all(dir.join("update"));
        }
        loop {
            if load_settings(&app).auto_check {
                check(&app, false).await;
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

#[tauri::command]
pub fn update_state(app: AppHandle, state: tauri::State<'_, UpdaterState>) -> Snapshot {
    let mut s = state.0.lock().unwrap_or_else(|e| e.into_inner());
    snapshot(&app, &mut s)
}

#[tauri::command]
pub async fn update_check(app: AppHandle) {
    check(&app, true).await;
}

#[tauri::command]
pub async fn update_download(app: AppHandle) {
    download(&app).await;
}

/// "Skip this version": quiet until a newer one, or until the user checks.
#[tauri::command]
pub fn update_skip(app: AppHandle) -> Result<(), String> {
    let mut result = Ok(());
    change(&app, |s| {
        let Some(update) = s.update.take() else { return };
        let mut settings = s.settings(&app).clone();
        settings.skipped = Some(update.version);
        result = save_settings(&app, &settings);
        s.settings = Some(settings);
        s.phase = Phase::Idle;
        s.package = None;
    });
    result
}

#[tauri::command]
pub fn update_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    save_settings(&app, &settings)?;
    change(&app, |s| s.settings = Some(settings));
    Ok(())
}

/// Installs the downloaded update and restarts. The frontend has saved open
/// files, layout and chats, and the user has confirmed.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let mut job = None;
    change(&app, |s| {
        if let (Phase::Ready, Some(u), Some(p)) = (s.phase, s.update.clone(), s.package.clone()) {
            job = Some((u, p));
            s.phase = Phase::Installing;
            s.error = None;
        }
    });
    let Some((update, path)) = job else { return Err("No downloaded update is ready to install.".into()) };
    let package = path.clone();
    log::info!("installing update {}", update.version);
    // Windows: runs the installer and exits this process. macOS/Linux: replaces
    // the app in place (the signature is checked once more first).
    let result = crate::modules::fs::blocking(move || {
        let bytes = verified_package(&update, &package)?;
        update.install(bytes).map_err(|e| e.to_string())
    })
    .await;
    match result {
        Ok(()) => {
            let _ = std::fs::remove_file(&path);
            app.request_restart();
            Ok(())
        }
        Err(e) => {
            log::warn!("update install failed: {e}");
            let message = format!("Could not install the update ({e}). This version keeps working; try again.");
            change(&app, |s| {
                // A damaged package is downloaded again on retry.
                s.phase = if path.exists() { Phase::Ready } else { Phase::Available };
                s.error = Some(message.clone());
            });
            Err(message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_as_semver() {
        assert!(newer("1.0.1", "1.0.0"));
        assert!(newer("1.1.0-beta.1", "1.0.9"));
        assert!(newer("1.1.0", "1.1.0-beta.2"));
        assert!(!newer("1.0.0", "1.0.0"));
        assert!(!newer("0.9.0", "1.0.0"));
        assert!(!newer("garbage", "1.0.0"));
    }

    #[test]
    fn settings_default_and_fill_missing_fields() {
        let s: Settings = serde_json::from_str(r#"{"channel":"beta"}"#).unwrap();
        assert_eq!(s, Settings { channel: Channel::Beta, ..Settings::default() });
        assert!(s.auto_check && s.auto_download && s.skipped.is_none());
    }

    #[test]
    fn endpoints_are_https_and_beta_also_reads_stable() {
        assert_eq!(endpoints(Channel::Stable).len(), 1);
        let beta = endpoints(Channel::Beta);
        assert_eq!(beta.len(), 2);
        assert!(beta.iter().all(|u| u.scheme() == "https"));
        assert!(beta[1].as_str().ends_with("/beta-channel/update.json"));
    }

    #[test]
    fn server_manifests_replace_github_and_need_https() {
        assert_eq!(server(Some("")), None);
        let base = server(Some(" https://maurf.com/downloads/ "));
        let beta: Vec<String> = endpoints_from(base, Channel::Beta).iter().map(|u| u.to_string()).collect();
        assert_eq!(beta, ["https://maurf.com/downloads/update.json", "https://maurf.com/downloads/beta/update.json"]);
        assert!(endpoints_from(Some("http://maurf.com/downloads"), Channel::Stable).is_empty());
    }

    #[test]
    fn checksum_belongs_to_the_chosen_package() {
        let manifest = serde_json::json!({ "platforms": {
            "linux-x86_64-deb": { "url": "https://x.test/a.deb", "signature": "s", "sha256": "AB12" },
            "linux-x86_64-appimage": { "url": "https://x.test/a.AppImage", "signature": "s" },
        }});
        let url = |u: &str| Url::parse(u).unwrap();
        assert_eq!(sha256_for(&manifest, &url("https://x.test/a.deb")).as_deref(), Some("ab12"));
        assert_eq!(sha256_for(&manifest, &url("https://x.test/a.AppImage")), None);
        assert_eq!(sha256_for(&manifest, &url("https://x.test/other")), None);
    }

    #[test]
    fn hex_is_lowercase_and_padded() {
        assert_eq!(hex(&[0, 15, 255]), "000fff");
    }
}
