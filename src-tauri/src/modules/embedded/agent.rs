//! The AI agent's tools for the open firmware project: compile, upload, serial
//! and libraries; the facts about the board it is given; and the shell commands
//! it may never run. Uploads, serial writes and library installs run only with
//! the user's approval, which the approval card records here: the agent has no
//! way to grant it to itself.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::secrets::redact;
use super::{build, choice, library, lock, ports, serial, EmbeddedProject, EmbeddedState};
use crate::modules::agent_guard::{self, Assessment, RiskKind};
use crate::modules::fs::blocking;
use crate::modules::shell::diagnose::Problem;

/// The same build or upload error this many times in a row ends the task's attempts.
const SAME_ERROR_LIMIT: u32 = 3;
/// Failed builds and uploads in one task before it stops to ask.
const FAILURE_LIMIT: u32 = 8;
/// Uploads in one task before it stops to ask.
const UPLOAD_LIMIT: u32 = 6;
const MAX_PROBLEMS: usize = 25;
const MAX_LIBRARIES: usize = 30;
const MAX_SERIAL_TEXT: usize = 1024;
const MAX_WAIT: u64 = 120;
const FACTS_TTL: Duration = Duration::from_secs(600);
/// Tasks whose grants and attempt counts are kept; older tasks are over.
const RECENT_TASKS: usize = 16;

const NO_PORT: &str = "No port is selected. Ask the user to plug in the board and pick its port in the editor toolbar.";
const NO_BOARD: &str = "No board is selected. Ask the user to pick the board in the editor toolbar.";
const NOT_APPROVED: &str = "Not run: this needs the user's approval and they have not given it. Do not try it another way.";
const CHIP_REFUSED: &str = "Refused: this can erase or brick the chip (bootloader, fuses, eFuses, lock bits or a full chip erase). Maurf never lets the agent do that; if it is really needed, tell the user how to do it themselves.";
const UPLOAD_REFUSED: &str = "Refused: uploading from the shell skips the user's approval. Use the upload tool: it shows the user the board and port and asks first.";

#[derive(Default)]
pub struct AgentState {
    /// Calls the user approved: tool call id → what they approved.
    tickets: Mutex<HashMap<String, Vec<String>>>,
    /// "Approve for this task".
    grants: Mutex<Recent<HashSet<String>>>,
    loops: Mutex<Recent<Loop>>,
    /// Running read_serial calls, by tool call id, so Stop ends them.
    reads: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// The board facts, for the project root and board they were read for.
    facts: Mutex<Option<(String, Instant, Facts)>>,
}

/// One entry per task, newest last.
struct Recent<T>(Vec<(String, T)>);

impl<T> Default for Recent<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T: Default> Recent<T> {
    fn entry(&mut self, task: &str) -> &mut T {
        match self.0.iter().position(|(t, _)| t == task) {
            Some(i) => {
                let e = self.0.remove(i);
                self.0.push(e);
            }
            None => {
                if self.0.len() >= RECENT_TASKS {
                    self.0.remove(0);
                }
                self.0.push((task.to_string(), T::default()));
            }
        }
        &mut self.0.last_mut().expect("just pushed").1
    }

    fn get(&self, task: &str) -> Option<&T> {
        self.0.iter().find(|(t, _)| t == task).map(|(_, v)| v)
    }
}

/// A task's build, upload and observe attempts.
#[derive(Default, Debug)]
struct Loop {
    last_error: Option<String>,
    repeats: u32,
    failures: u32,
    uploads: u32,
    last_crash: Option<String>,
    crash_repeats: u32,
    /// Why the task may not build or upload again.
    stopped: Option<String>,
    /// The first serial line after the last good upload.
    since_upload: Option<u64>,
}

impl Loop {
    /// Counts a build or upload; returns how often this error came in a row, or None when it went fine.
    fn record(&mut self, error: Option<String>) -> Option<u32> {
        let Some(error) = error else {
            (self.last_error, self.repeats) = (None, 0);
            return None;
        };
        self.failures += 1;
        self.repeats = if self.last_error.as_deref() == Some(&error) { self.repeats + 1 } else { 1 };
        self.last_error = Some(error);
        if self.repeats >= SAME_ERROR_LIMIT {
            self.stopped = Some(format!("STOP: the same error came back {} times in a row. Do not build or upload again in this task. Tell the user what you tried and what the error says, and ask how to go on.", self.repeats));
        } else if self.failures >= FAILURE_LIMIT {
            self.stopped = Some(format!("STOP: {} builds or uploads failed in this task. Do not try again. Tell the user where it stands and ask how to go on.", self.failures));
        }
        Some(self.repeats)
    }

    fn upload(&mut self) -> Result<(), String> {
        if self.uploads >= UPLOAD_LIMIT {
            let why = format!("STOP: {} uploads in this task already. Tell the user what you saw on the board and ask how to go on.", self.uploads);
            self.stopped = Some(why.clone());
            return Err(why);
        }
        self.uploads += 1;
        Ok(())
    }

    /// Counts a crash the board printed; the same one three times stops the task.
    fn crash(&mut self, signature: String) -> u32 {
        self.crash_repeats = if self.last_crash.as_deref() == Some(&signature) { self.crash_repeats + 1 } else { 1 };
        self.last_crash = Some(signature);
        if self.crash_repeats >= SAME_ERROR_LIMIT {
            self.stopped = Some(format!("STOP: the board crashed the same way {} times. Do not upload again in this task. Show the user the decoded crash and what you changed, and ask how to go on.", self.crash_repeats));
        }
        self.crash_repeats
    }
}

fn agent(app: &AppHandle) -> &AgentState {
    &app.state::<EmbeddedState>().inner().agent
}

fn stopped(app: &AppHandle, task: &str) -> Option<String> {
    lock(&agent(app).loops).get(task).and_then(|l| l.stopped.clone())
}

// ---------------------------------------------------------------- what the tools act on

struct Target {
    project: EmbeddedProject,
    root: String,
    /// FQBN for a sketch, environment for PlatformIO; None for Rust.
    board: Option<String>,
    port: Option<String>,
}

fn target(app: &AppHandle) -> Result<Target, String> {
    let project = super::open_project(app)?;
    let (config, root, yaml) = super::choice_place(app)?;
    let chosen = choice::get(&config, &root, yaml.as_deref());
    let board = match &project {
        EmbeddedProject::Arduino { .. } => chosen.board,
        EmbeddedProject::Platformio { .. } => super::pio_env(&config, &project),
        EmbeddedProject::Rust { .. } => None,
    };
    Ok(Target { project, root, board, port: chosen.port.filter(|p| !p.is_empty()) })
}

