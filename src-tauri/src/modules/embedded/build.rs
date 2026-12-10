//! Verify and Upload: runs the project's own toolchain (arduino-cli, pio,
//! cargo) in the background, streams its output, and turns it into problems,
//! memory usage and plain-language upload errors. Output is redacted before it
//! reaches the UI and is never logged: sketches hold WiFi passwords and tokens.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::{arduino, crash, platformio, serial, EmbeddedProject, EmbeddedState, JobGuard};
use crate::modules::proc::capture::{self, Captured, Limits, Tap};
use crate::modules::shell::diagnose::{self, Problem};

pub const BUILD_TASK: &str = "build";
/// Payload: `JobUpdate`.
const JOB_EVENT: &str = "embedded:job";
/// Payload: a chunk of redacted output text.
const OUTPUT_EVENT: &str = "embedded:output";

/// A first PlatformIO build downloads its toolchain; a probe-rs runner streams logs until stopped.
const TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);
const LIMITS: Limits = Limits {
    stdout: 8 << 20,
    stderr: 8 << 20,
    stop_on_stdout_cap: false,
};
/// Arduino IDE warns from this much RAM in use.
const RAM_WARNING: f64 = 75.0;
/// Output goes to the UI in batches this often, from its own thread: capture's
/// reader threads have small stacks, too small for redaction and IPC.
const OUTPUT_TICK: Duration = Duration::from_millis(100);
const OUTPUT_STACK: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Verify,
    Upload,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Compile,
    Upload,
}

#[derive(Debug, Clone, Serialize)]
struct JobUpdate {
    action: Action,
    phase: Phase,
    percent: Option<u8>,
    detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Mem {
    pub used: u64,
    pub max: Option<u64>,
    pub percent: Option<f64>,
}

impl Mem {
    fn new(used: u64, max: Option<u64>) -> Self {
        let max = max.filter(|m| *m > 0);
        Self {
            used,
            max,
            percent: max.map(|m| (used as f64 * 1000.0 / m as f64).round() / 10.0),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub flash: Option<Mem>,
    pub ram: Option<Mem>,
    pub ram_warning: bool,
}

impl Usage {
    fn new(flash: Option<Mem>, ram: Option<Mem>) -> Option<Self> {
        let ram_warning = ram
            .as_ref()
            .and_then(|r| r.percent)
            .is_some_and(|p| p >= RAM_WARNING);
        (flash.is_some() || ram.is_some()).then_some(Self {
            flash,
            ram,
            ram_warning,
        })
    }
}

#[derive(Debug, Default, Serialize)]
pub struct Outcome {
    pub ok: bool,
    pub cancelled: bool,
    pub message: String,
    pub problems: Vec<Problem>,
    pub usage: Option<Usage>,
}

// ---------------------------------------------------------------- text

static PERCENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(\d{1,3})(?:\.\d+)?\s?%").expect("percent pattern"));

pub use super::secrets::redact;

const NO_PORT: &str =
    "Select a port first. Plug in the board; if no port shows up, see the hint in the port list.";
const BUSY: &str = "The port is busy: another program (Arduino IDE, a serial monitor or a terminal) has it open. Close it and try again.";
const PERMISSION: &str = "No permission to open the port. On Linux, join the dialout group (sudo usermod -aG dialout $USER), log out and back in, then try again.";
const WRONG_BOARD: &str = "The board on this port is not the selected board. Pick the right board (or processor) and try again.";
const ESP_CONNECT: &str = "Could not connect to the ESP chip. Hold the BOOT button, start the upload again, and release BOOT once it says Connecting. Also check the cable and port.";
const NOT_RESPONDING: &str = "The board is not responding. Check the board and port selection, press reset, or try another USB cable.";
const PORT_GONE: &str = "The port is gone. Reconnect the board and pick its port again.";

/// The common upload and port failures in plain words.
pub fn explain(output: &str) -> Option<&'static str> {
    let t = output.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| t.contains(n));
    Some(
        if has(&[
            "failed to connect to esp",
            "no serial data received",
            "wrong boot mode",
            "timed out waiting for packet header",
        ]) {
            ESP_CONNECT
        } else if has(&[
            "expected signature",
            "wrong --chip",
            "this chip is esp",
            "unsupported chip",
        ]) {
            WRONG_BOARD
        } else if has(&[
            "access is denied",
            "resource busy",
            "port is busy",
            "could not exclusively lock",
        ]) {
            BUSY
        } else if has(&["permission denied"]) {
            PERMISSION
        } else if has(&[
            "not in sync",
            "not responding",
            "timeout communicating",
            "no device found on",
            "no dfu capable",
            "no response from",
            "invalid device signature",
        ]) {
            NOT_RESPONDING
        } else if has(&[
            "cannot find the file specified",
            "no such file or directory",
            "cannot open port",
            "could not open port",
            "please specify `upload_port`",
            "no serial port",
        ]) {
            PORT_GONE
        } else {
            return None;
        },
    )
}

static DANGEROUS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)erase[\s_-]*(?:all|flash|chip)|chip[\s_-]*erase|fuse|\block:w|burn[\s_-]*bootloader|(?:^|\s)-e(?:\s|$)").expect("dangerous pattern")
});

/// Board menu choices that erase the whole flash before an upload (ESP32, ESP8266).
static ERASING_OPTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:EraseFlash=all|wipe=(?:all|sdk))\b").expect("erasing option pattern")
});

/// Uploads never erase the whole chip, write fuses or eFuses, or burn a
/// bootloader; refuses settings that would make the toolchain do it.
fn check_safe(what: &str, where_: &str) -> Result<(), String> {
    check_with(&DANGEROUS, what, where_)
}

fn check_with(pattern: &Regex, what: &str, where_: &str) -> Result<(), String> {
    match pattern.find(what) {
        Some(m) => Err(format!(
            "Upload stopped: \"{}\" in {where_} would erase the whole chip, write fuses or burn a bootloader, which Maurf never does. Remove it to upload from here.",
            m.as_str().trim()
        )),
        None => Ok(()),
    }
}

