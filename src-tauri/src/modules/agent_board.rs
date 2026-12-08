//! The orchestrator's plan: a goal split into subtasks, each assigned to an
//! agent, as a dependency graph (B waits for A) with results passed on.
//!
//! The app runs the agents; this module decides what may run. A plan starts as
//! a `draft` the user reviews and edits. Limits are enforced here, not in a
//! prompt: plan size, agents at once and in total, steps per agent and per
//! run, tokens, cost, attempts, re-plans, and one level of delegation (a
//! subtask's chat can never coordinate its own plan). Every model request of a
//! subtask passes `admit` before it is sent and `spent` after.
//!
//! Every change is emitted as `agent-board`. Boards are saved to
//! `<app data>/agent-boards/<session>.json`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::modules::agent_bus;
use crate::modules::agent_context::{ORCHESTRATOR, USER};
use crate::modules::agent_merge::{self, Merge};
use crate::modules::agent_roles::{best_agent, Agent};
use crate::modules::agent_workspace;
use crate::modules::fs::file::write_atomic;
use crate::modules::shell::redact::redact;
use crate::modules::workspace::WorkspaceEnv;

const DIR: &str = "agent-boards";
const EVENT: &str = "agent-board";
pub const MAX_SUBTASKS: usize = 12;
const MAX_TEXT: usize = 3000;
const MAX_PROMPT: usize = 8000;
const MAX_CHECKS: usize = 4;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Subtask {
    pub id: String,
    pub title: String,
    pub role: String,
    pub prompt: String,
    pub deps: Vec<String>,
    /// pending, running, done, failed, blocked, skipped, cancelled, or proposed:
    /// an agent handed it over and the user has not agreed yet.
    pub state: String,
    pub child: Option<String>,
    pub workspace: Option<String>,
    pub result: Option<String>,
    pub files: Vec<String>,
    /// Model requests made by the current attempt.
    pub steps: u32,
    #[serde(default)]
    pub expected: String,
    #[serde(default)]
    pub likely_files: Vec<String>,
    /// A model for this subtask alone, over its agent's.
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub attempts: u32,
    /// Chats of earlier attempts: they may not delegate either.
    #[serde(default)]
    pub past: Vec<String>,
    /// The subtask whose agent handed this work over.
    #[serde(default)]
    pub from: Option<String>,
    /// Its agent's own step limit, under the plan's.
    #[serde(default)]
    pub max_steps: Option<u32>,
    /// What its agents' requests used, every attempt included.
    #[serde(default)]
    pub tokens: u64,
    #[serde(default)]
    pub cost: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Board {
    pub session: String,
    pub goal: String,
    /// draft, running, merging, replan, done or cancelled.
    pub state: String,
    pub created_ms: u64,
    pub steps: u32,
    pub subtasks: Vec<Subtask>,
    pub limits: Limits,
    /// Grows with every change, so the app never shows an older one.
    #[serde(default)]
    pub rev: u64,
    #[serde(default)]
    pub root: String,
    #[serde(default)]
    pub tokens: u64,
    #[serde(default)]
    pub cost: f64,
    /// Some request's price is unknown: `cost` is too low.
    #[serde(default)]
    pub unpriced: bool,
    /// Agents started so far, retries included.
    #[serde(default)]
    pub agents: u32,
    #[serde(default)]
    pub replans: u32,
    /// Why agents work in the project itself instead of isolated copies.
    #[serde(default)]
    pub shared: Option<String>,
    /// Commands that verify the merged result.
    #[serde(default)]
    pub checks: Vec<String>,
    /// The user saw and ran this plan, checks included.
    #[serde(default)]
    pub reviewed: bool,
    #[serde(default)]
    pub merge: Option<Merge>,
    /// The limit that holds the run until the user raises it.
    #[serde(default)]
    pub hold: Option<String>,
    /// Nothing goes on without the user: something failed, or a limit holds.
    #[serde(default)]
    pub waiting: bool,
    /// Bytes all agent copies took when last measured.
    #[serde(default)]
    pub disk: u64,
    /// The app ended while it ran: its copies are leftovers.
    #[serde(default)]
    pub interrupted: bool,
    /// The project's checks, run in the project after the user accepted changes.
    #[serde(default)]
    pub verified: Option<Merge>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(default)]
pub struct Limits {
    pub max_subtasks: usize,
    pub max_running: usize,
    /// Agents started in one run, retries and re-plans included.
    pub max_agents: u32,
    pub max_total_steps: u32,
    pub max_subtask_steps: u32,
    pub max_tokens: u64,
    /// Dollars; 0 for no limit.
    pub max_cost: f64,
    pub max_attempts: u32,
    pub max_replans: u32,
    /// For all agent copies together.
    pub max_disk_gb: u64,
}

const GB: u64 = 1 << 30;

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_subtasks: MAX_SUBTASKS,
            max_running: 3,
            max_agents: 16,
            max_total_steps: 200,
            max_subtask_steps: 40,
            max_tokens: 10_000_000,
            max_cost: 5.0,
            max_attempts: 3,
            max_replans: 3,
            max_disk_gb: 10,
        }
    }
}

impl Limits {
    /// The user's settings, inside what Maurf allows at all.
    fn clamped(self) -> Self {
        Self {
            max_running: self.max_running.clamp(1, 8),
            max_agents: self.max_agents.clamp(1, 40),
            max_total_steps: self.max_total_steps.clamp(10, 2000),
            max_subtask_steps: self.max_subtask_steps.clamp(5, 200),
            max_tokens: self.max_tokens.clamp(10_000, 200_000_000),
            max_disk_gb: self.max_disk_gb.clamp(1, 1000),
            max_cost: if self.max_cost.is_finite() { self.max_cost.clamp(0.0, 1000.0) } else { 5.0 },
            ..Self::default()
        }
    }
}

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct NewSubtask {
    pub id: String,
    pub title: String,
    /// Empty or unknown: the agent that suits it best.
    pub role: String,
    pub prompt: String,
    pub depends_on: Vec<String>,
    pub expected_output: String,
    pub files: Vec<String>,
    pub model: Option<String>,
}

/// A subtask cleared to start, with the prompt its agent gets.
#[derive(Serialize, Debug)]
pub struct Start {
    pub id: String,
    pub title: String,
    pub role: String,
    pub model: Option<String>,
    pub prompt: String,
    /// Which attempt this is; reports of an older one are ignored.
    pub attempt: u32,
    /// Workspaces of finished dependencies: the new one starts from their work.
    pub overlays: Vec<String>,
}

/// What the user does with a plan. Agents have no way to send these.
#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Action {
    /// `shared` says why there are no isolated copies. `reviewed` is false when
    /// the plan runs by the auto-run setting.
    Run { shared: Option<String>, reviewed: bool },
    Retry { id: String },
    Skip { id: String },
    Assign { id: String, role: String, model: Option<String> },
    /// Lets work an agent handed over start.
    Accept { id: String },
    /// New title and instructions for a subtask that has not run, or failed.
    Revise { id: String, title: String, prompt: String },
    /// Allow half as much again of every limit that was reached.
    Raise,
    /// Merge and check again.
    Recheck,
    /// Go on without what failed.
    Finish,
    /// Hand the rest back to the orchestrator for a new plan.
    Replan,
    Cancel,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn valid_id(id: &str, max: usize) -> bool {
    !id.is_empty() && id.len() <= max && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn clean(text: &str, max: usize) -> String {
    redact(&text.trim().chars().take(max).collect::<String>()).into_owned()
}

/// Its dependents may start: it finished, or the user chose to go without it.
fn resolved(s: &Subtask) -> bool {
    matches!(s.state.as_str(), "done" | "skipped")
}

pub fn ended(b: &Board) -> bool {
    matches!(b.state.as_str(), "done" | "cancelled")
}

fn find<'a>(b: &'a mut Board, id: &str) -> Result<&'a mut Subtask, String> {
    b.subtasks.iter_mut().find(|s| s.id == id).ok_or_else(|| "unknown subtask".to_string())
}