fn kind(project: &EmbeddedProject) -> &'static str {
    match project {
        EmbeddedProject::Arduino { .. } => "arduino",
        EmbeddedProject::Platformio { .. } => "platformio",
        EmbeddedProject::Rust { .. } => "rust",
    }
}

fn port_label(app: &AppHandle, port: &str) -> String {
    let ports = lock(&app.state::<EmbeddedState>().ports).clone();
    match ports.ports.iter().find(|p| ports::same_port(&p.address, port)) {
        Some(p) => match p.chip.map(str::to_string).or_else(|| p.product.clone()) {
            Some(about) => format!("{port} ({about})"),
            None => port.to_string(),
        },
        None => format!("{port} (not connected right now)"),
    }
}

fn board_label(t: &Target, f: &Facts) -> String {
    match (&t.project, t.board.as_deref()) {
        (EmbeddedProject::Rust { target, .. }, _) => format!("the Rust firmware ({})", target.as_deref().unwrap_or("host target")),
        (EmbeddedProject::Platformio { .. }, Some(env)) => match &f.board_name {
            Some(name) => format!("{name} (PlatformIO environment {env})"),
            None => format!("PlatformIO environment {env}"),
        },
        (_, Some(fqbn)) => match &f.board_name {
            Some(name) => format!("{name} ({fqbn})"),
            None => fqbn.to_string(),
        },
        (_, None) => "no board selected".into(),
    }
}

fn upload_key(t: &Target) -> String {
    format!("upload:{}:{}", t.port.as_deref().unwrap_or("auto"), t.board.as_deref().unwrap_or(""))
}

// ---------------------------------------------------------------- board facts

#[derive(Clone, Default, Debug)]
struct Facts {
    board_name: Option<String>,
    /// "arduino:avr 1.8.8", "espressif32 6.5.0".
    core: Option<String>,
    framework: Option<String>,
    mcu: Option<String>,
    /// avr, esp32, esp8266, ... (lowercase).
    arch: String,
    flash: Option<u64>,
    ram: Option<u64>,
    libraries: Vec<String>,
}

fn facts(app: &AppHandle, t: &Target) -> Facts {
    let key = format!("{}|{}", t.root, t.board.as_deref().unwrap_or(""));
    if let Some((k, at, f)) = lock(&agent(app).facts).as_ref() {
        if *k == key && at.elapsed() < FACTS_TTL {
            return f.clone();
        }
    }
    let f = match &t.project {
        EmbeddedProject::Arduino { .. } => arduino_facts(app, t),
        EmbeddedProject::Platformio { .. } => pio_facts(t),
        EmbeddedProject::Rust { target, .. } => rust_facts(target.as_deref()),
    };
    *lock(&agent(app).facts) = Some((key, Instant::now(), f.clone()));
    f
}

/// Libraries change: the next prompt reads the facts again.
pub fn forget_facts(app: &AppHandle) {
    *lock(&agent(app).facts) = None;
}

fn arduino_facts(app: &AppHandle, t: &Target) -> Facts {
    let mut f = Facts::default();
    let Some(fqbn) = t.board.as_deref() else { return f };
    f.arch = fqbn.split(':').nth(1).unwrap_or_default().to_lowercase();
    let Ok(cli) = super::cli_path(app) else { return f };
    let mut cmd = super::arduino::command(&cli, &["board", "details", "-b", fqbn, "--show-properties=expanded"], &[]);
    if let Ok(v) = super::arduino::run_json(&mut cmd, Duration::from_secs(30)) {
        board_details(&mut f, &v, fqbn);
    }
    if let Ok(mut libs) = library::arduino_installed(&cli, Some(fqbn)) {
        library::mark_used(&mut libs, &library::project_includes(Path::new(&t.root)));
        f.libraries = library_names(libs);
    }
    f
}

/// `board details --show-properties=expanded --format json`.
fn board_details(f: &mut Facts, v: &Value, fqbn: &str) {
    f.board_name = v.get("name").and_then(Value::as_str).map(str::to_string);
    let platform: Vec<&str> = fqbn.split(':').take(2).collect();
    f.core = v.get("version").and_then(Value::as_str).map(|ver| format!("{} {ver}", platform.join(":")));
    let props: Vec<&str> = v.get("build_properties").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let prop = |key: &str| props.iter().find_map(|p| p.strip_prefix(key)?.strip_prefix('=')).map(str::trim);
    f.mcu = prop("build.mcu").filter(|m| !m.is_empty()).map(str::to_string);
    f.flash = prop("upload.maximum_size").and_then(|s| s.parse().ok());
    f.ram = prop("upload.maximum_data_size").and_then(|s| s.parse().ok());
}

fn library_names(mut libs: Vec<library::Library>) -> Vec<String> {
    libs.retain(|l| l.used || l.location.as_deref() == Some("user"));
    libs.sort_by_key(|l| !l.used);
    libs.iter()
        .take(MAX_LIBRARIES)
        .map(|l| {
            let version = l.installed.as_deref().map(|v| format!(" {v}")).unwrap_or_default();
            format!("{}{version}{}", l.name, if l.used { " (used)" } else { "" })
        })
        .collect()
}

fn pio_core_dir() -> Option<PathBuf> {
    std::env::var_os("PLATFORMIO_CORE_DIR").map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".platformio")))
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// platformio.ini, and the installed platform's own board file.
fn pio_facts(t: &Target) -> Facts {
    let mut f = Facts::default();
    let Some(env) = t.board.as_deref() else { return f };
    let root = Path::new(&t.root);
    let ini = std::fs::read_to_string(root.join("platformio.ini")).unwrap_or_default();
    let value = |key: &str| build::pio_values(&ini, env, &[key]).lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string);
    f.framework = value("framework");
    // `espressif32`, `platformio/espressif32 @ 6.5.0`, or a Git URL.
    let platform = value("platform").map(|p| {
        let p = p.split('@').next().unwrap_or(&p).trim().trim_end_matches(".git").trim_end_matches('/');
        p.rsplit('/').next().unwrap_or(p).to_string()
    });
    let board = value("board");
    f.arch = match platform.as_deref() {
        Some("atmelavr" | "atmelmegaavr") => "avr".into(),
        Some("espressif32") => "esp32".into(),
        Some("espressif8266") => "esp8266".into(),
        Some(other) => other.to_lowercase(),
        None => String::new(),
    };
    if let (Some(core), Some(name)) = (pio_core_dir(), platform.as_deref().filter(|p| choice::valid(p))) {
        let dir = core.join("platforms").join(name);
        let version = read_json(&dir.join("platform.json")).and_then(|v| v.get("version").and_then(Value::as_str).map(str::to_string));
        f.core = Some(version.map_or_else(|| name.to_string(), |v| format!("{name} {v}")));
        if let Some(b) = board.as_deref().filter(|b| choice::valid(b)).and_then(|b| read_json(&dir.join("boards").join(format!("{b}.json")))) {
            f.board_name = b.get("name").and_then(Value::as_str).map(str::to_string);
            f.mcu = b.pointer("/build/mcu").and_then(Value::as_str).map(str::to_string);
            f.flash = b.pointer("/upload/maximum_size").and_then(Value::as_u64);
            f.ram = b.pointer("/upload/maximum_ram_size").and_then(Value::as_u64);
        }
    }
    f.board_name = f.board_name.or(board);
    f.libraries = library_names(library::pio_installed(root, env));
    f
}