/// Values of `keys` in platformio.ini's `[env]` and `[env:NAME]` sections, continuation lines included.
pub(super) fn pio_values(ini: &str, env: &str, keys: &[&str]) -> String {
    let mut out = String::new();
    let (mut section, mut taking) = (String::new(), false);
    for raw in ini.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with([';', '#']) {
            continue;
        }
        if !raw.starts_with([' ', '\t']) {
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_string();
                taking = false;
                continue;
            }
            let in_env =
                section == "env" || section.strip_prefix("env:").map(str::trim) == Some(env);
            let key = line.split('=').next().unwrap_or_default().trim();
            taking = in_env && line.contains('=') && keys.contains(&key);
            if taking {
                out.push_str(line.split_once('=').map_or("", |(_, v)| v));
                out.push('\n');
            }
        } else if taking {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

// ---------------------------------------------------------------- sizes

static PIO_SIZE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^(RAM|Flash):\s+\[[^\]]*\]\s+[\d.]+%\s+\(used (\d+) bytes from (\d+) bytes\)")
        .expect("pio size pattern")
});

/// `builder_result.executable_sections_size`: "text" is flash, "data" is RAM.
pub fn arduino_usage(v: &Value) -> Option<Usage> {
    let sections = v
        .pointer("/builder_result/executable_sections_size")?
        .as_array()?;
    let mem = |name: &str| {
        let s = sections
            .iter()
            .find(|s| s.get("name").and_then(Value::as_str) == Some(name))?;
        Some(Mem::new(
            s.get("size")?.as_u64()?,
            s.get("max_size").and_then(Value::as_u64),
        ))
    };
    Usage::new(mem("text"), mem("data"))
}

/// The `RAM:` and `Flash:` lines `pio run` prints after linking.
pub fn pio_usage(output: &str) -> Option<Usage> {
    let (mut flash, mut ram) = (None, None);
    for c in PIO_SIZE.captures_iter(output) {
        let mem = Some(Mem::new(c[2].parse().ok()?, c[3].parse().ok()));
        if &c[1] == "RAM" {
            ram = mem
        } else {
            flash = mem
        }
    }
    Usage::new(flash, ram)
}

/// Flash and RAM a 32-bit little-endian ELF (every MCU Rust target) takes, by
/// section flags: read-only allocated sections live in flash, writable ones in
/// RAM, and initialized writable data in both.
// shortcut: code an ESP chip copies into IRAM counts as flash only; read the linker map when that matters.
pub fn elf_usage(bytes: &[u8]) -> Option<(u64, u64)> {
    const WRITE: u32 = 1;
    const ALLOC: u32 = 2;
    const NOBITS: u32 = 8;
    if bytes.get(..6)? != b"\x7fELF\x01\x01" {
        return None;
    }
    let u16_at = |o: usize| Some(u16::from_le_bytes(bytes.get(o..o + 2)?.try_into().ok()?));
    let u32_at = |o: usize| Some(u32::from_le_bytes(bytes.get(o..o + 4)?.try_into().ok()?));
    let (offset, size, count) = (
        u32_at(0x20)? as usize,
        u16_at(0x2E)? as usize,
        u16_at(0x30)? as usize,
    );
    let (mut flash, mut ram) = (0u64, 0u64);
    for i in 0..count {
        let at = offset + i * size;
        let (kind, flags, len) = (u32_at(at + 4)?, u32_at(at + 8)?, u32_at(at + 20)? as u64);
        if flags & ALLOC == 0 {
            continue;
        }
        if flags & WRITE == 0 {
            flash += len;
        } else {
            ram += len;
            if kind != NOBITS {
                flash += len;
            }
        }
    }
    Some((flash, ram))
}

static MEMORY_REGION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?mi)^\s*(\w+)\s*(?:\([^)]*\))?\s*:\s*ORIGIN\s*=\s*[^,]+,\s*LENGTH\s*=\s*(0x[0-9a-f]+|\d+)\s*([KM]?)").expect("memory.x pattern")
});

/// FLASH and RAM lengths from a cortex-m-rt style `memory.x`.
pub fn memory_x_limits(text: &str) -> (Option<u64>, Option<u64>) {
    let (mut flash, mut ram) = (None, None);
    for c in MEMORY_REGION.captures_iter(text) {
        let n = match c[2].strip_prefix("0x").or_else(|| c[2].strip_prefix("0X")) {
            Some(hex) => u64::from_str_radix(hex, 16).ok(),
            None => c[2].parse().ok(),
        };
        let n = n.map(|n| {
            n << if c[3].eq_ignore_ascii_case("k") {
                10
            } else if c[3].eq_ignore_ascii_case("m") {
                20
            } else {
                0
            }
        });
        match c[1].to_ascii_uppercase().as_str() {
            "FLASH" | "ROM" if flash.is_none() => flash = n,
            "RAM" if ram.is_none() => ram = n,
            _ => {}
        }
    }
    (flash, ram)
}

/// `builder_result.diagnostics`: already mapped back to the .ino lines.
pub fn arduino_problems(v: &Value) -> Vec<Problem> {
    let list = v
        .pointer("/builder_result/diagnostics")
        .and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .filter_map(|d| {
            let severity = match d.get("severity")?.as_str()? {
                "ERROR" | "error" | "FATAL" | "fatal" => "error",
                _ => "warning",
            };
            Some(Problem {
                file: d.get("file")?.as_str()?.to_string(),
                line: d.get("line")?.as_u64()? as u32,
                column: d.get("column").and_then(Value::as_u64).map(|c| c as u32),
                severity,
                // The first line; the rest repeats the source line and a caret.
                message: d.get("message")?.as_str()?.lines().next()?.to_string(),
                source: "arduino-cli",
            })
        })
        .collect()
}

// ---------------------------------------------------------------- fingerprint

const SKIP: [&str; 6] = [".git", ".pio", "target", "build", "node_modules", ".vscode"];

/// Size and mtime of the sketch's files plus the board: Upload rebuilds only
/// when this changed since the last good build.
// shortcut: edits to libraries outside the sketch folder are not seen; Verify picks them up.
pub fn fingerprint(root: &Path, board: &str) -> u64 {
    let walk = ignore::WalkBuilder::new(root)
        .hidden(false)
        .filter_entry(|e| !e.file_name().to_str().is_some_and(|n| SKIP.contains(&n)))
        .build();
    let mut files: Vec<(PathBuf, u64, u128)> = walk
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .take(20_000)
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let mtime = meta
                .modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()?
                .as_nanos();
            Some((e.into_path(), meta.len(), mtime))
        })
        .collect();
    files.sort();
    let mut h = DefaultHasher::new();
    board.hash(&mut h);
    files.hash(&mut h);
    h.finish()
}

