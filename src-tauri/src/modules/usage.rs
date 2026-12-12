//! Token usage, cost and budgets. The provider layer records every model
//! request it sends once the request ends: provider, model, project folder,
//! task, mode, token counts, time taken and whether it worked. Never a prompt,
//! a reply or a key. Kept in `<app data>/usage.sqlite3`.
//!
//! Prices are dollars per million tokens: the user's own, else the price the
//! provider publishes (OpenRouter's model list), else the built-in one. Models
//! on the user's own machines cost nothing. Any other price is unknown and the
//! cost stays empty: it is never guessed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::Url;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::ai_models::scores;
use super::fs::blocking;
use super::net::{self, Reach};

const FILE: &str = "usage.sqlite3";
const OPENROUTER_MODELS: &str = "https://openrouter.ai/api/v1/models";
const HOUR_MS: i64 = 60 * 60 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;
/// The webview listens for these.
const RECORDED: &str = "usage:recorded";
const ALERT: &str = "usage:alert";

/// Dollars per million tokens; `cached` is for input the provider read from its cache.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Price {
    pub input: f64,
    pub output: f64,
    #[serde(default)]
    pub cached: Option<f64>,
}

const FREE: Price = Price { input: 0.0, output: 0.0, cached: None };

/// The same prices as `MODEL_PRICING` in src/modules/ai/config.ts, for the
/// provider that serves each model directly.
const BUILT_IN: &[(&str, &str, f64, f64, Option<f64>)] = &[
    ("openai", "gpt-6-astra", 10.0, 50.0, None),
    ("openai", "gpt-5.6", 5.0, 30.0, Some(0.5)),
    ("openai", "gpt-5.6-terra", 2.5, 15.0, Some(0.25)),
    ("openai", "gpt-5.6-luna", 1.0, 6.0, Some(0.1)),
    ("openai", "gpt-5.5", 5.0, 30.0, Some(0.5)),
    ("openai", "gpt-5.5-pro", 30.0, 180.0, None),
    ("openai", "gpt-5.4-mini", 0.75, 4.5, Some(0.075)),
    ("openai", "gpt-5.4-nano", 0.2, 1.25, Some(0.02)),
    ("openai", "gpt-5.3-codex", 1.5, 6.0, Some(0.15)),
    ("openai", "gpt-4.1-mini", 0.4, 1.6, Some(0.1)),
    ("anthropic", "claude-fable-5", 10.0, 50.0, Some(1.0)),
    ("anthropic", "claude-sonnet-5", 3.0, 15.0, Some(0.3)),
    ("anthropic", "claude-opus-4-7", 15.0, 75.0, Some(1.5)),
    ("anthropic", "claude-opus-4-8", 5.0, 25.0, Some(0.5)),
    ("anthropic", "claude-opus-4-6", 15.0, 75.0, Some(1.5)),
    ("anthropic", "claude-sonnet-4-6", 3.0, 15.0, Some(0.3)),
    ("anthropic", "claude-haiku-4-5", 1.0, 5.0, Some(0.1)),
    ("google", "gemini-3.8-flash", 0.75, 3.75, Some(0.075)),
    ("google", "gemini-3.6-flash", 0.75, 3.75, Some(0.075)),
    ("google", "gemini-3.5-flash", 0.3, 2.5, Some(0.075)),
    ("google", "gemini-3.5-flash-lite", 0.3, 2.5, Some(0.03)),
    ("google", "gemini-3.1-flash-lite", 0.075, 0.3, Some(0.015)),
    ("google", "gemini-3.1-pro-preview", 1.25, 10.0, Some(0.31)),
    ("google", "gemini-4-hydrogen", 1.5, 7.5, Some(0.075)),
    ("google", "gemini-4-carbon", 4.0, 20.0, Some(0.2)),
    ("google", "gemini-4-argon", 4.0, 20.0, Some(0.2)),
    ("google", "gemini-3-flash-preview", 0.3, 2.5, Some(0.075)),
    ("google", "gemini-2.5-pro", 1.25, 10.0, Some(0.31)),
    ("google", "gemini-2.5-flash", 0.3, 2.5, Some(0.075)),
    ("google", "gemma-4-26b-a4b-it", 0.0, 0.0, Some(0.0)),
    ("google", "gemma-4-31b-it", 0.0, 0.0, Some(0.0)),
    ("xai", "grok-4.5", 2.0, 6.0, Some(0.5)),
    ("xai", "grok-4.20-reasoning", 3.0, 15.0, None),
    ("xai", "grok-4.20-non-reasoning", 1.0, 5.0, None),
    ("xai", "grok-4-fast-reasoning", 0.2, 0.5, None),
    ("xai", "grok-4.3", 1.25, 2.5, None),
    ("xai", "grok-build-0.1", 1.0, 2.0, None),
    ("deepseek", "deepseek-v4-pro", 0.28, 1.1, Some(0.028)),
    ("deepseek", "deepseek-flash", 0.07, 0.27, Some(0.007)),
    ("deepseek", "deepseek-reasoner", 0.55, 2.19, Some(0.14)),
];

/// Dollars for a million tokens in and out, from the built-in list.
pub fn list_price(provider: &str, model: &str) -> Option<f64> {
    built_in(provider, model).map(|p| p.input + p.output)
}

fn built_in(provider: &str, model: &str) -> Option<Price> {
    BUILT_IN
        .iter()
        .find(|(p, m, ..)| *p == provider && *m == model)
        .map(|&(_, _, input, output, cached)| Price { input, output, cached })
}

/// Tokens of one request. `input` includes `cached`; `output` includes `reasoning`.
#[derive(Default, Clone, Copy, Debug, PartialEq)]
pub struct Counts {
    pub input: u64,
    pub output: u64,
    pub cached: u64,
    pub reasoning: u64,
}

pub fn cost(price: Price, c: &Counts) -> f64 {
    let cached = c.cached.min(c.input);
    let fresh = c.input - cached;
    (fresh as f64 * price.input + cached as f64 * price.cached.unwrap_or(price.input) + c.output as f64 * price.output)
        / 1_000_000.0
}

// ---- settings ------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Global,
    Project,
    Provider,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Period {
    Day,
    Month,
}

