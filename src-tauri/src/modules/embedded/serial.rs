//! The Serial Monitor: one open port at a time, read on its own thread and
//! sent to the UI in small batches. What the board prints is shown, never logged.

use std::io::{ErrorKind, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// Payload: the text the board sent.
pub const DATA_EVENT: &str = "embedded:serial";
/// Payload: `Status`.
pub const STATE_EVENT: &str = "embedded:serial-state";

const READ_TIMEOUT: Duration = Duration::from_millis(50);
const BATCH: Duration = Duration::from_millis(40);

#[derive(Default)]
pub struct SerialState {
    session: Mutex<Option<Session>>,
}

struct Session {
    port: String,
    baud: u32,
    writer: Box<dyn serialport::SerialPort>,
    stop: Arc<AtomicBool>,
    reader: Option<JoinHandle<()>>,
}

impl Session {
    /// Stops the reader and waits for it, so the port is free when this returns.
    fn close(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    pub port: Option<String>,
    pub baud: Option<u32>,
    /// Why the monitor closed on its own (board unplugged, port busy).
    pub error: Option<String>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn status(app: &AppHandle) -> Status {
    let state = app.state::<SerialState>();
    let session = lock(&state.session);
    Status {
        port: session.as_ref().map(|s| s.port.clone()),
        baud: session.as_ref().map(|s| s.baud),
        error: None,
    }
}

fn emit_state(app: &AppHandle, status: &Status) {
    let _ = app.emit(STATE_EVENT, status);
}

/// Bytes up to the last whole UTF-8 character; a split one waits for the next read.
fn complete_utf8(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        // Not text (wrong baud rate, binary): shown with replacement characters.
        Err(_) => bytes.len(),
    }
}

fn read_loop(
    app: AppHandle,
    mut port: Box<dyn serialport::SerialPort>,
    stop: Arc<AtomicBool>,
    name: String,
) {
    let mut buf = [0u8; 4096];
    let mut pending: Vec<u8> = Vec::new();
    let mut last = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        match port.read(&mut buf) {
            Ok(n) => pending.extend_from_slice(&buf[..n]),
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::TimedOut | ErrorKind::Interrupted | ErrorKind::WouldBlock
                ) => {}
            Err(_) => {
                drop(port);
                let state = app.state::<SerialState>();
                let mut session = lock(&state.session);
                if session
                    .as_ref()
                    .is_some_and(|s| Arc::ptr_eq(&s.stop, &stop))
                {
                    // Dropped, not closed: this thread is the reader.
                    drop(session.take());
                    drop(session);
                    let error =
                        format!("Lost the connection to {name}: the board was unplugged or reset.");
                    emit_state(
                        &app,
                        &Status {
                            port: None,
                            baud: None,
                            error: Some(error),
                        },
                    );
                }
                return;
            }
        }
        if !pending.is_empty() && (last.elapsed() >= BATCH || pending.len() >= 16 * 1024) {
            let cut = complete_utf8(&pending);
            if cut > 0 {
                let text = String::from_utf8_lossy(&pending[..cut]).into_owned();
                pending.drain(..cut);
                let _ = app.emit(DATA_EVENT, text);
                last = Instant::now();
            }
        }
    }
}

/// Opens `port` (closing any other first). DTR then RTS go high, as in the
/// Arduino IDE: an Uno resets so its setup() output shows, and an ESP32 with
/// the usual auto-reset circuit neither resets nor enters its bootloader.
pub fn open(app: &AppHandle, port: &str, baud: u32) -> Result<Status, String> {
    close(app);
    let mut writer = serialport::new(port, baud)
        .timeout(READ_TIMEOUT)
        .dtr_on_open(true)
        .open()
        .map_err(|e| {
            super::build::explain(&e.to_string())
                .map(str::to_string)
                .unwrap_or_else(|| format!("Could not open {port}: {e}"))
        })?;
    let _ = writer.write_request_to_send(true);
    let reader_port = writer
        .try_clone()
        .map_err(|e| format!("Could not open {port}: {e}"))?;
    let stop = Arc::new(AtomicBool::new(false));
    let (handle, flag, name) = (app.clone(), stop.clone(), port.to_string());
    let reader = std::thread::Builder::new()
        .name("embedded-serial".into())
        .spawn(move || read_loop(handle, reader_port, flag, name))
        .map_err(|e| e.to_string())?;
    let state = app.state::<SerialState>();
    *lock(&state.session) = Some(Session {
        port: port.to_string(),
        baud,
        writer,
        stop,
        reader: Some(reader),
    });
    let status = Status {
        port: Some(port.to_string()),
        baud: Some(baud),
        error: None,
    };
    emit_state(app, &status);
    Ok(status)
}

pub fn close(app: &AppHandle) {
    let state = app.state::<SerialState>();
    let session = lock(&state.session).take();
    if let Some(session) = session {
        session.close();
        emit_state(app, &Status::default());
    }
}

pub fn write(app: &AppHandle, data: &str) -> Result<(), String> {
    let state = app.state::<SerialState>();
    let mut session = lock(&state.session);
    let session = session
        .as_mut()
        .ok_or("The Serial Monitor is not connected.")?;
    session
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| session.writer.flush())
        .map_err(|e| format!("Could not send: {e}"))
}

/// Closes the monitor for an upload if it holds `port` (any port when the
/// toolchain picks one itself); returns what to reopen afterwards.
pub fn release(app: &AppHandle, port: Option<&str>) -> Option<(String, u32)> {
    let state = app.state::<SerialState>();
    let session = {
        let mut guard = lock(&state.session);
        if !guard
            .as_ref()
            .is_some_and(|s| port.is_none_or(|p| super::ports::same_port(&s.port, p)))
        {
            return None;
        }
        guard.take()?
    };
    let held = (session.port.clone(), session.baud);
    session.close();
    emit_state(app, &Status::default());
    Some(held)
}

/// Reopens the monitor after an upload. Boards with native USB drop off the
/// bus while they reboot, so this retries for a few seconds.
pub fn reconnect(app: &AppHandle, port: String, baud: u32) {
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("embedded-serial-reconnect".into())
        .spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(6);
            loop {
                std::thread::sleep(Duration::from_millis(400));
                match open(&app, &port, baud) {
                    Ok(_) => return,
                    Err(e) if Instant::now() >= deadline => {
                        emit_state(
                            &app,
                            &Status {
                                port: None,
                                baud: None,
                                error: Some(e),
                            },
                        );
                        return;
                    }
                    Err(_) => {}
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_back_a_split_character() {
        let text = "temp 21°C".as_bytes();
        let split = text.len() - 2; // inside the two-byte '°'
        assert_eq!(complete_utf8(&text[..split]), split - 1);
        assert_eq!(complete_utf8(text), text.len());
        assert_eq!(complete_utf8(&[0xFF, b'a']), 2);
    }
}