fn rust_facts(target: Option<&str>) -> Facts {
    let target = target.unwrap_or_default();
    Facts {
        arch: if target.contains("esp32") { "esp32".into() } else if target.contains("avr") { "avr".into() } else { target.split('-').next().unwrap_or_default().to_string() },
        mcu: (!target.is_empty()).then(|| target.to_string()),
        ..Facts::default()
    }
}

fn guidance(arch: &str, ram: Option<u64>) -> &'static str {
    match arch {
        "avr" | "megaavr" => "This is a small AVR board. Keep constant strings in flash with F(\"...\") in print calls and PROGMEM for tables; avoid the String class and malloc/new (they fragment the little heap there is); use fixed-size char buffers and the smallest integer types that fit; check the RAM figure after each compile.",
        "esp32" | "esp8266" => "Never block loop() for long: use millis() timers instead of long delay() calls, and on an ESP8266 call yield() inside long loops so WiFi and the watchdog keep running. Keep WiFi credentials in secrets.h (git-ignored), never in the sketch.",
        _ if ram.is_some_and(|r| r <= 8 * 1024) => "RAM is small on this board: avoid dynamic allocation and the String class, keep constant data in flash, and check the RAM figure after each compile.",
        _ => "Check the flash and RAM figures after each compile.",
    }
}

const TOOL_RULES: &str = "Tools for this board: compile (structured errors, flash and RAM use), upload (the user approves it; shows board and port), read_serial (the last lines, or wait_for a pattern with a timeout), write_serial (the user approves it), list_boards_and_ports, search_library, install_library (the user approves it). Work in a loop: compile, fix the first error, compile again; upload once it builds and the user wants it on the board; then read_serial and check the board does what was asked. If the same error or crash comes back three times, stop and ask the user. Uploading from the shell (arduino-cli, pio, esptool, avrdude) is refused: use the upload tool. Burning a bootloader, writing fuses or eFuses and erasing the chip are never possible.\nSecrets in this project's files show as <REDACTED#n>: keep those markers exactly as they are when you edit; Maurf puts the real values back. Never ask the user to paste a password into the chat.";

fn context(app: &AppHandle) -> Option<String> {
    let t = target(app).ok()?;
    let f = facts(app, &t);
    let name = Path::new(&t.root).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut lines = vec![match &t.project {
        EmbeddedProject::Arduino { .. } => format!("Arduino sketch \"{name}\" at {}.", t.root),
        EmbeddedProject::Platformio { .. } => format!("PlatformIO project \"{name}\" at {}.", t.root),
        EmbeddedProject::Rust { runner, .. } => format!("Rust firmware project \"{name}\" at {}; runner: {}.", t.root, runner.as_deref().unwrap_or("none")),
    }];
    lines.push(match (&t.project, t.board.as_deref()) {
        (EmbeddedProject::Rust { .. }, _) => format!("Target: {}.", f.mcu.as_deref().unwrap_or("not set")),
        (_, None) => NO_BOARD.into(),
        (EmbeddedProject::Platformio { .. }, Some(env)) => format!("Environment: {env}; board: {}; framework: {}.", f.board_name.as_deref().unwrap_or("?"), f.framework.as_deref().unwrap_or("?")),
        (_, Some(fqbn)) => format!("Board: {} (FQBN {fqbn}).", f.board_name.as_deref().unwrap_or(fqbn)),
    });
    let mut chip = Vec::new();
    if let Some(core) = &f.core {
        chip.push(format!("core {core}"));
    }
    if let Some(mcu) = f.mcu.as_deref().filter(|_| !matches!(t.project, EmbeddedProject::Rust { .. })) {
        chip.push(format!("MCU {mcu}"));
    }
    if let Some(flash) = f.flash {
        chip.push(format!("flash {flash} bytes"));
    }
    if let Some(ram) = f.ram {
        chip.push(format!("RAM {ram} bytes"));
    }
    if !chip.is_empty() {
        lines.push(format!("{}.", chip.join("; ")));
    }
    lines.push(match t.port.as_deref() {
        Some(port) => format!("Port: {}.", port_label(app, port)),
        None => "Port: none selected.".into(),
    });
    if !matches!(t.project, EmbeddedProject::Rust { .. }) {
        lines.push(if f.libraries.is_empty() { "Installed libraries: none besides the core's.".into() } else { format!("Installed libraries: {}.", f.libraries.join(", ")) });
    }
    lines.push(guidance(&f.arch, f.ram).into());
    lines.push(TOOL_RULES.into());
    Some(format!("## FIRMWARE PROJECT\n{}", lines.join("\n")))
}

// ---------------------------------------------------------------- serial

/// Opens the Serial Monitor on the chosen port with the project's settings, unless it is open.
/// True when it had to be opened.
fn ensure_monitor(app: &AppHandle, t: &Target) -> Result<bool, String> {
    if serial::status(app).link != serial::Link::Closed {
        return Ok(false);
    }
    let port = t.port.as_deref().ok_or(NO_PORT)?;
    let s = serial_settings(app, t)?;
    serial::open(app, port, serial::Options { baud: s.baud, dtr: s.dtr, rts: s.rts })?;
    Ok(true)
}

fn serial_settings(app: &AppHandle, t: &Target) -> Result<choice::SerialSettings, String> {
    let (config, root, _) = super::choice_place(app)?;
    Ok(choice::serial_get(&config, &root, super::monitor_speed(&t.project, t.board.as_deref()), super::serial_defaults(app)))
}

/// The port a write goes to, the line ending it gets, and the baud rate.
fn serial_plan(app: &AppHandle, t: &Target, ending: Option<&str>) -> Result<(String, String, u32), String> {
    let status = serial::status(app);
    let settings = serial_settings(app, t)?;
    let port = status.port.filter(|_| status.link != serial::Link::Closed).or_else(|| t.port.clone()).ok_or(NO_PORT)?;
    let ending = match ending {
        Some("none") => String::new(),
        Some("lf") => "\n".into(),
        Some("cr") => "\r".into(),
        Some("crlf") => "\r\n".into(),
        _ => settings.ending,
    };
    Ok((port, ending, status.baud.unwrap_or(settings.baud)))
}