impl Period {
    /// SQLite date modifier for the period's start.
    fn start(self) -> &'static str {
        match self {
            Self::Day => "start of day",
            Self::Month => "start of month",
        }
    }

    fn key_format(self) -> &'static str {
        match self {
            Self::Day => "%Y-%m-%d",
            Self::Month => "%Y-%m",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Budget {
    pub id: String,
    pub scope: Scope,
    /// The project folder or provider id; empty for a global budget.
    #[serde(default)]
    pub target: String,
    pub period: Period,
    /// Dollars.
    pub limit: f64,
    /// Blocks new requests once the limit is reached.
    #[serde(default)]
    pub hard_stop: bool,
}

impl Budget {
    fn applies(&self, project: &str, provider: &str) -> bool {
        match self.scope {
            Scope::Global => true,
            Scope::Project => project_key(&self.target) == project,
            Scope::Provider => self.target == provider,
        }
    }

    fn filter(&self) -> (String, String) {
        match self.scope {
            Scope::Global => (String::new(), String::new()),
            Scope::Project => (project_key(&self.target), String::new()),
            Scope::Provider => (String::new(), self.target.clone()),
        }
    }

    /// "daily limit for all projects", in words for the user.
    fn describe(&self) -> String {
        let period = match self.period {
            Period::Day => "daily",
            Period::Month => "monthly",
        };
        let scope = match self.scope {
            Scope::Global => "all projects".to_owned(),
            Scope::Project => {
                let name = self.target.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default();
                format!("project {name}")
            }
            Scope::Provider => self.target.clone(),
        };
        format!("{period} limit of {} for {scope}", dollars(self.limit))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    /// Days of records kept; 0 keeps them all.
    pub retention_days: u32,
    /// Percent of a limit at which the user hears about it.
    pub alerts: Vec<u32>,
    pub budgets: Vec<Budget>,
}

impl Default for Config {
    fn default() -> Self {
        Self { retention_days: 365, alerts: vec![50, 80, 100], budgets: Vec::new() }
    }
}

impl Config {
    fn validate(mut self) -> Result<Self, String> {
        if self.retention_days > 36_500 || self.alerts.len() > 10 || self.budgets.len() > 100 {
            return Err("invalid usage settings".into());
        }
        if self.alerts.iter().any(|a| !(1..=1000).contains(a)) {
            return Err("Alert thresholds are percentages from 1 to 1000.".into());
        }
        self.alerts.sort_unstable();
        self.alerts.dedup();
        for b in &self.budgets {
            let valid_target = match b.scope {
                Scope::Global => true,
                _ => !b.target.trim().is_empty() && b.target.len() <= 4096,
            };
            if b.id.is_empty() || b.id.len() > 64 || !valid_target {
                return Err("invalid budget".into());
            }
            if !(b.limit.is_finite() && b.limit > 0.0 && b.limit <= 1e9) {
                return Err("A budget limit is an amount in dollars above zero.".into());
            }
        }
        Ok(self)
    }
}

fn dollars(n: f64) -> String {
    if n >= 1.0 || n == 0.0 {
        format!("${n:.2}")
    } else {
        format!("${n:.4}")
    }
}

/// Paths name the same project with or without a trailing separator.
fn project_key(path: &str) -> String {
    let path = path.trim();
    let trimmed = path.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() { path } else { trimmed }.to_owned()
}

// ---- the store -----------------------------------------------------------------

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    local INTEGER NOT NULL DEFAULT 0,
    project TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT '',
    task TEXT NOT NULL DEFAULT '',
    session TEXT NOT NULL DEFAULT '',
    input INTEGER NOT NULL DEFAULT 0,
    output INTEGER NOT NULL DEFAULT 0,
    cached INTEGER NOT NULL DEFAULT 0,
    reasoning INTEGER NOT NULL DEFAULT 0,
    estimated INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    ok INTEGER NOT NULL DEFAULT 1,
    cost REAL
);
CREATE INDEX IF NOT EXISTS requests_at ON requests(at);
CREATE INDEX IF NOT EXISTS requests_task ON requests(task) WHERE task != '';
CREATE TABLE IF NOT EXISTS prices (
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    source TEXT NOT NULL,
    input REAL NOT NULL,
    output REAL NOT NULL,
    cached REAL,
    PRIMARY KEY (provider, model, source)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS alerts (
    budget TEXT NOT NULL,
    period TEXT NOT NULL,
    percent INTEGER NOT NULL,
    PRIMARY KEY (budget, period, percent)
);
";

/// Where a price came from, best first.
const USER: &str = "user";
const PUBLISHED: &str = "openrouter";

type Key = (String, String);

#[derive(Default)]
struct Prices {
    user: HashMap<Key, Price>,
    published: HashMap<Key, Price>,
}

/// Tells the app. A closure, so unit tests don't link the windowing code,
/// which their executable can't load on Windows.
type Notify = Box<dyn Fn(&str, Value) + Send + Sync>;

pub struct Store {
    db: Mutex<Connection>,
    prices: RwLock<Prices>,
    config: RwLock<Config>,
    notify: Option<Notify>,
}

static STORE: OnceLock<Store> = OnceLock::new();

/// One finished request, as stored.
#[derive(Clone, Debug, Default, PartialEq)]
struct Record {
    at: i64,
    provider: String,
    model: String,
    local: bool,
    project: String,
    mode: String,
    task: String,
    session: String,
    counts: Counts,
    estimated: bool,
    duration_ms: i64,
    ok: bool,
    cost: Option<f64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Alert {
    budget: Budget,
    percent: u32,
    spent: f64,
    message: String,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn sql_err(e: rusqlite::Error) -> String {
    format!("usage data: {e}")
}

/// What `budget` has spent in its current period. SQLite knows the local time zone.
fn spent(db: &Connection, budget: &Budget) -> rusqlite::Result<f64> {
    let (project, provider) = budget.filter();
    db.query_row(
        "SELECT COALESCE(SUM(cost), 0) FROM requests
         WHERE at >= CAST(strftime('%s', 'now', 'localtime', ?1, 'utc') AS INTEGER) * 1000
           AND (?2 = '' OR project = ?2) AND (?3 = '' OR provider = ?3)",
        params![budget.period.start(), project, provider],
        |row| row.get(0),
    )
}

fn period_key(db: &Connection, period: Period) -> rusqlite::Result<String> {
    db.query_row("SELECT strftime(?1, 'now', 'localtime')", [period.key_format()], |row| row.get(0))
}

/// Fills in the costs nobody knew, from the prices of `source`.
fn backfill(db: &Connection, source: &str) -> rusqlite::Result<usize> {
    db.execute(
        "UPDATE requests SET cost = (
            SELECT ((requests.input - MIN(requests.cached, requests.input)) * p.input
                    + MIN(requests.cached, requests.input) * COALESCE(p.cached, p.input)
                    + requests.output * p.output) / 1000000.0
            FROM prices p WHERE p.provider = requests.provider AND p.model = requests.model AND p.source = ?1)
         WHERE cost IS NULL AND EXISTS (
            SELECT 1 FROM prices p WHERE p.provider = requests.provider AND p.model = requests.model AND p.source = ?1)",
        [source],
    )
}

impl Store {
    fn open(path: &Path, notify: Option<Notify>) -> Result<Self, String> {
        let db = Connection::open(path).map_err(sql_err)?;
        db.pragma_update_and_check(None, "journal_mode", "WAL", |_| Ok(())).map_err(sql_err)?;
        db.pragma_update(None, "synchronous", "NORMAL").map_err(sql_err)?;
        db.execute_batch(SCHEMA).map_err(sql_err)?;
        let config: Config = db
            .query_row("SELECT value FROM settings WHERE key = 'config'", [], |row| row.get::<_, String>(0))
            .optional()
            .map_err(sql_err)?
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        let mut prices = Prices::default();
        {
            let mut rows = db.prepare("SELECT provider, model, source, input, output, cached FROM prices").map_err(sql_err)?;
            let all = rows
                .query_map([], |row| {
                    let price = Price { input: row.get(3)?, output: row.get(4)?, cached: row.get(5)? };
                    Ok(((row.get(0)?, row.get(1)?), row.get::<_, String>(2)?, price))
                })
                .map_err(sql_err)?;
            for (key, source, price) in all.flatten() {
                match source.as_str() {
                    USER => prices.user.insert(key, price),
                    _ => prices.published.insert(key, price),
                };
            }
        }
        let store = Self { db: Mutex::new(db), prices: RwLock::new(prices), config: RwLock::new(config), notify };
        store.purge().map_err(sql_err)?;
        Ok(store)
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn config(&self) -> Config {
        self.config.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn price(&self, provider: &str, model: &str, local: bool) -> Option<(Price, &'static str)> {
        let prices = self.prices.read().unwrap_or_else(|e| e.into_inner());
        let key = (provider.to_owned(), model.to_owned());
        if let Some(price) = prices.user.get(&key) {
            return Some((*price, USER));
        }
        if local {
            return Some((FREE, "local"));
        }
        if let Some(price) = prices.published.get(&key) {
            return Some((*price, "provider"));
        }
        built_in(provider, model).map(|p| (p, "built-in"))
    }

    /// Drops records older than the retention setting.
    fn purge(&self) -> rusqlite::Result<usize> {
        let days = self.config().retention_days;
        if days == 0 {
            return Ok(0);
        }
        let before = now_ms() - i64::from(days) * DAY_MS;
        self.db().execute("DELETE FROM requests WHERE at < ?1", [before])
    }

    fn record(&self, r: &Record) -> rusqlite::Result<Vec<Alert>> {
        let db = self.db();
        db.execute(
            "INSERT INTO requests (at, provider, model, local, project, mode, task, session, input, output, cached,
                                   reasoning, estimated, duration_ms, ok, cost)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                r.at,
                r.provider,
                r.model,
                r.local,
                r.project,
                r.mode,
                r.task,
                r.session,
                r.counts.input as i64,
                r.counts.output as i64,
                r.counts.cached as i64,
                r.counts.reasoning as i64,
                r.estimated,
                r.duration_ms,
                r.ok,
                r.cost,
            ],
        )?;
        if r.cost.is_some_and(|c| c > 0.0) {
            self.crossed(&db, &r.project, &r.provider)
        } else {
            Ok(Vec::new())
        }
    }

    /// The budgets that just passed one of the alert thresholds, each told once
    /// a period, at the highest threshold it passed.
    fn crossed(&self, db: &Connection, project: &str, provider: &str) -> rusqlite::Result<Vec<Alert>> {
        let config = self.config();
        let mut out = Vec::new();
        for budget in config.budgets.iter().filter(|b| b.applies(project, provider)) {
            let spent = spent(db, budget)?;
            let percent = spent / budget.limit * 100.0;
            let period = period_key(db, budget.period)?;
            let mut top = None;
            for &threshold in config.alerts.iter().filter(|&&t| percent >= f64::from(t)) {
                let fresh = db.execute(
                    "INSERT OR IGNORE INTO alerts (budget, period, percent) VALUES (?1, ?2, ?3)",
                    params![budget.id, period, threshold],
                )? > 0;
                if fresh {
                    top = Some(threshold);
                }
            }
            if let Some(threshold) = top {
                let mut message = format!("{threshold}% of the {} used ({} spent).", budget.describe(), dollars(spent));
                if budget.hard_stop && percent >= 100.0 {
                    message.push_str(" New requests are paused until the period ends or you override.");
                }
                out.push(Alert { budget: budget.clone(), percent: threshold, spent, message });
            }
        }
        Ok(out)
    }

    /// The first hard limit a request would break, with what it would add.
    fn refusal(&self, project: &str, provider: &str, estimate: f64) -> Option<String> {
        let budgets: Vec<Budget> =
            self.config().budgets.into_iter().filter(|b| b.hard_stop && b.applies(project, provider)).collect();
        let db = self.db();
        budgets.iter().find_map(|budget| {
            let spent = spent(&db, budget).ok()?;
            (spent >= budget.limit || spent + estimate > budget.limit).then(|| {
                let large = if spent < budget.limit {
                    format!(" This request would add about {}.", dollars(estimate))
                } else {
                    String::new()
                };
                format!("Budget reached: {} spent of your {}.{large}", dollars(spent), budget.describe())
            })
        })
    }

    fn save_config(&self, config: Config) -> Result<(), String> {
        let text = serde_json::to_string(&config).map_err(|e| e.to_string())?;
        self.db()
            .execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('config', ?1)", [text])
            .map_err(sql_err)?;
        *self.config.write().unwrap_or_else(|e| e.into_inner()) = config;
        self.purge().map_err(sql_err)?;
        Ok(())
    }

    fn set_price(&self, provider: &str, model: &str, price: Option<Price>) -> Result<(), String> {
        let db = self.db();
        let key = (provider.to_owned(), model.to_owned());
        let mut prices = self.prices.write().unwrap_or_else(|e| e.into_inner());
        match price {
            Some(p) => {
                db.execute(
                    "INSERT OR REPLACE INTO prices (provider, model, source, input, output, cached) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![provider, model, USER, p.input, p.output, p.cached],
                )
                .map_err(sql_err)?;
                backfill(&db, USER).map_err(sql_err)?;
                prices.user.insert(key, p);
            }
            None => {
                db.execute("DELETE FROM prices WHERE provider = ?1 AND model = ?2 AND source = ?3", params![provider, model, USER])
                    .map_err(sql_err)?;
                prices.user.remove(&key);
            }
        }
        Ok(())
    }

    fn save_published(&self, provider: &str, list: Vec<(String, Price)>) -> Result<usize, String> {
        let mut db = self.db();
        let tx = db.transaction().map_err(sql_err)?;
        tx.execute("DELETE FROM prices WHERE provider = ?1 AND source = ?2", params![provider, PUBLISHED]).map_err(sql_err)?;
        {
            let mut insert = tx
                .prepare("INSERT OR REPLACE INTO prices (provider, model, source, input, output, cached) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
                .map_err(sql_err)?;
            for (model, p) in &list {
                insert.execute(params![provider, model, PUBLISHED, p.input, p.output, p.cached]).map_err(sql_err)?;
            }
        }
        tx.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('prices_fetched_at', ?1)", [now_ms().to_string()])
            .map_err(sql_err)?;
        // The user's own prices go first, then the published ones.
        backfill(&tx, USER).map_err(sql_err)?;
        backfill(&tx, PUBLISHED).map_err(sql_err)?;
        tx.commit().map_err(sql_err)?;
        let mut prices = self.prices.write().unwrap_or_else(|e| e.into_inner());
        prices.published.retain(|(p, _), _| p != provider);
        let count = list.len();
        prices.published.extend(list.into_iter().map(|(model, price)| ((provider.to_owned(), model), price)));
        Ok(count)
    }

    fn fetched_at(&self) -> i64 {
        self.db()
            .query_row("SELECT value FROM settings WHERE key = 'prices_fetched_at'", [], |row| row.get::<_, String>(0))
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0)
    }

    fn used(&self, provider: &str) -> bool {
        self.db()
            .query_row("SELECT 1 FROM requests WHERE provider = ?1 LIMIT 1", [provider], |_| Ok(()))
            .optional()
            .is_ok_and(|found| found.is_some())
    }

    fn emit(&self, event: &str, payload: impl Serialize) {
        if let (Some(notify), Ok(payload)) = (&self.notify, serde_json::to_value(payload)) {
            notify(event, payload);
        }
    }
}

/// Opens the store in the background; until then nothing is recorded.
pub fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let opened = blocking(move || {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let notify: Notify = Box::new(move |event, payload| {
                let _ = app.emit(event, payload);
            });
            Store::open(&dir.join(FILE), Some(notify))
        })
        .await;
        match opened {
            Ok(store) => {
                let _ = STORE.set(store);
            }
            Err(e) => {
                log::warn!("usage tracking is off: {e}");
                return;
            }
        }
        // Only someone who uses OpenRouter has its list fetched.
        let store = STORE.get().expect("just set");
        if now_ms() - store.fetched_at() > DAY_MS && store.used("openrouter") {
            if let Err(e) = refresh_prices(store).await {
                log::info!("usage: prices not refreshed: {e}");
            }
        }
    });
}

