//! The AI panel's CLI agent sessions as plain data: what each one launched,
//! where, which terminal pane runs it, and how it ended. `mod.rs` connects this
//! to Tauri, the PTY's agent signals and the hook pipeline.

use maurf_control_protocol::hook::HookKind;
use serde::{Deserialize, Serialize};

/// Sessions kept on disk; the oldest ended ones go first.
pub const MAX_RECORDS: usize = 50;
const MAX_COMMAND_LEN: usize = 256;
const MAX_PATH_LEN: usize = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    /// The command was sent; the agent has not reported in yet.
    Starting,
    /// The agent process runs (its hooks or the shell said so).
    Running,
    /// The agent's command ended with status 0 or an unreported status.
    Exited,
    /// The agent's command ended with a non-zero status.
    Failed,
    /// The user ended the session from the panel.
    Stopped,
    /// Maurf quit while the session ran, and its process ended with it.
    AppClosed,
}

impl Status {
    pub fn is_live(self) -> bool {
        matches!(self, Status::Starting | Status::Running)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub id: String,
    /// Launcher id (`claude`, `codex`, ...).
    pub agent: String,
    /// The start command as the user configured it.
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    /// The terminal pane the session runs in while that terminal is open.
    #[serde(default)]
    pub pane_id: Option<u32>,
    pub started_at: u64,
    #[serde(default)]
    pub ended_at: Option<u64>,
    pub updated_at: u64,
    pub status: Status,
    #[serde(default)]
    pub exit_code: Option<i32>,
    /// The agent's own conversation id (Claude's `session_id`), for resuming.
    #[serde(default)]
    pub agent_session_id: Option<String>,
    #[serde(default)]
    pub transcript_path: Option<String>,
}

impl SessionRecord {
    /// The line typed into the session's shell: the start command, plus the
    /// agent's resume flag when it has one and a conversation to reopen.
    pub fn launch_line(&self) -> String {
        let resume = self
            .agent_session_id
            .as_deref()
            .filter(|id| valid_agent_session_id(id))
            .and_then(|id| resume_args(&self.agent, id));
        match resume {
            Some(args) => format!("{} {args}", self.command),
            None => self.command.clone(),
        }
    }

    pub fn resumable(&self) -> bool {
        self.agent_session_id
            .as_deref()
            .is_some_and(|id| valid_agent_session_id(id) && resume_args(&self.agent, id).is_some())
    }

    fn end(&mut self, status: Status, code: Option<i32>, now: u64) {
        self.status = status;
        self.exit_code = code;
        self.ended_at = Some(now);
        self.updated_at = now;
    }

