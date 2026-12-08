use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::SystemTime;

use regex::Regex;
use serde::Serialize;
use shared_child::SharedChild;

use super::diagnose::{self, strip_ansi, Problem};
use super::redact::redact;
use super::ringbuffer::BoundedRingBuffer;
use crate::modules::agent_confine;
use crate::modules::proc::capture::{tree_killer, Killer};
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const RING_CAP: usize = 4 * 1024 * 1024;
/// These threads compile regexes, which overflows 128 KiB in debug builds.
pub(super) const THREAD_STACK: usize = 1024 * 1024;
const MAX_URLS: usize = 4;

static LOCAL_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?[^\s'\x22<>)\]]*")
        .expect("url")
});
static PORT_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:listening|running|started|serving|available)\b[^\n]{0,40}?\bport\s*:?\s*(\d{2,5})\b")
        .expect("port")
});

fn spawn_thread(name: &str, work: impl FnOnce() + Send + 'static) -> Result<(), String> {
    thread::Builder::new()
        .name(name.into())
        .stack_size(THREAD_STACK)
        .spawn(work)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Local URLs a dev server announced in `text` (`0.0.0.0` shown as localhost).
fn find_urls(text: &str) -> Vec<String> {
    let plain = strip_ansi(text);
    let mut urls: Vec<String> = LOCAL_URL
        .find_iter(&plain)
        .map(|m| {
            m.as_str()
                .trim_end_matches(['.', ',', ';', ':'])
                .replace("0.0.0.0", "localhost")
        })
        .collect();
    urls.extend(
        PORT_LINE
            .captures_iter(&plain)
            .map(|c| format!("http://localhost:{}", &c[1])),
    );
    urls
}

fn pump(mut pipe: impl Read, proc: &BackgroundProc) {
    let mut buf = [0u8; 8192];
    loop {
        match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                proc.saw_output.store(true, Ordering::Release);
                proc.buffer.lock().unwrap().push(&buf[..n]);
                // shortcut: a URL split across two reads is missed; fine for
                // the one-line banners dev servers print.
                let found = find_urls(&String::from_utf8_lossy(&buf[..n]));
                if !found.is_empty() {
                    let mut urls = proc.urls.lock().unwrap();
                    for url in found {
                        if urls.len() < MAX_URLS && !urls.contains(&url) {
                            urls.push(url);
                        }
                    }
                }
            }
        }
    }
}

pub struct BackgroundProc {
    pub command: String,
    pub cwd: Option<String>,
    pub workspace: WorkspaceEnv,
    /// Chat session that started it, so stopping that chat stops it.
    pub session: Option<String>,
    pub started_at_ms: u64,
    pub child: Arc<SharedChild>,
    kill_tree: Killer,
    pub buffer: Mutex<BoundedRingBuffer>,
    urls: Mutex<Vec<String>>,
    saw_output: AtomicBool,
    stopped: AtomicBool,
    pub exited: AtomicBool,
    pub exit_code: AtomicI32,
    pub exit_unknown: AtomicBool,
}

#[derive(Serialize)]
pub struct BackgroundLogResponse {
    pub bytes: String,
    pub next_offset: u64,
    pub dropped: u64,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub status: &'static str,
    pub urls: Vec<String>,
    /// Where it crashed, read from the end of its output; empty otherwise.
    pub problems: Vec<Problem>,
}

#[derive(Serialize)]
pub struct BackgroundProcInfo {
    pub handle: u32,
    pub command: String,
    pub cwd: Option<String>,
    pub started_at_ms: u64,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub status: &'static str,
    pub urls: Vec<String>,
}

impl BackgroundProc {
    fn exit_code(&self) -> Option<i32> {
        let exited = self.exited.load(Ordering::Acquire);
        (exited && !self.exit_unknown.load(Ordering::Acquire))
            .then(|| self.exit_code.load(Ordering::Acquire))
    }

    /// starting → running (first output) → stopped (by us, or exit 0) | crashed.
    pub fn status(&self) -> &'static str {
        if self.exited.load(Ordering::Acquire) {
            if self.stopped.load(Ordering::Acquire) || self.exit_code() == Some(0) {
                "stopped"
            } else {
                "crashed"
            }
        } else if self.saw_output.load(Ordering::Acquire) {
            "running"
        } else {
            "starting"
        }
    }

    /// Redacted, without terminal colour codes: this text is shown in the chat.
    pub fn read_logs(&self, since: u64) -> BackgroundLogResponse {
        let (bytes, next_offset, dropped) = self.buffer.lock().unwrap().read_from(since);
        let text = String::from_utf8_lossy(&bytes);
        let status = self.status();
        BackgroundLogResponse {
            bytes: redact(&strip_ansi(&text)).into_owned(),
            next_offset,
            dropped,
            exited: self.exited.load(Ordering::Acquire),
            exit_code: self.exit_code(),
            status,
            urls: self.urls.lock().unwrap().clone(),
            problems: if status == "crashed" {
                self.crash_problems()
            } else {
                Vec::new()
            },
        }
    }

    fn crash_problems(&self) -> Vec<Problem> {
        let tail = {
            let buf = self.buffer.lock().unwrap();
            let (_, end, _) = buf.read_from(u64::MAX);
            buf.read_from(end.saturating_sub(64 * 1024)).0
        };
        let cwd = self
            .cwd
            .as_deref()
            .map(|c| resolve_path(c, &self.workspace))
            .unwrap_or_default();
        diagnose::problems(&redact(&String::from_utf8_lossy(&tail)), &cwd)
    }

    /// Stops it and everything it started.
    pub fn kill(&self) {
        self.stopped.store(true, Ordering::Release);
        (self.kill_tree)();
    }

    pub fn is_under(&self, root: &str) -> bool {
        let Some(cwd) = &self.cwd else { return false };
        let canon = |p: &str| {
            std::fs::canonicalize(resolve_path(p, &self.workspace))
                .unwrap_or_else(|_| Path::new(p).to_path_buf())
        };
        canon(cwd).starts_with(canon(root))
    }

    pub fn info(&self, handle: u32) -> BackgroundProcInfo {
        BackgroundProcInfo {
            handle,
            command: self.command.clone(),
            cwd: self.cwd.clone(),
            started_at_ms: self.started_at_ms,
            exited: self.exited.load(Ordering::Acquire),
            exit_code: self.exit_code(),
            status: self.status(),
            urls: self.urls.lock().unwrap().clone(),
        }
    }
}