fn store() -> Result<&'static Store, String> {
    STORE.get().ok_or_else(|| "Usage data isn't available yet.".into())
}

/// OpenRouter publishes its prices in dollars per token.
fn parse_openrouter(list: &Value) -> Vec<(String, Price)> {
    let models = list["data"].as_array().into_iter().flatten();
    models
        .filter_map(|m| {
            let id = m["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 256)?;
            let per_million = |key: &str| -> Option<f64> {
                let value = &m["pricing"][key];
                let n = value.as_str().and_then(|s| s.trim().parse().ok()).or_else(|| value.as_f64())?;
                // Variable prices (openrouter/auto) are given as -1.
                (n.is_finite() && n >= 0.0).then_some(n * 1_000_000.0)
            };
            let price = Price { input: per_million("prompt")?, output: per_million("completion")?, cached: per_million("input_cache_read") };
            Some((id.to_owned(), price))
        })
        .collect()
}

async fn refresh_prices(store: &'static Store) -> Result<usize, String> {
    let url = Url::parse(OPENROUTER_MODELS).map_err(|e| e.to_string())?;
    let fetch = async {
        let response = net::send("GET", url, HashMap::new(), None, Reach::Fixed).await?;
        if !response.status().is_success() {
            return Err(format!("OpenRouter returned error {}.", response.status().as_u16()));
        }
        response.bytes().await.map_err(|e| e.without_url().to_string())
    };
    let body = tokio::time::timeout(Duration::from_secs(30), fetch).await.map_err(|_| "OpenRouter did not answer in time.")??;
    let list: Value = serde_json::from_slice(&body).map_err(|_| "OpenRouter sent a list Maurf can't read.")?;
    let prices = parse_openrouter(&list);
    if prices.is_empty() {
        return Err("OpenRouter's list had no prices.".into());
    }
    blocking(move || store.save_published("openrouter", prices)).await
}

// ---- recording -----------------------------------------------------------------

/// Who a request is for, as the app tells it in `providerOptions.maurf.usage`.
#[derive(Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Tag {
    pub project: String,
    /// agent, ask, plan, subagent, compare, autocomplete, ...
    pub mode: String,
    pub task: String,
    pub session: String,
    /// The user let this task go past a hard limit.
    #[serde(rename = "override")]
    pub overridden: bool,
}