    fn run(&mut self, now: u64) {
        self.status = Status::Running;
        self.exit_code = None;
        self.ended_at = None;
        self.updated_at = now;
    }
}

/// Flags that reopen conversation `id`, for agents documented to take one.
fn resume_args(agent: &str, id: &str) -> Option<String> {
    match agent {
        // https://code.claude.com/docs/en/cli-reference (`--resume <session-id>`)
        "claude" => Some(format!("--resume {id}")),
        _ => None,
    }
}

/// The id is typed into a shell, and it comes from the agent's hook payload:
/// only plain id characters may pass.
fn valid_agent_session_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn valid_agent(agent: &str) -> bool {
    (1..=32).contains(&agent.len())
        && agent.starts_with(|c: char| c.is_ascii_lowercase())
        && agent
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Same rule as the launcher's `validateAgentLaunchCommand`.
pub fn validate_command(command: &str) -> Result<String, String> {
    let command = command.trim();
    if command.is_empty() {
        return Err("Enter a start command.".into());
    }
    if command.len() > MAX_COMMAND_LEN {
        return Err(format!("Keep the command under {MAX_COMMAND_LEN} characters."));
    }
    if command.chars().any(char::is_control) {
        return Err("Use a single-line command.".into());
    }
    Ok(command.to_string())
}

/// All sessions, newest first.
#[derive(Debug, Default)]
pub struct Registry {
    pub records: Vec<SessionRecord>,
}

impl Registry {
    /// Records read back after a restart: no terminal pane survived it, and a
    /// session that was running ended when Maurf quit.
    pub fn restored(mut records: Vec<SessionRecord>) -> (Self, bool) {
        let mut changed = false;
        for record in &mut records {
            if record.pane_id.take().is_some() {
                changed = true;
            }
            if record.status.is_live() {
                let at = record.updated_at;
                record.end(Status::AppClosed, None, at);
                changed = true;
            }
        }
        records.sort_by_key(|r| std::cmp::Reverse(r.started_at));
        let mut registry = Self { records };
        changed |= registry.prune();
        (registry, changed)
    }

    #[cfg(test)]
    pub fn get(&self, id: &str) -> Option<&SessionRecord> {
        self.records.iter().find(|r| r.id == id)
    }

    fn get_mut(&mut self, id: &str) -> Result<&mut SessionRecord, String> {
        self.records
            .iter_mut()
            .find(|r| r.id == id)
            .ok_or_else(|| "This agent session no longer exists.".to_string())
    }

    fn by_pane(&mut self, pane_id: u32) -> Option<&mut SessionRecord> {
        self.records.iter_mut().find(|r| r.pane_id == Some(pane_id))
    }

    /// A pane runs one session: a new binding replaces any older one.
    fn release_pane(&mut self, pane_id: u32, now: u64) {
        if let Some(old) = self.by_pane(pane_id) {
            old.pane_id = None;
            if old.status.is_live() {
                old.end(Status::Stopped, None, now);
            }
        }
    }

    pub fn create(
        &mut self,
        id: String,
        agent: &str,
        command: &str,
        cwd: Option<String>,
        pane_id: u32,
        now: u64,
    ) -> Result<SessionRecord, String> {
        if !valid_agent(agent) {
            return Err("Unknown agent.".into());
        }
        let command = validate_command(command)?;
        let cwd = cwd.filter(|cwd| !cwd.is_empty() && cwd.len() <= MAX_PATH_LEN);
        self.release_pane(pane_id, now);
        let record = SessionRecord {
            id,
            agent: agent.to_string(),
            command,
            cwd,
            pane_id: Some(pane_id),
            started_at: now,
            ended_at: None,
            updated_at: now,
            status: Status::Starting,
            exit_code: None,
            agent_session_id: None,
            transcript_path: None,
        };
        self.records.insert(0, record.clone());
        self.prune();
        Ok(record)
    }

    /// An agent the user started in a terminal tab moves to the panel with its
    /// pane: the record starts out running and nothing is typed. A pane that
    /// already has a live session keeps it.
    pub fn adopt(
        &mut self,
        id: String,
        agent: &str,
        command: &str,
        cwd: Option<String>,
        pane_id: u32,
        now: u64,
    ) -> Result<(SessionRecord, bool), String> {
        if let Some(live) = self.by_pane(pane_id).filter(|r| r.status.is_live()) {
            return Ok((live.clone(), false));
        }
        self.create(id, agent, command, cwd, pane_id, now)?;
        let record = &mut self.records[0];
        record.run(now);
        Ok((record.clone(), true))
    }

    /// Starts the session again in a fresh pane, resuming its conversation
    /// when the agent can. Returns the record and the line to type.
    pub fn relaunch(
        &mut self,
        id: &str,
        pane_id: u32,
        now: u64,
    ) -> Result<(SessionRecord, String), String> {
        self.get_mut(id)?;
        self.release_pane(pane_id, now);
        let record = self.get_mut(id)?;
        record.pane_id = Some(pane_id);
        record.status = Status::Starting;
        record.exit_code = None;
        record.ended_at = None;
        record.updated_at = now;
        let line = record.launch_line();
        Ok((record.clone(), line))
    }

    /// A hook from the agent in `pane_id`. True when the record changed.
    pub fn observe_hook(
        &mut self,
        pane_id: u32,
        kind: HookKind,
        session_id: Option<&str>,
        transcript_path: Option<&str>,
        now: u64,
    ) -> bool {
        let Some(record) = self.by_pane(pane_id) else {
            return false;
        };
        let mut changed = false;
        // A session ending is not the process ending (`/clear` starts a new
        // one in the same process): only the shell reports process exit.
        if kind != HookKind::SessionEnd && record.status != Status::Running {
            record.run(now);
            changed = true;
        }
        if let Some(id) = session_id.filter(|id| valid_agent_session_id(id)) {
            if record.agent_session_id.as_deref() != Some(id) {
                record.agent_session_id = Some(id.to_string());
                changed = true;
            }
        }
        if let Some(path) = transcript_path.filter(|p| p.len() <= MAX_PATH_LEN) {
            if record.transcript_path.as_deref() != Some(path) {
                record.transcript_path = Some(path.to_string());
                changed = true;
            }
        }
        if changed {
            record.updated_at = now;
        }
        changed
    }

    /// A process-level signal (`started`, `exited`, ...) from the shell in
    /// `pane_id`. True when the record changed.
    pub fn observe_signal(&mut self, pane_id: u32, kind: &str, code: Option<i32>, now: u64) -> bool {
        let Some(record) = self.by_pane(pane_id) else {
            return false;
        };
        match kind {
            "exited" if record.status.is_live() => {
                let status = if code.is_some_and(|c| c != 0) {
                    Status::Failed
                } else {
                    Status::Exited
                };
                record.end(status, code, now);
                true
            }
            "started" | "working" | "attention" | "finished" if record.status != Status::Running => {
                record.run(now);
                true
            }
            _ => false,
        }
    }

    /// The session's terminal went away: the user stopped it, or its shell
    /// exited with `code`. True when the record changed.
    pub fn close(&mut self, id: &str, stopped: bool, code: Option<i32>, now: u64) -> Result<bool, String> {
        let record = self.get_mut(id)?;
        let was_bound = record.pane_id.take().is_some();
        if !record.status.is_live() {
            if was_bound {
                record.updated_at = now;
            }
            return Ok(was_bound);
        }
        let status = if stopped {
            Status::Stopped
        } else if code.is_some_and(|c| c != 0) {
            Status::Failed
        } else {
            Status::Exited
        };
        record.end(status, if stopped { None } else { code }, now);
        Ok(true)
    }

    pub fn forget(&mut self, id: &str) -> bool {
        let before = self.records.len();
        self.records.retain(|r| r.id != id);
        self.records.len() != before
    }

    /// Drops the oldest sessions without a terminal past `MAX_RECORDS`.
    fn prune(&mut self) -> bool {
        let mut changed = false;
        while self.records.len() > MAX_RECORDS {
            let Some(index) = self.records.iter().rposition(|r| r.pane_id.is_none()) else {
                break;
            };
            self.records.remove(index);
            changed = true;
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registry_with(pane: u32) -> (Registry, String) {
        let mut registry = Registry::default();
        let record = registry
            .create("s1".into(), "claude", " claude --model opus ", Some("/work".into()), pane, 10)
            .unwrap();
        (registry, record.id)
    }

    #[test]
    fn create_validates_and_trims() {
        let mut registry = Registry::default();
        assert!(registry.create("a".into(), "Claude", "claude", None, 1, 0).is_err());
        assert!(registry.create("a".into(), "claude", "  ", None, 1, 0).is_err());
        assert!(registry.create("a".into(), "claude", "claude\nrm -rf ~", None, 1, 0).is_err());
        assert!(registry.create("a".into(), "claude", &"x".repeat(257), None, 1, 0).is_err());
        let (registry, id) = registry_with(1);
        let record = registry.get(&id).unwrap();
        assert_eq!(record.command, "claude --model opus");
        assert_eq!(record.status, Status::Starting);
        assert_eq!(record.pane_id, Some(1));
    }

    #[test]
    fn hooks_mark_running_and_keep_a_safe_resume_id() {
        let (mut registry, id) = registry_with(7);
        assert!(!registry.observe_hook(99, HookKind::SessionStart, Some("abc"), None, 20));
        assert!(registry.observe_hook(7, HookKind::SessionStart, Some("1f0e-aa_9"), Some("/t.jsonl"), 20));
        let record = registry.get(&id).unwrap();
        assert_eq!(record.status, Status::Running);
        assert_eq!(record.launch_line(), "claude --model opus --resume 1f0e-aa_9");
        // An id that could break out of the shell line is never kept.
        registry.observe_hook(7, HookKind::Prompt, Some("x; rm -rf ~"), None, 30);
        assert_eq!(registry.get(&id).unwrap().agent_session_id.as_deref(), Some("1f0e-aa_9"));
        // Nothing new: no write.
        assert!(!registry.observe_hook(7, HookKind::ToolStart, Some("1f0e-aa_9"), Some("/t.jsonl"), 40));
    }

    #[test]
    fn only_documented_agents_resume() {
        let mut registry = Registry::default();
        registry.create("c".into(), "codex", "codex", None, 3, 0).unwrap();
        registry.observe_hook(3, HookKind::SessionStart, Some("abc"), None, 1);
        let record = registry.get("c").unwrap();
        assert!(!record.resumable());
        assert_eq!(record.launch_line(), "codex");
    }

    #[test]
    fn exit_status_decides_exited_or_failed() {
        let (mut registry, id) = registry_with(2);
        registry.observe_signal(2, "started", None, 11);
        assert!(registry.observe_signal(2, "exited", Some(1), 12));
        let record = registry.get(&id).unwrap();
        assert_eq!((record.status, record.exit_code, record.ended_at), (Status::Failed, Some(1), Some(12)));
        // The shell stays: the pane is still this session's, and a new run revives it.
        assert!(registry.observe_signal(2, "started", None, 13));
        assert!(registry.observe_signal(2, "exited", Some(0), 14));
        assert_eq!(registry.get(&id).unwrap().status, Status::Exited);
    }

    #[test]
    fn close_unbinds_and_records_why() {
        let (mut registry, id) = registry_with(4);
        assert!(registry.close(&id, true, Some(9), 50).unwrap());
        let record = registry.get(&id).unwrap();
        assert_eq!((record.status, record.pane_id, record.exit_code), (Status::Stopped, None, None));
        // Signals for the released pane no longer touch it.
        assert!(!registry.observe_signal(4, "started", None, 51));
        assert!(!registry.close(&id, false, Some(1), 52).unwrap());
        assert!(registry.close("missing", true, None, 53).is_err());
    }

    #[test]
    fn relaunch_rebinds_and_resumes() {
        let (mut registry, id) = registry_with(5);
        registry.observe_hook(5, HookKind::SessionStart, Some("sid"), None, 11);
        registry.close(&id, false, Some(137), 12).unwrap();
        let (record, line) = registry.relaunch(&id, 6, 13).unwrap();
        assert_eq!((record.status, record.pane_id, record.ended_at), (Status::Starting, Some(6), None));
        assert_eq!(line, "claude --model opus --resume sid");
    }

    #[test]
    fn adopt_records_a_running_agent_once() {
        let mut registry = Registry::default();
        let (record, changed) = registry.adopt("s1".into(), "codex", "codex", None, 3, 10).unwrap();
        assert_eq!((record.status, record.pane_id, changed), (Status::Running, Some(3), true));
        let (again, changed) = registry.adopt("s2".into(), "codex", "codex", None, 3, 11).unwrap();
        assert_eq!((again.id.as_str(), changed, registry.records.len()), ("s1", false, 1));
        assert!(registry.adopt("s3".into(), "Bad Agent", "x", None, 4, 12).is_err());
    }

    #[test]
    fn a_pane_runs_one_session() {
        let (mut registry, first) = registry_with(8);
        registry.create("s2".into(), "codex", "codex", None, 8, 20).unwrap();
        let old = registry.get(&first).unwrap();
        assert_eq!((old.pane_id, old.status), (None, Status::Stopped));
        assert_eq!(registry.records[0].id, "s2");
    }

    #[test]
    fn restore_after_restart_never_claims_a_live_process() {
        let (mut registry, id) = registry_with(1);
        registry.observe_signal(1, "started", None, 30);
        let (restored, changed) = Registry::restored(registry.records.clone());
        assert!(changed);
        let record = restored.get(&id).unwrap();
        assert_eq!((record.status, record.pane_id, record.ended_at), (Status::AppClosed, None, Some(30)));
        let (_, changed_again) = Registry::restored(restored.records.clone());
        assert!(!changed_again);
    }

    #[test]
    fn prune_keeps_sessions_with_a_terminal() {
        let mut registry = Registry::default();
        for n in 0..(MAX_RECORDS as u32 + 5) {
            registry.create(format!("s{n}"), "claude", "claude", None, n, u64::from(n)).unwrap();
        }
        // Every one still has its pane: none can go.
        assert_eq!(registry.records.len(), MAX_RECORDS + 5);
        for n in 0..10 {
            registry.close(&format!("s{n}"), true, None, 100).unwrap();
        }
        registry.create("last".into(), "claude", "claude", None, 999, 200).unwrap();
        assert_eq!(registry.records.len(), MAX_RECORDS);
        assert!(registry.get("s0").is_none());
        assert!(registry.get("s54").is_some());
    }
}
