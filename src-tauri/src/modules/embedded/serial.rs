//! The Serial Monitor's connection: one port at a time, read on its own
//! thread, cut into lines and sent to the UI in batches. It reconnects by
//! itself after uploads, resets and replugging. What the board prints is
//! shown, never logged; it reaches disk only through Save log.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::io::{ErrorKind, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::crash::{self, Crash, Detector, Report};
use super::monitor::{self, Log, Raw, Sample, Shown, Splitter};

/// Payload: `Batch`.
pub const DATA_EVENT: &str = "embedded:serial";
/// Payload: `Status`.
pub const STATE_EVENT: &str = "embedded:serial-state";
/// Payload: `crash::Crash`.
pub const CRASH_EVENT: &str = "embedded:serial-crash";

const READ_TIMEOUT: Duration = Duration::from_millis(50);
const BATCH: Duration = Duration::from_millis(50);
const RETRY: Duration = Duration::from_millis(500);
/// Without data for this long, check the port still exists: some USB serial
/// drivers never report an unplug to an open port.
const PRESENCE: Duration = Duration::from_secs(1);
/// A crash dump with no new line for this long is complete (the board hung).
const DUMP_IDLE: Duration = Duration::from_millis(1500);
/// A flood shows its newest lines; the log keeps the rest for Save log.
const MAX_BATCH_LINES: usize = 500;
const MAX_BATCH_SAMPLES: usize = 2000;
const SNAPSHOT_LINES: usize = 5000;
const SNAPSHOT_SAMPLES: usize = 20_000;
const MAX_CRASHES: usize = 20;

