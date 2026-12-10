//! Libraries of the open project. A sketch (or no project) uses arduino-cli's
//! library index; a PlatformIO project keeps its libraries in platformio.ini
//! `lib_deps`, changed only through `pio pkg`, and is searched in the registry
//! `pio pkg search` reads. Nothing here is logged: sketches hold passwords.

use std::collections::BTreeSet;
use std::path::Path;
use std::process::Command;
use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde::Serialize;
use serde_json::Value;

use super::arduino;
use crate::modules::proc::capture::{self, Killer, Limits, Tap};

const SEARCH_LIMIT: usize = 150;
const QUICK: Duration = Duration::from_secs(60);
const INSTALL: Duration = Duration::from_secs(30 * 60);
const PIO_LIMITS: Limits = Limits { stdout: 4 << 20, stderr: 4 << 20, stop_on_stdout_cap: false };
const REGISTRY: &str = "https://api.registry.platformio.org/v3";
/// Folders never scanned for `#include`s.
const SKIP: [&str; 6] = [".git", ".pio", "target", "build", "node_modules", ".vscode"];

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub name: String,
    /// PlatformIO registry owner ("bblanchon"); None for the Arduino index.
    pub owner: Option<String>,
    pub author: String,
    pub sentence: String,
    pub website: Option<String>,
    pub latest: Option<String>,
    pub installed: Option<String>,
    /// "user"; "platform" or "builtin" when it ships with a core and cannot be removed.
    pub location: Option<String>,
    /// The lib_deps entry of a PlatformIO library.
    pub spec: Option<String>,
    /// The open project includes one of its headers (or lists it in lib_deps).
    pub used: bool,
    #[serde(skip)]
    pub includes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dep {
    pub name: String,
    pub version: String,
    /// The version already installed, when it differs from the one needed.
    pub installed: Option<String>,
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// "Benoit Blanchon <blog.benoitblanchon.fr>" -> "Benoit Blanchon".
fn person(raw: Option<String>) -> String {
    raw.unwrap_or_default().split('<').next().unwrap_or_default().trim().trim_end_matches(',').to_string()
}

// ---------------------------------------------------------------- arduino-cli

/// Library names and versions go to arduino-cli as single arguments; nothing that reads as a flag.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with(['-', ' '])
        && name.chars().all(|c| c.is_alphanumeric() || " _.-+()&'".contains(c))
}

pub fn valid_version(version: &str) -> bool {
    !version.is_empty() && version.len() <= 64 && !version.starts_with('-') && version.chars().all(|c| c.is_ascii_alphanumeric() || "._-+".contains(c))
}

/// `lib search --format json --omit-releases-details`.
pub fn parse_search(v: &Value) -> Vec<Library> {
    v.get("libraries")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|l| {
            let latest = l.get("latest").unwrap_or(&Value::Null);
            Some(Library {
                name: text(l, "name")?,
                author: person(text(latest, "author")),
                sentence: text(latest, "sentence").unwrap_or_default(),
                website: text(latest, "website"),
                latest: text(latest, "version"),
                includes: string_list(latest.get("provides_includes")),
                ..Library::default()
            })
        })
        .collect()
}

fn string_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

/// `lib list --format json`: the library as installed, and the index's newest release.
pub fn parse_installed(v: &Value) -> Vec<Library> {
    v.get("installed_libraries")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let l = entry.get("library")?;
            let location = match text(l, "location").as_deref() {
                Some("user") => "user",
                Some("platform" | "ref-platform") => "platform",
                _ => "builtin",
            };
            Some(Library {
                name: text(l, "name")?,
                author: person(text(l, "author")),
                sentence: text(l, "sentence").unwrap_or_default(),
                website: text(l, "website"),
                installed: text(l, "version"),
                latest: entry.get("release").and_then(|r| text(r, "version")),
                location: Some(location.into()),
                includes: string_list(l.get("provides_includes")),
                ..Library::default()
            })
        })
        .collect()
}

