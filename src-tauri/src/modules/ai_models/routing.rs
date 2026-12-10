//! Auto: picks the model for a request. `tasks` says what kind of work it is,
//! the user's rule for that kind names a model, and without one the connected
//! models are scored for it: what they are built for, how strong, quick and
//! cheap they are. A model that can't do the job (context, tools, images) is
//! passed over, whoever picked it.
//!
//! Every decision is logged next to the app's own log, without the prompt.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::tasks::{self, Action, Mode, Task, Verdict};
use super::{caps, ensure_loaded, now, Caps, Category, ModelRef};
use crate::modules::ai_providers::{self, Target};
use crate::modules::fs::blocking;

const LOG: &str = "model-routing.jsonl";
const LOG_BYTES: u64 = 512 * 1024;
/// Instructions and tools, until a request was counted.
const OVERHEAD: u64 = 12_000;
/// Kept free for the reply, where the window is large enough.
const REPLY: u64 = 8_000;

/// A model that can run now.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    key: String,
    model: ModelRef,
    /// Strength, speed and thrift from 1 to 5; absent for models Maurf's
    /// catalog doesn't have.
    rating: Option<[f64; 3]>,
    /// Dollars for a million tokens in and out; only decides between equals.
    price: Option<f64>,
    free: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Setup {
    candidates: Vec<Candidate>,
    /// The model for each kind of work, where the user chose one.
    rules: HashMap<Task, String>,
    /// For work no rule covers.
    fallback: Option<String>,
    local_only: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Request {
    mode: Mode,
    prompt: String,
    previous: Option<Task>,
    /// Already known, so the prompt isn't judged.
    task: Option<Task>,
    /// What the agent did since the prompt; absent to keep one model throughout.
    done: Option<Vec<Action>>,
    /// The model the user picked for this prompt.
    pick: Option<String>,
    /// The model at work now. Staying with it is not news for the log.
    current: Option<String>,
    /// Size of the conversation, and of the rest when a request was counted.
    tokens: u64,
    overhead: Option<u64>,
    images: bool,
    tools: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Route {
    key: String,
    task: Task,
    /// Why this model, for the line above the reply.
    reason: String,
    /// The quickest model, to ask what kind of work this is: the clues say too
    /// little.
    #[serde(skip_serializing_if = "Option::is_none")]
    helper: Option<String>,
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum By {
    Pick,
    Rule,
    Fallback,
    Score,
}

struct Choice<'a> {
    candidate: &'a Candidate,
    by: By,
    why: String,
}

struct Pool<'a> {
    models: Vec<(&'a Candidate, Caps)>,
    setup: &'a Setup,
}

const NO_LOCAL: &str = "Auto uses local models only, and none is connected. Connect one in AI settings → Models & API Keys, or turn \"Local models only\" off.";

impl<'a> Pool<'a> {
    fn new(setup: &'a Setup) -> Result<Self, String> {
        let all = setup.candidates.iter().map(|c| (c, caps(&c.model)));
        let models: Vec<_> = all.filter(|(_, caps)| caps.local || !setup.local_only).collect();
        match models.is_empty() {
            true if setup.local_only => Err(NO_LOCAL.into()),
            true => Err("No model is connected. Add one in AI settings → Models & API Keys.".into()),
            false => Ok(Self { models, setup }),
        }
    }

    fn find(&self, key: Option<&String>) -> Option<&(&'a Candidate, Caps)> {
        key.and_then(|key| self.models.iter().find(|(c, _)| c.key == *key))
    }

    /// What keeps a model from doing the job.
    fn obstacle(&self, caps: &Caps, need: &Request) -> Option<&'static str> {
        // Local servers often don't say whether a model takes images.
        let sees = caps.vision || !caps.blind && !self.models.iter().any(|(_, c)| c.vision);
        let size = (need.tokens + need.overhead.unwrap_or(OVERHEAD)) * 11 / 10;
        if need.images && !sees {
            Some("can't see images")
        } else if need.tools && !caps.tools {
            Some("can't use tools")
        } else if size + REPLY.min(caps.context_window / 4) > caps.context_window {
            Some("has too little context")
        } else {
            None
        }
    }

    fn best(&self, task: Task, need: &Request) -> Option<&(&'a Candidate, Caps)> {
        let mut best: Option<(f64, &(&Candidate, Caps))> = None;
        for model in self.models.iter().filter(|(_, caps)| self.obstacle(caps, need).is_none()) {
            let score = score(task, model.0, &model.1);
            let wins = best.is_none_or(|(top, (other, _))| {
                let cheaper = model.0.price.zip(other.price).is_some_and(|(a, b)| a < b);
                score > top + 1e-6 || (score > top - 1e-6 && cheaper)
            });
            if wins {
                best = Some((score, model));
            }
        }
        best.map(|(_, model)| model)
    }

    fn choose(&self, task: Task, need: &Request) -> Choice<'a> {
        let mut passed_over = None;
        let rule = self.setup.rules.get(&task);
        let fallback = self.setup.fallback.as_ref().filter(|_| task == Task::Other);
        for (key, by) in [(rule, By::Rule), (fallback, By::Fallback)] {
            let Some((candidate, caps)) = self.find(key) else { continue };
            let (whose, its_model) = if by == By::Rule { ("your rule", "your rule's model") } else { ("default model", "default model") };
            match self.obstacle(caps, need) {
                None => return Choice { candidate, by, why: whose.into() },
                Some(obstacle) => passed_over = passed_over.or(Some(format!("{its_model} {obstacle}"))),
            }
        }
        if let Some((candidate, caps)) = self.best(task, need) {
            let why = passed_over.unwrap_or_else(|| match self.models.len() {
                1 => "the only model".into(),
                _ => strength(candidate, caps).into(),
            });
            return Choice { candidate, by: By::Score, why };
        }
        // Nothing fits: the conversation is shortened to what the roomiest can take.
        let rank = |(_, caps): &&(&Candidate, Caps)| (!need.images || caps.vision, !need.tools || caps.tools, caps.context_window);
        let (candidate, _) = self.models.iter().max_by_key(rank).expect("a pool is never empty");
        Choice { candidate, by: By::Score, why: "closest to what this needs".into() }
    }
}