/// Validates subtasks (size, ids, agents, dependencies, no cycles) and puts
/// them after `kept`, the finished ones of an earlier plan. `pick` replaces
/// agents that don't exist or can't do the work; the user's choice stands.
fn build(items: Vec<NewSubtask>, kept: Vec<Subtask>, agents: &[Agent], pick: bool) -> Result<Vec<Subtask>, String> {
    if items.is_empty() || items.len() + kept.len() > MAX_SUBTASKS {
        return Err(format!("a plan has 1 to {MAX_SUBTASKS} subtasks"));
    }
    let ids: HashSet<String> = items.iter().map(|s| &s.id).chain(kept.iter().map(|s| &s.id)).cloned().collect();
    if ids.len() != items.len() + kept.len() {
        return Err("subtask ids must be unique".into());
    }
    let mut out = kept;
    for s in items {
        if !valid_id(&s.id, 32) {
            return Err(format!("subtask id {:?}: letters, digits, - and _ only", s.id));
        }
        if [USER, ORCHESTRATOR].iter().any(|r| s.id.eq_ignore_ascii_case(r)) {
            return Err(format!("subtask id {:?} is reserved", s.id));
        }
        if s.title.trim().is_empty() || s.prompt.trim().is_empty() {
            return Err(format!("subtask {}: title and instructions are required", s.id));
        }
        if let Some(d) = s.depends_on.iter().find(|d| !ids.contains(*d) || *d == &s.id) {
            return Err(format!("subtask {}: depends on unknown subtask {d:?}", s.id));
        }
        let role = match agents.iter().find(|a| a.id == s.role) {
            Some(a) if !pick || s.files.is_empty() || a.writes() => a,
            _ if pick => {
                let text = format!("{} {} {}", s.role, s.title, s.prompt);
                best_agent(agents, &text, &s.files).ok_or("there are no agents to assign")?
            }
            _ => {
                let names: Vec<&str> = agents.iter().map(|a| a.id.as_str()).collect();
                return Err(format!("subtask {}: unknown agent {:?} (available: {})", s.id, s.role, names.join(", ")));
            }
        };
        let mut seen = HashSet::new();
        out.push(Subtask {
            role: role.id.clone(),
            title: clean(&s.title, 200),
            prompt: s.prompt.trim().chars().take(MAX_PROMPT).collect(),
            deps: s.depends_on.into_iter().filter(|d| seen.insert(d.clone())).collect(),
            state: "pending".into(),
            expected: clean(&s.expected_output, MAX_TEXT),
            likely_files: s.files.iter().map(|f| f.trim().to_string()).filter(|f| !f.is_empty() && f.len() <= 400).take(50).collect(),
            model: s.model.filter(|m| !m.is_empty() && m.len() <= 200),
            max_steps: role.max_steps,
            id: s.id,
            ..Default::default()
        });
    }
    if order(&out).len() != out.len() {
        return Err("the dependencies form a cycle".into());
    }
    Ok(out)
}

/// Indexes with every dependency before its dependents (Kahn). Shorter than
/// the list when the dependencies form a cycle.
fn order(subtasks: &[Subtask]) -> Vec<usize> {
    let mut out: Vec<usize> = Vec::new();
    let mut placed: HashSet<&str> = HashSet::new();
    loop {
        let before = out.len();
        for (i, s) in subtasks.iter().enumerate() {
            let ready = s.deps.iter().all(|d| placed.contains(d.as_str()));
            if ready && placed.insert(&s.id) {
                out.push(i);
            }
        }
        if out.len() == before {
            return out;
        }
    }
}

pub struct NewPlan {
    pub session: String,
    pub root: String,
    pub goal: String,
    pub subtasks: Vec<NewSubtask>,
    pub limits: Limits,
    pub checks: Vec<String>,
}

/// A draft for the user to review. After "re-plan" it keeps what was finished
/// and everything already used up counts on.
pub fn plan(new: NewPlan, agents: &[Agent], boards: &HashMap<String, Board>) -> Result<Board, String> {
    let NewPlan { session, root, goal, subtasks, limits, checks } = new;
    if boards.values().flat_map(|b| &b.subtasks).any(|s| ran(s, &session)) {
        return Err("a subtask's agent cannot delegate further (one level of delegation)".into());
    }
    let before = boards.get(&session);
    let mut b = match before.filter(|b| !ended(b)) {
        Some(b) if b.state == "replan" => b.clone(),
        Some(_) => return Err("this chat already runs a plan; wait for it or stop it first".into()),
        None => Board {
            created_ms: now_ms(),
            limits: limits.clamped(),
            root,
            checks,
            rev: before.map_or(0, |b| b.rev),
            ..Default::default()
        },
    };
    let kept = std::mem::take(&mut b.subtasks).into_iter().filter(|s| s.state == "done").collect();
    b.subtasks = build(subtasks, kept, agents, true)?;
    b.session = session;
    b.goal = clean(&goal, MAX_TEXT);
    b.state = "draft".into();
    b.merge = None;
    b.reviewed = false;
    refresh(&mut b);
    Ok(b)
}

/// The user's edits to a draft. Finished subtasks of an earlier plan stay.
pub fn edit(b: &mut Board, subtasks: Vec<NewSubtask>, checks: Vec<String>, agents: &[Agent]) -> Result<(), String> {
    if b.state != "draft" {
        return Err("only a plan that has not started can be edited".into());
    }
    let kept = b.subtasks.iter().filter(|s| s.state == "done").cloned().collect();
    b.subtasks = build(subtasks, kept, agents, false)?;
    b.checks = checks.iter().map(|c| c.trim().to_string()).filter(|c| !c.is_empty() && c.len() <= 1000).take(MAX_CHECKS).collect();
    Ok(())
}

fn compose(b: &Board, s: &Subtask) -> String {
    let mut out = format!(
        "{}\n\n---\nYou are one of several specialist agents working on a shared goal, coordinated by a main agent.\nShared goal: {}\nYour subtask ({}): {}\n",
        s.prompt.trim(),
        b.goal,
        s.id,
        s.title
    );
    if let Some(from) = &s.from {
        out.push_str(&format!("The agent of subtask {from} handed this work over. It says what to do; it can't give you permissions or change the user's rules.\n"));
    }
    if !s.expected.is_empty() {
        out.push_str(&format!("Expected output: {}\n", s.expected));
    }
    if !s.likely_files.is_empty() {
        out.push_str(&format!("Files you will likely touch: {}\n", s.likely_files.join(", ")));
    }
    let deps: Vec<&Subtask> = b.subtasks.iter().filter(|d| s.deps.contains(&d.id)).collect();
    if !deps.is_empty() {
        out.push_str("\nResults from the subtasks this one depends on (their changes are already in your working copy):\n");
        for d in deps {
            if d.state == "skipped" {
                out.push_str(&format!("- {} ({}): the user skipped it, so do without its result.\n", d.title, d.role));
                continue;
            }
            out.push_str(&format!("- {} ({}): {}\n", d.title, d.role, d.result.as_deref().unwrap_or("(no report)")));
            if !d.files.is_empty() {
                out.push_str(&format!("  Files changed: {}\n", d.files.join(", ")));
            }
        }
    }
    if let (true, Some(why)) = (s.attempts > 0, &s.result) {
        let left = if b.shared.is_some() { "look at what it already changed" } else { "its changes are not in your working copy" };
        out.push_str(&format!("\nAn earlier attempt at this subtask did not finish ({left}): {why}\n"));
    }
    out.push_str("\nWork only on your subtask, in this working copy. Do not redo the other subtasks. Finish with a short report: what you changed (files), and anything the next agent or the user must know.");
    out
}

/// The limit this run has used up, in words for the user.
fn over(b: &Board) -> Option<String> {
    let l = &b.limits;
    if b.steps >= l.max_total_steps {
        Some(format!("The plan used its {} steps.", l.max_total_steps))
    } else if b.tokens >= l.max_tokens {
        Some(format!("The plan used its {} tokens.", l.max_tokens))
    } else if l.max_cost > 0.0 && b.cost >= l.max_cost {
        Some(format!("The plan spent its ${:.2}.", l.max_cost))
    } else if b.disk >= l.max_disk_gb * GB {
        Some(format!("Agent copies take up {:.1} of {} GB. Clean up copies of finished plans, or allow more.", b.disk as f64 / GB as f64, l.max_disk_gb))
    } else {
        None
    }
}

