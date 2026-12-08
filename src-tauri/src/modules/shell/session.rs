use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;

use super::diagnose::{self, Problem, TestSummary};
use super::redact::redact;
use super::{run_blocking_inner, Live};
use crate::modules::agent_confine;
use crate::modules::fs::to_canon;
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

pub struct ShellSession {
    pub cwd: Mutex<String>,
    pub workspace: WorkspaceEnv,
    pub pristine: AtomicBool,
    #[allow(dead_code)]
    pub started_at_ms: u64,
    sentinel: String,
    /// `command NUL error` -> runs in a row that showed it; see `count_fix_attempts`.
    fix_attempts: Mutex<HashMap<String, u32>>,
}

/// Runs of one command that may show the same error before the agent must stop and ask.
pub const MAX_FIX_ATTEMPTS: u32 = 3;

#[derive(Serialize)]
pub struct SessionRunOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub truncated: bool,
    /// Where the command ran.
    pub cwd: String,
    pub cwd_after: String,
    pub duration_ms: u64,
    /// Stopped by `shell_run_cancel` (the chat's Cancel or Stop).
    pub cancelled: bool,
    /// Compiler, linter and crash locations found in the output (live runs).
    pub problems: Vec<Problem>,
    /// Parsed test-runner results, when the output came from one (live runs).
    pub tests: Option<TestSummary>,
    /// Runs in a row showing the same error (0 when none or clean).
    pub fix_attempt: u32,
    /// `fix_attempt` reached `MAX_FIX_ATTEMPTS`: stop fixing and ask the user.
    pub fix_limit_reached: bool,
}

// Sentinel is randomized per session so untrusted command stdout can't spoof a
// cwd update by emitting the marker literal.
static SENTINEL_COUNTER: AtomicU64 = AtomicU64::new(0);

fn generate_sentinel() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let counter = SENTINEL_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id() as u64;
    let mix = nanos ^ counter.rotate_left(17) ^ pid.rotate_left(31);
    format!("__MAURF_CWD_{:016x}_{:016x}__", mix, counter)
}

impl ShellSession {
    pub fn new(initial_cwd: String, workspace: WorkspaceEnv) -> Self {
        let started_at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        Self {
            cwd: Mutex::new(initial_cwd),
            workspace,
            pristine: AtomicBool::new(true),
            started_at_ms,
            sentinel: generate_sentinel(),
            fix_attempts: Mutex::new(HashMap::new()),
        }
    }

    pub fn current_cwd(&self) -> String {
        self.cwd.lock().unwrap().clone()
    }

    pub fn sentinel(&self) -> &str {
        &self.sentinel
    }

    /// Blocks until the command exits or times out; call from the blocking pool.
    /// With `live`, output streams as it arrives, the whole process tree is
    /// killed at the end, and the returned output is redacted.
    pub fn run(
        &self,
        command: String,
        cwd_hint: Option<String>,
        workspace_hint: Option<WorkspaceEnv>,
        timeout: Duration,
        live: Option<Live>,
    ) -> Result<SessionRunOutput, String> {
        let trimmed = command.trim().to_string();
        if trimmed.is_empty() {
            return Err("empty command".into());
        }
        if self.pristine.load(Ordering::Acquire) {
            if let Some(hint) = cwd_hint.filter(|s| !s.is_empty()) {
                let effective_workspace = workspace_hint.as_ref().unwrap_or(&self.workspace);
                let p = resolve_path(&hint, effective_workspace);
                if p.is_dir() {
                    *self.cwd.lock().unwrap() = hint;
                }
            }
        }
        let cwd = self.current_cwd();
        if let Some(why) = agent_confine::refuse(&trimmed, &cwd) {
            return Err(why);
        }
        let effective_workspace = workspace_hint.unwrap_or_else(|| self.workspace.clone());
        let wrapped = wrap_with_sentinel(&trimmed, &effective_workspace, &self.sentinel);

        let redacting = live.is_some();
        let started = std::time::Instant::now();
        let raw = run_blocking_inner(
            wrapped,
            Some(cwd.clone()),
            effective_workspace,
            timeout,
            live,
        )?;
        let duration_ms = started.elapsed().as_millis() as u64;
        self.pristine.store(false, Ordering::Release);

        let (mut stdout_clean, cwd_after) = strip_cwd_sentinel(&raw.stdout, &cwd, &self.sentinel);
        let mut stderr = raw.stderr;
        let (mut problems, mut tests, mut fix_attempt) = (Vec::new(), None, 0);
        if redacting {
            stdout_clean = redact(&stdout_clean).into_owned();
            stderr = redact(&stderr).into_owned();
            let base = resolve_path(&cwd, &self.workspace);
            (problems, tests) = diagnose::analyze(&format!("{stdout_clean}\n{stderr}"), &base);
            fix_attempt =
                self.count_fix_attempts(&trimmed, raw.exit_code, &problems, tests.as_ref());
        }
        if let Some(ref new_cwd) = cwd_after {
            let p = resolve_path(new_cwd, &self.workspace);
            // A script can leave an agent's copy; the next command starts inside again.
            let left = agent_confine::around(&cwd).is_some_and(|copy| !copy.holds(&p, false));
            if p.is_dir() && !left {
                *self.cwd.lock().unwrap() = new_cwd.clone();
            }
        }
        let resolved_cwd = to_canon(self.current_cwd());

        Ok(SessionRunOutput {
            stdout: stdout_clean,
            stderr,
            exit_code: raw.exit_code,
            timed_out: raw.timed_out,
            truncated: raw.truncated,
            cwd: to_canon(cwd),
            cwd_after: resolved_cwd,
            duration_ms,
            cancelled: false,
            problems,
            tests,
            fix_attempt,
            fix_limit_reached: fix_attempt >= MAX_FIX_ATTEMPTS,
        })
    }

