//! arduino-cli as an external engine: always `--format json`, never its text.
//! It keeps its default data and sketchbook folders, so cores and libraries
//! Arduino IDE 2 installed are reused.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::modules::proc::capture::{self, Killer, Limits, Tap};

const QUICK: Duration = Duration::from_secs(30);
const INDEX: Duration = Duration::from_secs(10 * 60);
/// Big cores (ESP32) are several hundred MB on slow links.
const INSTALL: Duration = Duration::from_secs(3 * 60 * 60);
const LIMITS: Limits = Limits { stdout: 64 << 20, stderr: 1 << 20, stop_on_stdout_cap: false };

pub const EXE: &str = if cfg!(windows) { "arduino-cli.exe" } else { "arduino-cli" };

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliInfo {
    pub path: String,
    pub version: String,
    /// Installed by Maurf into its app data folder (rather than found on PATH).
    pub managed: bool,
}

/// Maurf's own copy wins over one on PATH, so Update always takes effect.
pub fn locate(managed_dir: &Path) -> Option<(PathBuf, bool)> {
    let own = managed_dir.join(EXE);
    if own.is_file() {
        return Some((own, true));
    }
    crate::modules::lsp::env::resolve_binary("arduino-cli").map(|p| (p, false))
}

pub fn info(managed_dir: &Path) -> Option<CliInfo> {
    let (path, managed) = locate(managed_dir)?;
    let version = version(&path).ok()?;
    Some(CliInfo { path: path.to_string_lossy().into_owned(), version, managed })
}

pub fn version(cli: &Path) -> Result<String, String> {
    let v = run_json(&mut command(cli, &["version"], &[]), QUICK)?;
    v.get("VersionString").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "arduino-cli did not report a version".into())
}