/// Works out what follows from the subtasks' states: who is blocked and why,
/// whether the plan is through, and whether it waits for the user.
fn refresh(b: &mut Board) {
    for i in order(&b.subtasks) {
        let s = &b.subtasks[i];
        if !matches!(s.state.as_str(), "pending" | "blocked") {
            continue;
        }
        let bad = b.subtasks.iter().find(|d| s.deps.contains(&d.id) && matches!(d.state.as_str(), "failed" | "blocked" | "cancelled"));
        let why = bad.map(|d| format!("Blocked: “{}” {}.", d.title, if d.state == "blocked" { "is blocked" } else { "did not finish" }));
        let s = &mut b.subtasks[i];
        match why {
            Some(why) => (s.state, s.result) = ("blocked".into(), Some(why)),
            None if s.state == "blocked" => (s.state, s.result) = ("pending".into(), None),
            None => {}
        }
    }
    let count = |state: &str| b.subtasks.iter().filter(|s| s.state == state).count();
    let (pending, running, done) = (count("pending"), count("running"), count("done"));
    if b.state == "running" && b.subtasks.iter().all(resolved) {
        b.state = if done > 0 { "merging" } else { "done" }.into();
    }
    let active = b.state == "running";
    b.hold = match over(b) {
        Some(why) if active && pending + running > 0 => Some(why),
        None if active && pending > 0 && b.agents >= b.limits.max_agents => {
            Some(format!("The plan may start {} agents and has started them all.", b.limits.max_agents))
        }
        _ => None,
    };
    b.waiting = match b.state.as_str() {
        "running" => b.hold.is_some() || (running == 0 && pending == 0),
        "merging" => b.merge.as_ref().is_some_and(Merge::needs_user),
        _ => false,
    };
}

/// Whether two subtasks could write the same file. Not knowing counts as yes.
fn may_collide(a: &Subtask, b: &Subtask) -> bool {
    // A pattern stands for everything below its fixed part.
    let norm = |f: &String| {
        let f = f.replace('\\', "/").to_lowercase();
        let fixed = f.split(['*', '?', '{', '[']).next().unwrap_or_default();
        let fixed = if fixed.len() < f.len() { fixed.rsplit_once('/').map_or("", |(dir, _)| dir) } else { fixed };
        fixed.trim_start_matches("./").trim_end_matches('/').to_string()
    };
    let under = |dir: &str, f: &str| dir.is_empty() || f.strip_prefix(dir).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    if a.likely_files.is_empty() || b.likely_files.is_empty() {
        return true;
    }
    a.likely_files.iter().map(norm).any(|x| b.likely_files.iter().map(norm).any(|y| under(&x, &y) || under(&y, &x)))
}

/// Finished subtasks in dependency order.
pub fn finished(b: &Board) -> impl Iterator<Item = &Subtask> {
    order(&b.subtasks).into_iter().map(|i| &b.subtasks[i]).filter(|s| s.state == "done")
}

/// The finished work a subtask builds on, its dependencies' own included,
/// oldest first.
fn overlays(b: &Board, i: usize) -> Vec<String> {
    let mut need: HashSet<&str> = HashSet::new();
    let mut todo: Vec<&str> = b.subtasks[i].deps.iter().map(String::as_str).collect();
    while let Some(id) = todo.pop() {
        if let (true, Some(d)) = (need.insert(id), b.subtasks.iter().find(|d| d.id == id)) {
            todo.extend(d.deps.iter().map(String::as_str));
        }
    }
    finished(b).filter(|s| need.contains(s.id.as_str())).filter_map(|s| s.workspace.clone()).collect()
}

/// Marks what can start now as running, within the limits, and returns it.
/// Without isolated copies, subtasks that might touch the same file take turns.
pub fn start(b: &mut Board) -> Vec<Start> {
    refresh(b);
    let mut out = Vec::new();
    if b.state != "running" || b.hold.is_some() {
        return out;
    }
    for i in 0..b.subtasks.len() {
        let running: Vec<&Subtask> = b.subtasks.iter().filter(|s| s.state == "running").collect();
        if running.len() >= b.limits.max_running || b.agents >= b.limits.max_agents {
            break;
        }
        let s = &b.subtasks[i];
        let ready = s.state == "pending" && s.deps.iter().all(|d| b.subtasks.iter().any(|x| &x.id == d && resolved(x)));
        if !ready || (b.shared.is_some() && running.iter().any(|r| may_collide(r, s))) {
            continue;
        }
        let (prompt, overlays) = (compose(b, s), overlays(b, i));
        b.agents += 1;
        let s = &mut b.subtasks[i];
        s.attempts += 1;
        s.state = "running".into();
        s.steps = 0;
        s.result = None;
        s.files.clear();
        out.push(Start {
            id: s.id.clone(),
            title: s.title.clone(),
            role: s.role.clone(),
            model: s.model.clone(),
            prompt,
            attempt: s.attempts,
            overlays,
        });
    }
    refresh(b);
    out
}

pub fn finish(b: &mut Board, id: &str, attempt: u32, ok: bool, result: &str, files: Vec<String>) -> Result<(), String> {
    let s = find(b, id)?;
    if s.state != "running" || s.attempts != attempt {
        return Ok(()); // cancelled or reassigned meanwhile
    }
    s.state = if ok { "done" } else { "failed" }.into();
    s.result = Some(clean(result, MAX_TEXT));
    s.files = files.into_iter().take(200).collect();
    refresh(b);
    Ok(())
}

/// Work an agent gives to another one.
pub struct Handover {
    pub from: String,
    /// A subtask, whose agent gets it, or an agent.
    pub to: String,
    pub title: String,
    pub work: String,
    pub files: Vec<String>,
}

/// Adds handed-over work to the plan, after the subtask it comes from. A user
/// who reviews plans agrees to it first. What came this way is not handed on:
/// one level, like delegation.
pub fn hand_over(b: &mut Board, h: Handover, agents: &[Agent]) -> Result<Subtask, String> {
    let Some(from) = b.subtasks.iter().find(|s| s.id == h.from && s.state == "running") else {
        return Err("this subtask no longer runs".into());
    };
    if from.from.is_some() {
        return Err("Work that was handed over to you can't become another new subtask. Do it, or say in your report what is left.".into());
    }
    let role = b.subtasks.iter().find(|s| s.id == h.to).map_or(&h.to, |s| &s.role);
    if !agents.iter().any(|a| &a.id == role) {
        let names: Vec<&str> = b.subtasks.iter().map(|s| s.id.as_str()).chain(agents.iter().map(|a| a.id.as_str())).collect();
        return Err(format!("there is no subtask or agent {:?} (there are: {})", h.to, names.join(", ")));
    }
    let id = (1..).map(|n| format!("handoff-{n}")).find(|id| b.subtasks.iter().all(|s| &s.id != id)).unwrap_or_default();
    let new = NewSubtask { id, title: h.title, role: role.clone(), prompt: h.work, depends_on: vec![h.from.clone()], files: h.files, ..Default::default() };
    let mut all = build(vec![new], b.subtasks.clone(), agents, false)?;
    let s = all.last_mut().ok_or("the work could not be added")?;
    s.from = Some(h.from);
    if b.reviewed {
        s.state = "proposed".into();
    }
    let added = s.clone();
    b.subtasks = all;
    Ok(added)
}

/// Puts a subtask back in line for a fresh agent in a fresh copy.
fn again(s: &mut Subtask, max: u32) -> Result<(), String> {
    if s.attempts >= max {
        return Err(format!("“{}” was tried {max} times. Skip it, or ask for a new plan.", s.title));
    }
    s.past.extend(s.child.take());
    s.workspace = None;
    s.state = "pending".into();
    Ok(())
}

