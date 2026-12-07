//! The model scoreboard: what the user thought of the answers in Compare, how
//! fast and expensive they were, and whether tests and builds passed after a
//! model changed files in an agent task. Kept in `<app data>/model-scores.json`,
//! without prompts or answers.

use std::fs::OpenOptions;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::{load_json, save_json};
use crate::modules::agent_history::Event;
use crate::modules::fs::blocking;

const FILE: &str = "model-scores.json";
/// Newest comparisons and tasks that count.
/// shortcut: the file is rewritten on every rating, split it if KEEP grows.
const KEEP: usize = 1_000;

/// Saves read, change and write the file: one at a time.
static LOCK: Mutex<()> = Mutex::new(());

/// `ModelStamp` in the app.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(default)]
pub struct Model {
    id: String,
    label: String,
    provider: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
struct Answer {
    model: Model,
    /// Stopped and failed answers say nothing about speed or cost.
    finished: bool,
    first_ms: Option<u64>,
    total_ms: Option<u64>,
    cost: Option<f64>,
    thumb: Option<bool>,
    stars: Option<u8>,
    best: bool,
    judge_best: bool,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Comparison {
    id: String,
    answers: Vec<Answer>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Task {
    id: String,
    model: Model,
    tests: Option<bool>,
    build: Option<bool>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Scores {
    comparisons: Vec<Comparison>,
    tasks: Vec<Task>,
}

#[derive(Serialize, Default, Debug, PartialEq)]
struct Tally {
    passed: usize,
    run: usize,
}

impl Tally {
    fn add(&mut self, passed: Option<bool>) {
        self.run += usize::from(passed.is_some());
        self.passed += usize::from(passed == Some(true));
    }
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    model: Model,
    /// Comparisons in which the model finished its answer.
    compared: usize,
    wins: usize,
    rating: Option<f64>,
    rated: usize,
    up: usize,
    down: usize,
    first_ms: Option<f64>,
    total_ms: Option<f64>,
    /// Dollars per answer, over the answers with a known price.
    cost: Option<f64>,
    judge_wins: usize,
    tests: Tally,
    builds: Tally,
}

/// Replaces the entry with the same id, or adds it and drops the oldest.
fn put<T>(list: &mut Vec<T>, item: T, id: impl Fn(&T) -> &str) {
    match list.iter().position(|old| id(old) == id(&item)) {
        Some(at) => list[at] = item,
        None => list.push(item),
    }
    list.drain(..list.len().saturating_sub(KEEP));
}

fn change(path: &Path, edit: impl FnOnce(&mut Scores)) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut scores: Scores = load_json(path);
    edit(&mut scores);
    save_json(path, &scores)
}

fn mean(values: impl Iterator<Item = f64>) -> Option<f64> {
    let (n, sum) = values.fold((0, 0.0), |(n, sum), v| (n + 1, sum + v));
    (n > 0).then(|| sum / f64::from(n))
}

fn board(scores: &Scores) -> Vec<Row> {
    let mut models: Vec<&Model> = Vec::new();
    // Newest first: a renamed model shows its latest name.
    let answers: Vec<&Answer> = scores.comparisons.iter().rev().flat_map(|c| &c.answers).collect();
    for model in answers.iter().map(|a| &a.model).chain(scores.tasks.iter().rev().map(|t| &t.model)) {
        if !models.iter().any(|m| m.id == model.id) {
            models.push(model);
        }
    }
    let mut rows: Vec<Row> = models
        .into_iter()
        .map(|model| {
            let mine: Vec<&Answer> = answers.iter().filter(|a| a.model.id == model.id).copied().collect();
            let finished = || mine.iter().filter(|a| a.finished);
            let count = |test: fn(&Answer) -> bool| mine.iter().filter(|a| test(a)).count();
            let mut row = Row {
                model: model.clone(),
                compared: finished().count(),
                wins: count(|a| a.best),
                rating: mean(mine.iter().filter_map(|a| a.stars).map(f64::from)),
                rated: count(|a| a.stars.is_some()),
                up: count(|a| a.thumb == Some(true)),
                down: count(|a| a.thumb == Some(false)),
                first_ms: mean(finished().filter_map(|a| a.first_ms).map(|ms| ms as f64)),
                total_ms: mean(finished().filter_map(|a| a.total_ms).map(|ms| ms as f64)),
                cost: mean(finished().filter_map(|a| a.cost)),
                judge_wins: count(|a| a.judge_best),
                ..Default::default()
            };
            for task in scores.tasks.iter().filter(|t| t.model.id == model.id) {
                row.tests.add(task.tests);
                row.builds.add(task.build);
            }
            row
        })
        .filter(|r| r.compared + r.wins + r.rated + r.up + r.down + r.tests.run + r.builds.run > 0)
        .collect();
    rows.sort_by(|a, b| {
        let key = |r: &Row| (r.wins, r.rating.unwrap_or(0.0), r.compared);
        key(b).partial_cmp(&key(a)).unwrap_or(std::cmp::Ordering::Equal)
    });
    rows
}

// ---- agent tasks ---------------------------------------------------------------

static TEST: LazyLock<Regex> = LazyLock::new(|| {
    re(r"\b(cargo (test|nextest)|(npm|pnpm|yarn|bun)( run)? test|vitest|jest|mocha|playwright test|pytest|unittest|tox|go test|(make|just) (test|check)|dotnet test|(mvnw?|gradlew?)\b.* (test|verify|check)|ctest|rspec|phpunit|mix test|swift test|deno test)\b")
});
static BUILD: LazyLock<Regex> = LazyLock::new(|| {
    re(r"\b(cargo (build|check|clippy)|(npm|pnpm|yarn|bun)( run)? (build|typecheck|type-check|check)|tsc|vite build|next build|go (build|vet)|make|just build|cmake --build|dotnet build|(mvnw?|gradlew?)\b.* (compile|package|build|assemble)|swift build|mypy|pyright)\b")
});

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("command pattern")
}

/// Whether the tests and the build passed after the task's last change to a file.
fn checks(events: &[Event]) -> (Option<bool>, Option<bool>) {
    let (mut tests, mut build) = (None, None);
    let changed = |e: &Event| e.ok == Some(true) && matches!(e.name.as_str(), "edit" | "multi_edit" | "write_file");
    let Some(last) = events.iter().rposition(changed) else { return (None, None) };
    for e in &events[last..] {
        // No exit code: it was refused, stopped or timed out.
        let Some(exit) = e.exit_code else { continue };
        let args: Value = serde_json::from_str(&e.args).unwrap_or_default();
        let command = args["command"].as_str().unwrap_or_default();
        // The exit code is then the last command's, not the test's.
        if command.contains(['|', ';', '\n']) {
            continue;
        }
        let passed = Some(exit == 0);
        match e.name.as_str() {
            "run_tests" => tests = passed,
            "bash_run" if TEST.is_match(command) => tests = passed,
            "bash_run" if BUILD.is_match(command) => build = passed,
            _ => {}
        }
    }
    (tests, build)
}

/// Notes how an agent task went, when its tests or build ran after the change.
pub fn record_task(data: &Path, id: &str, model: Model, events: &[Event]) -> Result<(), String> {
    let (tests, build) = checks(events);
    if tests.or(build).is_none() {
        return Ok(());
    }
    let task = Task { id: id.into(), model, tests, build };
    change(&data.join(FILE), |s| put(&mut s.tasks, task, |t| &t.id))
}

// ---- export --------------------------------------------------------------------

const COLUMNS: [&str; 16] = [
    "Model",
    "Provider",
    "Comparisons",
    "Wins",
    "Average rating (1-5)",
    "Ratings",
    "Thumbs up",
    "Thumbs down",
    "Average first token (ms)",
    "Average total time (ms)",
    "Average cost per answer (USD)",
    "AI judge wins (AI-generated)",
    "Agent tasks with tests run",
    "Agent tasks with tests passed",
    "Agent tasks with build run",
    "Agent tasks with build passed",
];

/// Quoted where needed, and never read as a formula by a spreadsheet.
pub(crate) fn cell(text: &str) -> String {
    let text = if text.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{text}") } else { text.to_owned() };
    if text.contains([',', '"', '\n', '\r']) {
        return format!("\"{}\"", text.replace('"', "\"\""));
    }
    text
}

fn csv(rows: &[Row]) -> String {
    let number = |v: Option<f64>, digits: usize| v.map_or_else(String::new, |v| format!("{v:.digits$}"));
    let mut out = COLUMNS.join(",") + "\r\n";
    for r in rows {
        let cells: [String; COLUMNS.len()] = [
            cell(&r.model.label),
            cell(&r.model.provider),
            r.compared.to_string(),
            r.wins.to_string(),
            number(r.rating, 2),
            r.rated.to_string(),
            r.up.to_string(),
            r.down.to_string(),
            number(r.first_ms, 0),
            number(r.total_ms, 0),
            number(r.cost, 6),
            r.judge_wins.to_string(),
            r.tests.run.to_string(),
            r.tests.passed.to_string(),
            r.builds.run.to_string(),
            r.builds.passed.to_string(),
        ];
        out += &(cells.join(",") + "\r\n");
    }
    out
}

/// Writes a new file `<stem>.csv` in `dir`; an earlier export stays.
pub(crate) fn export(dir: &Path, stem: &str, text: &str) -> Result<PathBuf, String> {
    for n in 1..1_000 {
        let name = if n == 1 { format!("{stem}.csv") } else { format!("{stem} ({n}).csv") };
        let path = dir.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => return file.write_all(text.as_bytes()).map(|()| path).map_err(|e| e.to_string()),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("{}: {e}", path.display())),
        }
    }
    Err(format!("{} already holds too many exports", dir.display()))
}