/// How well a model suits a kind of work. Simple work goes to cheap models, and
/// the rest to strong ones that don't cost more than they must.
fn score(task: Task, candidate: &Candidate, caps: &Caps) -> f64 {
    use Category::*;
    let (strong, quick, cheap, suits): (f64, f64, f64, &[(Category, f64)]) = match task {
        Task::Question | Task::Summary | Task::Commit => (1.0, 1.0, 2.0, &[(Fast, 2.0)]),
        Task::Code => (2.0, 0.5, 1.0, &[(Coding, 3.0), (General, 1.0)]),
        Task::Other => (2.0, 0.5, 1.0, &[(General, 1.0)]),
        Task::Refactor => (3.0, 0.25, 0.5, &[(Coding, 3.0), (Reasoning, 1.5)]),
        Task::Debug | Task::Review => (3.0, 0.25, 0.5, &[(Reasoning, 2.0), (Coding, 1.5)]),
        Task::Plan => (3.0, 0.25, 0.5, &[(Reasoning, 3.0)]),
    };
    let [strength, speed, thrift] = rating(candidate, caps);
    let bonus = suits.iter().find(|(category, _)| *category == caps.category).map_or(0.0, |(_, bonus)| *bonus);
    strong * strength + quick * speed + cheap * thrift + bonus
}

/// For a model the catalog doesn't have, its size says most.
fn rating(candidate: &Candidate, caps: &Caps) -> [f64; 3] {
    candidate.rating.unwrap_or_else(|| {
        let strength = match caps.size {
            Some(b) if b < 4.0 => 1.0,
            Some(b) if b < 12.0 => 2.0,
            Some(b) if b >= 100.0 => 4.0,
            _ => 3.0,
        };
        let speed = if caps.category == Category::Fast { 5.0 } else { 3.0 };
        [strength, speed, if candidate.free || caps.local { 5.0 } else { 3.0 }]
    })
}