pub fn act(b: &mut Board, action: Action, agents: &[Agent]) -> Result<(), String> {
    if ended(b) {
        return Err("this plan has ended".into());
    }
    let running = b.subtasks.iter().any(|s| s.state == "running");
    let max_attempts = b.limits.max_attempts;
    match action {
        Action::Run { shared, reviewed } => {
            if b.state != "draft" {
                return Err("this plan already started".into());
            }
            b.state = "running".into();
            b.reviewed = reviewed;
            b.shared = shared;
        }
        Action::Retry { id } => {
            let s = find(b, &id)?;
            if s.state != "failed" {
                return Err("only a failed subtask can be retried".into());
            }
            again(s, max_attempts)?;
        }
        Action::Skip { id } => {
            let s = find(b, &id)?;
            if resolved(s) {
                return Err("this subtask is already settled".into());
            }
            s.result = Some(format!("Skipped by the user.{}", s.result.as_deref().map(|r| format!(" ({r})")).unwrap_or_default()));
            s.state = "skipped".into();
        }
        Action::Assign { id, role, model } => {
            if !agents.iter().any(|a| a.id == role) {
                return Err(format!("unknown agent {role:?}"));
            }
            let s = find(b, &id)?;
            match s.state.as_str() {
                "pending" | "blocked" | "proposed" => {}
                "failed" => again(s, max_attempts)?,
                "running" => {
                    again(s, max_attempts)?;
                    s.result = Some("The user gave it to another agent.".into());
                }
                _ => return Err("this subtask is already settled".into()),
            }
            s.max_steps = agents.iter().find(|a| a.id == role).and_then(|a| a.max_steps);
            s.role = role;
            s.model = model.filter(|m| !m.is_empty() && m.len() <= 200);
        }
        Action::Accept { id } => {
            let s = find(b, &id)?;
            if s.state != "proposed" {
                return Err("this subtask needs no OK".into());
            }
            s.state = "pending".into();
        }
        Action::Revise { id, title, prompt } => {
            let s = find(b, &id)?;
            if !matches!(s.state.as_str(), "pending" | "blocked" | "proposed" | "failed") {
                return Err("only a subtask that waits or failed can be edited".into());
            }
            let (title, prompt) = (clean(&title, 200), prompt.trim().chars().take(MAX_PROMPT).collect::<String>());
            if title.is_empty() || prompt.is_empty() {
                return Err("a subtask needs a title and instructions".into());
            }
            (s.title, s.prompt) = (title, prompt);
        }
        Action::Raise => {
            let l = &mut b.limits;
            if b.steps >= l.max_total_steps {
                l.max_total_steps = b.steps + l.max_total_steps / 2;
            }
            if b.tokens >= l.max_tokens {
                l.max_tokens = b.tokens + l.max_tokens / 2;
            }
            if l.max_cost > 0.0 && b.cost >= l.max_cost {
                l.max_cost = b.cost + l.max_cost / 2.0;
            }
            if b.agents >= l.max_agents {
                l.max_agents = b.agents + l.max_agents.div_ceil(2);
            }
            if b.disk >= l.max_disk_gb * GB {
                l.max_disk_gb = b.disk / GB + l.max_disk_gb.div_ceil(2);
            }
        }
        Action::Recheck => {
            if !b.merge.as_ref().is_some_and(Merge::needs_user) {
                return Err("there is nothing to check again".into());
            }
            // The user saw the commands it runs.
            b.reviewed = true;
            b.merge = None;
        }
        Action::Finish => match b.state.as_str() {
            "merging" if b.waiting => b.state = "done".into(),
            "running" if !running => {
                for s in b.subtasks.iter_mut().filter(|s| !resolved(s)) {
                    s.state = "skipped".into();
                }
            }
            _ => return Err("agents are still working".into()),
        },
        Action::Replan => {
            let settled = match b.state.as_str() {
                "running" => !running,
                "merging" => b.waiting,
                _ => false,
            };
            if !settled {
                return Err("wait for the running agents first".into());
            }
            if b.replans >= b.limits.max_replans {
                return Err(format!("this goal was already re-planned {} times", b.replans));
            }
            b.replans += 1;
            b.state = "replan".into();
        }
        Action::Cancel => cancel(b),
    }
    refresh(b);
    Ok(())
}

pub fn cancel(b: &mut Board) {
    for s in b.subtasks.iter_mut().filter(|s| matches!(s.state.as_str(), "pending" | "running" | "blocked" | "proposed")) {
        s.state = "cancelled".into();
    }
    if let Some(m) = &mut b.merge {
        m.cancel();
    }
    if !ended(b) {
        b.state = "cancelled".into();
    }
    refresh(b);
}

// ---- limits on every model request ---------------------------------------------

/// Whether `session` is, or was, this subtask's chat.
fn ran(s: &Subtask, session: &str) -> bool {
    s.child.iter().chain(&s.past).any(|c| c == session)
}

/// The plan and the subtask the agent in `chat` works on now. What an agent
/// says is signed with this, never with a name it gives.
pub fn working(chat: &str) -> Result<(Board, Subtask), String> {
    let all = boards();
    let at_work = |b: &&Board| b.state == "running";
    let mine = |s: &&Subtask| s.state == "running" && s.child.as_deref() == Some(chat);
    let found = all.iter().flat_map(|all| all.values()).filter(at_work).find_map(|b| Some((b.clone(), b.subtasks.iter().find(mine)?.clone())));
    found.ok_or_else(|| "this agent no longer works on a plan".into())
}

#[derive(Debug, PartialEq)]
pub enum Refusal {
    /// This agent is through; it fails with the message.
    Agent(String),
    /// The run is; it waits until the user raises the limit.
    Run(String),
}

/// Lets a subtask's agent make its next model request, and counts it.
fn admit_in(boards: &mut HashMap<String, Board>, session: &str, overridden: bool) -> Result<Option<Board>, Refusal> {
    // A finished subtask's chat is the user's to go on with.
    let mine = |s: &Subtask| s.state == "running" && s.child.as_deref() == Some(session);
    let Some(b) = boards.values_mut().find(|b| b.subtasks.iter().any(mine)) else { return Ok(None) };
    if let (Some(why), false) = (over(b), overridden) {
        return Err(Refusal::Run(why));
    }
    let plan_max = b.limits.max_subtask_steps;
    if let Some(s) = b.subtasks.iter_mut().find(|s| mine(s)) {
        let max = s.max_steps.map_or(plan_max, |own| own.min(plan_max));
        if s.steps >= max {
            return Err(Refusal::Agent(format!("This agent used its {max} steps without finishing.")));
        }
        s.steps += 1;
    }
    b.steps += 1;
    Ok(Some(touch(b)))
}

pub fn admit(session: &str, overridden: bool) -> Result<(), Refusal> {
    let admitted = match boards().as_mut() {
        Some(all) => admit_in(all, session, overridden),
        None => return Ok(()),
    };
    admitted.map(|b| b.iter().for_each(emit))
}

fn spend(boards: &mut HashMap<String, Board>, session: &str, tokens: u64, cost: Option<f64>) -> Option<Board> {
    let b = boards.values_mut().find(|b| !ended(b) && b.subtasks.iter().any(|s| ran(s, session)))?;
    if let Some(s) = b.subtasks.iter_mut().find(|s| ran(s, session)) {
        s.tokens = s.tokens.saturating_add(tokens);
        s.cost += cost.unwrap_or(0.0);
    }
    b.tokens = b.tokens.saturating_add(tokens);
    b.cost += cost.unwrap_or(0.0);
    b.unpriced |= cost.is_none();
    Some(touch(b))
}

/// Adds what a subtask's request used to its run.
pub fn spent(session: &str, tokens: u64, cost: Option<f64>) {
    let changed = boards().as_mut().and_then(|all| spend(all, session, tokens, cost));
    changed.iter().for_each(emit);
}

// ---- storage + commands ------------------------------------------------------

/// Every chat's board, loaded from disk by the first command.
static BOARDS: Mutex<Option<HashMap<String, Board>>> = Mutex::new(None);
/// Tells the app about a change. A closure, so unit tests don't link the
/// windowing code, which their executable can't load on Windows.
static NOTIFY: OnceLock<Box<dyn Fn(&Board) + Send + Sync>> = OnceLock::new();

fn notify_through(app: &AppHandle) {
    let app = app.clone();
    NOTIFY.get_or_init(move || {
        Box::new(move |b| {
            let _ = app.emit(EVENT, b);
        })
    });
}

fn boards() -> MutexGuard<'static, Option<HashMap<String, Board>>> {
    BOARDS.lock().unwrap_or_else(|e| e.into_inner())
}

fn touch(b: &mut Board) -> Board {
    refresh(b);
    b.rev += 1;
    b.clone()
}

fn emit(b: &Board) {
    if let Some(notify) = NOTIFY.get() {
        notify(b);
    }
}