// ---------------------------------------------------------------- running

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn emit_job(
    app: &AppHandle,
    action: Action,
    phase: Phase,
    percent: Option<u8>,
    detail: Option<String>,
) {
    let _ = app.emit(
        JOB_EVENT,
        JobUpdate {
            action,
            phase,
            percent,
            detail,
        },
    );
}

fn emit_output(app: &AppHandle, text: &str) {
    if !text.is_empty() {
        let _ = app.emit(OUTPUT_EVENT, redact(&diagnose::strip_ansi(text)));
    }
}

/// Streams process output to the Output tab a line at a time, so a secret is
/// never split across two chunks, and reads upload progress percentages.
struct Sink {
    app: AppHandle,
    pending: Mutex<Vec<u8>>,
    progress: Option<(Action, Phase)>,
}

impl Sink {
    fn push(&self, bytes: &[u8]) {
        lock(&self.pending).extend_from_slice(bytes);
    }

    /// Sends the whole lines that arrived; `all` sends a trailing partial line too.
    fn flush(&self, all: bool) {
        let text = {
            let mut pending = lock(&self.pending);
            let end = if all {
                pending.len()
            } else {
                pending
                    .iter()
                    .rposition(|b| matches!(b, b'\n' | b'\r'))
                    .map_or(0, |i| i + 1)
            };
            if end == 0 {
                return;
            }
            let line: Vec<u8> = pending.drain(..end).collect();
            let mut text = String::from_utf8_lossy(&line)
                .replace("\r\n", "\n")
                .replace('\r', "\n");
            if !text.ends_with('\n') {
                text.push('\n');
            }
            text
        };
        self.send(&text);
    }

    fn send(&self, text: &str) {
        emit_output(&self.app, text);
        if let Some((action, phase)) = self.progress {
            let percent = text
                .lines()
                .rev()
                .filter(|l| !l.starts_with("RAM:") && !l.starts_with("Flash:"))
                .find_map(|l| PERCENT.captures_iter(l).last())
                .and_then(|c| c[1].parse::<u8>().ok())
                .filter(|p| *p <= 100);
            if percent.is_some() {
                emit_job(&self.app, action, phase, percent, None);
            }
        }
    }
}

/// Runs a toolchain process killable from Stop, streaming its output.
fn stream(
    app: &AppHandle,
    job: &JobGuard,
    cmd: &mut Command,
    progress: Option<(Action, Phase)>,
) -> Result<Captured, String> {
    let sink = Arc::new(Sink {
        app: app.clone(),
        pending: Mutex::new(Vec::new()),
        progress,
    });
    let tap: Tap = {
        let sink = sink.clone();
        Arc::new(move |b: &[u8]| sink.push(b))
    };
    let program = Path::new(cmd.get_program())
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (stop, stopped) = mpsc::channel::<()>();
    let flusher = {
        let sink = sink.clone();
        std::thread::Builder::new()
            .name("embedded-output".into())
            .stack_size(OUTPUT_STACK)
            .spawn(move || {
                while let Err(RecvTimeoutError::Timeout) = stopped.recv_timeout(OUTPUT_TICK) {
                    sink.flush(false);
                }
            })
    };
    let out = capture::run_tree(cmd, TIMEOUT, LIMITS, tap, |kill| job.set_kill(kill));
    drop(stop);
    if let Ok(flusher) = flusher {
        let _ = flusher.join();
    }
    sink.flush(true);
    out.map_err(|e| format!("Could not run {program}: {e}"))
}

/// Runs arduino-cli, killable from Stop. Its JSON comes all at once at the
/// end, so nothing streams; the caller shows the text inside it.
fn quiet(job: &JobGuard, cmd: &mut Command) -> Result<Captured, String> {
    let tap: Tap = Arc::new(|_: &[u8]| {});
    capture::run_tree(cmd, TIMEOUT, LIMITS, tap, |kill| job.set_kill(kill))
        .map_err(|e| format!("Could not run arduino-cli: {e}"))
}

fn text_of(out: &Captured) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
}

fn redacted_problems(text: &str, root: &Path) -> Vec<Problem> {
    let mut problems = diagnose::problems(text, root);
    for p in &mut problems {
        p.message = redact(&p.message);
    }
    problems
}

fn tool(cmd: &mut Command, root: &Path) {
    cmd.current_dir(root)
        .envs(crate::modules::lsp::env::server_env_overlay())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::modules::proc::hide_console(cmd);
}

fn finish(job: &JobGuard, mut outcome: Outcome) -> Outcome {
    if job.was_cancelled() {
        outcome.ok = false;
        outcome.cancelled = true;
        outcome.message = "Stopped.".into();
    }
    outcome
}

fn failed(problems: Vec<Problem>, fallback: &str) -> Outcome {
    let errors = problems.iter().filter(|p| p.severity == "error").count();
    let message = match errors {
        0 => fallback.to_string(),
        1 => "Build failed: 1 error.".into(),
        n => format!("Build failed: {n} errors."),
    };
    Outcome {
        ok: false,
        cancelled: false,
        message,
        problems,
        usage: None,
    }
}

fn summary(action: Action, usage: &Option<Usage>) -> String {
    let done = if action == Action::Upload {
        "Upload done."
    } else {
        "Build done."
    };
    let ram_low = usage.as_ref().is_some_and(|u| u.ram_warning);
    if ram_low {
        format!("{done} Low memory: RAM is nearly full, the board may behave oddly.")
    } else {
        done.into()
    }
}

/// What the toolbar asked for.
pub struct Request {
    pub action: Action,
    /// FQBN for a sketch, environment for PlatformIO; unused for Rust.
    pub board: Option<String>,
    pub port: Option<String>,
}

/// Verify or Upload of the open firmware project (the AI agent's tools).
pub fn run(app: &AppHandle, req: Request) -> Result<Outcome, String> {
    run_project(app, &super::open_project(app)?, req)
}