/// `lib deps --format json`: what `name` needs that is missing or at another version.
pub fn parse_deps(v: &Value, name: &str) -> Vec<Dep> {
    v.get("dependencies")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|d| {
            let dep = Dep { name: text(d, "name")?, version: text(d, "version_required")?, installed: text(d, "version_installed") };
            (dep.name != name && dep.installed.as_deref() != Some(dep.version.as_str())).then_some(dep)
        })
        .collect()
}

/// Exact name first, then names starting with or containing the query; index order otherwise.
fn rank(list: &mut Vec<Library>, query: &str) {
    let q = query.trim().to_lowercase();
    list.sort_by_cached_key(|l| {
        let n = l.name.to_lowercase();
        if n == q {
            0
        } else if n.starts_with(&q) {
            1
        } else if n.contains(&q) {
            2
        } else {
            3
        }
    });
    list.truncate(SEARCH_LIMIT);
}

/// A search term arduino-cli cannot take for a flag.
fn term(query: &str) -> String {
    query.split_whitespace().map(|t| t.trim_start_matches('-')).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Libraries for a missing header: those that declare it, then those named like it.
fn header_terms(header: &str) -> (String, String) {
    let file = header.rsplit(['/', '\\']).next().unwrap_or(header);
    let stem = file.rsplit_once('.').map_or(file, |(s, _)| s);
    (format!("provides:{}", term(file)), term(&stem.replace(['_', '-'], " ")))
}

pub fn arduino_search(cli: &Path, query: &str, header: bool) -> Result<Vec<Library>, String> {
    let run = |q: &str| {
        let mut args = vec!["lib", "search", "--omit-releases-details"];
        if !q.is_empty() {
            args.push(q);
        }
        arduino::run_json(&mut arduino::command(cli, &args, &[]), QUICK).map(|v| parse_search(&v))
    };
    if !header {
        let mut list = run(&term(query))?;
        rank(&mut list, query);
        return Ok(list);
    }
    let (provides, stem) = header_terms(query);
    let mut list = run(&provides)?;
    let mut named = if stem.is_empty() { Vec::new() } else { run(&stem)? };
    rank(&mut named, &stem);
    for l in named {
        if !list.iter().any(|x| x.name == l.name) {
            list.push(l);
        }
    }
    list.truncate(SEARCH_LIMIT);
    Ok(list)
}

/// Installed user libraries, plus the ones bundled with the board's core when a board is chosen.
pub fn arduino_installed(cli: &Path, fqbn: Option<&str>) -> Result<Vec<Library>, String> {
    let mut args = vec!["lib", "list"];
    if let Some(fqbn) = fqbn {
        args.extend(["--all", "--fqbn", fqbn]);
    }
    arduino::run_json(&mut arduino::command(cli, &args, &[]), QUICK).map(|v| parse_installed(&v))
}

pub fn arduino_deps(cli: &Path, name: &str, version: Option<&str>) -> Result<Vec<Dep>, String> {
    let spec = match version {
        Some(v) => format!("{name}@{v}"),
        None => name.to_string(),
    };
    arduino::run_json(&mut arduino::command(cli, &["lib", "deps", &spec], &[]), QUICK).map(|v| parse_deps(&v, name))
}

/// install (with or without dependencies), update to the newest release, or remove.
pub fn arduino_op(cli: &Path, action: &str, name: &str, version: Option<&str>, deps: bool, on_spawn: impl FnOnce(Killer)) -> Result<Vec<String>, String> {
    if !valid_name(name) || version.is_some_and(|v| !valid_version(v)) {
        return Err("Not a valid library name or version.".into());
    }
    let spec = match version {
        Some(v) => format!("{name}@{v}"),
        None => name.to_string(),
    };
    let mut args = match action {
        "install" => vec!["lib", "install", spec.as_str()],
        "update" => vec!["lib", "upgrade", name],
        "remove" => vec!["lib", "uninstall", name],
        _ => return Err(format!("unknown library action {action}")),
    };
    if action == "install" && !deps {
        args.push("--no-deps");
    }
    arduino::run_json_cancellable(&mut arduino::command(cli, &args, &[]), INSTALL, on_spawn).map(|v| arduino::warnings(&v))
}

/// A library from a .zip; arduino-cli allows that only with its "unsafe install" switch on.
pub fn arduino_zip(cli: &Path, zip: &Path, on_spawn: impl FnOnce(Killer)) -> Result<Vec<String>, String> {
    let zip_ok = zip.is_file() && zip.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip"));
    if !zip_ok {
        return Err("Pick a library .zip file.".into());
    }
    let path = zip.to_string_lossy();
    let mut cmd = arduino::command(cli, &["lib", "install", "--zip-path", &path], &[]);
    cmd.env("ARDUINO_LIBRARY_ENABLE_UNSAFE_INSTALL", "true");
    arduino::run_json_cancellable(&mut cmd, INSTALL, on_spawn).map(|v| arduino::warnings(&v))
}

// ---------------------------------------------------------------- used by the project

static INCLUDE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)^[ \t]*#[ \t]*include[ \t]*[<"]([^>"\n]+)[>"]"#).expect("include pattern"));