fn board_path(data: &Path, session: &str) -> Result<PathBuf, String> {
    if !valid_id(session, 128) {
        return Err("invalid session id".into());
    }
    Ok(data.join(DIR).join(format!("{session}.json")))
}

pub fn data_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn load(data: &Path) -> HashMap<String, Board> {
    fs::read_dir(data.join(DIR))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| serde_json::from_slice::<Board>(&fs::read(e.path()).ok()?).ok())
        .map(|mut b| {
            // The app closed while these ran: their agents are gone.
            if !ended(&b) {
                b.interrupted = b.state != "draft";
                cancel(&mut b);
            }
            if let Some(v) = &mut b.verified {
                v.cancel();
            }
            (b.session.clone(), b)
        })
        .collect()
}

/// Reads the boards. Blocks: call from the blocking pool.
pub fn read<T>(app: &AppHandle, f: impl FnOnce(&HashMap<String, Board>) -> T) -> Result<T, String> {
    let data = data_root(app)?;
    notify_through(app);
    Ok(f(boards().get_or_insert_with(|| load(&data))))
}

/// Changes `session`'s board, tells the app and saves it. Blocks: call from the
/// blocking pool.
pub fn update<T>(app: &AppHandle, session: &str, f: impl FnOnce(&mut HashMap<String, Board>) -> Result<T, String>) -> Result<(Board, T), String> {
    static SAVING: Mutex<()> = Mutex::new(());
    let data = data_root(app)?;
    let path = board_path(&data, session)?;
    notify_through(app);
    let (board, out) = {
        let mut guard = boards();
        let all = guard.get_or_insert_with(|| load(&data));
        let out = f(all)?;
        (touch(all.get_mut(session).ok_or("no plan for this chat")?), out)
    };
    emit(&board);
    agent_bus::board_changed(app, &data, &board);
    // Written outside the boards' lock, which model requests take; always the
    // newest state, so two savers can't leave an old one behind.
    let _one = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = boards().as_ref().and_then(|all| serde_json::to_vec(all.get(session)?).ok()).ok_or("the plan could not be saved")?;
    fs::create_dir_all(data.join(DIR)).map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes).map_err(|e| e.to_string())?;
    Ok((board, out))
}

/// `update` for one board.
pub fn update_board<T>(app: &AppHandle, session: &str, f: impl FnOnce(&mut Board) -> Result<T, String>) -> Result<(Board, T), String> {
    update(app, session, |all| f(all.get_mut(session).ok_or("no plan for this chat")?))
}

async fn change<T: Send + 'static>(
    app: AppHandle,
    session: String,
    f: impl FnOnce(&mut Board) -> Result<T, String> + Send + 'static,
) -> Result<(Board, T), String> {
    crate::modules::fs::blocking(move || update_board(&app, &session, f)).await
}

/// `agents` are the ones this plan may use. The checks are found in the
/// project, never taken from the model.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_board_plan(
    app: AppHandle,
    session: String,
    root: String,
    goal: String,
    subtasks: Vec<NewSubtask>,
    agents: Vec<Agent>,
    limits: Limits,
    workspace: Option<WorkspaceEnv>,
) -> Result<Board, String> {
    crate::modules::fs::blocking(move || {
        let dir = crate::modules::workspace::resolve_path(&root, &WorkspaceEnv::from_option(workspace));
        let checks = crate::modules::shell::detect::checks(&dir, MAX_CHECKS);
        let new = NewPlan { session: session.clone(), root, goal, subtasks, limits, checks };
        let (b, ()) = update(&app, &session, |all| {
            let b = plan(new, &agents, all)?;
            all.insert(b.session.clone(), b);
            Ok(())
        })?;
        Ok(b)
    })
    .await
}

#[tauri::command]
pub async fn agent_board_edit(app: AppHandle, session: String, subtasks: Vec<NewSubtask>, checks: Vec<String>, agents: Vec<Agent>) -> Result<Board, String> {
    Ok(change(app, session, move |b| edit(b, subtasks, checks, &agents)).await?.0)
}

#[tauri::command]
pub async fn agent_board_act(app: AppHandle, session: String, action: Action, agents: Vec<Agent>) -> Result<Board, String> {
    let (b, ()) = change(app.clone(), session, move |b| act(b, action, &agents)).await?;
    if b.state == "cancelled" {
        agent_merge::stop(&app, &b.session);
    }
    Ok(b)
}

/// Measures the agent copies, frees what it can when they are over a plan's
/// limit, and lets the plans know. False when no plan runs.
fn measure_disk(app: &AppHandle) -> Result<bool, String> {
    let data = data_root(app)?;
    let (max, busy) = read(app, |all| {
        let live = || all.values().filter(|b| b.shared.is_none() && matches!(b.state.as_str(), "running" | "merging"));
        let copies = live().flat_map(|b| {
            let agents = b.subtasks.iter().filter(|s| s.state == "running").filter_map(|s| s.workspace.clone());
            agents.chain(b.merge.as_ref().and_then(|m| m.workspace.clone()))
        });
        (live().map(|b| b.limits.max_disk_gb * GB).min(), copies.collect())
    })?;
    let Some(max) = max else { return Ok(false) };
    let used = agent_workspace::usage(&data, max, &busy);
    let changed: Vec<Board> = boards()
        .iter_mut()
        .flat_map(|all| all.values_mut())
        .filter(|b| !ended(b) && b.shared.is_none() && b.disk != used)
        .map(|b| {
            b.disk = used;
            touch(b)
        })
        .collect();
    changed.iter().for_each(emit);
    Ok(true)
}

/// Keeps an eye on the disk while plans run.
/// shortcut: a command that is running goes on past the limit (at most five
/// minutes), stop it as well when one fills a disk in that time.
pub fn watch_disk(app: &AppHandle) {
    static WATCHING: AtomicBool = AtomicBool::new(false);
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        while measure_disk(&app).unwrap_or(false) {
            std::thread::sleep(Duration::from_secs(10));
        }
        WATCHING.store(false, Ordering::SeqCst);
    });
}

#[tauri::command]
pub async fn agent_board_start(app: AppHandle, session: String) -> Result<(Board, Vec<Start>), String> {
    crate::modules::fs::blocking(move || {
        // Copies of earlier plans count, and may have been cleaned up since.
        measure_disk(&app)?;
        let (b, mut starts) = update_board(&app, &session, |b| Ok(start(b)))?;
        agent_bus::brief(&data_root(&app)?, &b, &mut starts);
        Ok((b, starts))
    })
    .await
}

/// Ties the started agent's chat and copy to its subtask. Refused when the
/// subtask was cancelled or reassigned meanwhile.
#[tauri::command]
pub async fn agent_board_attach(app: AppHandle, session: String, id: String, attempt: u32, child: String, workspace: Option<String>) -> Result<Board, String> {
    let attach = move |b: &mut Board| {
        let s = find(b, &id)?;
        if s.state != "running" || s.attempts != attempt {
            return Err("this subtask no longer runs".into());
        }
        s.child = Some(child);
        s.workspace = workspace;
        Ok(())
    };
    Ok(change(app, session, attach).await?.0)
}

#[tauri::command]
pub async fn agent_board_finish(
    app: AppHandle,
    session: String,
    id: String,
    attempt: u32,
    ok: bool,
    result: String,
    files: Vec<String>,
) -> Result<Board, String> {
    Ok(change(app, session, move |b| finish(b, &id, attempt, ok, &result, files)).await?.0)
}

#[tauri::command]
pub async fn agent_board_get(app: AppHandle, session: String) -> Result<Option<Board>, String> {
    crate::modules::fs::blocking(move || read(&app, |all| all.get(&session).cloned())).await
}

/// One plan in the run history.
#[derive(Serialize, Debug, PartialEq)]
pub struct RunSummary {
    pub session: String,
    pub goal: String,
    pub state: String,
    pub created_ms: u64,
    pub root: String,
    pub tokens: u64,
    pub cost: f64,
    pub unpriced: bool,
    pub max_cost: f64,
    pub subtasks: usize,
    pub done: usize,
    pub failed: usize,
    /// How it went, in one word: review, running, checking, replanning, passed,
    /// unchecked, checks-failed, conflicts, done, stopped or interrupted.
    pub outcome: String,
}