/// One C, C++ or loose .ino file built as a hidden sketch; problems point at the user's files.
pub fn run_file(app: &AppHandle, file: &Path, bound: &Path, req: Request) -> Result<Outcome, String> {
    let job = JobGuard::begin(app, BUILD_TASK)?;
    log::info!("embedded: {:?} of one file started", req.action);
    let registry = app.state::<crate::modules::workspace::WorkspaceRegistry>();
    // The registry holds verbatim canonical paths; the sketch builder passes plain ones.
    let allowed = |p: &Path| std::fs::canonicalize(p).is_ok_and(|c| registry.is_authorized(&c));
    let sketch = super::target::generate(&super::files_dir(app)?, file, bound, &allowed)?;
    let mut outcome = arduino_run(app, &job, &sketch.root, &req)?;
    sketch.map_problems(&mut outcome.problems);
    let outcome = finish(&job, outcome);
    log::info!("embedded: {:?} finished, ok={} cancelled={}", req.action, outcome.ok, outcome.cancelled);
    Ok(outcome)
}

pub fn run_project(app: &AppHandle, project: &EmbeddedProject, req: Request) -> Result<Outcome, String> {
    let job = JobGuard::begin(app, BUILD_TASK)?;
    log::info!("embedded: {:?} started", req.action);
    let outcome = match project {
        EmbeddedProject::Arduino { root, .. } => arduino_run(app, &job, Path::new(root), &req),
        EmbeddedProject::Platformio { root, .. } => pio_run(app, &job, Path::new(root), &req),
        EmbeddedProject::Rust {
            root,
            target,
            runner,
        } => cargo_run(
            app,
            &job,
            Path::new(root),
            target.as_deref(),
            runner.as_deref(),
            &req,
        ),
    }?;
    let outcome = finish(&job, outcome);
    log::info!(
        "embedded: {:?} finished, ok={} cancelled={}",
        req.action,
        outcome.ok,
        outcome.cancelled
    );
    Ok(outcome)
}

/// Frees the monitor's hold on the port for the upload, and gives it back after.
fn with_port_released<T>(app: &AppHandle, port: Option<&str>, upload: impl FnOnce() -> T) -> T {
    let held = serial::release(app, port);
    let result = upload();
    if held {
        serial::resume(app);
    }
    result
}

/// The toolbar target's last build, for decoding a crash the monitor saw.
// shortcut: a one-file build is only seen as stale once its hidden sketch is rebuilt; compare the originals if that misleads.
pub fn crash_build(app: &AppHandle) -> crash::Build {
    let target = super::current_target(app);
    let rust = matches!(target.as_ref().and_then(|t| t.project.as_ref()), Some(EmbeddedProject::Rust { .. }));
    let root = target.and_then(|t| super::build_root(app, &t));
    let meta = root
        .as_deref()
        .and_then(|r| build_dir(app, r).ok())
        .and_then(|d| crash::load_meta(&d));
    crash::Build {
        meta,
        fingerprint: Box::new(move |board| root.as_deref().map_or(0, |r| fingerprint(r, board))),
        rust,
    }
}

fn build_dir(app: &AppHandle, root: &Path) -> Result<PathBuf, String> {
    use sha2::Digest;
    let hash = sha2::Sha256::digest(root.to_string_lossy().as_bytes());
    let name: String = hash[..8].iter().map(|b| format!("{b:02x}")).collect();
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("embedded")
        .join("build")
        .join(name))
}

/// Counts object files as arduino-cli writes them: it prints nothing until it is done.
fn count_objects(dir: &Path, since: SystemTime) -> usize {
    fn walk(dir: &Path, since: SystemTime, depth: u8, n: &mut usize) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for e in entries.flatten() {
            let path = e.path();
            if path.is_dir() && depth < 4 {
                walk(&path, since, depth + 1, n);
            } else if path.extension().is_some_and(|x| x == "o")
                && e.metadata()
                    .and_then(|m| m.modified())
                    .is_ok_and(|t| t >= since)
            {
                *n += 1;
            }
        }
    }
    let mut n = 0;
    walk(dir, since, 0, &mut n);
    n
}

fn compile_command(cli: &Path, fqbn: &str, build: &Path, sketch: &Path) -> Command {
    let (build, sketch) = (build.to_string_lossy(), sketch.to_string_lossy());
    arduino::command(
        cli,
        &[
            "compile",
            "--fqbn",
            fqbn,
            "--warnings",
            "default",
            "--build-path",
            &build,
            &sketch,
        ],
        &[],
    )
}