    /// How many runs of `command` in a row have shown its most persistent
    /// error or test failure (1 = first sighting). A clean run resets it.
    fn count_fix_attempts(
        &self,
        command: &str,
        exit_code: Option<i32>,
        problems: &[Problem],
        tests: Option<&TestSummary>,
    ) -> u32 {
        let prefix = format!("{command}\0");
        let errors: Vec<String> = problems
            .iter()
            .filter(|p| p.severity == "error")
            .map(|p| format!("{prefix}{}|{}|{}", p.source, p.file, p.message))
            .chain(tests.into_iter().flat_map(|t| {
                t.failures
                    .iter()
                    .map(|f| format!("{prefix}test|{}|{}", f.name, f.message))
            }))
            .collect();
        let mut seen = self.fix_attempts.lock().unwrap();
        if exit_code == Some(0) && errors.is_empty() {
            seen.retain(|k, _| !k.starts_with(&prefix));
            return 0;
        }
        errors
            .into_iter()
            .map(|k| {
                let n = seen.entry(k).or_insert(0);
                *n += 1;
                *n
            })
            .max()
            .unwrap_or(0)
    }
}

fn wrap_posix_with_sentinel(command: &str, sentinel: &str) -> String {
    format!(
        "{command}\n__maurf_rc=$?\nprintf '\\n%s%s\\n' '{sentinel}' \"$(pwd)\"\nexit $__maurf_rc\n",
    )
}

fn wrap_with_sentinel(command: &str, workspace: &WorkspaceEnv, sentinel: &str) -> String {
    if workspace.is_wsl() {
        return wrap_posix_with_sentinel(command, sentinel);
    }
    #[cfg(unix)]
    {
        wrap_posix_with_sentinel(command, sentinel)
    }
    #[cfg(windows)]
    {
        format!(
        "{command}\n$__maurf_rc = if ($null -ne $LASTEXITCODE) {{ $LASTEXITCODE }} elseif ($?) {{ 0 }} else {{ 1 }}\n\"`n{sentinel}$($PWD.Path)\"\nexit $__maurf_rc\n",
    )
    }
}