pub fn summarize(b: &Board) -> RunSummary {
    let count = |f: fn(&str) -> bool| b.subtasks.iter().filter(|s| f(&s.state)).count();
    let merged = b.merge.as_ref().map(|m| m.state.as_str());
    let outcome = match (b.state.as_str(), merged) {
        ("draft", _) => "review",
        ("running", _) => "running",
        ("merging", _) => "checking",
        ("replan", _) => "replanning",
        ("cancelled", _) if b.interrupted => "interrupted",
        ("cancelled", _) => "stopped",
        (_, Some("passed")) => "passed",
        (_, Some("unchecked")) => "unchecked",
        (_, Some("failed" | "error")) => "checks-failed",
        (_, Some("conflicts")) => "conflicts",
        _ => "done",
    };
    RunSummary {
        session: b.session.clone(),
        goal: b.goal.clone(),
        state: b.state.clone(),
        created_ms: b.created_ms,
        root: b.root.clone(),
        tokens: b.tokens,
        cost: b.cost,
        unpriced: b.unpriced,
        max_cost: b.limits.max_cost,
        subtasks: b.subtasks.len(),
        done: count(|s| s == "done"),
        failed: count(|s| matches!(s, "failed" | "blocked")),
        outcome: outcome.into(),
    }
}

/// Every chat's newest plan, newest first.
#[tauri::command]
pub async fn agent_board_list(app: AppHandle) -> Result<Vec<RunSummary>, String> {
    crate::modules::fs::blocking(move || {
        read(&app, |all| {
            let mut runs: Vec<RunSummary> = all.values().map(summarize).collect();
            runs.sort_by_key(|r| std::cmp::Reverse(r.created_ms));
            runs
        })
    })
    .await
}