impl Tag {
    pub fn of(options: &Value) -> Self {
        let mut tag = Self::deserialize(&options["maurf"]["usage"]).unwrap_or_default();
        for field in [&mut tag.project, &mut tag.mode, &mut tag.task, &mut tag.session] {
            if field.len() > 4096 {
                field.clear();
            }
        }
        tag.project = project_key(&tag.project);
        tag
    }
}

/// One request being counted, from before it is sent until it ends.
pub struct Meter {
    provider: String,
    model: String,
    local: bool,
    tag: Tag,
    at: i64,
    started: Instant,
}

impl Meter {
    pub fn start(provider: &str, model: &str, local: bool, options: &Value) -> Self {
        Self {
            provider: provider.to_owned(),
            model: model.to_owned(),
            local,
            tag: Tag::of(options),
            at: now_ms(),
            started: Instant::now(),
        }
    }

    pub fn tag(&self) -> &Tag {
        &self.tag
    }

    /// `Err` with words for the user when a hard limit blocks the request. Its
    /// input is counted only when a hard limit applies; a broken store lets it go.
    pub async fn admit(&self, input: impl FnOnce() -> String) -> Result<(), String> {
        let Some(store) = STORE.get() else { return Ok(()) };
        let (project, provider) = (self.tag.project.clone(), self.provider.clone());
        let hard = store.config().budgets.iter().any(|b| b.hard_stop && b.applies(&project, &provider));
        if self.tag.overridden || !hard {
            return Ok(());
        }
        let price = store.price(&self.provider, &self.model, self.local).map(|(p, _)| p);
        let text = input();
        let refusal = blocking(move || {
            let tokens = super::ai_budget::count(&text) as u64;
            let estimate = price.map_or(0.0, |p| cost(p, &Counts { input: tokens, ..Default::default() }));
            Ok(store.refusal(&project, &provider, estimate))
        })
        .await
        .unwrap_or(None);
        refusal.map_or(Ok(()), Err)
    }