/// How to open the port. Some boards reset when DTR or RTS changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Options {
    pub baud: u32,
    pub dtr: bool,
    pub rts: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Link {
    #[default]
    Closed,
    Connected,
    /// The port went away or is busy; retrying until it is back.
    Waiting,
    /// Let go for an upload.
    Paused,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Status {
    pub port: Option<String>,
    pub baud: Option<u32>,
    pub link: Link,
    pub error: Option<String>,
}

/// New lines since the last batch, the line still arriving, and plot values.
#[derive(Debug, Default, Serialize)]
pub struct Batch {
    lines: Vec<Shown>,
    partial: Option<Shown>,
    /// Lines not sent because output came too fast (they are in the log).
    skipped: usize,
    samples: Vec<Sample>,
}

/// What the monitor and plotter show after a reload or a view change.
#[derive(Debug, Default, Serialize)]
pub struct Snapshot {
    lines: Vec<Shown>,
    partial: Option<Shown>,
    crashes: Vec<Crash>,
    samples: Vec<Sample>,
}

#[derive(Default)]
pub struct SerialState {
    session: Mutex<Option<Session>>,
    log: Mutex<Log>,
    crashes: Mutex<VecDeque<Crash>>,
    hex: AtomicBool,
}

struct Shared {
    port: String,
    opts: Options,
    stop: AtomicBool,
    hold: AtomicBool,
    writer: Mutex<Option<Box<dyn serialport::SerialPort>>>,
    status: Mutex<Status>,
}

struct Session {
    shared: Arc<Shared>,
    reader: Option<JoinHandle<()>>,
}

impl Session {
    /// Stops the reader and waits for it, so the port is free when this returns.
    fn close(mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

pub fn status(app: &AppHandle) -> Status {
    let state = app.state::<SerialState>();
    let session = lock(&state.session);
    session
        .as_ref()
        .map(|s| lock(&s.shared.status).clone())
        .unwrap_or_default()
}

fn set_link(app: &AppHandle, shared: &Shared, link: Link, error: Option<String>) {
    let status = {
        let mut status = lock(&shared.status);
        if status.link == link && status.error == error {
            return;
        }
        status.link = link;
        status.error = error;
        status.clone()
    };
    let _ = app.emit(STATE_EVENT, &status);
}

type Handles = (Box<dyn serialport::SerialPort>, Box<dyn serialport::SerialPort>);

fn connect(port: &str, opts: Options) -> Result<Handles, String> {
    let mut reader = serialport::new(port, opts.baud)
        .timeout(READ_TIMEOUT)
        .dtr_on_open(opts.dtr)
        .open()
        .map_err(|e| {
            super::build::explain(&e.to_string())
                .map(str::to_string)
                .unwrap_or_else(|| format!("Could not open {port}: {e}"))
        })?;
    let _ = reader.write_request_to_send(opts.rts);
    let writer = reader
        .try_clone()
        .map_err(|e| format!("Could not open {port}: {e}"))?;
    Ok((reader, writer))
}

fn present(port: &str) -> bool {
    serialport::available_ports().map_or(true, |ports| {
        ports
            .iter()
            .any(|p| super::ports::same_port(&p.port_name, port))
    })
}

/// Sleeps up to `d`, waking early when the monitor is closed.
fn rest(shared: &Shared, d: Duration) {
    let end = Instant::now() + d;
    while Instant::now() < end && !shared.stop.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn shown(seq: u64, raw: &Raw, hex: bool) -> Shown {
    Shown {
        seq,
        t: raw.t,
        text: if hex {
            monitor::hex(&raw.bytes)
        } else {
            monitor::text(&raw.bytes)
        },
    }
}

/// Turns bytes into batches for the UI, plot samples and crash reports.
#[derive(Default)]
struct Feed {
    splitter: Splitter,
    detector: Detector,
    fresh: Vec<Raw>,
    dirty: bool,
    sent: Option<Instant>,
    last_line: Option<Instant>,
}

impl Feed {
    fn push(&mut self, bytes: &[u8]) {
        self.splitter.push(bytes, now_ms(), &mut self.fresh);
        self.dirty = true;
    }

    fn tick(&mut self, app: &AppHandle) {
        if self.dirty && self.sent.is_none_or(|t| t.elapsed() >= BATCH) {
            self.emit(app);
        }
        if self.detector.active() && self.last_line.is_some_and(|t| t.elapsed() >= DUMP_IDLE) {
            if let Some(report) = self.detector.finish() {
                decode_later(app, report);
            }
        }
    }

    fn emit(&mut self, app: &AppHandle) {
        if !self.dirty {
            return;
        }
        self.dirty = false;
        self.sent = Some(Instant::now());
        if !self.fresh.is_empty() {
            self.last_line = self.sent;
        }
        let state = app.state::<SerialState>();
        let hex = state.hex.load(Ordering::Relaxed);
        let mut batch = Batch::default();
        let mut reports = Vec::new();
        let count = self.fresh.len();
        {
            let mut log = lock(&state.log);
            for (i, raw) in self.fresh.drain(..).enumerate() {
                let text = monitor::text(&raw.bytes);
                let seq = log.next_seq();
                if let Some(values) = monitor::values(&text) {
                    let sample = Sample { t: raw.t, values };
                    batch.samples.push(sample.clone());
                    log.push_sample(sample);
                }
                reports.extend(self.detector.push(seq, &text));
                if i + MAX_BATCH_LINES >= count {
                    let text = if hex { monitor::hex(&raw.bytes) } else { text };
                    batch.lines.push(Shown { seq, t: raw.t, text });
                } else {
                    batch.skipped += 1;
                }
                log.push(raw);
            }
            log.partial = self.splitter.partial();
            batch.partial = log.partial.as_ref().map(|p| shown(log.next_seq(), p, hex));
        }
        let extra = batch.samples.len().saturating_sub(MAX_BATCH_SAMPLES);
        batch.samples.drain(..extra);
        let _ = app.emit(DATA_EVENT, &batch);
        for report in reports {
            decode_later(app, report);
        }
    }
}

/// Decodes off the reader thread: addr2line takes a moment.
fn decode_later(app: &AppHandle, report: Report) {
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("embedded-crash".into())
        .spawn(move || {
            let crash = crash::decode(&report, super::build::crash_build(&app));
            let state = app.state::<SerialState>();
            {
                let mut crashes = lock(&state.crashes);
                if crashes.len() >= MAX_CRASHES {
                    crashes.pop_front();
                }
                crashes.push_back(crash.clone());
            }
            let _ = app.emit(CRASH_EVENT, &crash);
        });
}

fn read_loop(app: AppHandle, shared: Arc<Shared>, mut port: Option<Box<dyn serialport::SerialPort>>) {
    let mut feed = Feed::default();
    let mut buf = vec![0u8; 8192];
    let mut last_data = Instant::now();
    while !shared.stop.load(Ordering::SeqCst) {
        if shared.hold.load(Ordering::SeqCst) {
            if port.take().is_some() {
                *lock(&shared.writer) = None;
            }
            feed.emit(&app);
            set_link(&app, &shared, Link::Paused, None);
            std::thread::sleep(Duration::from_millis(20));
            continue;
        }
        let Some(open) = port.as_mut() else {
            match connect(&shared.port, shared.opts) {
                Ok((reader, writer)) => {
                    port = Some(reader);
                    *lock(&shared.writer) = Some(writer);
                    last_data = Instant::now();
                    set_link(&app, &shared, Link::Connected, None);
                }
                Err(e) => {
                    let why = if present(&shared.port) {
                        e
                    } else {
                        format!("Waiting for {} to come back (unplugged or resetting).", shared.port)
                    };
                    set_link(&app, &shared, Link::Waiting, Some(why));
                    rest(&shared, RETRY);
                }
            }
            continue;
        };
        let lost = match open.read(&mut buf) {
            Ok(n) if n > 0 => {
                feed.push(&buf[..n]);
                last_data = Instant::now();
                false
            }
            Err(e) if !matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::Interrupted | ErrorKind::WouldBlock) => true,
            // Nothing arrived (Ok(0) is how some systems report a vanished device).
            other => {
                if matches!(other, Ok(0)) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                if last_data.elapsed() >= PRESENCE {
                    last_data = Instant::now();
                    !present(&shared.port)
                } else {
                    false
                }
            }
        };
        if lost {
            port = None;
            *lock(&shared.writer) = None;
            feed.emit(&app);
            let why = format!("Lost {}: the board was unplugged or reset. Reconnecting when it is back.", shared.port);
            set_link(&app, &shared, Link::Waiting, Some(why));
        }
        feed.tick(&app);
    }
    drop(port);
    *lock(&shared.writer) = None;
    feed.emit(&app);
}

/// Opens `port` (closing any other first). DTR and RTS are set as chosen: high
/// for both is what the Arduino IDE does, so an Uno resets and shows its
/// setup() output while an ESP32 with the usual auto-reset circuit just runs.
pub fn open(app: &AppHandle, port: &str, opts: Options) -> Result<Status, String> {
    close(app);
    let (reader, writer) = connect(port, opts)?;
    let status = Status {
        port: Some(port.to_string()),
        baud: Some(opts.baud),
        link: Link::Connected,
        error: None,
    };
    let shared = Arc::new(Shared {
        port: port.to_string(),
        opts,
        stop: AtomicBool::new(false),
        hold: AtomicBool::new(false),
        writer: Mutex::new(Some(writer)),
        status: Mutex::new(status.clone()),
    });
    let (handle, thread_shared) = (app.clone(), shared.clone());
    let reader = std::thread::Builder::new()
        .name("embedded-serial".into())
        .spawn(move || read_loop(handle, thread_shared, Some(reader)))
        .map_err(|e| e.to_string())?;
    let state = app.state::<SerialState>();
    *lock(&state.session) = Some(Session {
        shared,
        reader: Some(reader),
    });
    let _ = app.emit(STATE_EVENT, &status);
    Ok(status)
}

pub fn close(app: &AppHandle) {
    let state = app.state::<SerialState>();
    let session = lock(&state.session).take();
    if let Some(session) = session {
        session.close();
        let _ = app.emit(STATE_EVENT, Status::default());
    }
}

pub fn write(app: &AppHandle, data: &str) -> Result<(), String> {
    let state = app.state::<SerialState>();
    let shared = lock(&state.session)
        .as_ref()
        .map(|s| s.shared.clone())
        .ok_or("The Serial Monitor is not connected.")?;
    let mut writer = lock(&shared.writer);
    let writer = writer
        .as_mut()
        .ok_or("The board is not connected right now. Wait for it to reconnect.")?;
    writer
        .write_all(data.as_bytes())
        .and_then(|_| writer.flush())
        .map_err(|e| format!("Could not send: {e}"))
}

/// Lets go of the port for an upload if the monitor holds it (any port when
/// the toolchain picks one itself). Returns whether to `resume` afterwards.
pub fn release(app: &AppHandle, port: Option<&str>) -> bool {
    let state = app.state::<SerialState>();
    let shared = match lock(&state.session).as_ref() {
        Some(s) if port.is_none_or(|p| super::ports::same_port(&s.shared.port, p)) => s.shared.clone(),
        _ => return false,
    };
    shared.hold.store(true, Ordering::SeqCst);
    // The reader drops the port within one read timeout.
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline && lock(&shared.status).link != Link::Paused {
        std::thread::sleep(Duration::from_millis(10));
    }
    true
}

/// Takes the port back after an upload; boards that re-enumerate are waited for.
pub fn resume(app: &AppHandle) {
    let state = app.state::<SerialState>();
    let session = lock(&state.session);
    if let Some(s) = session.as_ref() {
        s.shared.hold.store(false, Ordering::SeqCst);
    }
}

/// What the agent reads: lines numbered `since` and later as text (the newest
/// `max` of them), the line still arriving, and the crashes decoded after `since`.
pub struct Reading {
    pub lines: Vec<String>,
    /// Lines from `since` on that `max` left out.
    pub skipped: usize,
    pub partial: Option<String>,
    pub crashes: Vec<String>,
    /// The number the next line will get.
    pub next: u64,
}

pub fn read_since(app: &AppHandle, since: u64, max: usize) -> Reading {
    let state = app.state::<SerialState>();
    let crashes = lock(&state.crashes).iter().filter(|c| c.after >= since).map(crash_text).collect();
    let log = lock(&state.log);
    reading(&log, since, max, crashes)
}

pub(super) fn reading(log: &Log, since: u64, max: usize, crashes: Vec<String>) -> Reading {
    let next = log.next_seq();
    // Lines are numbered without gaps, so the newest `next - since` are the ones from `since` on.
    let count = usize::try_from(next.saturating_sub(since)).unwrap_or(usize::MAX);
    let fresh: Vec<&Raw> = log.tail(count).map(|(_, raw)| raw).collect();
    let skipped = fresh.len().saturating_sub(max);
    Reading {
        lines: fresh[skipped..].iter().map(|raw| monitor::text(&raw.bytes)).collect(),
        skipped,
        partial: log.partial.as_ref().map(|p| monitor::text(&p.bytes)),
        crashes,
        next,
    }
}

/// The number the next monitor line will get.
pub fn next_seq(app: &AppHandle) -> u64 {
    lock(&app.state::<SerialState>().log).next_seq()
}

/// The newest lines, in text or hex; later batches follow that choice.
pub fn snapshot(app: &AppHandle, hex: bool) -> Snapshot {
    let state = app.state::<SerialState>();
    state.hex.store(hex, Ordering::Relaxed);
    let crashes = lock(&state.crashes).iter().cloned().collect();
    let log = lock(&state.log);
    Snapshot {
        lines: log.tail(SNAPSHOT_LINES).map(|(seq, raw)| shown(seq, raw, hex)).collect(),
        partial: log.partial.as_ref().map(|p| shown(log.next_seq(), p, hex)),
        crashes,
        samples: log.samples(SNAPSHOT_SAMPLES).cloned().collect(),
    }
}

/// Clears the monitor's lines and decoded crashes; the plot keeps its data.
pub fn clear(app: &AppHandle) {
    let state = app.state::<SerialState>();
    lock(&state.log).clear_lines();
    lock(&state.crashes).clear();
}

fn crash_text(crash: &Crash) -> String {
    let mut out = String::from("--- Decoded crash ---\n");
    if let Some(note) = &crash.note {
        out.push_str(note);
        out.push('\n');
    }
    for f in &crash.frames {
        let place = match (&f.file, f.line) {
            (Some(file), Some(line)) => format!(" at {file}:{line}"),
            (Some(file), None) => format!(" at {file}"),
            _ => String::new(),
        };
        let indent = if f.inlined { "  (inlined by) " } else { "" };
        let _ = writeln!(out, "{indent}{}: {}{place}", f.address, f.function.as_deref().unwrap_or("??"));
    }
    out
}

fn check_save_path(path: &Path, extensions: &[&str]) -> Result<(), String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    if !path.is_absolute() || !ext.is_some_and(|e| extensions.contains(&e.as_str())) {
        return Err(format!("Save as a .{} file.", extensions[0]));
    }
    Ok(())
}

/// Writes the monitor's log as shown (text or hex), with decoded crashes.
/// Only ever on the user's Save log.
pub fn save_log(app: &AppHandle, path: &Path, timestamps: bool, offset_minutes: i32) -> Result<(), String> {
    check_save_path(path, &["log", "txt"])?;
    let state = app.state::<SerialState>();
    let hex = state.hex.load(Ordering::Relaxed);
    let crashes: Vec<Crash> = lock(&state.crashes).iter().cloned().collect();
    let out = log_text(&lock(&state.log), &crashes, hex, timestamps.then_some(offset_minutes));
    crate::modules::fs::file::write_atomic(path, out.as_bytes()).map_err(|e| format!("Could not save the log: {e}"))
}

/// The log as Save log writes it; `clock` is the UTC offset when timestamps are on.
fn log_text(log: &Log, crashes: &[Crash], hex: bool, clock: Option<i32>) -> String {
    let mut out = String::new();
    let partial = log.partial.as_ref().map(|p| (log.next_seq(), p));
    for (seq, raw) in log.tail(usize::MAX).chain(partial) {
        if let Some(offset) = clock {
            let _ = write!(out, "{} -> ", monitor::clock(raw.t, offset));
        }
        out.push_str(&shown(seq, raw, hex).text);
        out.push('\n');
        for crash in crashes.iter().filter(|c| c.after == seq) {
            out.push_str(&crash_text(crash));
        }
    }
    out
}

/// Every plotted sample as CSV.
pub fn export_csv(app: &AppHandle, path: &Path) -> Result<(), String> {
    check_save_path(path, &["csv"])?;
    let state = app.state::<SerialState>();
    let csv = monitor::csv(lock(&state.log).samples(usize::MAX));
    crate::modules::fs::file::write_atomic(path, csv.as_bytes()).map_err(|e| format!("Could not export: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::embedded::crash::Frame;

    #[test]
    fn writes_decoded_crashes_as_text() {
        let crash = Crash {
            after: 3,
            frames: vec![
                Frame { address: "0x400d15f1".into(), function: Some("crash(int)".into()), file: Some("/s/Crash.ino".into()), line: Some(4), inlined: false },
                Frame { address: "0x400d15f1".into(), function: Some("inner()".into()), file: Some("/s/a.h".into()), line: None, inlined: true },
                Frame { address: "0x40000400".into(), function: None, file: None, line: None, inlined: false },
            ],
            note: None,
        };
        assert_eq!(
            crash_text(&crash),
            "--- Decoded crash ---\n0x400d15f1: crash(int) at /s/Crash.ino:4\n  (inlined by) 0x400d15f1: inner() at /s/a.h\n0x40000400: ??\n"
        );
    }

    #[test]
    fn saves_the_log_as_shown() {
        let mut log = Log::default();
        log.push(Raw { t: 1_000, bytes: b"boot\r\n".to_vec() });
        let seq = log.push(Raw { t: 2_500, bytes: b"Guru Meditation Error\n".to_vec() });
        log.partial = Some(Raw { t: 3_000, bytes: b"> ".to_vec() });
        let crash = Crash { after: seq, frames: Vec::new(), note: Some("stale".into()) };
        assert_eq!(
            log_text(&log, &[crash], false, Some(0)),
            "00:00:01.000 -> boot\n00:00:02.500 -> Guru Meditation Error\n--- Decoded crash ---\nstale\n00:00:03.000 -> > \n"
        );
        assert_eq!(log_text(&log, &[], true, None), "62 6F 6F 74 0D 0A\n47 75 72 75 20 4D 65 64 69 74 61 74 69 6F 6E 20 45 72 72 6F 72 0A\n3E 20\n");
    }

    #[test]
    fn saves_only_to_the_expected_kind_of_file() {
        let abs = if cfg!(windows) { "C:\\logs\\serial" } else { "/logs/serial" };
        assert!(check_save_path(Path::new(&format!("{abs}.log")), &["log", "txt"]).is_ok());
        assert!(check_save_path(Path::new(&format!("{abs}.TXT")), &["log", "txt"]).is_ok());
        assert!(check_save_path(Path::new(&format!("{abs}.exe")), &["log", "txt"]).is_err());
        assert!(check_save_path(Path::new("serial.csv"), &["csv"]).is_err(), "relative");
    }
}