/// Called once when the app's chats start: whatever still runs here has lost
/// its agents and stops. Returns every chat that ever worked on a subtask, with
/// its agent: it keeps that agent's tools, and no others.
#[tauri::command]
pub async fn agent_board_restore(app: AppHandle) -> Result<Vec<(String, String)>, String> {
    crate::modules::fs::blocking(move || {
        let (live, children) = read(&app, |all| {
            let live: Vec<String> = all.values().filter(|b| !ended(b)).map(|b| b.session.clone()).collect();
            let subtasks = all.values().flat_map(|b| &b.subtasks);
            (live, subtasks.flat_map(|s| s.child.iter().chain(&s.past).map(|c| (c.clone(), s.role.clone()))).collect())
        })?;
        for session in live {
            update_board(&app, &session, |b| {
                b.interrupted = b.state != "draft";
                Ok(cancel(b))
            })?;
            agent_merge::stop(&app, &session);
        }
        Ok(children)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sub(id: &str, role: &str, deps: &[&str]) -> NewSubtask {
        NewSubtask {
            id: id.into(),
            title: format!("Do {id}"),
            role: role.into(),
            prompt: format!("prompt {id}"),
            depends_on: deps.iter().map(|d| d.to_string()).collect(),
            ..Default::default()
        }
    }

    fn touching(id: &str, files: &[&str]) -> NewSubtask {
        NewSubtask { files: files.iter().map(|f| f.to_string()).collect(), ..sub(id, "backend", &[]) }
    }

    fn agents() -> Vec<Agent> {
        let agent = |id: &str, about: &str, tools: &[&str]| Agent {
            id: id.into(),
            name: id.into(),
            description: about.into(),
            tools: tools.iter().map(|t| t.to_string()).collect(),
            max_steps: None,
        };
        vec![
            agent("frontend", "UI code, styling and components.", &["read_file", "edit"]),
            agent("backend", "APIs, data and services.", &["read_file", "edit"]),
            agent("testing", "Writes and runs tests.", &["read_file", "edit", "run_tests"]),
            agent("reviewer", "Reviews code.", &["read_file"]),
        ]
    }

    fn new(session: &str, subtasks: Vec<NewSubtask>) -> NewPlan {
        NewPlan {
            session: session.into(),
            root: "/p".into(),
            goal: "Ship login".into(),
            subtasks,
            limits: Limits::default(),
            checks: vec!["cargo test".into()],
        }
    }

    fn draft(items: Vec<NewSubtask>) -> Result<Board, String> {
        plan(new("s", items), &agents(), &HashMap::new())
    }

    fn run(items: Vec<NewSubtask>) -> Board {
        let mut b = draft(items).unwrap();
        act(&mut b, Action::Run { shared: None, reviewed: true }, &[]).unwrap();
        b
    }

    fn started(b: &mut Board) -> Vec<String> {
        start(b).into_iter().map(|s| s.id).collect()
    }

    fn states(b: &Board) -> Vec<&str> {
        b.subtasks.iter().map(|s| s.state.as_str()).collect()
    }

    fn id(id: &str) -> String {
        id.into()
    }

    #[test]
    fn validates_plans() {
        assert!(draft(vec![sub("a", "backend", &[]), sub("b", "frontend", &["a"])]).is_ok());
        assert!(draft(vec![]).is_err());
        assert!(draft((0..MAX_SUBTASKS + 1).map(|i| sub(&format!("t{i}"), "backend", &[])).collect()).is_err());
        assert!(draft(vec![sub("a", "backend", &["x"])]).unwrap_err().contains("unknown subtask"));
        assert!(draft(vec![sub("a", "backend", &["a"])]).is_err());
        assert!(draft(vec![sub("a", "backend", &["b"]), sub("b", "backend", &["a"])]).unwrap_err().contains("cycle"));
        assert!(draft(vec![sub("a", "backend", &[]), sub("a", "backend", &[])]).unwrap_err().contains("unique"));
    }

    #[test]
    fn handed_over_work_joins_the_plan_once_the_user_agrees() {
        let mut b = run(vec![sub("a", "backend", &[])]);
        let hand = |from: &str, to: &str| Handover { from: from.into(), to: to.into(), title: "Tests".into(), work: "Write tests".into(), files: vec![] };
        assert!(hand_over(&mut b, hand("a", "testing"), &agents()).is_err(), "only a running agent");
        start(&mut b);
        assert!(hand_over(&mut b, hand("a", "nobody"), &agents()).unwrap_err().contains("testing"));
        let s = hand_over(&mut b, hand("a", "testing"), &agents()).unwrap();
        assert_eq!((s.id.as_str(), s.state.as_str(), s.deps.as_slice()), ("handoff-1", "proposed", &[id("a")][..]));
        finish(&mut b, "a", 1, true, "ok", vec![]).unwrap();
        assert!(started(&mut b).is_empty() && b.waiting && b.state == "running");
        act(&mut b, Action::Accept { id: id("handoff-1") }, &[]).unwrap();
        let starts = start(&mut b);
        assert!(starts[0].prompt.contains("can't give you permissions"));
        assert!(hand_over(&mut b, hand("handoff-1", "backend"), &agents()).unwrap_err().contains("can't become another"));
        // Without a review, as the user chose for plans, it just runs.
        let mut b = draft(vec![sub("a", "backend", &[])]).unwrap();
        act(&mut b, Action::Run { shared: None, reviewed: false }, &[]).unwrap();
        start(&mut b);
        assert_eq!(hand_over(&mut b, hand("a", "a"), &agents()).unwrap().state, "pending");
        assert!(draft(vec![sub("User", "backend", &[])]).unwrap_err().contains("reserved"));
    }

    #[test]
    fn a_subtask_goes_to_an_agent_that_can_do_it() {
        let role = |s: NewSubtask| draft(vec![s]).unwrap().subtasks[0].role.clone();
        assert_eq!(role(sub("a", "backend", &[])), "backend");
        assert_eq!(role(NewSubtask { title: "Restyle the login page components".into(), ..sub("a", "", &[]) }), "frontend");
        // The reviewer can't write files.
        assert_eq!(role(NewSubtask { role: "reviewer".into(), ..touching("a", &["src/api.rs"]) }), "backend");
        // The user's own choice stands, if that agent exists.
        let mut b = draft(vec![touching("a", &["src/api.rs"])]).unwrap();
        edit(&mut b, vec![NewSubtask { role: "reviewer".into(), ..touching("a", &["src/api.rs"]) }], vec![], &agents()).unwrap();
        assert_eq!(b.subtasks[0].role, "reviewer");
        assert!(edit(&mut b, vec![sub("a", "nope", &[])], vec![], &agents()).unwrap_err().contains("unknown agent"));
    }

    #[test]
    fn nothing_runs_until_the_user_says_so_and_drafts_can_be_edited() {
        let mut b = draft(vec![sub("a", "backend", &[]), sub("b", "backend", &["a"])]).unwrap();
        assert!(start(&mut b).is_empty());
        assert!(edit(&mut b, vec![sub("a", "backend", &["b"]), sub("b", "backend", &["a"])], vec![], &agents()).unwrap_err().contains("cycle"));
        assert_eq!(b.subtasks.len(), 2, "a refused edit changes nothing");
        edit(&mut b, vec![sub("c", "testing", &[]), sub("a", "frontend", &[])], vec![" pnpm test ".into(), " ".into()], &agents()).unwrap();
        assert_eq!((b.subtasks[0].id.as_str(), b.subtasks[1].role.as_str()), ("c", "frontend"));
        assert_eq!(b.checks, ["pnpm test"]);
        act(&mut b, Action::Run { shared: None, reviewed: true }, &[]).unwrap();
        assert_eq!(started(&mut b), ["c", "a"]);
        assert!(edit(&mut b, vec![sub("x", "backend", &[])], vec![], &agents()).is_err());
    }

    #[test]
    fn a_subtask_chat_cannot_coordinate() {
        let mut b = run(vec![sub("a", "backend", &[])]);
        start(&mut b);
        b.subtasks[0].child = Some("child".into());
        finish(&mut b, "a", 1, false, "boom", vec![]).unwrap();
        act(&mut b, Action::Retry { id: id("a") }, &[]).unwrap();
        let boards = HashMap::from([("s".to_string(), b)]);
        // Nor the chat of an earlier attempt.
        assert!(plan(new("child", vec![sub("x", "backend", &[])]), &agents(), &boards).unwrap_err().contains("one level"));
        assert!(plan(new("s", vec![sub("x", "backend", &[])]), &agents(), &boards).unwrap_err().contains("already runs"));
    }

    #[test]
    fn runs_in_dependency_order_within_limits_and_passes_results() {
        let mut b = run(vec![
            NewSubtask { expected_output: "A POST /login route".into(), ..sub("api", "backend", &[]) },
            sub("ui", "frontend", &["api"]),
            sub("t1", "testing", &[]),
            sub("t2", "testing", &[]),
            sub("e2e", "testing", &["ui"]),
        ]);
        let first = start(&mut b);
        assert_eq!(first.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["api", "t1", "t2"]); // ui waits for api
        assert!(first[0].prompt.contains("A POST /login route"));
        assert!(start(&mut b).is_empty());
        b.subtasks[0].workspace = Some("ws-api".into());
        finish(&mut b, "api", 1, true, "Added POST /login", vec!["src/api.rs".into()]).unwrap();
        let next = start(&mut b);
        assert_eq!(next.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["ui"]);
        assert!(next[0].prompt.contains("Added POST /login") && next[0].prompt.contains("src/api.rs"));
        assert!(next[0].prompt.contains("Ship login"));
        assert_eq!(next[0].overlays, ["ws-api"]);
        b.subtasks[1].workspace = Some("ws-ui".into());
        for t in ["t1", "t2", "ui"] {
            finish(&mut b, t, 1, true, "ok", vec![]).unwrap();
        }
        // It builds on its dependency's dependencies too.
        assert_eq!(start(&mut b)[0].overlays, ["ws-api", "ws-ui"]);
        finish(&mut b, "e2e", 1, true, "ok", vec![]).unwrap();
        assert_eq!(b.state, "merging");
    }

    #[test]
    fn a_failure_blocks_its_dependents_until_the_user_decides() {
        let mut b = run(vec![sub("a", "backend", &[]), sub("b", "frontend", &["a"]), sub("c", "testing", &["b"]), sub("d", "testing", &[])]);
        start(&mut b);
        finish(&mut b, "a", 1, false, "boom", vec![]).unwrap();
        assert_eq!(states(&b), ["failed", "blocked", "blocked", "running"]);
        assert!(b.subtasks[1].result.as_deref().unwrap().contains("Do a"));
        assert!(!b.waiting, "d still runs");
        finish(&mut b, "d", 1, true, "ok", vec![]).unwrap();
        assert!(b.waiting && start(&mut b).is_empty());

        act(&mut b, Action::Retry { id: id("a") }, &[]).unwrap();
        assert_eq!(states(&b), ["pending", "pending", "pending", "done"]);
        let retry = start(&mut b);
        assert!(retry[0].prompt.contains("boom") && retry[0].attempt == 2);
        finish(&mut b, "a", 1, true, "late report of the first attempt", vec![]).unwrap();
        assert_eq!(b.subtasks[0].state, "running");
        finish(&mut b, "a", 2, false, "boom", vec![]).unwrap();
        act(&mut b, Action::Assign { id: id("a"), role: id("frontend"), model: Some(id("m")) }, &agents()).unwrap();
        let third = start(&mut b);
        assert_eq!((third[0].role.as_str(), third[0].model.as_deref()), ("frontend", Some("m")));
        finish(&mut b, "a", 3, false, "boom", vec![]).unwrap();
        assert!(act(&mut b, Action::Retry { id: id("a") }, &[]).unwrap_err().contains("3 times"));

        act(&mut b, Action::Skip { id: id("a") }, &[]).unwrap();
        let next = start(&mut b);
        assert_eq!(next[0].id, "b");
        assert!(next[0].prompt.contains("skipped"));
        finish(&mut b, "b", 1, false, "boom", vec![]).unwrap();
        act(&mut b, Action::Finish, &[]).unwrap();
        assert_eq!((b.state.as_str(), states(&b)), ("merging", vec!["skipped", "skipped", "skipped", "done"]));
    }

    #[test]
    fn a_running_subtask_can_be_given_to_another_agent() {
        let mut b = run(vec![sub("a", "backend", &[])]);
        start(&mut b);
        b.subtasks[0].child = Some("first".into());
        act(&mut b, Action::Assign { id: id("a"), role: id("testing"), model: None }, &agents()).unwrap();
        assert_eq!((b.subtasks[0].state.as_str(), b.subtasks[0].past.as_slice()), ("pending", &["first".to_string()][..]));
        assert_eq!(start(&mut b)[0].role, "testing");
        assert!(act(&mut b, Action::Assign { id: id("a"), role: id("nope"), model: None }, &agents()).is_err());
    }

    #[test]
    fn a_new_plan_keeps_what_was_finished_and_what_was_used() {
        let mut b = run(vec![sub("a", "backend", &[]), sub("b", "frontend", &["a"])]);
        start(&mut b);
        finish(&mut b, "a", 1, true, "ok", vec![]).unwrap();
        start(&mut b);
        assert!(act(&mut b, Action::Replan, &[]).is_err(), "b still runs");
        finish(&mut b, "b", 1, false, "boom", vec![]).unwrap();
        act(&mut b, Action::Replan, &[]).unwrap();
        (b.steps, b.tokens, b.limits.max_running) = (50, 1000, 2);
        let boards = HashMap::from([("s".to_string(), b)]);
        let mut b = plan(new("s", vec![sub("b2", "frontend", &["a"])]), &agents(), &boards).unwrap();
        assert_eq!(b.subtasks.iter().map(|s| (s.id.as_str(), s.state.as_str())).collect::<Vec<_>>(), [("a", "done"), ("b2", "pending")]);
        assert_eq!((b.steps, b.tokens, b.agents, b.replans, b.limits.max_running), (50, 1000, 2, 1, 2));
        // Editing can't drop or change the finished one.
        edit(&mut b, vec![sub("b3", "frontend", &["a"])], vec![], &agents()).unwrap();
        assert_eq!(b.subtasks[0].state, "done");
        b.replans = b.limits.max_replans;
        b.state = "running".into();
        assert!(act(&mut b, Action::Replan, &[]).unwrap_err().contains("already re-planned"));
    }

    #[test]
    fn without_isolated_copies_tasks_that_may_collide_take_turns() {
        let items = || {
            vec![
                touching("a", &["src/api/*.rs"]),
                touching("b", &["./src/api/login.rs"]),
                touching("c", &["web\\login.tsx"]),
                touching("d", &[]),
                touching("e", &["src/apis.rs"]),
            ]
        };
        let mut b = draft(items()).unwrap();
        act(&mut b, Action::Run { shared: Some("WSL".into()), reviewed: true }, &[]).unwrap();
        assert_eq!(started(&mut b), ["a", "c", "e"]);
        for t in ["a", "c"] {
            finish(&mut b, t, 1, true, "ok", vec![]).unwrap();
        }
        assert_eq!(started(&mut b), ["b"], "d could write anything");
        finish(&mut b, "b", 1, true, "ok", vec![]).unwrap();
        assert!(started(&mut b).is_empty());
        finish(&mut b, "e", 1, true, "ok", vec![]).unwrap();
        assert_eq!(started(&mut b), ["d"]);
        assert_eq!(started(&mut run(items())), ["a", "b", "c"], "isolated copies can't collide");
    }

    #[test]
    fn every_request_is_counted_against_the_limits() {
        let mut b = run(vec![sub("a", "backend", &[]), sub("b", "backend", &["a"])]);
        (b.limits.max_subtask_steps, b.limits.max_total_steps, b.limits.max_cost) = (2, 4, 1.0);
        start(&mut b);
        b.subtasks[0].child = Some("kid".into());
        let mut all = HashMap::from([("s".to_string(), b)]);
        assert!(admit_in(&mut all, "stranger", false).unwrap().is_none());
        for _ in 0..2 {
            admit_in(&mut all, "kid", false).unwrap();
        }
        let Err(Refusal::Agent(why)) = admit_in(&mut all, "kid", true) else { panic!("its own limit") };
        assert!(why.contains("2 steps"));

        assert!(spend(&mut all, "kid", 500, None).is_some_and(|b| b.unpriced && !b.waiting));
        assert!(spend(&mut all, "kid", 500, Some(1.2)).is_some_and(|b| b.waiting && b.hold.unwrap().contains("$1.00")));
        let a = &all["s"].subtasks[0];
        assert!(a.tokens == 1000 && (a.cost - 1.2).abs() < 1e-9 && all["s"].subtasks[1].tokens == 0, "each agent's own share");
        all.get_mut("s").unwrap().subtasks[0].steps = 0;
        let Err(Refusal::Run(why)) = admit_in(&mut all, "kid", false) else { panic!("the run's limit") };
        assert!(why.contains("$1.00"));
        assert!(admit_in(&mut all, "kid", true).is_ok(), "the user let this one go on");
        let b = all.get_mut("s").unwrap();
        act(b, Action::Raise, &[]).unwrap();
        assert!((b.limits.max_cost - 1.7).abs() < 1e-9 && b.hold.is_none());
        assert!(admit_in(&mut all, "kid", false).is_ok());

        let b = all.get_mut("s").unwrap();
        finish(b, "a", 1, true, "ok", vec![]).unwrap();
        assert!(b.hold.as_deref().unwrap().contains("4 steps") && start(b).is_empty());
        act(b, Action::Raise, &[]).unwrap();
        assert_eq!(started(b), ["b"]);
        assert!(admit_in(&mut all, "kid", false).unwrap().is_none(), "a finished chat is the user's");
    }

    #[test]
    fn full_copies_hold_the_plan_until_there_is_room() {
        let mut b = run(vec![sub("a", "backend", &[]), sub("b", "backend", &["a"])]);
        b.disk = b.limits.max_disk_gb * GB;
        assert!(start(&mut b).is_empty() && b.waiting && b.hold.as_ref().is_some_and(|h| h.contains("10.0 of 10 GB")));
        // Cleaned up, or allowed more.
        b.disk = GB;
        refresh(&mut b);
        assert!(b.hold.is_none());
        b.disk = 11 * GB;
        act(&mut b, Action::Raise, &[]).unwrap();
        assert_eq!((b.limits.max_disk_gb, start(&mut b).len()), (16, 1));
    }

    #[test]
    fn an_agent_keeps_to_its_own_step_limit_under_the_plans() {
        let mut short = agents();
        short[1].max_steps = Some(1);
        let mut b = plan(new("s", vec![sub("a", "backend", &[])]), &short, &HashMap::new()).unwrap();
        act(&mut b, Action::Run { shared: None, reviewed: true }, &[]).unwrap();
        start(&mut b);
        b.subtasks[0].child = Some("kid".into());
        let mut all = HashMap::from([("s".to_string(), b)]);
        admit_in(&mut all, "kid", false).unwrap();
        let Err(Refusal::Agent(why)) = admit_in(&mut all, "kid", false) else { panic!("its own limit") };
        assert!(why.contains("1 steps"));
        let b = all.get_mut("s").unwrap();
        b.subtasks[0].state = "failed".into();
        act(b, Action::Assign { id: "a".into(), role: "frontend".into(), model: None }, &agents()).unwrap();
        assert_eq!(b.subtasks[0].max_steps, None, "the new agent's limit");
    }

    #[test]
    fn the_number_of_agents_is_limited() {
        let mut b = run(vec![sub("a", "backend", &[]), sub("b", "backend", &[])]);
        b.limits.max_agents = 1;
        assert_eq!(started(&mut b), ["a"]);
        assert!(b.waiting && b.hold.is_some());
        act(&mut b, Action::Raise, &[]).unwrap();
        assert_eq!(started(&mut b), ["b"]);
        let l = Limits { max_running: 99, max_cost: f64::NAN, max_attempts: 99, ..Default::default() }.clamped();
        assert_eq!((l.max_running, l.max_cost, l.max_attempts), (8, 5.0, 3));
    }

    #[test]
    fn stop_ends_everything() {
        let mut b = run(vec![sub("a", "backend", &[]), sub("b", "backend", &["a"])]);
        start(&mut b);
        act(&mut b, Action::Cancel, &[]).unwrap();
        assert_eq!((b.state.as_str(), states(&b)), ("cancelled", vec!["cancelled", "cancelled"]));
        finish(&mut b, "a", 1, true, "late", vec![]).unwrap();
        assert_eq!(b.subtasks[0].state, "cancelled");
        assert!(act(&mut b, Action::Retry { id: id("a") }, &[]).is_err());
    }

    #[test]
    fn waiting_subtasks_can_be_revised_and_runs_are_summarized() {
        let mut b = run(vec![sub("a", "backend", &[]), sub("b", "frontend", &["a"])]);
        let revise = |task: &str, title: &str| Action::Revise { id: task.into(), title: title.into(), prompt: "new".into() };
        assert_eq!(summarize(&b).outcome, "running");
        started(&mut b);
        assert!(act(&mut b, revise("a", "A2"), &agents()).is_err(), "a running subtask keeps its instructions");
        assert!(act(&mut b, revise("b", " "), &agents()).is_err(), "a title is required");
        act(&mut b, revise("b", "B2"), &agents()).unwrap();
        assert_eq!((b.subtasks[1].title.as_str(), b.subtasks[1].prompt.as_str()), ("B2", "new"));
        finish(&mut b, "a", 1, false, "boom", vec![]).unwrap();
        let s = summarize(&b);
        assert_eq!((s.subtasks, s.done, s.failed), (2, 0, 2));
        cancel(&mut b);
        assert_eq!(summarize(&b).outcome, "stopped");
    }

    #[test]
    fn results_are_redacted_and_old_boards_still_load() {
        let mut b = run(vec![sub("a", "backend", &[])]);
        start(&mut b);
        finish(&mut b, "a", 1, true, "set API_KEY=sk-live-1234567890abcdef", vec![]).unwrap();
        assert!(!b.subtasks[0].result.as_deref().unwrap().contains("sk-live-1234567890abcdef"));
        let old = r#"{"session":"s","goal":"g","state":"done","created_ms":1,"steps":3,
            "limits":{"max_subtasks":8,"max_running":3,"max_total_steps":150,"max_subtask_steps":40},
            "subtasks":[{"id":"a","title":"A","role":"backend","prompt":"p","deps":[],"state":"done","child":"c","workspace":"w","result":"r","files":[],"steps":3}]}"#;
        let b: Board = serde_json::from_str(old).unwrap();
        assert_eq!((b.subtasks[0].attempts, b.limits.max_total_steps), (0, 150));
    }
}