fn arduino_run(
    app: &AppHandle,
    job: &JobGuard,
    root: &Path,
    req: &Request,
) -> Result<Outcome, String> {
    let fqbn = req
        .board
        .as_deref()
        .filter(|b| !b.is_empty())
        .ok_or("Select a board first.")?;
    let port = req.port.as_deref().filter(|p| !p.is_empty());
    if req.action == Action::Upload {
        port.ok_or(NO_PORT)?;
        check_with(
            &ERASING_OPTION,
            fqbn.splitn(4, ':').nth(3).unwrap_or_default(),
            "the board options",
        )?;
    }
    let cli = super::cli_path(app)?;
    let build = build_dir(app, root)?;
    let root_key = root.to_string_lossy().into_owned();
    let stamp = fingerprint(root, fqbn);
    let state = app.state::<EmbeddedState>();
    let fresh = lock(&state.last_build).as_ref() == Some(&(root_key.clone(), stamp))
        && build.join("build.options.json").is_file();

    let mut usage = None;
    if req.action == Action::Verify || !fresh {
        emit_job(app, req.action, Phase::Compile, None, None);
        let mut cmd = compile_command(&cli, fqbn, &build, root);
        let done = Arc::new(AtomicBool::new(false));
        {
            let (app, done, build, action) = (app.clone(), done.clone(), build.clone(), req.action);
            let since = SystemTime::now();
            let _ = std::thread::Builder::new()
                .name("embedded-compile-progress".into())
                .spawn(move || {
                    let mut last = 0;
                    while !done.load(Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(700));
                        let n = count_objects(&build, since);
                        if n != last && !done.load(Ordering::Relaxed) {
                            last = n;
                            emit_job(
                                &app,
                                action,
                                Phase::Compile,
                                None,
                                Some(format!(
                                    "{n} file{} compiled",
                                    if n == 1 { "" } else { "s" }
                                )),
                            );
                        }
                    }
                });
        }
        let out = quiet(job, &mut cmd);
        done.store(true, Ordering::Relaxed);
        let out = out?;
        let v: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
        let compiler = ["compiler_out", "compiler_err"]
            .iter()
            .filter_map(|k| v.get(*k).and_then(Value::as_str))
            .collect::<String>();
        emit_output(
            app,
            if compiler.is_empty() {
                String::from_utf8_lossy(&out.stderr).into_owned()
            } else {
                compiler.clone()
            }
            .as_str(),
        );
        let mut problems = arduino_problems(&v);
        for p in &mut problems {
            p.message = redact(&p.message);
        }
        if problems.is_empty() {
            problems = redacted_problems(&compiler, root);
        }
        let ok =
            out.exit_code == Some(0) && v.get("success").and_then(Value::as_bool) != Some(false);
        if !ok || job.was_cancelled() {
            *lock(&state.last_build) = None;
            let error = v
                .get("error")
                .and_then(Value::as_str)
                .filter(|e| !e.contains("exit status"))
                .map(redact)
                .unwrap_or_else(|| "Build failed. See the Output tab.".into());
            return Ok(failed(problems, &error));
        }
        *lock(&state.last_build) = Some((root_key, stamp));
        let props: Vec<&str> = v
            .pointer("/builder_result/build_properties")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        if let Some(name) = props.iter().find_map(|p| p.strip_prefix("build.project_name=")) {
            crash::save_meta(
                &build,
                &crash::ElfMeta {
                    elf: build.join(format!("{name}.elf")),
                    addr2line: crash::arduino_addr2line(&props),
                    fingerprint: stamp,
                    board: fqbn.to_string(),
                },
            );
        }
        usage = arduino_usage(&v);
        if req.action == Action::Verify {
            return Ok(Outcome {
                ok: true,
                cancelled: false,
                message: summary(Action::Verify, &usage),
                problems,
                usage,
            });
        }
    } else {
        emit_output(app, "No changes since the last build; uploading it.\n");
    }

    let port = port.unwrap_or_default();
    emit_job(app, Action::Upload, Phase::Upload, None, None);
    emit_output(app, &format!("Uploading to {port}...\n"));
    let (root_s, build_s) = (
        root.to_string_lossy().into_owned(),
        build.to_string_lossy().into_owned(),
    );
    let mut cmd = arduino::command(
        &cli,
        &[
            "upload",
            "-p",
            port,
            "--fqbn",
            fqbn,
            "--input-dir",
            &build_s,
            &root_s,
        ],
        &[],
    );
    let out = with_port_released(app, Some(port), || quiet(job, &mut cmd))?;
    let v: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    let tool_out = ["/output/stdout", "/output/stderr", "/stdout", "/stderr"]
        .iter()
        .filter_map(|k| v.pointer(k).and_then(Value::as_str))
        .collect::<String>();
    emit_output(
        app,
        if tool_out.is_empty() {
            String::from_utf8_lossy(&out.stderr).into_owned()
        } else {
            tool_out.clone()
        }
        .as_str(),
    );
    if out.exit_code == Some(0) {
        return Ok(Outcome {
            ok: true,
            cancelled: false,
            message: summary(Action::Upload, &usage),
            problems: Vec::new(),
            usage,
        });
    }
    let all = format!(
        "{tool_out}{}",
        v.get("error").and_then(Value::as_str).unwrap_or_default()
    );
    let message = explain(&all)
        .map(str::to_string)
        .unwrap_or_else(|| "Upload failed. See the Output tab.".into());
    Ok(Outcome {
        ok: false,
        cancelled: false,
        message,
        problems: Vec::new(),
        usage,
    })
}

fn pio_run(app: &AppHandle, job: &JobGuard, root: &Path, req: &Request) -> Result<Outcome, String> {
    let pio =
        platformio::locate().ok_or("PlatformIO Core was not found. Install it, then try again.")?;
    let env = req
        .board
        .as_deref()
        .filter(|e| !e.is_empty())
        .ok_or("Select an environment first.")?;
    let mut cmd = Command::new(&pio);
    cmd.args(["run", "-e", env]);
    tool(&mut cmd, root);
    // Python buffers piped output; this keeps the Output tab live.
    cmd.env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .env("PLATFORMIO_DISABLE_PROGRESSBAR", "true");
    let phase = if req.action == Action::Upload {
        let ini = std::fs::read_to_string(root.join("platformio.ini")).unwrap_or_default();
        check_safe(
            &pio_values(&ini, env, &["upload_flags", "upload_command"]),
            "platformio.ini",
        )?;
        cmd.args(["-t", "upload"]);
        if let Some(port) = req.port.as_deref().filter(|p| !p.is_empty()) {
            cmd.args(["--upload-port", port]);
        }
        Phase::Upload
    } else {
        Phase::Compile
    };
    let progress = (req.action == Action::Upload).then_some((req.action, phase));
    emit_job(app, req.action, phase, None, None);
    let port = req.port.clone();
    let out = if req.action == Action::Upload {
        with_port_released(app, port.as_deref(), || {
            stream(app, job, &mut cmd, progress)
        })
    } else {
        stream(app, job, &mut cmd, progress)
    }?;
    let text = text_of(&out);
    let problems = redacted_problems(&text, root);
    let usage = pio_usage(&text);
    if out.exit_code == Some(0) {
        let elf = root.join(".pio").join("build").join(env).join("firmware.elf");
        if let (true, Ok(dir)) = (elf.is_file(), build_dir(app, root)) {
            let ini = std::fs::read_to_string(root.join("platformio.ini")).unwrap_or_default();
            let esp8266 = pio_values(&ini, env, &["platform"]).contains("8266");
            crash::save_meta(
                &dir,
                &crash::ElfMeta {
                    addr2line: crash::pio_addr2line(&elf, esp8266),
                    elf,
                    fingerprint: fingerprint(root, env),
                    board: env.to_string(),
                },
            );
        }
        return Ok(Outcome {
            ok: true,
            cancelled: false,
            message: summary(req.action, &usage),
            problems,
            usage,
        });
    }
    if req.action == Action::Upload && problems.iter().all(|p| p.severity != "error") {
        let message = explain(&text)
            .map(str::to_string)
            .unwrap_or_else(|| "Upload failed. See the Output tab.".into());
        return Ok(Outcome {
            ok: false,
            cancelled: false,
            message,
            problems,
            usage,
        });
    }
    Ok(failed(problems, "Build failed. See the Output tab."))
}