fn check_text(text: &str) -> Result<(), String> {
    if text.chars().count() > MAX_SERIAL_TEXT {
        return Err(format!("Send at most {MAX_SERIAL_TEXT} characters at a time."));
    }
    if text.chars().any(|c| c.is_control() && c != '\t') {
        return Err("Send plain text; the line ending is added by line_ending.".into());
    }
    Ok(())
}

fn ending_label(ending: &str) -> &'static str {
    match ending {
        "\n" => " + newline (LF)",
        "\r" => " + carriage return (CR)",
        "\r\n" => " + CR LF",
        _ => "",
    }
}

/// `/regex/`, else the text itself, any case.
fn pattern(text: &str) -> Result<Regex, String> {
    let text: String = text.chars().take(300).collect();
    let source = match text.strip_prefix('/').and_then(|r| r.strip_suffix('/')) {
        Some(re) if !re.is_empty() => re.to_string(),
        _ => format!("(?i){}", regex::escape(&text)),
    };
    regex::RegexBuilder::new(&source).size_limit(1 << 20).build().map_err(|e| format!("wait_for is not a valid pattern: {e}"))
}

/// The first new line (or the line still arriving) that matches.
fn first_match(r: &serial::Reading, re: &Regex) -> Option<String> {
    r.lines.iter().chain(r.partial.iter()).find(|l| re.is_match(l)).cloned()
}

