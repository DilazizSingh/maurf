//! Streams a running agent command's output to the chat panel.
//!
//! Reader threads only append to a bounded buffer; one flusher thread sends
//! what arrived every `TICK`, cut at line ends and redacted. A noisy command
//! therefore costs the UI at most ~10 small messages a second, never one per
//! read, and a flood keeps only its newest `MAX_PENDING` bytes (the final tool
//! result, not this preview, is the authoritative output).

use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use tauri::ipc::Channel;

use super::background::THREAD_STACK;
use super::redact::redact;
use crate::modules::proc::capture::Tap;

const TICK: Duration = Duration::from_millis(100);
const MAX_PENDING: usize = 64 * 1024;

pub struct LiveStream {
    pending: Arc<Mutex<Vec<u8>>>,
    stop: Option<mpsc::Sender<()>>,
    flusher: Option<JoinHandle<()>>,
}

impl LiveStream {
    /// `hide` cuts everything from its first occurrence on: the session's cwd
    /// sentinel, which the wrapper prints last.
    pub fn start(channel: Channel<String>, hide: String) -> Result<Self, String> {
        let pending = Arc::new(Mutex::new(Vec::new()));
        let (stop, stopped) = mpsc::channel();
        let buf = pending.clone();
        let flusher = thread::Builder::new()
            .name("maurf-live-out".into())
            .stack_size(THREAD_STACK)
            .spawn(move || flush_loop(&buf, &stopped, &hide, |text| {
                let _ = channel.send(text);
            }))
            .map_err(|e| e.to_string())?;
        Ok(Self {
            pending,
            stop: Some(stop),
            flusher: Some(flusher),
        })
    }

    pub fn tap(&self) -> Tap {
        let pending = self.pending.clone();
        Arc::new(move |bytes: &[u8]| {
            let mut buf = pending.lock().unwrap_or_else(|e| e.into_inner());
            buf.extend_from_slice(bytes);
            if buf.len() > MAX_PENDING {
                let excess = buf.len() - MAX_PENDING;
                buf.drain(..excess);
            }
        })
    }
}

impl Drop for LiveStream {
    /// Sends what is left and waits, so it lands before the tool result.
    fn drop(&mut self) {
        drop(self.stop.take());
        if let Some(flusher) = self.flusher.take() {
            let _ = flusher.join();
        }
    }
}

fn flush_loop(
    pending: &Mutex<Vec<u8>>,
    stopped: &mpsc::Receiver<()>,
    hide: &str,
    mut send: impl FnMut(String),
) {
    let mut held = 0usize;
    let mut hidden = false;
    loop {
        let finished = !matches!(stopped.recv_timeout(TICK), Err(RecvTimeoutError::Timeout));
        let chunk: Vec<u8> = {
            let mut buf = pending.lock().unwrap_or_else(|e| e.into_inner());
            // A partial line that got nothing new for a whole tick (a prompt, a
            // progress bar) goes out as is; otherwise wait for its newline.
            let all = finished || buf.len() == held;
            let cut = if all {
                buf.len()
            } else {
                buf.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1)
            };
            let chunk = buf.drain(..cut).collect();
            held = buf.len();
            chunk
        };
        if !chunk.is_empty() && !hidden {
            let mut text = String::from_utf8_lossy(&chunk).into_owned();
            if let Some(at) = text.find(hide) {
                text.truncate(at);
                hidden = true;
            }
            if !text.is_empty() {
                send(redact(&text).into_owned());
            }
        }
        if finished {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The first output compiles the redact patterns on the flusher thread.
    #[test]
    fn flusher_thread_survives_the_first_output() {
        let stream = LiveStream::start(Channel::new(|_| Ok(())), "__SENTINEL__".into()).unwrap();
        stream.tap()(b"API_KEY=abc123");
        drop(stream);
    }

    fn run(feed: impl FnOnce(&Tap), hide: &str) -> Vec<String> {
        let pending = Arc::new(Mutex::new(Vec::new()));
        let stream = LiveStream {
            pending: pending.clone(),
            stop: None,
            flusher: None,
        };
        feed(&stream.tap());
        let (stop, stopped) = mpsc::channel::<()>();
        drop(stop);
        let mut sent = Vec::new();
        flush_loop(&pending, &stopped, hide, |t| sent.push(t));
        sent
    }

    #[test]
    fn flushes_redacted_output_and_hides_the_sentinel_tail() {
        let sent = run(
            |tap| {
                tap(b"building\nAPI_KEY=");
                tap(b"abc123\n\n__SENTINEL__/home/me\n");
            },
            "__SENTINEL__",
        );
        let all = sent.concat();
        assert!(all.starts_with("building\n"));
        assert!(all.contains("API_KEY=<REDACTED>"));
        assert!(!all.contains("abc123"));
        assert!(!all.contains("__SENTINEL__"));
    }

    #[test]
    fn a_flood_keeps_only_the_newest_bytes() {
        let sent = run(
            |tap| {
                for _ in 0..100 {
                    tap(&[b'x'; 4096]);
                }
                tap(b"\nlast line\n");
            },
            "__SENTINEL__",
        );
        let all = sent.concat();
        assert!(all.len() <= MAX_PENDING);
        assert!(all.ends_with("last line\n"));
    }
}