    /// Prices the request and records it in the background. Returns what the
    /// reply's finish part says about it.
    pub fn finish(self, counts: Counts, estimated: bool, ok: bool) -> Value {
        let store = STORE.get();
        let price = match store {
            Some(store) => store.price(&self.provider, &self.model, self.local).map(|(p, _)| p),
            None if self.local => Some(FREE),
            None => built_in(&self.provider, &self.model),
        };
        let cost = if counts.input + counts.output == 0 { Some(0.0) } else { price.map(|p| cost(p, &counts)) };
        let summary = json!({ "cost": cost, "estimated": estimated });
        super::agent_board::spent(&self.tag.session, counts.input + counts.output, cost);
        let Some(store) = store else { return summary };
        let refresh = cost.is_none() && self.provider == "openrouter";
        let record = Record {
            at: self.at,
            provider: self.provider,
            model: self.model,
            local: self.local,
            project: self.tag.project,
            mode: self.tag.mode,
            task: self.tag.task,
            session: self.tag.session,
            counts,
            estimated,
            duration_ms: self.started.elapsed().as_millis() as i64,
            ok,
            cost,
        };
        crate::modules::telemetry::record_tokens(
            &record.provider,
            &record.model,
            record.local,
            record.counts.input,
            record.counts.output,
            record.counts.cached,
        );
        tauri::async_runtime::spawn_blocking(move || match store.record(&record) {
            Ok(alerts) => {
                store.emit(RECORDED, json!({ "project": record.project, "task": record.task }));
                for alert in alerts {
                    store.emit(ALERT, alert);
                }
            }
            Err(e) => log::warn!("usage: a request was not recorded: {e}"),
        });
        // A model new to OpenRouter's list: look again, at most hourly.
        static TRIED: AtomicI64 = AtomicI64::new(0);
        let now = now_ms();
        if refresh && now - TRIED.load(Ordering::Relaxed) > HOUR_MS && now - TRIED.swap(now, Ordering::Relaxed) > HOUR_MS {
            tauri::async_runtime::spawn(async move {
                let _ = refresh_prices(store).await;
            });
        }
        summary
    }
}

// ---- reading -------------------------------------------------------------------

#[derive(Deserialize, Default, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Bucket {
    #[default]
    Day,
    Week,
    Month,
}

impl Bucket {
    /// The key of the bucket a time (ms) falls in, as a local date.
    fn key(self, ms: &str) -> String {
        let align = match self {
            Self::Day => "",
            Self::Week => ", 'weekday 0', '-6 days'",
            Self::Month => ", 'start of month'",
        };
        format!("date({ms} / 1000, 'unixepoch', 'localtime'{align})")
    }

    fn step(self) -> &'static str {
        match self {
            Self::Day => "+1 day",
            Self::Week => "+7 days",
            Self::Month => "+1 month",
        }
    }
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    /// Milliseconds since the epoch; `to` is not included.
    from: i64,
    to: i64,
    #[serde(default)]
    project: Option<String>,
    #[serde(default)]
    bucket: Bucket,
}

impl Query {
    fn bind(&self) -> (i64, i64, String) {
        (self.from, self.to.max(self.from), self.project.as_deref().map(project_key).unwrap_or_default())
    }
}

const FILTER: &str = "at >= ?1 AND at < ?2 AND (?3 = '' OR project = ?3)";

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    requests: i64,
    failed: i64,
    estimated: i64,
    /// Requests whose price nobody knows.
    unpriced: i64,
    input: i64,
    output: i64,
    cached: i64,
    reasoning: i64,
    cost: f64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    /// Local date the bucket starts on.
    key: String,
    requests: i64,
    input: i64,
    output: i64,
    cached: i64,
    cost: f64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    key: String,
    /// For models: who served it.
    provider: String,
    requests: i64,
    failed: i64,
    input: i64,
    output: i64,
    cached: i64,
    reasoning: i64,
    cost: f64,
    unpriced: i64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskCost {
    task: String,
    session: String,
    project: String,
    mode: String,
    models: String,
    requests: i64,
    input: i64,
    output: i64,
    cost: f64,
    unpriced: i64,
    started: i64,
    ended: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    totals: Totals,
    series: Vec<Point>,
    by_model: Vec<Group>,
    by_provider: Vec<Group>,
    by_project: Vec<Group>,
    by_mode: Vec<Group>,
    top_tasks: Vec<TaskCost>,
}

fn totals(db: &Connection, q: &Query) -> rusqlite::Result<Totals> {
    let (from, to, project) = q.bind();
    db.query_row(
        &format!(
            "SELECT COUNT(*), COALESCE(SUM(ok = 0), 0), COALESCE(SUM(estimated), 0), COALESCE(SUM(cost IS NULL), 0),
                    COALESCE(SUM(input), 0), COALESCE(SUM(output), 0), COALESCE(SUM(cached), 0),
                    COALESCE(SUM(reasoning), 0), COALESCE(SUM(cost), 0)
             FROM requests WHERE {FILTER}"
        ),
        params![from, to, project],
        |r| {
            Ok(Totals {
                requests: r.get(0)?,
                failed: r.get(1)?,
                estimated: r.get(2)?,
                unpriced: r.get(3)?,
                input: r.get(4)?,
                output: r.get(5)?,
                cached: r.get(6)?,
                reasoning: r.get(7)?,
                cost: r.get(8)?,
            })
        },
    )
}

/// Every bucket in the range, empty ones too.
fn series(db: &Connection, q: &Query) -> rusqlite::Result<Vec<Point>> {
    let (from, to, project) = q.bind();
    let b = q.bucket;
    let sql = format!(
        "WITH RECURSIVE keys(k) AS (
            SELECT {first}
            UNION ALL SELECT date(k, '{step}') FROM keys WHERE k < {last} LIMIT 5000
         ),
         agg AS (
            SELECT {key} AS k, COUNT(*) AS n, SUM(input) AS i, SUM(output) AS o, SUM(cached) AS c, SUM(cost) AS cost
            FROM requests WHERE {FILTER} GROUP BY 1
         )
         SELECT keys.k, COALESCE(n, 0), COALESCE(i, 0), COALESCE(o, 0), COALESCE(c, 0), COALESCE(cost, 0)
         FROM keys LEFT JOIN agg ON agg.k = keys.k ORDER BY keys.k",
        first = b.key("?1"),
        last = b.key("(?2 - 1)"),
        step = b.step(),
        key = b.key("at"),
    );
    let mut stmt = db.prepare(&sql)?;
    let rows = stmt.query_map(params![from, to, project], |r| {
        Ok(Point { key: r.get(0)?, requests: r.get(1)?, input: r.get(2)?, output: r.get(3)?, cached: r.get(4)?, cost: r.get(5)? })
    })?;
    rows.collect()
}