/// Waits for `pattern` among the lines numbered `from` and later, or until the time is up.
fn wait_for(app: &AppHandle, re: &Regex, from: u64, timeout: Duration, stop: &AtomicBool) -> Option<String> {
    let began = Instant::now();
    let mut checked = from;
    loop {
        let r = serial::read_since(app, checked, usize::MAX);
        checked = r.next;
        if let Some(hit) = first_match(&r, re) {
            return Some(hit);
        }
        if began.elapsed() >= timeout || stop.load(Ordering::SeqCst) {
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialReport {
    port: Option<String>,
    baud: Option<u32>,
    link: serial::Link,
    /// Whether `wait_for` was seen; None without one.
    matched: Option<bool>,
    matched_line: Option<String>,
    lines: Vec<String>,
    /// Older lines left out.
    skipped: usize,
    partial: Option<String>,
    crashes: Vec<String>,
    note: Option<String>,
    next_step: Option<String>,
}

struct Read {
    lines: Option<u32>,
    wait_for: Option<Regex>,
    timeout_secs: Option<u64>,
    only_new: bool,
}

fn read_serial(app: &AppHandle, task: &str, ask: Read, stop: &AtomicBool) -> Result<SerialReport, String> {
    let t = target(app)?;
    let opened = ensure_monitor(app, &t)?;
    let max = ask.lines.unwrap_or(40).clamp(1, 400) as usize;
    let now = serial::next_seq(app);
    // What the board printed right after the agent's upload counts, though it came before this call.
    let since_upload = lock(&agent(app).loops).get(task).and_then(|l| l.since_upload);
    let start = if ask.wait_for.is_some() && !ask.only_new { since_upload.unwrap_or(now).min(now) } else { now };
    let default_wait = if ask.wait_for.is_some() { 10 } else if opened { 3 } else { 0 };
    let timeout = Duration::from_secs(ask.timeout_secs.unwrap_or(default_wait).min(MAX_WAIT));
    let matched_line = match &ask.wait_for {
        Some(re) => wait_for(app, re, start, timeout, stop),
        None => {
            let end = Instant::now() + timeout;
            while Instant::now() < end && !stop.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(50));
            }
            None
        }
    };
    let from = if ask.wait_for.is_some() || ask.only_new { start } else { 0 };
    let r = serial::read_since(app, from, max);
    let status = serial::status(app);
    let crashes: Vec<String> = r.crashes.iter().map(|c| redact(c)).collect();
    let mut next_step = None;
    if let Some(crash) = crashes.last() {
        let signature = crash.lines().find(|l| l.contains(" at ") || l.starts_with("0x")).unwrap_or(crash).to_string();
        let mut loops = lock(&agent(app).loops);
        let l = loops.entry(task);
        let times = l.crash(signature);
        next_step = Some(l.stopped.clone().unwrap_or_else(|| format!("The board crashed (time {times} of {SAME_ERROR_LIMIT} for this crash). Read the decoded trace, find the cause in the code, fix it, then compile and upload again.")));
    } else if ask.wait_for.is_some() && matched_line.is_none() {
        next_step = Some("The pattern did not show up. Check the baud rate matches the sketch's Serial.begin, that the sketch prints it, and that the board is running; then fix the code or wait longer.".into());
    }
    let note = match status.link {
        serial::Link::Waiting => Some(format!("The port is not available right now (board unplugged, resetting or busy){}.", status.error.as_deref().map(|e| format!(": {e}")).unwrap_or_default())),
        serial::Link::Paused => Some("The port is paused for an upload.".into()),
        _ if r.lines.is_empty() && r.partial.is_none() => Some("Nothing was received. The sketch may print nothing, use another baud rate, or not be running.".into()),
        _ => None,
    };
    Ok(SerialReport {
        port: status.port,
        baud: status.baud,
        link: status.link,
        matched: ask.wait_for.as_ref().map(|_| matched_line.is_some()),
        matched_line: matched_line.map(|l| redact(&l)),
        lines: r.lines.iter().map(|l| redact(l)).collect(),
        skipped: r.skipped,
        partial: r.partial.map(|p| redact(&p)),
        crashes,
        note,
        next_step,
    })
}

// ---------------------------------------------------------------- approvals

fn authorize(app: &AppHandle, call_id: &str, task: &str, key: &str) -> Result<(), String> {
    let state = agent(app);
    if lock(&state.tickets).remove(call_id).is_some_and(|keys| keys.iter().any(|k| k == key)) {
        return Ok(());
    }
    if lock(&state.grants).get(task).is_some_and(|g| g.contains(key)) {
        return Ok(());
    }
    Err(NOT_APPROVED.into())
}

fn asks(app: &AppHandle, task: &str, kind: RiskKind, reason: String, key: String) -> Assessment {
    let granted = lock(&agent(app).grants).get(task).is_some_and(|g| g.contains(&key));
    Assessment { ask: !granted, risks: vec![agent_guard::risk(kind, reason)], paths: Vec::new(), grant_keys: vec![key], refused: None }
}

fn refused(why: impl Into<String>) -> Assessment {
    Assessment { ask: false, risks: Vec::new(), paths: Vec::new(), grant_keys: Vec::new(), refused: Some(why.into()) }
}

fn upload_reason(app: &AppHandle, t: &Target) -> String {
    let board = board_label(t, &facts(app, t));
    let port = t.port.as_deref().map_or_else(|| "the port the toolchain finds".into(), |p| port_label(app, p));
    let how = match &t.project {
        EmbeddedProject::Arduino { .. } => "Builds the sketch",
        EmbeddedProject::Platformio { .. } => "Builds the environment with PlatformIO",
        EmbeddedProject::Rust { .. } => "Builds with cargo and flashes it with the project's runner",
    };
    format!("{how} for {board} and writes it to the board on {port}. It replaces the program on the board; it does not erase the whole chip, write fuses or burn a bootloader.")
}

fn assess(app: &AppHandle, tool: &str, input: &Value, task: &str) -> Assessment {
    if let Some(why) = stopped(app, task) {
        return refused(why);
    }
    let t = match target(app) {
        Ok(t) => t,
        Err(e) => return refused(e),
    };
    let arg = |k: &str| input.get(k).and_then(Value::as_str);
    match tool {
        "upload" => {
            if t.board.is_none() && !matches!(t.project, EmbeddedProject::Rust { .. }) {
                return refused(NO_BOARD);
            }
            if t.port.is_none() && matches!(t.project, EmbeddedProject::Arduino { .. }) {
                return refused(NO_PORT);
            }
            asks(app, task, RiskKind::FlashesBoard, upload_reason(app, &t), upload_key(&t))
        }
        "write_serial" => {
            let text = arg("text").unwrap_or_default();
            if let Err(e) = check_text(text) {
                return refused(e);
            }
            let (port, ending, baud) = match serial_plan(app, &t, arg("line_ending")) {
                Ok(plan) => plan,
                Err(e) => return refused(e),
            };
            let shown: String = text.chars().take(200).collect();
            let reason = format!("Sends {shown:?}{} to the board on {} at {baud} baud. The program on the board reads it and may act on it.", ending_label(&ending), port_label(app, &port));
            asks(app, task, RiskKind::SerialWrite, reason, format!("serial_write:{port}"))
        }
        "install_library" => {
            let name = arg("name").unwrap_or_default();
            let version = arg("version").filter(|v| !v.is_empty());
            if !library::valid_name(name) || version.is_some_and(|v| !library::valid_version(v)) {
                return refused("Not a valid library name or version.");
            }
            let at = version.map(|v| format!(" {v}")).unwrap_or_default();
            match (&t.project, t.board.as_deref()) {
                (EmbeddedProject::Platformio { .. }, Some(env)) => {
                    let owner = arg("owner").map(|o| format!("{o}/")).unwrap_or_default();
                    asks(app, task, RiskKind::Dependencies, format!("Adds {owner}{name}{at} to lib_deps of [env:{env}] in platformio.ini; PlatformIO downloads it into the project's .pio folder."), "library_install".into())
                }
                (EmbeddedProject::Arduino { .. }, _) => asks(app, task, RiskKind::GlobalDependencies, format!("Installs {name}{at} and the libraries it needs into the Arduino sketchbook's libraries folder, shared by all your sketches."), "library_install".into()),
                (EmbeddedProject::Rust { .. }, _) => refused("Cargo manages this project's crates in Cargo.toml."),
                (_, None) => refused(NO_BOARD),
            }
        }
        _ => refused("Not a firmware tool."),
    }
}

// ---------------------------------------------------------------- build and upload

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildReport {
    ok: bool,
    cancelled: bool,
    message: String,
    board: String,
    port: Option<String>,
    problems: Vec<Problem>,
    more_problems: usize,
    usage: Option<build::Usage>,
    missing_headers: Vec<String>,
    next_step: String,
}

fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn report(app: &AppHandle, task: &str, t: &Target, outcome: build::Outcome, uploaded: bool) -> BuildReport {
    let missing_headers = if outcome.ok { Vec::new() } else { library::missing_headers(&outcome.problems) };
    let next_step = if outcome.cancelled {
        "Stopped by the user. Do not build again; ask what to do.".into()
    } else {
        let error = (!outcome.ok).then(|| {
            outcome.problems.iter().find(|p| p.severity == "error").map_or_else(|| outcome.message.clone(), |p| format!("{} {}", file_name(&p.file), p.message))
        });
        let mut loops = lock(&agent(app).loops);
        let l = loops.entry(task);
        match (l.record(error), &l.stopped) {
            (Some(_), Some(stop)) => stop.clone(),
            (Some(_), None) if !missing_headers.is_empty() => format!("A library is missing (header {}). Find it with search_library, install it with install_library, then compile again.", missing_headers.join(", ")),
            (Some(n), None) => format!("Fix the first error, then try again (try {n} of {SAME_ERROR_LIMIT} for this error)."),
            (None, _) if uploaded => "Uploaded. Now call read_serial with wait_for set to something the sketch prints, and check the board does what was asked.".into(),
            (None, _) => {
                let tight = outcome.usage.as_ref().is_some_and(|u| u.ram_warning);
                if tight { "Compiled, but RAM use is high, so the board may misbehave: move constant strings and tables to flash and shrink buffers.".into() } else { "Compiled without errors. Upload only if the user wants it on the board.".into() }
            }
        }
    };
    let more_problems = outcome.problems.len().saturating_sub(MAX_PROBLEMS);
    let mut problems = outcome.problems;
    problems.truncate(MAX_PROBLEMS);
    BuildReport {
        ok: outcome.ok,
        cancelled: outcome.cancelled,
        message: redact(&outcome.message),
        board: board_label(t, &facts(app, t)),
        port: t.port.clone(),
        problems,
        more_problems,
        usage: outcome.usage,
        missing_headers,
        next_step,
    }
}

// ---------------------------------------------------------------- shell commands it may never run

/// Lowercase, with the quotes and escapes that could split a name taken out;
/// once with backslashes dropped (`es\ptool`), once as path separators (`C:\tools\esptool`).
fn plain(command: &str) -> [String; 2] {
    let bare = command.chars().filter(|c| !matches!(c, '"' | '\'' | '`' | '^')).collect::<String>().to_lowercase();
    [bare.replace('\\', ""), bare.replace('\\', "/")]
}

static CHIP_DANGER: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"\bburn[-_]?bootloader\b",
        r"\bespefuse",
        r"\bburn[-_](?:efuse|key|block)",
        r"\b(?:esptool|espflash|idf\.py)\b.*(?:\berase[-_]?(?:flash|region|parts)\b|\befuse|\bwrite[-_]protect|\bread[-_]protect)",
        r"\bavrdude\b.*(?:-u\s*(?:[lhe]?fuse\d*|lock\w*)\s*:\s*w|\s-e(?:\s|$))",
        r"\b(?:pio|platformio)\b.*(?:-t|--target)(?:\s+|=)(?:erase\w*|fuses|bootloader)\b",
        r"\b(?:probe-rs|cargo\s+flash|st-flash|picotool|bossac|stm32flash|nrfjprog|openocd|jlinkexe|jlink|dfu-util|stm32_programmer_cli)\b.*(?:\berase\b|--erase|--recover|mass_erase|\bunlock\b|\s-e(?:\s|$))",
        r"(?:^|\s)--(?:chip-erase|erase-all|eraseall|mass-erase)\b",
    ]
    .iter()
    .map(|p| Regex::new(p).expect("chip danger pattern"))
    .collect()
});