/// espflash's `--monitor` needs a terminal; the Serial Monitor takes its place.
fn without_monitor(runner: &str) -> Option<String> {
    let parts: Vec<&str> = runner.split_whitespace().collect();
    let kept: Vec<&str> = parts
        .iter()
        .copied()
        .filter(|p| *p != "--monitor" && *p != "-M")
        .collect();
    (runner.contains("espflash") && kept.len() != parts.len()).then(|| kept.join(" "))
}

fn cargo_run(
    app: &AppHandle,
    job: &JobGuard,
    root: &Path,
    target: Option<&str>,
    runner: Option<&str>,
    req: &Request,
) -> Result<Outcome, String> {
    let cargo = crate::modules::lsp::env::resolve_binary("cargo")
        .ok_or("cargo was not found. Install Rust (rustup), then try again.")?;
    let port = req.port.as_deref().filter(|p| !p.is_empty());
    let mut cmd = Command::new(&cargo);
    tool(&mut cmd, root);
    cmd.env("CARGO_TERM_PROGRESS_WHEN", "never");
    let upload = req.action == Action::Upload;
    if upload {
        let runner = runner.unwrap_or_default();
        check_safe(runner, "the cargo runner")?;
        let espflash = runner.contains("espflash");
        if espflash {
            cmd.env("ESPFLASH_PORT", port.ok_or(NO_PORT)?);
        }
        if let (Some(triple), Some(plain)) = (target, without_monitor(runner)) {
            let var = format!(
                "CARGO_TARGET_{}_RUNNER",
                triple.to_ascii_uppercase().replace(['-', '.'], "_")
            );
            cmd.env(var, plain);
        }
        // shortcut: a probe-rs runner keeps streaming RTT logs after flashing, so the job runs until Stop.
        cmd.args(["run", "--color", "never"]);
    } else {
        cmd.args(["build", "--color", "never"]);
    }
    let progress = upload.then_some((Action::Upload, Phase::Upload));
    emit_job(
        app,
        req.action,
        if upload {
            Phase::Upload
        } else {
            Phase::Compile
        },
        None,
        None,
    );
    let out = if upload {
        with_port_released(app, port, || stream(app, job, &mut cmd, progress))
    } else {
        stream(app, job, &mut cmd, progress)
    }?;
    let text = text_of(&out);
    let problems = redacted_problems(&text, root);
    if out.exit_code != Some(0) {
        if upload && problems.iter().all(|p| p.severity != "error") {
            let message = explain(&text)
                .map(str::to_string)
                .unwrap_or_else(|| "Upload failed. See the Output tab.".into());
            return Ok(Outcome {
                ok: false,
                cancelled: false,
                message,
                problems,
                usage: None,
            });
        }
        return Ok(failed(problems, "Build failed. See the Output tab."));
    }
    let usage = if upload {
        None
    } else {
        rust_usage(&cargo, root)
    };
    Ok(Outcome {
        ok: true,
        cancelled: false,
        message: summary(req.action, &usage),
        problems,
        usage,
    })
}