pub fn command(cli: &Path, args: &[&str], urls: &[String]) -> Command {
    let mut cmd = Command::new(cli);
    cmd.args(args).args(["--format", "json", "--no-color"]);
    if !urls.is_empty() {
        cmd.arg("--additional-urls").arg(urls.join(","));
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    crate::modules::proc::hide_console(&mut cmd);
    cmd
}

/// arduino-cli prints `{"error": "..."}` on failure; stderr is the fallback.
fn outcome(out: capture::Captured) -> Result<Value, String> {
    if out.timed_out {
        return Err("arduino-cli took too long and was stopped".into());
    }
    let parsed: Option<Value> = serde_json::from_slice(&out.stdout).ok();
    if out.exit_code == Some(0) {
        return Ok(parsed.unwrap_or(Value::Null));
    }
    let message = parsed
        .as_ref()
        .and_then(|v| v.get("error"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| {
            let err = String::from_utf8_lossy(&out.stderr);
            let err = err.trim();
            if err.is_empty() { "arduino-cli failed (it may have been cancelled)".into() } else { err.chars().take(600).collect() }
        });
    Err(message)
}

pub fn run_json(cmd: &mut Command, timeout: Duration) -> Result<Value, String> {
    outcome(capture::run(cmd, timeout, LIMITS).map_err(|e| format!("could not run arduino-cli: {e}"))?)
}

/// Like `run_json`, but killable through the `Killer` given to `on_spawn`.
pub fn run_json_cancellable(cmd: &mut Command, timeout: Duration, on_spawn: impl FnOnce(Killer)) -> Result<Value, String> {
    let tap: Tap = std::sync::Arc::new(|_: &[u8]| {});
    outcome(capture::run_tree(cmd, timeout, LIMITS, tap, on_spawn).map_err(|e| format!("could not run arduino-cli: {e}"))?)
}

pub fn warnings(v: &Value) -> Vec<String> {
    v.get("warnings")
        .and_then(Value::as_array)
        .map(|w| w.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Platform {
    pub id: String,
    pub name: String,
    pub maintainer: String,
    pub installed: Option<String>,
    pub latest: Option<String>,
    pub deprecated: bool,
    pub boards: Vec<String>,
}

fn non_empty(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// `core search --format json` (arduino-cli 1.x): installed first, then by name.
pub fn parse_platforms(v: &Value) -> Vec<Platform> {
    let mut out: Vec<Platform> = v
        .get("platforms")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let id = non_empty(p.get("id"))?;
            let installed = non_empty(p.get("installed_version"));
            let latest = non_empty(p.get("latest_version"));
            let releases = p.get("releases");
            let release = latest
                .as_deref()
                .or(installed.as_deref())
                .and_then(|ver| releases.and_then(|r| r.get(ver)));
            Some(Platform {
                name: non_empty(release.and_then(|r| r.get("name"))).unwrap_or_else(|| id.clone()),
                maintainer: non_empty(p.get("maintainer")).unwrap_or_default(),
                deprecated: p.get("deprecated").and_then(Value::as_bool).unwrap_or(false)
                    || release.and_then(|r| r.get("deprecated")).and_then(Value::as_bool).unwrap_or(false),
                boards: release
                    .and_then(|r| r.get("boards"))
                    .and_then(Value::as_array)
                    .map(|b| b.iter().filter_map(|b| non_empty(b.get("name"))).collect())
                    .unwrap_or_default(),
                id,
                installed,
                latest,
            })
        })
        .collect();
    out.sort_by_cached_key(|p| (p.installed.is_none(), p.deprecated, p.name.to_lowercase()));
    out
}

/// `vendor:arch`, optionally `@version`; nothing that could read as a flag.
pub fn valid_platform_id(id: &str) -> bool {
    let (name, version) = id.split_once('@').unwrap_or((id, "1"));
    let part = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)) && !s.starts_with('-');
    matches!(name.split_once(':'), Some((vendor, arch)) if part(vendor) && part(arch))
        && !version.is_empty()
        && version.chars().all(|c| c.is_ascii_alphanumeric() || "_.-+".contains(c))
}

#[derive(Debug, Clone)]
pub struct Dirs {
    pub data: PathBuf,
    pub downloads: PathBuf,
}

/// arduino-cli's effective data and download folders (empty means its default).
pub fn dirs(cli: &Path) -> Result<Dirs, String> {
    let get = |key: &str| -> Result<String, String> {
        let v = run_json(&mut command(cli, &["config", "get", key], &[]), QUICK)?;
        Ok(v.as_str().unwrap_or_default().to_string())
    };
    let data = PathBuf::from(get("directories.data")?);
    if data.as_os_str().is_empty() {
        return Err("arduino-cli did not report its data folder".into());
    }
    let downloads = get("directories.downloads")?;
    let downloads = if downloads.is_empty() { data.join("staging") } else { PathBuf::from(downloads) };
    Ok(Dirs { data, downloads })
}

pub fn update_index(cli: &Path, urls: &[String]) -> Result<(), String> {
    run_json(&mut command(cli, &["core", "update-index"], urls), INDEX).map(|_| ())
}

pub fn search(cli: &Path, urls: &[String]) -> Result<Vec<Platform>, String> {
    run_json(&mut command(cli, &["core", "search"], urls), INDEX).map(|v| parse_platforms(&v))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    pub name: String,
    pub fqbn: String,
    /// The core it comes from ("Arduino AVR Boards").
    pub platform: String,
    /// An ESP board with WiFi, so the WiFi starter templates build for it.
    pub wifi: bool,
}

/// `board listall --format json`: every board of the installed cores, by core then name.
pub fn parse_boards(v: &Value) -> Vec<Board> {
    let mut boards: Vec<Board> = v
        .get("boards")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|b| {
            let platform = non_empty(b.pointer("/platform/release/name")).or_else(|| non_empty(b.pointer("/platform/metadata/id"))).unwrap_or_default();
            let fqbn = non_empty(b.get("fqbn"))?;
            Some(Board { name: b.get("name")?.as_str()?.to_string(), wifi: super::create::fqbn_has_wifi(&fqbn), fqbn, platform })
        })
        .collect();
    boards.sort_by(|a, b| (&a.platform, a.name.to_lowercase()).cmp(&(&b.platform, b.name.to_lowercase())));
    boards.dedup_by(|a, b| a.fqbn == b.fqbn);
    boards
}

pub fn boards(cli: &Path) -> Result<Vec<Board>, String> {
    run_json(&mut command(cli, &["board", "listall"], &[]), QUICK).map(|v| parse_boards(&v))
}

/// The boards arduino-cli recognizes on each port (by USB id, from the installed cores).
pub fn board_list(cli: &Path) -> Result<Vec<(String, Vec<super::ports::BoardMatch>)>, String> {
    run_json(&mut command(cli, &["board", "list"], &[]), QUICK).map(|v| super::ports::parse_board_list(&v))
}