static UPLOADS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"\barduino-cli\b.*\bupload\b",
        r"\barduino-cli\b.*\bcompile\b.*(?:\s-u\b|\s--upload\b)",
        r"\b(?:pio|platformio)\b.*(?:-t|--target)(?:\s+|=)\w*(?:upload|program)\w*",
        r"\besptool(?:\.py)?\b.*\bwrite[-_]?flash\b",
        r"\bespflash\b.*\bflash\b",
        r"\bcargo\s+(?:espflash|flash|embed)\b",
        r"\bidf\.py\b.*\bflash\b",
        r"\bavrdude\b.*-u\s*\w+\s*:\s*w",
        r"\bprobe-rs\b.*\b(?:download|run|flash)\b",
        r"\bst-flash\b.*\bwrite\b",
        r"\bdfu-util\b.*(?:\s-d\b|--download)",
        r"\bbossac\b.*(?:\s-w\b|--write)",
        r"\bnrfjprog\b.*--program",
        r"\bpicotool\b.*\bload\b",
        r"\bopenocd\b.*\bprogram\b",
        r"\bstm32flash\b.*\s-w\b",
        r"\bteensy_loader_cli\b",
        r"\bespota(?:\.py)?\b",
    ]
    .iter()
    .map(|p| Regex::new(p).expect("upload pattern"))
    .collect()
});

static CARGO_RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bcargo\s+(?:\+\S+\s+)?run\b").expect("cargo run pattern"));

/// Why the agent may not run `command` in a shell: it would touch the chip
/// beyond replacing the program, or upload without the user's approval.
pub fn refuse_command(command: &str) -> Option<&'static str> {
    let texts = plain(command);
    let any = |res: &[Regex]| texts.iter().any(|t| res.iter().any(|re| re.is_match(t)));
    if any(&CHIP_DANGER) {
        Some(CHIP_REFUSED)
    } else if any(&UPLOADS) {
        Some(UPLOAD_REFUSED)
    } else {
        None
    }
}

/// `refuse_command`, and `cargo run` while a Rust firmware project whose runner flashes is open.
pub fn refusal(app: &AppHandle, command: &str) -> Option<String> {
    if let Some(why) = refuse_command(command) {
        return Some(why.into());
    }
    let flashes = matches!(lock(&app.state::<EmbeddedState>().open).project, Some(EmbeddedProject::Rust { runner: Some(_), .. }));
    (flashes && plain(command).iter().any(|t| CARGO_RUN.is_match(t))).then(|| UPLOAD_REFUSED.into())
}

// ---------------------------------------------------------------- commands

/// What the device tools would do, for the approval card; `task` is the
/// chat's current task, whose "Approve for this task" grants count.
#[tauri::command]
pub async fn embedded_agent_assess(app: AppHandle, tool: String, input: Value, task: String) -> Result<Assessment, String> {
    blocking(move || Ok(assess(&app, &tool, &input, &task))).await
}

/// The user approved a call on its card, once or for the rest of the task.
/// Only the approval card calls this; the model has no tool that can.
#[tauri::command]
pub fn embedded_agent_approve(app: AppHandle, call_id: String, task: String, keys: Vec<String>, for_task: bool) {
    let state = agent(&app);
    let keys: Vec<String> = keys.into_iter().take(8).collect();
    if for_task {
        lock(&state.grants).entry(&task).extend(keys.iter().cloned());
    }
    let mut tickets = lock(&state.tickets);
    // Calls approved and never run (the chat was stopped) pile up only this far.
    if tickets.len() >= 256 {
        tickets.clear();
    }
    tickets.insert(call_id, keys);
}