// ---- commands ------------------------------------------------------------------

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join(FILE))
}

/// Saves a finished comparison, and again each time the user rates it.
#[tauri::command]
pub async fn ai_scores_save(app: AppHandle, comparison: Comparison) -> Result<(), String> {
    let valid = |a: &Answer| a.stars.is_none_or(|s| (1..=5).contains(&s)) && a.cost.is_none_or(|c| c >= 0.0);
    if comparison.id.is_empty() || comparison.answers.len() > 4 || !comparison.answers.iter().all(valid) {
        return Err("invalid comparison".into());
    }
    let path = file(&app)?;
    blocking(move || change(&path, |s| put(&mut s.comparisons, comparison, |c| &c.id))).await
}

#[tauri::command]
pub async fn ai_scores(app: AppHandle) -> Result<Vec<Row>, String> {
    let path = file(&app)?;
    blocking(move || Ok(board(&load_json(&path)))).await
}

/// Puts the scoreboard in the Downloads folder and returns the file's path.
#[tauri::command]
pub async fn ai_scores_export(app: AppHandle) -> Result<PathBuf, String> {
    let path = file(&app)?;
    let dir = app.path().download_dir().or_else(|_| app.path().home_dir()).map_err(|e| e.to_string())?;
    blocking(move || export(&dir, "maurf-model-scores", &csv(&board(&load_json(&path))))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn model(id: &str) -> Model {
        Model { id: id.into(), label: id.to_uppercase(), provider: "openai".into() }
    }

    fn compared(id: &str, answers: Vec<Answer>) -> Comparison {
        Comparison { id: id.into(), answers }
    }

    fn answer(id: &str, total_ms: u64) -> Answer {
        Answer { model: model(id), finished: true, first_ms: Some(100), total_ms: Some(total_ms), ..Default::default() }
    }

    fn ran(name: &str, command: &str, exit: Option<i64>) -> Event {
        let args = json!({ "command": command }).to_string();
        Event { kind: "tool".into(), name: name.into(), args, ok: Some(true), exit_code: exit, ..Default::default() }
    }

    #[test]
    fn rating_a_saved_comparison_replaces_it_and_the_board_adds_up() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join(FILE);
        let save = |c: Comparison| change(&path, |s| put(&mut s.comparisons, c, |c| &c.id)).unwrap();
        save(compared("1", vec![answer("a", 1_000), answer("b", 2_000)]));
        let winner = Answer { best: true, stars: Some(5), cost: Some(0.2), ..answer("b", 2_000) };
        save(compared("1", vec![answer("a", 1_000), winner]));
        let disliked = Answer { thumb: Some(false), ..answer("a", 3_000) };
        let stopped = Answer { finished: false, stars: Some(2), judge_best: true, ..answer("b", 90_000) };
        save(compared("2", vec![disliked, stopped]));
        record_task(tmp.path(), "t", model("a"), &[ran("edit", "", None), ran("run_tests", "", Some(0))]).unwrap();

        let rows = board(&load_json(&path));
        assert_eq!(rows.iter().map(|r| r.model.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        let (b, a) = (&rows[0], &rows[1]);
        assert_eq!((b.compared, b.wins, b.rating, b.rated, b.judge_wins), (1, 1, Some(3.5), 2, 1));
        assert_eq!((b.total_ms, b.cost), (Some(2_000.0), Some(0.2)), "a stopped answer has no time");
        assert_eq!((a.compared, a.wins, a.rating, a.down, a.total_ms, a.cost), (2, 0, None, 1, Some(2_000.0), None));
        assert_eq!((&a.tests, &a.builds), (&Tally { passed: 1, run: 1 }, &Tally::default()));
    }

    #[test]
    fn only_the_newest_records_are_kept() {
        let mut list: Vec<Comparison> = Vec::new();
        for n in 0..KEEP + 2 {
            put(&mut list, compared(&n.to_string(), vec![]), |c| &c.id);
        }
        assert_eq!((list.len(), list[0].id.as_str()), (KEEP, "2"));
    }

    #[test]
    fn only_checks_after_the_last_change_count() {
        let edit = || ran("edit", "", None);
        assert_eq!(checks(&[ran("run_tests", "", Some(0))]), (None, None), "nothing was changed");
        assert_eq!(checks(&[edit(), ran("run_tests", "", Some(1)), edit()]), (None, None));
        let fixed = [
            edit(),
            ran("run_tests", "", Some(1)),
            edit(),
            ran("bash_run", "cd app && pnpm test", Some(0)),
            ran("bash_run", "cargo check", Some(101)),
        ];
        assert_eq!(checks(&fixed), (Some(true), Some(false)));
        // The exit code of `tail` says nothing about the tests.
        assert_eq!(checks(&[edit(), ran("bash_run", "cargo test 2>&1 | tail", Some(0))]), (None, None));
        let nothing = [edit(), ran("bash_run", "cargo build", None), ran("bash_run", "git status", Some(0))];
        assert_eq!(checks(&nothing), (None, None));
    }

    #[test]
    fn exports_are_safe_to_open_and_never_overwrite() {
        let label = "=HYPERLINK(\"x\"),y".into();
        let text = csv(&[Row { model: Model { label, ..model("a") }, rating: Some(4.0), ..Default::default() }]);
        let line = text.lines().nth(1).unwrap();
        assert!(line.starts_with(r#""'=HYPERLINK(""x""),y",openai,0,0,4.00,0,"#), "{line}");
        let tmp = tempfile::tempdir().unwrap();
        let first = export(tmp.path(), "maurf-model-scores", "1").unwrap();
        assert_ne!(first, export(tmp.path(), "maurf-model-scores", "2").unwrap());
        assert_eq!(std::fs::read_to_string(first).unwrap(), "1");
    }
}