/// Sizes the ELF the last build wrote: a second, no-op `cargo build` names it.
fn rust_usage(cargo: &Path, root: &Path) -> Option<Usage> {
    let mut cmd = Command::new(cargo);
    cmd.args(["build", "--message-format=json", "--color", "never", "-q"]);
    tool(&mut cmd, root);
    let out = capture::run(&mut cmd, Duration::from_secs(120), LIMITS).ok()?;
    let elf = String::from_utf8_lossy(&out.stdout)
        .lines()
        .rev()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v.get("reason").and_then(Value::as_str) == Some("compiler-artifact"))
        .find_map(|v| {
            v.get("executable")
                .and_then(Value::as_str)
                .map(PathBuf::from)
        })?;
    let meta = std::fs::metadata(&elf).ok()?;
    if meta.len() > 256 << 20 {
        return None;
    }
    let (flash, ram) = elf_usage(&std::fs::read(&elf).ok()?)?;
    let (flash_max, ram_max) = std::fs::read_to_string(root.join("memory.x"))
        .map(|t| memory_x_limits(&t))
        .unwrap_or_default();
    Usage::new(
        Some(Mem::new(flash, flash_max)),
        Some(Mem::new(ram, ram_max)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_wifi_passwords_and_tokens() {
        let src = r#"Blink.ino:3:1: error: expected ';'
 const char* password = "hunter2hunter2"
 char pass[] = "abc"; #define SECRET_PASS "mypw1234"
 WiFi.begin("HomeNet", "letmein!") WiFi.begin(ssid, "x1")
 const char* ssid = "HomeNet";"#;
        let out = redact(src);
        for secret in [
            "hunter2hunter2",
            "\"abc\"",
            "mypw1234",
            "letmein!",
            "\"x1\"",
        ] {
            assert!(!out.contains(secret), "{secret} leaked: {out}");
        }
        assert!(
            out.contains("expected ';'") && out.contains("\"HomeNet\""),
            "{out}"
        );
    }

    #[test]
    fn explains_common_upload_failures() {
        assert_eq!(
            explain("A fatal error occurred: Failed to connect to ESP32: No serial data received."),
            Some(ESP_CONNECT)
        );
        assert_eq!(
            explain(
                "could not open port 'COM3': PermissionError(13, 'Access is denied.', None, 5)"
            ),
            Some(BUSY)
        );
        assert_eq!(
            explain("[Errno 13] could not open port /dev/ttyUSB0: [Errno 13] Permission denied"),
            Some(PERMISSION)
        );
        assert_eq!(
            explain("avrdude: stk500_getsync() attempt 10 of 10: not in sync: resp=0x00"),
            Some(NOT_RESPONDING)
        );
        assert_eq!(
            explain("avrdude: Expected signature for ATmega2560 is 1E 98 01"),
            Some(WRONG_BOARD)
        );
        assert_eq!(
            explain(
                "Error: cannot open port \\\\.\\COM99: The system cannot find the file specified."
            ),
            Some(PORT_GONE)
        );
        assert_eq!(explain("all good"), None);
    }

    #[test]
    fn refuses_erasing_fuses_and_bootloaders() {
        assert!(check_safe("espflash flash --erase-all", "x").is_err());
        assert!(check_safe("probe-rs run --chip-erase --chip nRF52840", "x").is_err());
        assert!(check_safe("-e -U lfuse:w:0xff:m", "x").is_err());
        assert!(check_with(&ERASING_OPTION, "wipe=sdk,baud=921600", "x").is_err());
        assert!(check_with(
            &ERASING_OPTION,
            "PartitionScheme=huge_app,EraseFlash=all",
            "x"
        )
        .is_err());
        assert!(check_with(&ERASING_OPTION, "EraseFlash=none", "x").is_ok());
        assert!(check_safe("espflash flash --bootloader target/bootloader.bin", "x").is_ok());
        assert!(check_safe("-U lock:w:0x0F:m", "x").is_err());
        assert!(check_safe("espflash flash --monitor", "x").is_ok());
        assert!(check_safe("probe-rs run --chip STM32F411CEUx", "x").is_ok());
        assert!(check_safe("--before default_reset --baud 921600", "x").is_ok());
        assert!(check_safe("", "x").is_ok());
    }

    #[test]
    fn reads_upload_settings_of_one_environment() {
        let ini = "[env]\nupload_flags = --baud 921600\n[env:uno]\nupload_flags =\n  -e\n  -V\n[env:esp]\nupload_speed = 1\n";
        assert!(check_safe(&pio_values(ini, "uno", &["upload_flags"]), "x").is_err());
        assert!(check_safe(&pio_values(ini, "esp", &["upload_flags"]), "x").is_ok());
        assert_eq!(
            pio_values(ini, "esp", &["upload_flags"]).trim(),
            "--baud 921600"
        );
    }

    #[test]
    fn reads_sizes() {
        let v = serde_json::json!({"builder_result": {"executable_sections_size": [
            {"name": "text", "size": 924, "max_size": 32256}, {"name": "data", "size": 1600, "max_size": 2048}]}});
        let u = arduino_usage(&v).unwrap();
        assert_eq!(
            u.flash,
            Some(Mem {
                used: 924,
                max: Some(32256),
                percent: Some(2.9)
            })
        );
        assert!(u.ram_warning);
        assert!(arduino_usage(&serde_json::json!({"builder_result": null})).is_none());

        let pio = "RAM:   [=         ]   6.6% (used 21640 bytes from 327680 bytes)\nFlash: [===       ]  25.7% (used 337329 bytes from 1310720 bytes)\n";
        let u = pio_usage(pio).unwrap();
        assert_eq!(u.ram.as_ref().unwrap().used, 21640);
        assert_eq!(u.flash.as_ref().unwrap().max, Some(1310720));
        assert!(!u.ram_warning);

        let mx = "MEMORY\n{\n  FLASH : ORIGIN = 0x08000000, LENGTH = 512K\n  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 0x20000\n}\n";
        assert_eq!(memory_x_limits(mx), (Some(512 << 10), Some(0x20000)));
    }

    #[test]
    fn sizes_a_32_bit_elf_by_section_flags() {
        // Header plus four section headers: null, .text (AX), .data (WA), .bss (WA, NOBITS).
        let mut elf = vec![0u8; 52 + 4 * 40];
        elf[..6].copy_from_slice(b"\x7fELF\x01\x01");
        elf[0x20..0x24].copy_from_slice(&52u32.to_le_bytes());
        elf[0x2E..0x30].copy_from_slice(&40u16.to_le_bytes());
        elf[0x30..0x32].copy_from_slice(&4u16.to_le_bytes());
        for (i, (kind, flags, size)) in [(0u32, 0u32, 0u32), (1, 6, 1000), (1, 3, 100), (8, 3, 400)]
            .into_iter()
            .enumerate()
        {
            let at = 52 + i * 40;
            elf[at + 4..at + 8].copy_from_slice(&kind.to_le_bytes());
            elf[at + 8..at + 12].copy_from_slice(&flags.to_le_bytes());
            elf[at + 20..at + 24].copy_from_slice(&size.to_le_bytes());
        }
        assert_eq!(elf_usage(&elf), Some((1100, 500)));
        assert_eq!(elf_usage(b"not an elf"), None);
    }

    #[test]
    fn reads_arduino_diagnostics() {
        let v = serde_json::json!({"builder_result": {"diagnostics": [
            {"severity": "ERROR", "message": "expected ',' or ';' before 'void'\n void setup() {}\n ^~~~", "file": "C:\\s\\Bad\\Bad.ino", "line": 2, "column": 1}]}});
        let p = arduino_problems(&v);
        assert_eq!(p.len(), 1);
        assert_eq!(
            (p[0].severity, p[0].line, p[0].message.as_str()),
            ("error", 2, "expected ',' or ';' before 'void'")
        );
    }

    #[test]
    fn fingerprint_follows_sources_and_board() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("a.ino"), "x").unwrap();
        std::fs::create_dir(tmp.path().join("build")).unwrap();
        let a = fingerprint(tmp.path(), "arduino:avr:uno");
        std::fs::write(tmp.path().join("build").join("out.o"), "o").unwrap();
        assert_eq!(fingerprint(tmp.path(), "arduino:avr:uno"), a);
        assert_ne!(fingerprint(tmp.path(), "arduino:avr:nano"), a);
        std::fs::write(tmp.path().join("a.ino"), "xy").unwrap();
        assert_ne!(fingerprint(tmp.path(), "arduino:avr:uno"), a);
    }

    /// `MAURF_TEST_ARDUINO_CLI=<exe> MAURF_TEST_FQBNS=arduino:avr:uno,esp32:esp32:esp32 cargo test compiles_real -- --ignored`
    #[test]
    #[ignore = "needs arduino-cli and the cores of MAURF_TEST_FQBNS"]
    fn compiles_real_sketches() {
        let cli =
            PathBuf::from(std::env::var("MAURF_TEST_ARDUINO_CLI").expect("MAURF_TEST_ARDUINO_CLI"));
        let fqbns = std::env::var("MAURF_TEST_FQBNS").unwrap_or_else(|_| "arduino:avr:uno".into());
        let tmp = tempfile::tempdir().unwrap();
        let sketch = |name: &str, code: &str| {
            let dir = tmp.path().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(format!("{name}.ino")), code).unwrap();
            dir
        };
        let blink = sketch("Blink", "const char* password = \"hunter2hunter2\";\nvoid setup() { pinMode(2, OUTPUT); }\nvoid loop() { digitalWrite(2, password[0] & 1); delay(500); }\n");
        for fqbn in fqbns.split(',') {
            let build = tmp.path().join(fqbn.replace(':', "_"));
            let out = capture::run(
                &mut compile_command(&cli, fqbn, &build, &blink),
                TIMEOUT,
                LIMITS,
            )
            .unwrap();
            let v: Value = serde_json::from_slice(&out.stdout).unwrap();
            assert_eq!(out.exit_code, Some(0), "{fqbn}: {v}");
            let usage = arduino_usage(&v).unwrap_or_else(|| panic!("{fqbn}: no sizes in {v}"));
            let flash = usage.flash.unwrap();
            assert!(
                flash.used > 0 && flash.percent.is_some(),
                "{fqbn}: {flash:?}"
            );
            assert!(usage.ram.unwrap().max.is_some(), "{fqbn}");
            eprintln!("{fqbn}: {}", summary(Action::Verify, &arduino_usage(&v)));
        }
        let bad = sketch(
            "Bad",
            "int x = 1\nconst char* pass = \"letmein12\"; void setup() {}\nvoid loop() {}\n",
        );
        let fqbn = fqbns.split(',').next().unwrap();
        let out = capture::run(
            &mut compile_command(&cli, fqbn, &tmp.path().join("bad-build"), &bad),
            TIMEOUT,
            LIMITS,
        )
        .unwrap();
        assert_ne!(out.exit_code, Some(0));
        let v: Value = serde_json::from_slice(&out.stdout).unwrap();
        let problems = arduino_problems(&v);
        assert_eq!(
            problems.first().map(|p| (p.severity, p.line)),
            Some(("error", 2)),
            "{v}"
        );
        assert!(problems[0].file.ends_with("Bad.ino"));
        let compiler = v["compiler_err"].as_str().unwrap();
        assert!(compiler.contains("letmein12") && !redact(compiler).contains("letmein12"));
    }

    /// `MAURF_TEST_ARDUINO_CLI=<exe> [MAURF_TEST_FQBNS=…] cargo test compiles_one_real_file -- --ignored`
    #[test]
    #[ignore = "needs arduino-cli and the cores of MAURF_TEST_FQBNS"]
    fn compiles_one_real_file_and_points_errors_at_it() {
        let cli = PathBuf::from(std::env::var("MAURF_TEST_ARDUINO_CLI").expect("MAURF_TEST_ARDUINO_CLI"));
        let fqbn = std::env::var("MAURF_TEST_FQBNS").unwrap_or_else(|_| "arduino:avr:uno".into());
        let fqbn = fqbn.split(',').next().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let proj = tmp.path().join("My Project");
        let write = |rel: &str, text: &str| {
            let p = proj.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, text).unwrap();
            p
        };
        let main = write("app/main.cpp", "#include \"led.h\"\n#include \"../shared/pins.h\"\nvoid setup() { pinMode(LED, OUTPUT); }\nvoid loop() { blink(); }\n");
        write("app/led.h", "#pragma once\nvoid blink();\n");
        let led = write("app/led.cpp", "#include <Arduino.h>\n#include \"led.h\"\n#include \"../shared/pins.h\"\nvoid blink() { digitalWrite(LED, !digitalRead(LED)); delay(500); }\n");
        write("shared/pins.h", "#pragma once\n#define LED 2\n");
        let out = tmp.path().join("files");
        let build = |sketch: &super::super::target::Sketch| {
            let dir = tmp.path().join("build");
            let out = capture::run(&mut compile_command(&cli, fqbn, &dir, &sketch.root), TIMEOUT, LIMITS).unwrap();
            let v: Value = serde_json::from_slice(&out.stdout).unwrap();
            let mut problems = arduino_problems(&v);
            if problems.is_empty() {
                problems = diagnose::problems(v["compiler_err"].as_str().unwrap_or_default(), &sketch.root);
            }
            sketch.map_problems(&mut problems);
            (out.exit_code == Some(0), problems, v)
        };
        let sketch = super::super::target::generate(&out, &main, &proj, &|_| true).unwrap();
        let (ok, problems, v) = build(&sketch);
        assert!(ok, "{v}");
        assert!(problems.is_empty(), "{problems:?}");
        assert!(arduino_usage(&v).is_some());

        // Errors in the file and in a file it pulls in name the originals and their lines.
        std::fs::write(&main, "#include \"led.h\"\n#include \"../shared/pins.h\"\nvoid setup() { pinMode(LED, OUTPUT) }\nvoid loop() { blink(); }\n").unwrap();
        std::fs::write(&led, "#include <Arduino.h>\n#include \"led.h\"\n#include \"../shared/pins.h\"\nvoid blink() { undefined_call(); }\n").unwrap();
        let sketch = super::super::target::generate(&out, &main, &proj, &|_| true).unwrap();
        let (ok, problems, v) = build(&sketch);
        assert!(!ok);
        let canon = |p: &Path| crate::modules::fs::to_canon(std::fs::canonicalize(p).unwrap()).to_lowercase();
        let at = |p: &Path| problems.iter().filter(|x| x.severity == "error" && x.file.replace('\\', "/").to_lowercase() == canon(p)).map(|x| x.line).collect::<Vec<_>>();
        assert_eq!(at(&main), [3], "{problems:#?}\n{v}");
        assert_eq!(at(&led), [4], "{problems:#?}");
        let root = crate::modules::fs::to_canon(&sketch.root).to_lowercase();
        assert!(problems.iter().all(|p| !p.file.replace('\\', "/").to_lowercase().starts_with(&root)), "{problems:#?}");
    }

    #[test]
    fn strips_only_espflash_monitor() {
        assert_eq!(
            without_monitor("espflash flash --monitor"),
            Some("espflash flash".into())
        );
        assert_eq!(
            without_monitor("espflash flash -M --chip esp32"),
            Some("espflash flash --chip esp32".into())
        );
        assert_eq!(without_monitor("espflash flash"), None);
        assert_eq!(without_monitor("probe-rs run --chip X"), None);
    }
}