fn strength(candidate: &Candidate, caps: &Caps) -> &'static str {
    let [_, _, thrift] = rating(candidate, caps);
    match caps.category {
        Category::Coding => "built for code",
        Category::Reasoning => "strong reasoning",
        _ if caps.local => "runs locally",
        Category::Fast if thrift >= 4.0 => "fast and low cost",
        Category::Fast => "fast",
        Category::General => "good all-rounder",
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    /// Unix seconds.
    at: u64,
    mode: Mode,
    task: Task,
    stage: Task,
    clues: Vec<&'static str>,
    sure: bool,
    tokens: u64,
    images: bool,
    local_only: bool,
    models: usize,
    /// No address: a custom one may hold a secret.
    provider: &'a str,
    model: &'a str,
    by: By,
    why: &'a str,
    micros: u128,
}

fn decide(setup: &Setup, request: &Request, classifier: bool) -> Result<(Route, String), String> {
    let started = Instant::now();
    let Verdict { task, sure, clues } = match request.task {
        Some(task) => Verdict { task, sure: true, clues: vec!["given"] },
        None => tasks::classify(&request.prompt, request.mode, request.previous),
    };
    let stage = match &request.done {
        Some(done) if matches!(request.mode, Mode::Agent | Mode::Debug) => tasks::stage(task, done),
        _ => task,
    };
    // The user may pick any model for a prompt, also one that isn't local.
    let picked = request.pick.as_ref().and_then(|key| setup.candidates.iter().find(|c| c.key == *key));
    let (choice, helper) = match picked {
        Some(candidate) => (Choice { candidate, by: By::Pick, why: "your pick".into() }, None),
        None => {
            let pool = Pool::new(setup)?;
            let helper = (classifier && !sure).then(|| pool.choose(Task::Question, &Request::default()).candidate.key.clone());
            (pool.choose(stage, request), helper)
        }
    };
    let reason = match choice.by {
        By::Pick => choice.why.clone(),
        _ if stage == task => format!("{} · {}", task.label(), choice.why),
        _ => format!("{}, {} · {}", task.label(), stage.stage(), choice.why),
    };
    let entry = Entry {
        at: now(),
        mode: request.mode,
        task,
        stage,
        clues,
        sure,
        tokens: request.tokens,
        images: request.images,
        local_only: setup.local_only,
        models: setup.candidates.len(),
        provider: &choice.candidate.model.provider,
        model: &choice.candidate.model.model,
        by: choice.by,
        why: &choice.why,
        micros: started.elapsed().as_micros(),
    };
    let line = serde_json::to_string(&entry).map_err(|e| e.to_string())?;
    Ok((Route { key: choice.candidate.key.clone(), task, reason, helper }, line))
}

fn log_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_log_dir().map_err(|e| e.to_string())?.join(LOG))
}

/// Keeps the newest decisions and one older file.
fn append(path: &Path, line: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    if fs::metadata(path).is_ok_and(|m| m.len() > LOG_BYTES) {
        fs::rename(path, path.with_extension("old.jsonl"))?;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(format!("{line}\n").as_bytes())
}

/// The model for one request. `classifier` allows asking a small model about
/// prompts that are hard to place (`ai_route_classify`).
#[tauri::command]
pub async fn ai_route(app: AppHandle, setup: Setup, request: Request, classifier: bool) -> Result<Route, String> {
    blocking(move || {
        ensure_loaded(&app);
        let (route, line) = decide(&setup, &request, classifier)?;
        if request.current.as_ref() == Some(&route.key) {
            return Ok(route);
        }
        // The request doesn't wait for the disk.
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(e) = log_file(&app).and_then(|path| append(&path, &line).map_err(|e| e.to_string())) {
                log::warn!("could not log the model choice: {e}");
            }
        });
        Ok(route)
    })
    .await
}

#[derive(Serialize)]
pub struct Plan {
    /// The model each kind of work gets without a rule, and with the user's.
    tasks: Vec<Planned>,
    log: Option<PathBuf>,
}

#[derive(Serialize)]
pub struct Planned {
    task: Task,
    label: &'static str,
    automatic: String,
    used: String,
    why: String,
}