/// File names of every header the project's sources include.
pub fn project_includes(root: &Path) -> BTreeSet<String> {
    let walk = ignore::WalkBuilder::new(root)
        .hidden(false)
        .max_depth(Some(6))
        .filter_entry(|e| !e.file_name().to_str().is_some_and(|n| SKIP.contains(&n)))
        .build();
    let mut out = BTreeSet::new();
    let sources = walk.filter_map(Result::ok).filter(|e| {
        e.file_type().is_some_and(|t| t.is_file())
            && e.path().extension().and_then(|x| x.to_str()).is_some_and(|x| ["ino", "pde", "c", "cpp", "cc", "h", "hpp"].contains(&x.to_ascii_lowercase().as_str()))
    });
    for e in sources.take(2000) {
        if e.metadata().is_ok_and(|m| m.len() > 1 << 20) {
            continue;
        }
        let Ok(src) = std::fs::read_to_string(e.path()) else { continue };
        for c in INCLUDE.captures_iter(&src) {
            let file = c[1].rsplit(['/', '\\']).next().unwrap_or_default().trim().to_lowercase();
            out.insert(file);
        }
    }
    out
}

/// gcc's "Foo.h: No such file or directory" and clang's "'Foo.h' file not found".
static MISSING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:([\w./+-]+\.(?:h|hh|hpp|hxx)):\s*No such file or directory|'([\w./+-]+\.(?:h|hh|hpp|hxx))' file not found)").expect("missing header pattern")
});

/// Headers a failed build could not find, in order, for "find the library that provides it".
pub fn missing_headers(problems: &[crate::modules::shell::diagnose::Problem]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in problems.iter().flat_map(|p| MISSING.captures_iter(&p.message)) {
        let header = c.get(1).or_else(|| c.get(2)).map_or("", |m| m.as_str()).to_string();
        if !out.contains(&header) {
            out.push(header);
        }
    }
    out
}

/// Marks the libraries providing an included header; used ones first.
pub fn mark_used(libs: &mut [Library], includes: &BTreeSet<String>) {
    for l in libs.iter_mut() {
        l.used = l.includes.iter().any(|h| includes.contains(&h.to_lowercase()));
    }
    libs.sort_by_cached_key(|l| (!l.used, l.location.as_deref() != Some("user"), l.name.to_lowercase()));
}

/// Shows search results as installed when they are.
pub fn merge_installed(results: &mut [Library], installed: &[Library]) {
    for r in results.iter_mut() {
        let same = |i: &&Library| i.name.eq_ignore_ascii_case(&r.name) && (r.owner.is_none() || i.owner.is_none() || i.owner == r.owner);
        if let Some(i) = installed.iter().find(same) {
            r.installed = i.installed.clone();
            r.location = i.location.clone();
            r.spec = i.spec.clone();
            r.used = i.used;
        }
    }
}