/// install, upgrade or uninstall one platform; returns arduino-cli's warnings.
pub fn core_op(cli: &Path, action: &str, id: &str, urls: &[String], on_spawn: impl FnOnce(Killer)) -> Result<Vec<String>, String> {
    if !matches!(action, "install" | "upgrade" | "uninstall") {
        return Err(format!("unknown board platform action {action}"));
    }
    if !valid_platform_id(id) {
        return Err("invalid board platform id".into());
    }
    run_json_cancellable(&mut command(cli, &["core", action, id], urls), INSTALL, on_spawn).map(|v| warnings(&v))
}

/// One archive arduino-cli will fetch into `<downloads>/packages`.
#[derive(Debug, PartialEq)]
pub struct Archive {
    pub file: String,
    pub size: u64,
}

/// Host patterns arduino-cli accepts for this machine, best first.
fn host_patterns() -> &'static [&'static str] {
    const WIN64: &str = "(amd64|x86_64)-.*(mingw32|cygwin)";
    const WIN32: &str = "i[3456]86-.*(mingw32|cygwin)";
    const MAC64: &str = "(i[3456]86|x86_64)-apple-darwin.*";
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => &[WIN64, WIN32],
        ("windows", "aarch64") => &["(aarch64|arm64)-.*(mingw32|cygwin)", WIN64, WIN32],
        ("windows", _) => &[WIN32],
        ("macos", "aarch64") => &["(arm64|aarch64)-apple-darwin.*", MAC64],
        ("macos", _) => &[MAC64],
        ("linux", "x86_64") => &["x86_64-.*linux-gnu"],
        ("linux", "aarch64") => &["(aarch64|arm64)-linux-gnu"],
        ("linux", "arm") => &["arm.*-linux-gnueabihf"],
        ("linux", _) => &["i[3456]86-.*linux-gnu"],
        _ => &[],
    }
}

fn host_system(systems: &[Value]) -> Option<&Value> {
    let host = |s: &Value| s.get("host").and_then(Value::as_str).unwrap_or_default().to_string();
    for pattern in host_patterns() {
        let re = regex::Regex::new(&format!("^{pattern}$")).ok()?;
        if let Some(s) = systems.iter().find(|s| re.is_match(&host(s))) {
            return Some(s);
        }
    }
    systems.iter().find(|s| matches!(host(s).as_str(), "all" | "*"))
}

fn archive(v: &Value) -> Option<Archive> {
    let file = non_empty(v.get("archiveFileName"))?;
    let size = v.get("size").and_then(|s| s.as_str().and_then(|s| s.parse().ok()).or_else(|| s.as_u64()))?;
    // A plain file name only: it is joined onto the downloads folder.
    (!file.contains(['/', '\\']) && file != "..").then_some(Archive { file, size })
}

/// The archives installing `vendor:arch@version` downloads, from the package
/// indexes in `data`, minus tools already installed and archives already
/// cached whole. Only used to show a percentage, so a miss just means none.
pub fn planned_downloads(data: &Path, downloads: &Path, id: &str, version: &str) -> Vec<Archive> {
    let Some((vendor, arch)) = id.split('@').next().and_then(|i| i.split_once(':')) else { return Vec::new() };
    let indexes: Vec<Value> = std::fs::read_dir(data)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            name.starts_with("package_") && name.ends_with("index.json")
        })
        .filter_map(|e| serde_json::from_slice(&std::fs::read(e.path()).ok()?).ok())
        .collect();
    let packages = || indexes.iter().filter_map(|i| i.get("packages").and_then(Value::as_array)).flatten();
    let Some(platform) = packages()
        .filter(|p| p.get("name").and_then(Value::as_str) == Some(vendor))
        .filter_map(|p| p.get("platforms").and_then(Value::as_array))
        .flatten()
        .find(|p| p.get("architecture").and_then(Value::as_str) == Some(arch) && p.get("version").and_then(Value::as_str) == Some(version))
    else {
        return Vec::new();
    };
    let installed = |packager: &str, kind: &str, name: &str, ver: &str| data.join("packages").join(packager).join(kind).join(name).join(ver).is_dir();
    let mut out: Vec<Archive> = Vec::new();
    if !installed(vendor, "hardware", arch, version) {
        out.extend(archive(platform));
    }
    for dep in platform.get("toolsDependencies").and_then(Value::as_array).into_iter().flatten() {
        let (Some(packager), Some(name), Some(ver)) = (
            dep.get("packager").and_then(Value::as_str),
            dep.get("name").and_then(Value::as_str),
            dep.get("version").and_then(Value::as_str),
        ) else {
            continue;
        };
        if installed(packager, "tools", name, ver) {
            continue;
        }
        let tool = packages()
            .filter(|p| p.get("name").and_then(Value::as_str) == Some(packager))
            .filter_map(|p| p.get("tools").and_then(Value::as_array))
            .flatten()
            .find(|t| t.get("name").and_then(Value::as_str) == Some(name) && t.get("version").and_then(Value::as_str) == Some(ver));
        if let Some(a) = tool.and_then(|t| t.get("systems")).and_then(Value::as_array).and_then(|s| host_system(s)).and_then(archive) {
            out.push(a);
        }
    }
    let dir = downloads.join("packages");
    out.retain(|a| std::fs::metadata(dir.join(&a.file)).map_or(true, |m| m.len() != a.size));
    out.dedup_by(|a, b| a.file == b.file);
    out
}