fn strip_cwd_sentinel(stdout: &str, _fallback: &str, sentinel: &str) -> (String, Option<String>) {
    if let Some(idx) = stdout.rfind(sentinel) {
        let before = &stdout[..idx];
        let after = &stdout[idx + sentinel.len()..];
        let cwd_line = after.lines().next().unwrap_or("").trim();
        let cleaned = before.trim_end_matches('\n').to_string();
        return (cleaned, Some(cwd_line.to_string()));
    }
    (stdout.to_string(), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentinels_are_unique_per_session() {
        let a = ShellSession::new("/tmp".into(), WorkspaceEnv::Local);
        let b = ShellSession::new("/tmp".into(), WorkspaceEnv::Local);
        assert_ne!(a.sentinel, b.sentinel);
        assert!(a.sentinel.starts_with("__MAURF_CWD_"));
        assert!(a.sentinel.ends_with("__"));
        assert!(a.sentinel.len() > 20);
    }

    #[test]
    fn strip_uses_session_sentinel_only() {
        let s = ShellSession::new("/tmp".into(), WorkspaceEnv::Local);
        let attacker = "__MAURF_CWD_0000000000000000_0000000000000000__/evil";
        let trailer = format!("\n{}/real\n", s.sentinel);
        let stdout = format!("{attacker}{trailer}");
        let (clean, cwd) = strip_cwd_sentinel(&stdout, "/fallback", &s.sentinel);
        assert_eq!(cwd.as_deref(), Some("/real"));
        assert!(
            clean.contains(attacker),
            "attacker payload survives in stdout"
        );
    }

    #[test]
    fn strip_returns_none_when_session_sentinel_absent() {
        let s = ShellSession::new("/tmp".into(), WorkspaceEnv::Local);
        let stdout = "some output\n__MAURF_CWD_aaaa_bbbb__/spoof\nmore\n";
        let (_, cwd) = strip_cwd_sentinel(stdout, "/fallback", &s.sentinel);
        assert!(cwd.is_none(), "foreign sentinel must not match");
    }

    #[test]
    fn wrap_embeds_session_sentinel() {
        let s = ShellSession::new("/tmp".into(), WorkspaceEnv::Local);
        let wrapped = wrap_with_sentinel("echo hi", &WorkspaceEnv::Local, &s.sentinel);
        assert!(wrapped.contains(&s.sentinel));
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn a_live_run_streams_redacted_output_without_the_sentinel() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_string_lossy().into_owned();
        let session = ShellSession::new(cwd.clone(), WorkspaceEnv::Local);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let killer_registered = Arc::new(Mutex::new(false));
        let flag = killer_registered.clone();
        let out = session
            .run(
                "echo API_KEY=hunter2hunter2".into(),
                Some(cwd),
                None,
                Duration::from_secs(30),
                Some(Live {
                    tap: Arc::new(move |b: &[u8]| sink.lock().unwrap().extend_from_slice(b)),
                    on_spawn: Box::new(move |_kill| *flag.lock().unwrap() = true),
                }),
            )
            .unwrap();
        assert_eq!(out.exit_code, Some(0));
        assert!(out.stdout.contains("API_KEY=<REDACTED>"), "{}", out.stdout);
        assert!(!out.stdout.contains("hunter2"));
        assert!(!out.stdout.contains("__MAURF_CWD_"));
        assert!(!out.cwd.is_empty());
        assert!(*killer_registered.lock().unwrap());
        // The raw tap sees everything; LiveStream redacts before the UI.
        assert!(String::from_utf8_lossy(&seen.lock().unwrap()).contains("hunter2"));
    }
}

#[cfg(test)]
mod fix_attempt_tests {
    use super::*;

    fn problem(message: &str) -> Problem {
        Problem {
            file: "src/main.rs".into(),
            line: 3,
            column: None,
            severity: "error",
            message: message.into(),
            source: "rustc",
        }
    }

    #[test]
    fn the_same_error_counts_up_to_the_limit_and_a_clean_run_resets() {
        let s = ShellSession::new("/tmp".into(), WorkspaceEnv::Local);
        let broken = [problem("mismatched types")];
        let count = |p: &[Problem], code| s.count_fix_attempts("cargo build", code, p, None);
        assert_eq!(count(&broken, Some(101)), 1);
        assert_eq!(count(&broken, Some(101)), 2);
        assert_eq!(count(&[problem("other")], Some(101)), 1, "a new error starts at 1");
        assert_eq!(count(&broken, Some(101)), MAX_FIX_ATTEMPTS);
        assert_eq!(s.count_fix_attempts("cargo test", Some(101), &broken, None), 1, "per command");
        assert_eq!(count(&[], Some(0)), 0);
        assert_eq!(count(&broken, Some(101)), 1, "clean run reset it");
    }
}