// ---------------------------------------------------------------- PlatformIO

/// `lib_deps` of `env` (with `[env]`'s), one entry per item.
// shortcut: `${section.key}` interpolations are skipped, not expanded; expand them when projects using them ask.
pub fn lib_deps(ini: &str, env: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in super::build::pio_values(ini, env, &["lib_deps"]).lines() {
        let line = line.find(" ;").map_or(line, |i| &line[..i]);
        for item in line.split(',').map(str::trim).filter(|s| !s.is_empty() && !s.starts_with("${")) {
            if !out.iter().any(|o| o == item) {
                out.push(item.to_string());
            }
        }
    }
    out
}

/// Owner and name of a lib_deps entry: "owner/Name@^1.0", "Name", "Name=https://…", or a URL.
pub fn parse_spec(spec: &str) -> (Option<String>, String) {
    let s = spec.trim();
    if let Some((name, source)) = s.split_once('=') {
        if source.contains("://") && !name.contains("://") {
            return (None, name.trim().to_string());
        }
    }
    if s.contains("://") || s.ends_with(".git") {
        let path = s.split(['#', '?']).next().unwrap_or(s).trim_end_matches('/');
        let last = path.rsplit(['/', '\\']).next().unwrap_or(path);
        let name = [".git", ".zip", ".tar.gz", ".tgz"].iter().fold(last, |n, ext| n.strip_suffix(ext).unwrap_or(n));
        return (None, name.to_string());
    }
    let base = s.split('@').next().unwrap_or(s).trim();
    match base.split_once('/') {
        Some((owner, name)) => (Some(owner.trim().to_string()), name.trim().to_string()),
        None => (None, base.to_string()),
    }
}

/// Name, owner and version of each library PlatformIO installed for `env` (its `.piopm` files).
fn pio_versions(root: &Path, env: &str) -> Vec<(String, Option<String>, String)> {
    let dir = root.join(".pio").join("libdeps").join(env);
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let v: Value = serde_json::from_slice(&std::fs::read(e.path().join(".piopm")).ok()?).ok()?;
            Some((text(&v, "name")?, v.get("spec").and_then(|s| text(s, "owner")), text(&v, "version")?))
        })
        .collect()
}

/// The project's lib_deps, each with the version installed for `env`.
pub fn pio_installed(root: &Path, env: &str) -> Vec<Library> {
    let ini = std::fs::read_to_string(root.join("platformio.ini")).unwrap_or_default();
    let versions = pio_versions(root, env);
    lib_deps(&ini, env)
        .into_iter()
        .map(|spec| {
            let (owner, name) = parse_spec(&spec);
            let installed = versions
                .iter()
                .find(|(n, o, _)| n.eq_ignore_ascii_case(&name) && (owner.is_none() || o.as_deref().is_some_and(|o| owner.as_deref().is_some_and(|w| w.eq_ignore_ascii_case(o)))))
                .map(|(_, _, v)| v.clone());
            Library { author: owner.clone().unwrap_or_default(), name, owner, installed, location: Some("user".into()), spec: Some(spec), used: true, ..Library::default() }
        })
        .collect()
}