#[tauri::command]
pub async fn embedded_agent_boards(app: AppHandle) -> Result<Value, String> {
    blocking(move || {
        let t = target(&app)?;
        let f = facts(&app, &t);
        let ports = lock(&app.state::<EmbeddedState>().ports).clone();
        let status = serial::status(&app);
        let environments = match &t.project {
            EmbeddedProject::Platformio { environments, .. } => environments.clone(),
            _ => Vec::new(),
        };
        Ok(json!({
            "project": kind(&t.project),
            "root": t.root,
            "board": t.board,
            "boardName": f.board_name,
            "environments": environments,
            "port": t.port,
            "ports": ports.ports.iter().map(|p| json!({
                "address": p.address,
                "product": p.product,
                "chip": p.chip,
                "usb": p.usb,
                "boards": p.boards.iter().map(|b| format!("{} ({})", b.name, b.fqbn)).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
            "monitor": { "port": status.port, "baud": status.baud, "link": status.link },
            "note": (if ports.ports.is_empty() { "No serial port is connected. Ask the user to plug in the board." } else { "Only the user picks the board and port, in the editor toolbar." }),
        }))
    })
    .await
}

#[tauri::command]
pub async fn embedded_agent_compile(app: AppHandle, task: String) -> Result<BuildReport, String> {
    blocking(move || {
        if let Some(why) = stopped(&app, &task) {
            return Err(why);
        }
        let t = target(&app)?;
        if t.board.is_none() && !matches!(t.project, EmbeddedProject::Rust { .. }) {
            return Err(NO_BOARD.into());
        }
        let outcome = build::run(&app, build::Request { action: build::Action::Verify, board: t.board.clone(), port: t.port.clone() })?;
        Ok(report(&app, &task, &t, outcome, false))
    })
    .await
}

#[tauri::command]
pub async fn embedded_agent_upload(app: AppHandle, call_id: String, task: String) -> Result<BuildReport, String> {
    blocking(move || {
        if let Some(why) = stopped(&app, &task) {
            return Err(why);
        }
        let t = target(&app)?;
        authorize(&app, &call_id, &task, &upload_key(&t))?;
        lock(&agent(&app).loops).entry(&task).upload()?;
        // The monitor holds the port through the upload, so the board's first lines are kept.
        if t.port.is_some() {
            let _ = ensure_monitor(&app, &t);
        }
        let outcome = build::run(&app, build::Request { action: build::Action::Upload, board: t.board.clone(), port: t.port.clone() })?;
        if outcome.ok {
            lock(&agent(&app).loops).entry(&task).since_upload = Some(serial::next_seq(&app));
        }
        Ok(report(&app, &task, &t, outcome, true))
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn embedded_agent_read_serial(
    app: AppHandle,
    call_id: String,
    task: String,
    lines: Option<u32>,
    wait_for: Option<String>,
    timeout_secs: Option<u64>,
    only_new: Option<bool>,
) -> Result<SerialReport, String> {
    let wait_for = wait_for.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(pattern).transpose()?;
    let stop = Arc::new(AtomicBool::new(false));
    lock(&agent(&app).reads).insert(call_id.clone(), stop.clone());
    let ask = Read { lines, wait_for, timeout_secs, only_new: only_new.unwrap_or(false) };
    let result = {
        let app = app.clone();
        blocking(move || read_serial(&app, &task, ask, &stop)).await
    };
    lock(&agent(&app).reads).remove(&call_id);
    result
}

/// Ends a waiting read_serial.
#[tauri::command]
pub fn embedded_agent_cancel(app: AppHandle, call_id: String) {
    if let Some(stop) = lock(&agent(&app).reads).get(&call_id) {
        stop.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn embedded_agent_write_serial(app: AppHandle, call_id: String, task: String, text: String, line_ending: Option<String>) -> Result<Value, String> {
    blocking(move || {
        if let Some(why) = stopped(&app, &task) {
            return Err(why);
        }
        check_text(&text)?;
        let t = target(&app)?;
        let (port, ending, _) = serial_plan(&app, &t, line_ending.as_deref())?;
        authorize(&app, &call_id, &task, &format!("serial_write:{port}"))?;
        ensure_monitor(&app, &t)?;
        serial::write(&app, &format!("{text}{ending}"))?;
        Ok(json!({
            "sent": text,
            "lineEnding": ending_label(&ending).trim_start_matches(" + "),
            "port": port,
            "nextStep": "Call read_serial with only_new (and wait_for, if you know the reply) to see what the board answers.",
        }))
    })
    .await
}

#[tauri::command]
pub async fn embedded_agent_install_library(
    app: AppHandle,
    call_id: String,
    task: String,
    name: String,
    version: Option<String>,
    owner: Option<String>,
) -> Result<Value, String> {
    let version = version.filter(|v| !v.trim().is_empty());
    let pio = {
        let (app, name, version) = (app.clone(), name.clone(), version.clone());
        blocking(move || {
            if let Some(why) = stopped(&app, &task) {
                return Err(why);
            }
            if !library::valid_name(&name) || version.as_deref().is_some_and(|v| !library::valid_version(v)) {
                return Err("Not a valid library name or version.".into());
            }
            authorize(&app, &call_id, &task, "library_install")?;
            Ok(matches!(super::open_project(&app)?, EmbeddedProject::Platformio { .. }))
        })
        .await?
    };
    let owner = match owner.filter(|o| !o.is_empty()) {
        Some(o) => Some(o),
        // The registry needs an owner; the best match of the same name is the one meant.
        None if pio => library::pio_search(&name, false).await?.into_iter().find(|l| l.name.eq_ignore_ascii_case(&name)).and_then(|l| l.owner),
        None => None,
    };
    if pio && owner.is_none() {
        return Err(format!("{name} is not in the PlatformIO registry. Check the name with search_library."));
    }
    let op = super::LibraryOp { action: "install".into(), name: name.clone(), version, owner, spec: None, deps: true };
    let notes = super::embedded_library(app.clone(), op).await?;
    forget_facts(&app);
    Ok(json!({ "installed": name, "notes": notes, "nextStep": "Compile again." }))
}

/// The open firmware project's board and rules, for the agent's instructions; None when no firmware project is open.
#[tauri::command]
pub async fn embedded_agent_context(app: AppHandle) -> Option<String> {
    blocking(move || Ok(context(&app))).await.ok().flatten()
}

/// Serial Monitor lines or a decoded crash for the chat: secrets masked, with the board they came from.
#[tauri::command]
pub async fn embedded_serial_for_ai(app: AppHandle, text: String) -> Result<String, String> {
    blocking(move || {
        let text: String = text.chars().take(64 * 1024).collect();
        let status = serial::status(&app);
        let from = target(&app).ok().map(|t| {
            let board = board_label(&t, &facts(&app, &t));
            let port = status.port.clone().or_else(|| t.port.clone()).map(|p| format!(" on {}", port_label(&app, &p))).unwrap_or_default();
            let baud = status.baud.map(|b| format!(" at {b} baud")).unwrap_or_default();
            format!("Serial output from {board}{port}{baud}:\n")
        });
        Ok(format!("{}{}", from.unwrap_or_default(), redact(&text)))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chip_wrecking_commands_are_refused() {
        for cmd in [
            "arduino-cli burn-bootloader -b arduino:avr:uno -P usbasp",
            "espefuse.py --port COM3 burn_efuse JTAG_DISABLE",
            "python -m espefuse summary",
            "esptool.py --chip esp32 erase_flash",
            "esptool --port COM3 erase-region 0x1000 0x4000",
            "esptool.py write_flash --erase-all 0x0 fw.bin",
            "avrdude -c usbasp -p m328p -U lfuse:w:0xFF:m",
            "avrdude -c arduino -p m328p -P COM3 -e",
            "avrdude -p m328p -U lock:w:0x0F:m",
            "pio run -t erase",
            "platformio run --target fuses",
            "pio run -e uno -t bootloader",
            "probe-rs erase --chip nRF52840",
            "st-flash erase",
            "nrfjprog --recover",
            "idf.py erase-flash",
            "idf.py efuse-burn",
            "es''ptool.py erase_flash",
            r"C:\tools\esptool.exe --port COM3 erase_flash",
            r"es\ptool.py erase_flash",
            "openocd -f board.cfg -c 'init; stm32f1x mass_erase 0; exit'",
        ] {
            assert_eq!(refuse_command(cmd), Some(CHIP_REFUSED), "{cmd}");
        }
    }

    #[test]
    fn shell_uploads_must_use_the_upload_tool() {
        for cmd in [
            "arduino-cli upload -p COM3 -b arduino:avr:uno .",
            "arduino-cli compile -b arduino:avr:uno -u -p COM3 .",
            "arduino-cli compile --upload -b esp32:esp32:esp32 .",
            "pio run -t upload",
            "platformio run --target=upload --upload-port COM4",
            "pio run -t uploadfs",
            "esptool.py --port COM3 write_flash 0x10000 fw.bin",
            "avrdude -c arduino -p m328p -P COM3 -U flash:w:Blink.hex:i",
            "cargo espflash flash --monitor",
            "espflash flash target/x/fw",
            "probe-rs run --chip RP2040 fw.elf",
            "idf.py -p COM3 flash",
            "dfu-util -D fw.bin",
        ] {
            assert_eq!(refuse_command(cmd), Some(UPLOAD_REFUSED), "{cmd}");
        }
    }

    #[test]
    fn ordinary_commands_run() {
        for cmd in [
            "arduino-cli compile -b arduino:avr:uno .",
            "arduino-cli lib search json",
            "pio run",
            "pio run -e esp32dev",
            "pio device list",
            "grep -rn erase_flash src",
            "cargo build --release",
            "cargo run",
            "esptool.py version",
            "ls -la",
            "git commit -m 'upload docs'",
        ] {
            assert_eq!(refuse_command(cmd), None, "{cmd}");
        }
    }

    #[test]
    fn the_same_error_three_times_stops_the_task() {
        let mut l = Loop::default();
        assert_eq!(l.record(Some("a.ino expected ';'".into())), Some(1));
        assert_eq!(l.record(Some("a.ino expected ';'".into())), Some(2));
        assert!(l.stopped.is_none());
        assert_eq!(l.record(Some("a.ino expected ';'".into())), Some(3));
        assert!(l.stopped.as_deref().unwrap().starts_with("STOP"));

        let mut l = Loop::default();
        l.record(Some("x".into()));
        l.record(Some("x".into()));
        assert_eq!(l.record(None), None);
        assert_eq!(l.record(Some("x".into())), Some(1));
        assert!(l.stopped.is_none());
        for i in 0..4 {
            l.record(Some(format!("e{i}")));
        }
        assert!(l.stopped.is_none());
        l.record(Some("e9".into()));
        assert!(l.stopped.is_some(), "{l:?}");
    }

    #[test]
    fn uploads_and_crashes_are_capped() {
        let mut l = Loop::default();
        for _ in 0..UPLOAD_LIMIT {
            l.upload().unwrap();
        }
        assert!(l.upload().is_err() && l.stopped.is_some());
        let mut l = Loop::default();
        assert_eq!(l.crash("0x400d1234: loop() at a.ino:9".into()), 1);
        assert_eq!(l.crash("0x400d1234: loop() at a.ino:9".into()), 2);
        assert_eq!(l.crash("0x400d1234: loop() at a.ino:9".into()), 3);
        assert!(l.stopped.is_some());
    }

    #[test]
    fn recent_keeps_the_newest_tasks() {
        let mut r: Recent<HashSet<String>> = Recent::default();
        r.entry("first").insert("k".into());
        for i in 0..RECENT_TASKS {
            r.entry(&format!("t{i}"));
        }
        assert!(r.get("first").is_none());
        r.entry("t3").insert("k".into());
        r.entry("new");
        assert!(r.get("t3").is_some_and(|g| g.contains("k")));
    }

    #[test]
    fn wait_for_takes_text_or_a_regex() {
        assert!(pattern("Ready").unwrap().is_match("WiFi ready, IP 10.0.0.2"));
        assert!(pattern("1+1").unwrap().is_match("sum 1+1=2"));
        let re = pattern(r"/IP \d+\.\d+/").unwrap();
        assert!(re.is_match("IP 10.0") && !re.is_match("ip none"));
        assert!(pattern("/(unclosed/").is_err());
    }

    #[test]
    fn board_details_give_name_core_and_limits() {
        let v = json!({
            "name": "Arduino UNO",
            "version": "1.8.8",
            "build_properties": ["build.mcu=atmega328p", "upload.maximum_data_size=2048", "upload.maximum_size=32256"],
        });
        let mut f = Facts::default();
        board_details(&mut f, &v, "arduino:avr:uno");
        assert_eq!(f.board_name.as_deref(), Some("Arduino UNO"));
        assert_eq!(f.core.as_deref(), Some("arduino:avr 1.8.8"));
        assert_eq!((f.flash, f.ram, f.mcu.as_deref()), (Some(32256), Some(2048), Some("atmega328p")));
        assert!(guidance("avr", Some(2048)).contains("F(\"...\")"));
    }

    /// An ESP32 sketch's boot as a board prints it, cut where USB reads would cut it.
    const BOOT: &[&[u8]] = &[
        b"ets Jun  8 2016 00:22:57\r\n\r\nrst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FL",
        b"ASH_BOOT)\r\nload:0x3fff0030,len:1184\r\nentry 0x400805e4\r\nConnecting to Home",
        b"Net....\r\nWiFi connected, pass=\"hunter22\"\r\nIP 192.168.1.42\r\nLED on\r\nLED off\r\nLED on\r\n",
        b"Enter command: ",
    ];

    fn replay(log: &mut super::super::monitor::Log, splitter: &mut super::super::monitor::Splitter, chunk: &[u8]) {
        let mut out = Vec::new();
        splitter.push(chunk, 0, &mut out);
        for raw in out {
            log.push(raw);
        }
        log.partial = splitter.partial();
    }

    #[test]
    fn read_serial_waits_for_a_pattern_in_recorded_output() {
        let (mut log, mut splitter) = Default::default();
        let re = pattern(r"/IP \d+\.\d+\.\d+\.\d+/").unwrap();
        // Polls the way read_serial does: only lines it has not looked at yet.
        let mut checked = 0;
        let mut hit = None;
        for chunk in BOOT {
            replay(&mut log, &mut splitter, chunk);
            let r = serial::reading(&log, checked, usize::MAX, Vec::new());
            checked = r.next;
            hit = hit.or_else(|| first_match(&r, &re));
        }
        assert_eq!(hit.as_deref(), Some("IP 192.168.1.42"));
        // A prompt with no newline yet is seen too.
        let r = serial::reading(&log, checked, usize::MAX, Vec::new());
        assert_eq!(first_match(&r, &pattern("enter command").unwrap()).as_deref(), Some("Enter command: "));
        // The last lines, oldest dropped; the password is masked before the model sees it.
        let r = serial::reading(&log, 0, 4, Vec::new());
        assert_eq!(r.lines, ["IP 192.168.1.42", "LED on", "LED off", "LED on"]);
        assert_eq!(r.skipped, r.next as usize - 4);
        let wifi = serial::reading(&log, 0, 100, Vec::new()).lines.into_iter().find(|l| l.starts_with("WiFi")).unwrap();
        assert_eq!(redact(&wifi), "WiFi connected, pass=\"<REDACTED>\"");
        // Nothing new since the last poll.
        assert!(serial::reading(&log, r.next, 10, Vec::new()).lines.is_empty());
    }

    #[test]
    fn serial_text_is_checked() {
        assert!(check_text("LED on").is_ok());
        assert!(check_text("a\tb").is_ok());
        assert!(check_text("a\nb").is_err());
        assert!(check_text(&"x".repeat(MAX_SERIAL_TEXT + 1)).is_err());
    }
}