impl Drop for BackgroundProc {
    fn drop(&mut self) {
        self.kill();
    }
}

pub fn spawn(
    command: String,
    cwd: Option<String>,
    workspace: WorkspaceEnv,
    session: Option<String>,
) -> Result<Arc<BackgroundProc>, String> {
    let trimmed = command.trim().to_string();
    if trimmed.is_empty() {
        return Err("empty command".into());
    }
    if let Some(ref dir) = cwd {
        if !resolve_path(dir, &workspace).is_dir() {
            return Err(format!("cwd is not a directory: {dir}"));
        }
    }

    let mut cmd = super::build_oneshot_command(&trimmed, &workspace, cwd.as_deref())?;
    if let (WorkspaceEnv::Local, Some(ref dir)) = (&workspace, &cwd) {
        if let Some(why) = agent_confine::refuse(&trimmed, dir) {
            return Err(why);
        }
        agent_confine::prepare(&mut cmd, dir);
        cmd.current_dir(dir);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::modules::proc::hide_console(&mut cmd);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let shared = Arc::new(SharedChild::spawn(&mut cmd).map_err(|e| e.to_string())?);
    let kill_tree = tree_killer(&shared);
    let kill_on_fail = || kill_tree();
    let stdout_pipe = shared.take_stdout().ok_or_else(|| {
        kill_on_fail();
        "no stdout pipe".to_string()
    })?;
    let stderr_pipe = shared.take_stderr().ok_or_else(|| {
        kill_on_fail();
        "no stderr pipe".to_string()
    })?;
    let child = shared;

    let started_at_ms = SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let proc = Arc::new(BackgroundProc {
        command: trimmed,
        cwd,
        workspace,
        session,
        started_at_ms,
        child,
        kill_tree,
        buffer: Mutex::new(BoundedRingBuffer::new(RING_CAP)),
        urls: Mutex::new(Vec::new()),
        saw_output: AtomicBool::new(false),
        stopped: AtomicBool::new(false),
        exited: AtomicBool::new(false),
        exit_code: AtomicI32::new(0),
        exit_unknown: AtomicBool::new(false),
    });

    let fail = |error: String| {
        proc.kill();
        error
    };
    for (name, pipe) in [
        (
            "maurf-bg-out",
            Box::new(stdout_pipe) as Box<dyn Read + Send>,
        ),
        (
            "maurf-bg-err",
            Box::new(stderr_pipe) as Box<dyn Read + Send>,
        ),
    ] {
        let proc_ref = proc.clone();
        spawn_thread(name, move || pump(pipe, &proc_ref)).map_err(fail)?;
    }
    {
        let proc_ref = proc.clone();
        let child_for_wait = proc.child.clone();
        spawn_thread("maurf-bg-wait", move || {
            match child_for_wait.wait() {
                Ok(status) => match status.code() {
                    Some(code) => proc_ref.exit_code.store(code, Ordering::Release),
                    None => proc_ref.exit_unknown.store(true, Ordering::Release),
                },
                Err(_) => proc_ref.exit_unknown.store(true, Ordering::Release),
            }
            proc_ref.exited.store(true, Ordering::Release);
        })
        .map_err(fail)?;
    }

    Ok(proc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_dev_server_urls_through_colour_codes() {
        let vite = "  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n";
        assert_eq!(find_urls(vite), vec!["http://localhost:5173/"]);
        assert_eq!(
            find_urls("Server running at http://0.0.0.0:8000."),
            vec!["http://localhost:8000"]
        );
        assert_eq!(
            find_urls("Express listening on port 3000"),
            vec!["http://localhost:3000"]
        );
        assert!(find_urls("compiled 12 modules in 300ms").is_empty());
    }

    fn wait_exit(p: &BackgroundProc) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !p.exited.load(Ordering::Acquire) && std::time::Instant::now() < deadline {
            thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    /// The first output compiles the URL patterns on the small reader thread.
    #[test]
    fn reader_threads_survive_the_first_output() {
        let p = spawn(
            "echo http://localhost:5173/ 1>&2".into(),
            None,
            WorkspaceEnv::Local,
            None,
        )
        .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while p.urls.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
            thread::sleep(std::time::Duration::from_millis(50));
        }
        assert_eq!(*p.urls.lock().unwrap(), vec!["http://localhost:5173/"]);
    }

    #[test]
    fn status_tells_a_crash_from_a_user_stop() {
        let crashed = spawn("exit 3".into(), None, WorkspaceEnv::Local, None).unwrap();
        wait_exit(&crashed);
        assert_eq!(crashed.status(), "crashed");

        #[cfg(windows)]
        let long = "ping -n 30 127.0.0.1";
        #[cfg(unix)]
        let long = "sleep 30";
        let stopped = spawn(long.into(), None, WorkspaceEnv::Local, Some("s".into())).unwrap();
        stopped.kill();
        wait_exit(&stopped);
        assert_eq!(stopped.status(), "stopped");
    }
}