fn client() -> Result<reqwest::Client, String> {
    crate::modules::net::ensure_crypto_provider();
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("Maurf/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

async fn registry_json(client: &reqwest::Client, url: reqwest::Url) -> Result<Value, String> {
    let r = client.get(url).send().await.and_then(|r| r.error_for_status()).map_err(|e| format!("The PlatformIO registry did not answer: {e}"))?;
    r.json().await.map_err(|_| "The PlatformIO registry sent an unexpected answer.".into())
}

/// One registry package (search item or package page) as a library.
fn registry_library(v: &Value) -> Option<Library> {
    let owner = v.pointer("/owner/username").and_then(Value::as_str).map(str::to_string);
    Some(Library {
        name: text(v, "name")?,
        author: owner.clone().unwrap_or_default(),
        owner,
        sentence: text(v, "description").unwrap_or_default(),
        website: text(v, "homepage").or_else(|| text(v, "repository_url")),
        latest: v.pointer("/version/name").and_then(Value::as_str).map(str::to_string),
        ..Library::default()
    })
}

pub fn parse_registry_search(v: &Value) -> Vec<Library> {
    v.get("items").and_then(Value::as_array).into_iter().flatten().filter_map(registry_library).collect()
}

pub async fn pio_search(query: &str, header: bool) -> Result<Vec<Library>, String> {
    let mut url = reqwest::Url::parse(&format!("{REGISTRY}/search")).map_err(|e| e.to_string())?;
    let q = if header { format!("header:{} type:library", query.trim()) } else { format!("{} type:library", query.trim()) };
    url.query_pairs_mut().append_pair("query", &q).append_pair("page", "1").append_pair("limit", "50");
    Ok(parse_registry_search(&registry_json(&client()?, url).await?))
}

/// Fills in the newest version and description of registry libraries; best effort.
pub async fn pio_latest(libs: &mut [Library]) {
    let Ok(client) = client() else { return };
    let lookups: Vec<_> = libs.iter().map(|l| {
        let client = client.clone();
        let url = l.owner.as_ref().and_then(|owner| {
            let mut url = reqwest::Url::parse(&format!("{REGISTRY}/packages")).ok()?;
            url.path_segments_mut().ok()?.extend([owner.as_str(), "library", l.name.as_str()]);
            Some(url)
        });
        async move {
            match url {
                Some(url) => registry_json(&client, url).await.ok().as_ref().and_then(registry_library),
                None => None,
            }
        }
    }).collect();
    for (l, found) in libs.iter_mut().zip(futures_util::future::join_all(lookups).await) {
        if let Some(found) = found {
            l.latest = found.latest;
            l.sentence = found.sentence;
            l.website = found.website;
        }
    }
}

/// A lib_deps entry pio may take: no flag, no line break, no shell needed.
pub fn valid_spec(spec: &str) -> bool {
    !spec.trim().is_empty() && spec.len() <= 512 && !spec.trim_start().starts_with('-') && !spec.chars().any(char::is_control)
}

/// `pio pkg install|uninstall -e ENV -l SPEC`; pio edits lib_deps itself.
pub fn pio_op(pio: &Path, root: &Path, env: &str, action: &str, spec: &str, on_spawn: impl FnOnce(Killer)) -> Result<(), String> {
    if !super::choice::valid(env) || !valid_spec(spec) {
        return Err("Not a valid library or environment.".into());
    }
    let verb = match action {
        "install" | "update" => "install",
        "remove" => "uninstall",
        _ => return Err(format!("unknown library action {action}")),
    };
    let mut cmd = Command::new(pio);
    cmd.args(["pkg", verb, "-e", env, "-l", spec])
        .current_dir(root)
        .envs(crate::modules::lsp::env::server_env_overlay())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PLATFORMIO_DISABLE_PROGRESSBAR", "true")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    crate::modules::proc::hide_console(&mut cmd);
    let tap: Tap = std::sync::Arc::new(|_: &[u8]| {});
    let out = capture::run_tree(&mut cmd, INSTALL, PIO_LIMITS, tap, on_spawn).map_err(|e| format!("Could not run PlatformIO: {e}"))?;
    if out.exit_code == Some(0) {
        return Ok(());
    }
    let all = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let reason = all.lines().rev().find(|l| l.contains("Error")).or_else(|| all.lines().rev().find(|l| !l.trim().is_empty()));
    Err(super::build::redact(reason.unwrap_or("PlatformIO failed (it may have been cancelled)").trim()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn search_results_rank_exact_names_first() {
        let v = json!({"libraries": [
            {"name": "EasyJson", "latest": {"author": "x <a@b.c>", "version": "1.0", "sentence": "s"}},
            {"name": "ArduinoJson", "latest": {"author": "Benoit Blanchon <blog.benoitblanchon.fr>", "version": "7.4.3", "website": "https://arduinojson.org"}},
            {"name": "ArduinoJson Extras", "latest": {"version": "0.1", "provides_includes": ["ArduinoJsonX.h"]}},
            {"latest": {}}
        ]});
        let mut list = parse_search(&v);
        rank(&mut list, "arduinojson");
        assert_eq!(list.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(), ["ArduinoJson", "ArduinoJson Extras", "EasyJson"]);
        assert_eq!(list[0].author, "Benoit Blanchon");
        assert_eq!(list[0].latest.as_deref(), Some("7.4.3"));
        assert_eq!(list[1].includes, ["ArduinoJsonX.h"]);
    }

    #[test]
    fn installed_libraries_know_location_and_updates() {
        let v = json!({"installed_libraries": [
            {"library": {"name": "Adafruit GFX Library", "author": "Adafruit", "version": "1.11.0", "location": "user", "provides_includes": ["Adafruit_GFX.h"]}, "release": {"version": "2.0.0"}},
            {"library": {"name": "WiFi", "version": "3.3.7", "location": "platform", "provides_includes": ["WiFi.h"]}},
            {"library": {"name": "Servo", "version": "1.2", "location": "ide_builtin"}}
        ]});
        let mut libs = parse_installed(&v);
        assert_eq!(libs[0].installed.as_deref(), Some("1.11.0"));
        assert_eq!(libs[0].latest.as_deref(), Some("2.0.0"));
        assert_eq!(libs[1].location.as_deref(), Some("platform"));
        assert_eq!(libs[2].location.as_deref(), Some("builtin"));
        mark_used(&mut libs, &BTreeSet::from(["wifi.h".to_string()]));
        assert_eq!((libs[0].name.as_str(), libs[0].used), ("WiFi", true));
        assert!(!libs[1].used);
    }

    #[test]
    fn deps_list_only_what_is_missing_or_different() {
        let v = json!({"dependencies": [
            {"name": "Adafruit BusIO", "version_required": "1.17.4"},
            {"name": "Adafruit GFX Library", "version_required": "2.0.0", "version_installed": "1.11.0"},
            {"name": "Done", "version_required": "1.0", "version_installed": "1.0"},
            {"name": "Adafruit SSD1306", "version_required": "2.5.18"}
        ]});
        let deps = parse_deps(&v, "Adafruit SSD1306");
        assert_eq!(deps.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), ["Adafruit BusIO", "Adafruit GFX Library"]);
        assert_eq!(deps[1].installed.as_deref(), Some("1.11.0"));
    }

    #[test]
    fn names_and_terms_cannot_smuggle_flags() {
        for ok in ["ArduinoJson", "Adafruit SSD1306", "DHT sensor library", "ESP8266 and ESP32 OLED driver for SSD1306 displays", "U8g2"] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", "-x", "--config-file=x", "a\nb", "a;b", "a/b"] {
            assert!(!valid_name(bad), "{bad}");
        }
        assert!(valid_version("2.5.18") && valid_version("1.0.0-rc.1") && !valid_version("--x") && !valid_version("1 2"));
        assert_eq!(term("--help  wifi -x"), "help wifi x");
        assert_eq!(header_terms("Adafruit_SSD1306.h"), ("provides:Adafruit_SSD1306.h".into(), "Adafruit SSD1306".into()));
        assert_eq!(header_terms("utility/-x.h").0, "provides:x.h");
    }

    #[test]
    fn missing_headers_come_from_build_problems() {
        let p = |message: &str| crate::modules::shell::diagnose::Problem { file: "a.ino".into(), line: 1, column: None, severity: "error", message: message.into(), source: "x" };
        let problems = [
            p("Adafruit_SSD1306.h: No such file or directory"),
            p("fatal error: utility/Foo.hpp: No such file or directory"),
            p("'DHT.h' file not found"),
            p("Adafruit_SSD1306.h: No such file or directory"),
            p("expected ';' before 'void'"),
        ];
        assert_eq!(missing_headers(&problems), ["Adafruit_SSD1306.h", "utility/Foo.hpp", "DHT.h"]);
    }

    #[test]
    fn finds_included_headers() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("a.ino"), "#include <WiFi.h>\n  # include \"lib/Adafruit_GFX.h\"\n// #include <No.h> is a comment line\n").unwrap();
        std::fs::create_dir(tmp.path().join(".pio")).unwrap();
        std::fs::write(tmp.path().join(".pio/x.h"), "#include <Hidden.h>").unwrap();
        let got = project_includes(tmp.path());
        assert_eq!(got.into_iter().collect::<Vec<_>>(), ["adafruit_gfx.h", "wifi.h"]);
    }

    #[test]
    fn reads_lib_deps_and_their_specs() {
        let ini = "[env]\nlib_deps = common/Shared\n[env:uno]\nlib_deps =\n  bblanchon/ArduinoJson@^7.4.3\n  adafruit/Adafruit SSD1306 @ ^2.5.18 ; display\n  Servo, https://github.com/me/MyLib.git#v1\n  ${common.lib_deps}\n[env:other]\nlib_deps = x/Y\n";
        let deps = lib_deps(ini, "uno");
        assert_eq!(deps, ["common/Shared", "bblanchon/ArduinoJson@^7.4.3", "adafruit/Adafruit SSD1306 @ ^2.5.18", "Servo", "https://github.com/me/MyLib.git#v1"]);
        assert_eq!(parse_spec(&deps[2]), (Some("adafruit".into()), "Adafruit SSD1306".into()));
        assert_eq!(parse_spec("Servo"), (None, "Servo".into()));
        assert_eq!(parse_spec(&deps[4]), (None, "MyLib".into()));
        assert_eq!(parse_spec("Foo=https://x.example/foo.zip"), (None, "Foo".into()));
        assert_eq!(parse_spec("file://C:/libs/Bar.zip"), (None, "Bar".into()));
        assert!(valid_spec("owner/A B@^1") && !valid_spec("-e x") && !valid_spec("a\nb") && !valid_spec(" "));
    }

    #[test]
    fn pio_installed_versions_come_from_piopm() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::write(root.join("platformio.ini"), "[env:uno]\nlib_deps = bblanchon/ArduinoJson@^7.4.0\n  Servo\n").unwrap();
        let lib = root.join(".pio/libdeps/uno/ArduinoJson");
        std::fs::create_dir_all(&lib).unwrap();
        std::fs::write(lib.join(".piopm"), r#"{"type": "library", "name": "ArduinoJson", "version": "7.4.3", "spec": {"owner": "bblanchon", "id": 64, "name": "ArduinoJson"}}"#).unwrap();
        let libs = pio_installed(root, "uno");
        assert_eq!(libs.len(), 2);
        assert_eq!((libs[0].owner.as_deref(), libs[0].installed.as_deref(), libs[0].used), (Some("bblanchon"), Some("7.4.3"), true));
        assert_eq!(libs[1].installed, None);
        let mut found = vec![Library { name: "ArduinoJson".into(), owner: Some("bblanchon".into()), ..Library::default() }];
        merge_installed(&mut found, &libs);
        assert_eq!(found[0].spec.as_deref(), Some("bblanchon/ArduinoJson@^7.4.0"));
    }

    #[test]
    fn registry_search_items_parse() {
        let v = json!({"items": [{"name": "ArduinoJson", "owner": {"username": "bblanchon"}, "description": "JSON", "version": {"name": "7.4.3"}}, {"owner": {}}]});
        let got = parse_registry_search(&v);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].owner.as_deref(), got[0].latest.as_deref()), (Some("bblanchon"), Some("7.4.3")));
    }

    /// `MAURF_TEST_PIO=<pio exe> cargo test real_pio -- --ignored` (set PLATFORMIO_CORE_DIR to a scratch folder).
    #[test]
    #[ignore]
    fn real_pio_lib_deps_round_trip() {
        let pio = std::path::PathBuf::from(std::env::var("MAURF_TEST_PIO").expect("MAURF_TEST_PIO"));
        let found = tauri::async_runtime::block_on(pio_search("ArduinoJson", false)).unwrap();
        let json = found.iter().find(|l| l.owner.as_deref() == Some("bblanchon") && l.name == "ArduinoJson").expect("ArduinoJson in the registry");
        let by_header = tauri::async_runtime::block_on(pio_search("Adafruit_SSD1306.h", true)).unwrap();
        assert!(by_header.iter().any(|l| l.name == "Adafruit SSD1306"));
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::write(root.join("platformio.ini"), "[env:uno]\nplatform = atmelavr\nboard = uno\nframework = arduino\n").unwrap();
        let spec = format!("bblanchon/ArduinoJson@^{}", json.latest.as_deref().unwrap());
        pio_op(&pio, root, "uno", "install", &spec, |_| {}).unwrap();
        let mut libs = pio_installed(root, "uno");
        assert_eq!((libs[0].spec.as_deref(), libs[0].installed.as_deref()), (Some(spec.as_str()), json.latest.as_deref()));
        tauri::async_runtime::block_on(pio_latest(&mut libs));
        assert_eq!(libs[0].latest, json.latest);
        pio_op(&pio, root, "uno", "remove", &spec, |_| {}).unwrap();
        assert!(pio_installed(root, "uno").is_empty());
        let err = pio_op(&pio, root, "uno", "install", "nonexistent-owner-zz/NoSuchLib", |_| {}).unwrap_err();
        assert!(err.contains("Error"), "{err}");
    }

    /// `MAURF_TEST_ARDUINO_CLI=<exe> cargo test embedded::library -- --ignored` (set ARDUINO_DIRECTORIES_DATA/USER to scratch folders).
    #[test]
    #[ignore]
    fn real_arduino_cli_library_round_trip() {
        let cli = std::path::PathBuf::from(std::env::var("MAURF_TEST_ARDUINO_CLI").expect("MAURF_TEST_ARDUINO_CLI"));
        let found = arduino_search(&cli, "ArduinoJson", false).unwrap();
        assert_eq!(found[0].name, "ArduinoJson");
        let by_header = arduino_search(&cli, "Adafruit_SSD1306.h", true).unwrap();
        assert!(by_header.iter().take(5).any(|l| l.name == "Adafruit SSD1306"), "{:?}", by_header.iter().map(|l| &l.name).take(5).collect::<Vec<_>>());
        let deps = arduino_deps(&cli, "Adafruit SSD1306", None).unwrap();
        assert!(deps.iter().any(|d| d.name == "Adafruit GFX Library"));
        arduino_op(&cli, "install", "ArduinoJson", Some("7.0.0"), false, |_| {}).unwrap();
        let installed = arduino_installed(&cli, None).unwrap();
        let json = installed.iter().find(|l| l.name == "ArduinoJson").unwrap();
        assert_eq!(json.installed.as_deref(), Some("7.0.0"));
        assert_ne!(json.latest, json.installed);
        arduino_op(&cli, "update", "ArduinoJson", None, true, |_| {}).unwrap();
        arduino_op(&cli, "remove", "ArduinoJson", None, true, |_| {}).unwrap();
        assert!(!arduino_installed(&cli, None).unwrap().iter().any(|l| l.name == "ArduinoJson"));
    }
}