/// What Auto would do, for Settings and for work outside the chat.
#[tauri::command]
pub async fn ai_route_plan(app: AppHandle, mut setup: Setup) -> Result<Plan, String> {
    blocking(move || {
        ensure_loaded(&app);
        let need = Request { tools: true, ..Default::default() };
        let used: Vec<_> = {
            let pool = Pool::new(&setup)?;
            let one = |task| {
                let choice = pool.choose(task, &need);
                (choice.candidate.key.clone(), choice.why)
            };
            Task::ALL.map(one).into()
        };
        setup.rules.clear();
        let pool = Pool::new(&setup)?;
        let planned = Task::ALL.into_iter().zip(used).map(|(task, (used, why))| Planned {
            task,
            label: task.label(),
            automatic: pool.choose(task, &need).candidate.key.clone(),
            used,
            why,
        });
        Ok(Plan { tasks: planned.collect(), log: log_file(&app).ok().filter(|p| p.exists()) })
    })
    .await
}

/// Longer than this and the clues' first guess is used.
const PATIENCE: std::time::Duration = std::time::Duration::from_secs(3);

#[tauri::command]
pub async fn ai_route_classify(app: AppHandle, target: Target, prompt: String) -> Result<Option<Task>, String> {
    blocking(move || {
        ensure_loaded(&app);
        Ok(())
    })
    .await?;
    // Some models think a little whatever they are told.
    let asked = ai_providers::ask(&target, "routing", tasks::QUESTION, tasks::excerpt(&prompt), 400);
    let answer = tokio::time::timeout(PATIENCE, asked).await.ok().and_then(Result::ok);
    Ok(answer.and_then(|a| tasks::parse_answer(&a.text)))
}

#[cfg(test)]
mod tests {
    use super::super::tests::model;
    use super::*;

    fn candidate(provider: &str, id: &str, rating: [f64; 3]) -> Candidate {
        Candidate { key: id.into(), model: model(provider, id), rating: Some(rating), price: None, free: false }
    }

    fn local(id: &str) -> Candidate {
        let base_url = Some("http://127.0.0.1:11434/v1".into());
        Candidate { key: id.into(), model: ModelRef { base_url, ..model("ollama", id) }, rating: None, price: None, free: false }
    }

    /// Ratings as in the app's catalog.
    fn connected() -> Setup {
        let candidates = vec![
            candidate("openai", "gpt-6-astra", [5.0, 4.0, 1.0]),
            candidate("openai", "gpt-5.4-nano", [3.0, 5.0, 5.0]),
            candidate("openai", "gpt-5.3-codex", [4.0, 4.0, 3.0]),
            candidate("anthropic", "claude-sonnet-5", [5.0, 4.0, 3.0]),
            local("qwen3:8b"),
        ];
        Setup { candidates, ..Default::default() }
    }

    fn ask(prompt: &str) -> Request {
        Request { prompt: prompt.into(), tools: true, ..Default::default() }
    }

    fn route(setup: &Setup, request: &Request) -> Route {
        decide(setup, request, false).unwrap().0
    }

    #[test]
    fn suits_the_model_to_the_work() {
        let setup = connected();
        for (prompt, key, reason) in [
            ("what is a closure?", "gpt-5.4-nano", "Quick question · fast and low cost"),
            ("write a commit message", "gpt-5.4-nano", "Commit message · fast and low cost"),
            ("design the architecture of a sync engine", "gpt-6-astra", "Planning · strong reasoning"),
            ("add a logout button", "gpt-5.3-codex", "Writing code · built for code"),
        ] {
            let got = route(&setup, &ask(prompt));
            assert_eq!((got.key.as_str(), got.reason.as_str()), (key, reason), "{prompt}");
        }
    }

    #[test]
    fn equals_are_decided_by_price() {
        let priced = |id: &str, price| Candidate { price: Some(price), ..candidate("anthropic", id, [5.0, 2.0, 1.0]) };
        let setup = Setup { candidates: vec![priced("claude-fable-5", 60.0), priced("claude-opus-4-8", 30.0)], ..Default::default() };
        assert_eq!(route(&setup, &ask("plan the release")).key, "claude-opus-4-8");
    }

    #[test]
    fn rules_hold_unless_the_model_cannot() {
        let mut setup = connected();
        setup.rules = HashMap::from([(Task::Question, "gpt-5.3-codex".into()), (Task::Code, "qwen3:8b".into()), (Task::Plan, "gone".into())]);
        assert_eq!(route(&setup, &ask("what is a closure?")).reason, "Quick question · your rule");
        let long = Request { tokens: 60_000, ..ask("add a logout button") };
        let got = route(&setup, &long);
        assert_eq!((got.key.as_str(), got.reason.as_str()), ("gpt-5.3-codex", "Writing code · your rule's model has too little context"));
        // A model that is no longer connected is never used.
        assert_eq!(route(&setup, &ask("plan the release")).key, "gpt-6-astra");
    }