fn groups(db: &Connection, q: &Query, key: &str, provider: &str, by: &str) -> rusqlite::Result<Vec<Group>> {
    let (from, to, project) = q.bind();
    let sql = format!(
        "SELECT {key}, {provider}, COUNT(*), COALESCE(SUM(ok = 0), 0), COALESCE(SUM(input), 0), COALESCE(SUM(output), 0),
                COALESCE(SUM(cached), 0), COALESCE(SUM(reasoning), 0), COALESCE(SUM(cost), 0), COALESCE(SUM(cost IS NULL), 0)
         FROM requests WHERE {FILTER} GROUP BY {by} ORDER BY 9 DESC, 3 DESC LIMIT 50"
    );
    let mut stmt = db.prepare(&sql)?;
    let rows = stmt.query_map(params![from, to, project], |r| {
        Ok(Group {
            key: r.get(0)?,
            provider: r.get(1)?,
            requests: r.get(2)?,
            failed: r.get(3)?,
            input: r.get(4)?,
            output: r.get(5)?,
            cached: r.get(6)?,
            reasoning: r.get(7)?,
            cost: r.get(8)?,
            unpriced: r.get(9)?,
        })
    })?;
    rows.collect()
}

fn top_tasks(db: &Connection, q: &Query) -> rusqlite::Result<Vec<TaskCost>> {
    let (from, to, project) = q.bind();
    let sql = format!(
        "SELECT task, MAX(session), MAX(project), MAX(mode), GROUP_CONCAT(DISTINCT model), COUNT(*),
                COALESCE(SUM(input), 0), COALESCE(SUM(output), 0), COALESCE(SUM(cost), 0), COALESCE(SUM(cost IS NULL), 0),
                MIN(at), MAX(at)
         FROM requests WHERE {FILTER} AND task != '' GROUP BY task ORDER BY 9 DESC, 7 DESC LIMIT 10"
    );
    let mut stmt = db.prepare(&sql)?;
    let rows = stmt.query_map(params![from, to, project], |r| {
        Ok(TaskCost {
            task: r.get(0)?,
            session: r.get(1)?,
            project: r.get(2)?,
            mode: r.get(3)?,
            models: r.get(4)?,
            requests: r.get(5)?,
            input: r.get(6)?,
            output: r.get(7)?,
            cost: r.get(8)?,
            unpriced: r.get(9)?,
            started: r.get(10)?,
            ended: r.get(11)?,
        })
    })?;
    rows.collect()
}

fn summary(db: &Connection, q: &Query) -> rusqlite::Result<Summary> {
    Ok(Summary {
        totals: totals(db, q)?,
        series: series(db, q)?,
        by_model: groups(db, q, "model", "provider", "provider, model")?,
        by_provider: groups(db, q, "provider", "provider", "provider")?,
        by_project: groups(db, q, "project", "''", "project")?,
        by_mode: groups(db, q, "mode", "''", "mode")?,
        top_tasks: top_tasks(db, q)?,
    })
}

const CSV_COLUMNS: [&str; 15] = [
    "Time",
    "Provider",
    "Model",
    "Project",
    "Mode",
    "Task",
    "Input tokens",
    "Output tokens",
    "Cached input tokens",
    "Reasoning tokens",
    "Token counts",
    "Duration (ms)",
    "Result",
    "Cost (USD)",
    "Price",
];

fn csv(db: &Connection, q: &Query) -> rusqlite::Result<String> {
    let (from, to, project) = q.bind();
    let mut stmt = db.prepare(&format!(
        "SELECT strftime('%Y-%m-%d %H:%M:%S', at / 1000, 'unixepoch', 'localtime'), provider, model, project, mode, task,
                input, output, cached, reasoning, estimated, duration_ms, ok, cost
         FROM requests WHERE {FILTER} ORDER BY at, id"
    ))?;
    let mut out = CSV_COLUMNS.join(",") + "\r\n";
    let mut rows = stmt.query(params![from, to, project])?;
    while let Some(r) = rows.next()? {
        let text = |i: usize| -> rusqlite::Result<String> { Ok(scores::cell(&r.get::<_, String>(i)?)) };
        let number = |i: usize| -> rusqlite::Result<String> { Ok(r.get::<_, i64>(i)?.to_string()) };
        let cost: Option<f64> = r.get(13)?;
        let cells = [
            text(0)?,
            text(1)?,
            text(2)?,
            text(3)?,
            text(4)?,
            text(5)?,
            number(6)?,
            number(7)?,
            number(8)?,
            number(9)?,
            if r.get::<_, bool>(10)? { "estimated" } else { "reported" }.to_owned(),
            number(11)?,
            if r.get::<_, bool>(12)? { "ok" } else { "failed" }.to_owned(),
            cost.map_or_else(String::new, |c| format!("{c:.6}")),
            if cost.is_some() { "known" } else { "unknown" }.to_owned(),
        ];
        out += &(cells.join(",") + "\r\n");
    }
    Ok(out)
}

// ---- commands ------------------------------------------------------------------