/// Bytes of `planned` already on disk; arduino-cli writes each archive in place as it downloads.
pub fn downloaded(downloads: &Path, planned: &[Archive]) -> u64 {
    let dir = downloads.join("packages");
    planned.iter().map(|a| std::fs::metadata(dir.join(&a.file)).map_or(0, |m| m.len().min(a.size))).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_installed_boards() {
        let v = serde_json::json!({"boards": [
            {"name": "Arduino Uno", "fqbn": "arduino:avr:uno", "platform": {"metadata": {"id": "arduino:avr"}, "release": {"name": "Arduino AVR Boards"}}},
            {"name": "ESP32 Dev Module", "fqbn": "esp32:esp32:esp32", "platform": {"metadata": {"id": "esp32:esp32"}}},
            {"name": "Arduino Nano", "fqbn": "arduino:avr:nano", "platform": {"release": {"name": "Arduino AVR Boards"}}},
            {"name": "No fqbn"}
        ]});
        let got: Vec<String> = parse_boards(&v).into_iter().map(|b| b.fqbn).collect();
        assert_eq!(got, ["arduino:avr:nano", "arduino:avr:uno", "esp32:esp32:esp32"]);
        assert_eq!(parse_boards(&v)[2].platform, "esp32:esp32");
    }
    use serde_json::json;

    #[test]
    fn platforms_parse_from_core_search_json() {
        let v = json!({"platforms": [
            {"id": "esp32:esp32", "maintainer": "Espressif Systems", "installed_version": "", "latest_version": "3.3.12",
             "releases": {"3.3.12": {"name": "esp32", "boards": [{"name": "ESP32 Dev Module"}]}}},
            {"id": "arduino:avr", "maintainer": "Arduino", "installed_version": "1.8.6", "latest_version": "1.8.8",
             "releases": {"1.8.6": {"name": "old"}, "1.8.8": {"name": "Arduino AVR Boards", "boards": [{"name": "Arduino UNO"}, {"name": "Arduino Nano"}]}}},
            {"id": "Intel:arc32", "installed_version": "", "latest_version": "2.0.6", "deprecated": true, "releases": {}},
            {"installed_version": "1.0"}
        ]});
        let got = parse_platforms(&v);
        assert_eq!(got.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["arduino:avr", "esp32:esp32", "Intel:arc32"]);
        assert_eq!(got[0].name, "Arduino AVR Boards");
        assert_eq!(got[0].installed.as_deref(), Some("1.8.6"));
        assert_eq!(got[0].latest.as_deref(), Some("1.8.8"));
        assert_eq!(got[0].boards, ["Arduino UNO", "Arduino Nano"]);
        assert_eq!(got[1].installed, None);
        assert!(got[2].deprecated);
        assert_eq!(got[2].name, "Intel:arc32");
        assert!(parse_platforms(&json!({"error": "x"})).is_empty());
    }

    /// Real binary: `MAURF_TEST_ARDUINO_CLI=<path> cargo test embedded::arduino -- --ignored`.
    #[test]
    #[ignore]
    fn reads_a_real_arduino_cli() {
        let cli = PathBuf::from(std::env::var("MAURF_TEST_ARDUINO_CLI").expect("MAURF_TEST_ARDUINO_CLI"));
        assert!(version(&cli).unwrap().starts_with('1'));
        let dirs = dirs(&cli).unwrap();
        assert!(dirs.data.is_dir(), "{:?}", dirs.data);
        let all = search(&cli, &[]).unwrap();
        let avr = all.iter().find(|p| p.id == "arduino:avr").expect("arduino:avr in the index");
        assert_eq!(avr.name, "Arduino AVR Boards");
        assert!(avr.boards.iter().any(|b| b.contains("UNO")));
        // Sizing the progress bar from the real index.
        let mega = all.iter().find(|p| p.id == "arduino:megaavr").unwrap();
        let plan = planned_downloads(&dirs.data, &dirs.downloads, &mega.id, mega.latest.as_deref().unwrap());
        assert!(plan.iter().any(|a| a.file.contains("megaavr") && a.size > 0), "{plan:?}");
        if let Some(installed) = &avr.installed {
            assert!(planned_downloads(&dirs.data, &dirs.downloads, "arduino:avr", installed).is_empty());
        }
        let err = core_op(&cli, "uninstall", "nonexist:foo", &[], |_| {}).unwrap_err();
        assert!(err.contains("not found"), "{err}");
    }

    #[test]
    fn platform_ids_cannot_smuggle_flags() {
        for ok in ["arduino:avr", "esp32:esp32@3.3.12", "rp2040:rp2040", "arduino:mbed_rp2040@4.6.0-rc.1"] {
            assert!(valid_platform_id(ok), "{ok}");
        }
        for bad in ["", "avr", "--config-file=x:y", "-a:b", "a:b c", "a:b@", "a:b@--x y", "a:b/c", ":avr"] {
            assert!(!valid_platform_id(bad), "{bad}");
        }
    }

    #[test]
    fn errors_come_from_the_json_body() {
        let out = capture::Captured { stdout: br#"{"error": "Platform 'x:y' not found"}"#.to_vec(), exit_code: Some(7), ..Default::default() };
        assert_eq!(outcome(out).unwrap_err(), "Platform 'x:y' not found");
        let out = capture::Captured { stdout: br#"{"warnings": ["already latest"]}"#.to_vec(), exit_code: Some(0), ..Default::default() };
        assert_eq!(warnings(&outcome(out).unwrap()), ["already latest"]);
        let out = capture::Captured { stderr: b"boom".to_vec(), exit_code: Some(1), ..Default::default() };
        assert_eq!(outcome(out).unwrap_err(), "boom");
    }

    #[test]
    fn planned_downloads_skip_installed_and_cached_archives() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let host = if cfg!(windows) {
            "x86_64-mingw32"
        } else if cfg!(target_os = "macos") {
            "x86_64-apple-darwin"
        } else {
            "x86_64-pc-linux-gnu"
        };
        let index = json!({"packages": [{"name": "arduino",
            "platforms": [{"architecture": "avr", "version": "1.8.8", "archiveFileName": "avr-1.8.8.tar.bz2", "size": "7000",
                "toolsDependencies": [
                    {"packager": "arduino", "name": "avr-gcc", "version": "7.3"},
                    {"packager": "arduino", "name": "avrdude", "version": "8.0"},
                    {"packager": "arduino", "name": "ota", "version": "1.3"}]}],
            "tools": [
                {"name": "avr-gcc", "version": "7.3", "systems": [{"host": "i686-mingw32", "archiveFileName": "gcc32.zip", "size": "1"}, {"host": host, "archiveFileName": "gcc.zip", "size": "500"}]},
                {"name": "avrdude", "version": "8.0", "systems": [{"host": host, "archiveFileName": "dude.zip", "size": "300"}]},
                {"name": "ota", "version": "1.3", "systems": [{"host": "all", "archiveFileName": "../evil", "size": "9"}]}]}]});
        std::fs::write(data.join("package_index.json"), index.to_string()).unwrap();
        let downloads = data.join("staging");
        std::fs::create_dir_all(downloads.join("packages")).unwrap();
        std::fs::create_dir_all(data.join("packages/arduino/tools/avrdude/8.0")).unwrap();

        let plan = planned_downloads(data, &downloads, "arduino:avr", "1.8.8");
        assert_eq!(plan, [Archive { file: "avr-1.8.8.tar.bz2".into(), size: 7000 }, Archive { file: "gcc.zip".into(), size: 500 }]);

        std::fs::write(downloads.join("packages/gcc.zip"), vec![0u8; 200]).unwrap();
        assert_eq!(downloaded(&downloads, &plan), 200);
        std::fs::write(downloads.join("packages/gcc.zip"), vec![0u8; 500]).unwrap();
        assert_eq!(planned_downloads(data, &downloads, "arduino:avr", "1.8.8").len(), 1);
        assert!(planned_downloads(data, &downloads, "arduino:avr", "9.9.9").is_empty());
    }
}