    #[test]
    fn images_need_a_model_that_sees() {
        let mut setup = connected();
        setup.rules = HashMap::from([(Task::Question, "qwen3:8b".into())]);
        let image = Request { images: true, ..ask("what is this?") };
        assert_eq!(route(&setup, &image).reason, "Quick question · your rule's model can't see images");
        setup.candidates = vec![local("qwen3:8b")];
        assert_eq!(route(&setup, &image).key, "qwen3:8b");
    }

    #[test]
    fn work_without_a_rule_goes_to_the_default_model() {
        let mut setup = connected();
        setup.fallback = Some("claude-sonnet-5".into());
        let unclear = ask("the sidebar is a bit too wide");
        assert_eq!(route(&setup, &unclear), Route { key: "claude-sonnet-5".into(), task: Task::Other, reason: "General · default model".into(), helper: None });
        setup.rules = HashMap::from([(Task::Other, "gpt-5.3-codex".into())]);
        assert_eq!(route(&setup, &unclear).key, "gpt-5.3-codex");
        assert_eq!(decide(&setup, &unclear, true).unwrap().0.helper.as_deref(), Some("gpt-5.4-nano"));
        assert_eq!(decide(&setup, &ask("add a logout button"), true).unwrap().0.helper, None);
    }

    #[test]
    fn local_only_never_leaves_the_network() {
        let mut setup = connected();
        setup.local_only = true;
        setup.fallback = Some("claude-sonnet-5".into());
        setup.rules = HashMap::from([(Task::Plan, "gpt-6-astra".into())]);
        for prompt in ["plan the release", "the sidebar is a bit too wide", "what is a closure?"] {
            let huge = Request { tokens: 900_000, images: true, ..ask(prompt) };
            assert_eq!(route(&setup, &ask(prompt)).key, "qwen3:8b");
            assert_eq!(route(&setup, &huge).key, "qwen3:8b");
            assert!(decide(&setup, &ask(prompt), true).unwrap().0.helper.is_none_or(|h| h == "qwen3:8b"));
        }
        setup.candidates.pop();
        assert_eq!(decide(&setup, &ask("hi"), false).unwrap_err(), NO_LOCAL);
    }

    #[test]
    fn stages_of_an_agent_task_get_their_own_model() {
        let setup = connected();
        let at = |done: &[(&str, bool)]| {
            let done = done.iter().map(|(tool, ok)| Action { tool: (*tool).into(), ok: *ok }).collect();
            route(&setup, &Request { done: Some(done), ..ask("refactor the parser") })
        };
        assert_eq!(at(&[]).reason, "Large refactor, planning · strong reasoning");
        assert_eq!(at(&[("todo_write", true)]).key, route(&setup, &ask("refactor the parser")).key);
        assert_eq!(at(&[]).task, Task::Refactor);
    }

    #[test]
    fn the_users_pick_wins() {
        let setup = Setup { local_only: true, ..connected() };
        let got = route(&setup, &Request { pick: Some("gpt-6-astra".into()), ..ask("what is a closure?") });
        assert_eq!((got.key.as_str(), got.reason.as_str()), ("gpt-6-astra", "your pick"));
    }

    #[test]
    fn the_log_holds_no_prompt() {
        let mut setup = connected();
        setup.candidates[4].model.base_url = Some("http://user:hunter2@127.0.0.1/v1".into());
        setup.local_only = true;
        let line = decide(&setup, &ask("fix the zebra crash, key sk-123"), false).unwrap().1;
        assert!(line.contains("\"task\":\"debug\"") && line.contains("\"model\":\"qwen3:8b\""), "{line}");
        assert!(!["zebra", "sk-123", "hunter2", "127.0"].iter().any(|s| line.contains(s)), "{line}");

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("logs").join(LOG);
        append(&path, &line).unwrap();
        append(&path, &"x".repeat(LOG_BYTES as usize)).unwrap();
        append(&path, "new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new\n");
        assert!(fs::read_to_string(path.with_extension("old.jsonl")).unwrap().starts_with(&line));
    }
}