#[tauri::command]
pub async fn usage_summary(query: Query) -> Result<Summary, String> {
    let store = store()?;
    blocking(move || summary(&store.db(), &query).map_err(sql_err)).await
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BudgetSpend {
    budget: Budget,
    spent: f64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Spend {
    today: f64,
    month: f64,
    /// Requests today whose price nobody knows.
    unpriced_today: i64,
    /// The budgets that apply in `project`.
    budgets: Vec<BudgetSpend>,
}

/// What has been spent today and this month, and against which limits: those
/// that apply in `project`, or every one without it.
#[tauri::command]
pub async fn usage_spend(project: Option<String>) -> Result<Spend, String> {
    let store = store()?;
    let project = project.as_deref().map(project_key);
    let budgets: Vec<Budget> = store
        .config()
        .budgets
        .into_iter()
        .filter(|b| b.scope != Scope::Project || project.as_ref().is_none_or(|p| b.applies(p, "")))
        .collect();
    blocking(move || spend(&store.db(), budgets).map_err(sql_err)).await
}

fn spend(db: &Connection, budgets: Vec<Budget>) -> rusqlite::Result<Spend> {
    let everything = |period| Budget { id: String::new(), scope: Scope::Global, target: String::new(), period, limit: 1.0, hard_stop: false };
    let unpriced_today = db.query_row(
        "SELECT COUNT(*) FROM requests WHERE cost IS NULL
         AND at >= CAST(strftime('%s', 'now', 'localtime', 'start of day', 'utc') AS INTEGER) * 1000",
        [],
        |r| r.get(0),
    )?;
    let budgets = budgets.into_iter().map(|budget| Ok(BudgetSpend { spent: spent(db, &budget)?, budget })).collect::<rusqlite::Result<_>>()?;
    Ok(Spend {
        today: spent(db, &everything(Period::Day))?,
        month: spent(db, &everything(Period::Month))?,
        unpriced_today,
        budgets,
    })
}

#[tauri::command]
pub async fn usage_settings() -> Result<Config, String> {
    Ok(store()?.config())
}

#[tauri::command]
pub async fn usage_settings_save(config: Config) -> Result<(), String> {
    let store = store()?;
    let config = config.validate()?;
    blocking(move || store.save_config(config)).await
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PriceRow {
    provider: String,
    model: String,
    price: Option<Price>,
    /// user, provider, built-in or local; `None` when nobody knows.
    source: Option<&'static str>,
    requests: i64,
}

/// The models used so far and those the user priced, with the price that applies.
#[tauri::command]
pub async fn usage_prices() -> Result<Vec<PriceRow>, String> {
    let store = store()?;
    blocking(move || {
        let used: Vec<(String, String, bool, i64)> = {
            let db = store.db();
            let mut stmt = db
                .prepare("SELECT provider, model, MAX(local), COUNT(*) FROM requests GROUP BY provider, model ORDER BY 4 DESC LIMIT 500")
                .map_err(sql_err)?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(sql_err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(sql_err)?
        };
        let mut rows: Vec<PriceRow> = used
            .into_iter()
            .map(|(provider, model, local, requests)| {
                let found = store.price(&provider, &model, local);
                PriceRow { price: found.map(|f| f.0), source: found.map(|f| f.1), provider, model, requests }
            })
            .collect();
        let user: Vec<(Key, Price)> = store.prices.read().unwrap_or_else(|e| e.into_inner()).user.iter().map(|(k, p)| (k.clone(), *p)).collect();
        for ((provider, model), price) in user {
            if !rows.iter().any(|r| r.provider == provider && r.model == model) {
                rows.push(PriceRow { provider, model, price: Some(price), source: Some(USER), requests: 0 });
            }
        }
        Ok(rows)
    })
    .await
}

/// Sets the user's own price for a model, or with `None` goes back to the others.
#[tauri::command]
pub async fn usage_price_set(provider: String, model: String, price: Option<Price>) -> Result<(), String> {
    let store = store()?;
    let fine = |n: f64| n.is_finite() && (0.0..=100_000.0).contains(&n);
    let valid = price.is_none_or(|p| fine(p.input) && fine(p.output) && p.cached.is_none_or(fine));
    if provider.trim().is_empty() || model.trim().is_empty() || provider.len() > 256 || model.len() > 256 || !valid {
        return Err("A price is dollars per million tokens, 0 or more.".into());
    }
    blocking(move || store.set_price(provider.trim(), model.trim(), price)).await
}

/// Fetches OpenRouter's published prices; returns how many models it priced.
#[tauri::command]
pub async fn usage_prices_refresh() -> Result<usize, String> {
    refresh_prices(store()?).await
}

/// Puts the requests in the range in the Downloads folder and returns the file's path.
#[tauri::command]
pub async fn usage_export(app: AppHandle, query: Query) -> Result<PathBuf, String> {
    let store = store()?;
    let dir = app.path().download_dir().or_else(|_| app.path().home_dir()).map_err(|e| e.to_string())?;
    blocking(move || {
        let text = csv(&store.db(), &query).map_err(sql_err)?;
        scores::export(&dir, "maurf-usage", &text)
    })
    .await
}

/// Deletes every recorded request. Settings, budgets and prices stay.
#[tauri::command]
pub async fn usage_clear() -> Result<(), String> {
    let store = store()?;
    blocking(move || {
        let db = store.db();
        db.execute_batch("DELETE FROM requests; DELETE FROM alerts; VACUUM;").map_err(sql_err)?;
        drop(db);
        store.emit(RECORDED, json!({}));
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Store {
        Store::open(Path::new(":memory:"), None).unwrap()
    }

    fn request(provider: &str, model: &str, project: &str, counts: Counts, cost: Option<f64>) -> Record {
        Record {
            at: now_ms(),
            provider: provider.into(),
            model: model.into(),
            project: project.into(),
            mode: "agent".into(),
            task: "t1".into(),
            counts,
            ok: true,
            cost,
            ..Default::default()
        }
    }

    fn tokens(input: u64, output: u64) -> Counts {
        Counts { input, output, ..Default::default() }
    }

    fn budget(id: &str, scope: Scope, target: &str, limit: f64, hard_stop: bool) -> Budget {
        Budget { id: id.into(), scope, target: target.into(), period: Period::Day, limit, hard_stop }
    }

    fn today() -> Query {
        Query { from: now_ms() - DAY_MS, to: now_ms() + 1000, project: None, bucket: Bucket::Day }
    }

    #[test]
    fn prices_come_from_the_user_then_the_provider_then_the_built_in_list() {
        let store = memory();
        assert_eq!(store.price("openai", "gpt-5.6", false).unwrap().1, "built-in");
        assert_eq!(store.price("openai-compatible", "gpt-5.6", false), None, "no guessing across providers");
        assert_eq!(store.price("ollama", "qwen3", true), Some((FREE, "local")));
        store.save_published("openrouter", vec![("openai/gpt-5.6".into(), Price { input: 5.0, output: 30.0, cached: None })]).unwrap();
        assert_eq!(store.price("openrouter", "openai/gpt-5.6", false).unwrap().1, "provider");
        let mine = Price { input: 1.0, output: 2.0, cached: Some(0.5) };
        store.set_price("ollama", "qwen3", Some(mine)).unwrap();
        assert_eq!(store.price("ollama", "qwen3", true), Some((mine, USER)));
        store.set_price("ollama", "qwen3", None).unwrap();
        assert_eq!(store.price("ollama", "qwen3", true).unwrap().1, "local");
    }

    #[test]
    fn cached_input_is_billed_at_the_cache_price() {
        let price = Price { input: 10.0, output: 20.0, cached: Some(1.0) };
        let c = Counts { input: 1_000_000, cached: 400_000, output: 500_000, reasoning: 100 };
        assert!((cost(price, &c) - (6.0 + 0.4 + 10.0)).abs() < 1e-9);
        // More cached than sent never makes a negative bill.
        assert!(cost(price, &Counts { input: 10, cached: 50, ..Default::default() }) >= 0.0);
    }

    #[test]
    fn records_add_up_by_model_project_mode_and_day() {
        let store = memory();
        store.record(&request("openai", "gpt-5.6", "/p/a", tokens(100, 50), Some(0.002))).unwrap();
        store.record(&request("openai", "gpt-5.6", "/p/b", tokens(10, 5), Some(0.001))).unwrap();
        store.record(&request("openai-compatible", "mystery", "/p/a", tokens(10, 5), None)).unwrap();
        let db = store.db();
        let all = summary(&db, &today()).unwrap();
        assert_eq!((all.totals.requests, all.totals.unpriced, all.totals.input), (3, 1, 120));
        assert!((all.totals.cost - 0.003).abs() < 1e-12);
        assert_eq!(all.by_model[0].key, "gpt-5.6");
        assert_eq!(all.by_model[0].requests, 2);
        assert_eq!(all.by_project.len(), 2);
        assert_eq!(all.by_mode[0].key, "agent");
        assert_eq!(all.top_tasks[0].requests, 3);
        assert!(all.top_tasks[0].models.contains("mystery"));
        let days: i64 = all.series.iter().map(|p| p.requests).sum();
        assert_eq!(days, 3);
        assert!(all.series.len() >= 2, "every day of the range is there: {:?}", all.series);
        let a = summary(&db, &Query { project: Some("/p/a/".into()), ..today() }).unwrap();
        assert_eq!(a.totals.requests, 2);
        let weeks = series(&db, &Query { from: now_ms() - 60 * DAY_MS, bucket: Bucket::Week, ..today() }).unwrap();
        assert!((9..=10).contains(&weeks.len()), "{}", weeks.len());
        let text = csv(&db, &today()).unwrap();
        assert_eq!(text.lines().count(), 4);
        assert!(text.lines().last().unwrap().ends_with(",,unknown"));
    }

    #[test]
    fn a_new_price_fills_in_the_costs_nobody_knew() {
        let store = memory();
        store.record(&request("lab", "m1", "", tokens(1_000_000, 0), None)).unwrap();
        store.set_price("lab", "m1", Some(Price { input: 2.0, output: 4.0, cached: None })).unwrap();
        let all = summary(&store.db(), &today()).unwrap();
        assert_eq!(all.totals.unpriced, 0);
        assert!((all.totals.cost - 2.0).abs() < 1e-9);
    }

    #[test]
    fn alerts_fire_once_per_threshold_and_hard_limits_refuse() {
        let store = memory();
        let config = Config {
            budgets: vec![budget("g", Scope::Global, "", 1.0, true), budget("p", Scope::Project, "/p/b/", 10.0, false)],
            ..Default::default()
        }
        .validate()
        .unwrap();
        store.save_config(config).unwrap();
        assert_eq!(store.refusal("/p/a", "openai", 0.1), None);
        assert!(store.refusal("/p/a", "openai", 2.0).unwrap().contains("would add"), "a large request is checked by its estimate");
        let alerts = store.record(&request("openai", "gpt-5.6", "/p/a", tokens(1, 1), Some(0.85))).unwrap();
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].percent, 80);
        assert!(store.record(&request("openai", "gpt-5.6", "/p/a", tokens(1, 1), Some(0.01))).unwrap().is_empty());
        let alerts = store.record(&request("openai", "gpt-5.6", "/p/a", tokens(1, 1), Some(0.2))).unwrap();
        assert_eq!(alerts[0].percent, 100);
        assert!(alerts[0].message.contains("paused"));
        let refused = store.refusal("/p/a", "openai", 0.0).unwrap();
        assert!(refused.starts_with("Budget reached: $1.06 spent of your daily limit of $1.00 for all projects"), "{refused}");
        // A soft limit only warns.
        let config = Config { budgets: vec![budget("g", Scope::Global, "", 1.0, false)], ..Default::default() };
        store.save_config(config).unwrap();
        assert_eq!(store.refusal("/p/a", "openai", 0.0), None);
    }

    #[test]
    fn budgets_apply_by_scope() {
        let p = budget("x", Scope::Project, "/work/app/", 1.0, true);
        assert!(p.applies("/work/app", "openai") && !p.applies("/work/other", "openai"));
        let v = budget("y", Scope::Provider, "anthropic", 1.0, true);
        assert!(v.applies("", "anthropic") && !v.applies("", "openai"));
        assert!(Config { budgets: vec![budget("z", Scope::Global, "", 0.0, false)], ..Default::default() }.validate().is_err());
        assert!(Config { alerts: vec![0], ..Default::default() }.validate().is_err());
    }

    #[test]
    fn tags_are_read_from_the_provider_options() {
        let options = json!({ "maurf": { "effort": "low", "usage": { "project": "/w/app/", "mode": "plan", "task": "t", "override": true } } });
        let tag = Tag::of(&options);
        assert_eq!((tag.project.as_str(), tag.mode.as_str(), tag.overridden), ("/w/app", "plan", true));
        assert_eq!(Tag::of(&Value::Null), Tag::default());
    }

    #[test]
    fn openrouter_prices_are_per_token() {
        let list = json!({ "data": [
            { "id": "anthropic/claude-sonnet-5", "pricing": { "prompt": "0.000003", "completion": "0.000015", "input_cache_read": "0.0000003" } },
            { "id": "openrouter/auto", "pricing": { "prompt": "-1", "completion": "-1" } },
            { "id": "broken" },
        ] });
        let prices = parse_openrouter(&list);
        assert_eq!(prices.len(), 1);
        let p = prices[0].1;
        assert!((p.input - 3.0).abs() < 1e-9 && (p.output - 15.0).abs() < 1e-9 && (p.cached.unwrap() - 0.3).abs() < 1e-9);
    }

    /// The whole path: a reply from a provider server, through the provider
    /// layer, priced, and stored where the dashboard reads it.
    #[tokio::test]
    async fn a_model_request_lands_in_the_store() {
        use crate::modules::ai_providers::{ask, tests::{custom, serve}};
        let path = std::env::temp_dir().join(format!("maurf-usage-e2e-{}.sqlite3", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = STORE.set(Store::open(&path, None).unwrap());
        let store = STORE.get().unwrap();
        store.set_price("openai-compatible", "e2e-model", Some(Price { input: 2.0, output: 4.0, cached: None })).unwrap();
        let reply = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n\
                     data: {\"choices\":[],\"usage\":{\"prompt_tokens\":1000,\"completion_tokens\":10}}\n\n\
                     data: [DONE]\n\n";
        let (base, _sent) = serve(vec![(200, reply)]);
        let answer = ask(&custom(&base, "e2e-model"), "judge", "q", "some text".into(), 16).await.unwrap();
        assert_eq!(answer.text, "hi");
        let row = |db: &Connection| {
            db.query_row(
                "SELECT mode, input, output, estimated, ok, cost FROM requests WHERE model = 'e2e-model'",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, bool>(3)?, r.get::<_, bool>(4)?, r.get::<_, Option<f64>>(5)?)),
            )
            .optional()
            .unwrap()
        };
        // Recorded in the background.
        let mut found = None;
        for _ in 0..200 {
            found = row(&store.db());
            if found.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let (mode, input, output, estimated, ok, cost) = found.expect("the request was recorded");
        assert_eq!((mode.as_str(), input, output, estimated, ok), ("judge", 1000, 10, false, true));
        assert!((cost.unwrap() - 0.00204).abs() < 1e-12);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn retention_drops_old_records() {
        let store = memory();
        let old = Record { at: now_ms() - 40 * DAY_MS, ..request("openai", "gpt-5.6", "", tokens(1, 1), Some(0.0)) };
        store.record(&old).unwrap();
        store.record(&request("openai", "gpt-5.6", "", tokens(1, 1), Some(0.0))).unwrap();
        store.save_config(Config { retention_days: 30, ..Default::default() }).unwrap();
        let count: i64 = store.db().query_row("SELECT COUNT(*) FROM requests", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
    }
}
