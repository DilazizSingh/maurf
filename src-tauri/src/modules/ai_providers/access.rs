//! Which models a key can use: free, paid, or out of reach until the account
//! pays. Each provider is asked the cheapest reliable way, in the background
//! and one request at a time. Results are kept per provider and key
//! fingerprint (a hash, never the key) and asked again after a day.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex, MutexGuard, Once};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use super::{error_body, hello, open, read_up_to, Failure, Headers, Target};
use crate::modules::fs::{blocking, file::write_atomic};
use crate::modules::{ai_models, net, usage};

const EVENT: &str = "ai-access";
const FILE: &str = "ai-access.json";
/// Seconds a finished check is trusted.
const FRESH: u64 = 24 * 60 * 60;
/// Between test requests to one provider: NVIDIA's free tier allows about 40 a minute.
const PACE: Duration = Duration::from_millis(1600);
/// A cold model on a shared GPU can take this long to answer.
const PATIENCE: Duration = Duration::from_secs(30);
/// Before asking a busy or silent model once more.
const LATER: Duration = Duration::from_secs(30);
/// Reports kept for keys no longer in use, for switching back.
const KEPT: usize = 24;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum Access {
    Free,
    Paid,
    NeedsCredits,
    Unavailable,
    Checking,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Account {
    #[default]
    Unknown,
    /// Works without paying: a free tier.
    Free,
    /// Has a plan or credits.
    Paid,
    NoCredits,
    Invalid,
}

/// What a key may use. A model missing from `models` was not asked yet, or
/// didn't answer: it counts as usable.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Report {
    provider: String,
    fingerprint: String,
    account: Account,
    models: BTreeMap<String, Access>,
    /// Unix seconds the last check ended; 0 before one did.
    checked_at: u64,
    running: bool,
}

impl Report {
    fn new(provider: &str, fingerprint: &str) -> Self {
        Self { provider: provider.into(), fingerprint: fingerprint.into(), ..Default::default() }
    }

    /// A check cut short (the app closed) is asked again.
    fn settle(&mut self) {
        self.running = false;
        self.models.retain(|_, a| *a != Access::Checking);
    }

    fn set(&mut self, model: &str, access: Option<Access>) {
        match access {
            Some(access) => self.models.insert(model.to_owned(), access),
            None => self.models.remove(model),
        };
    }
}

/// A model the user could pick; `free` where the provider's price list says so.
#[derive(Deserialize, Clone)]
pub struct Candidate {
    id: String,
    #[serde(default)]
    free: bool,
}

/// How a provider is asked.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Way {
    /// Prices from the list, credits from the account. Never a test request:
    /// OpenRouter's free models share a small daily allowance.
    Prices,
    /// One tiny request per model; nothing else tells.
    EachModel,
    /// No free tier: one request to the cheapest model tells for all.
    Account,
}

fn way(provider: &str) -> Option<Way> {
    Some(match provider {
        "openrouter" => Way::Prices,
        "nvidia" | "google" => Way::EachModel,
        "openai" | "anthropic" | "xai" | "groq" | "cerebras" | "deepseek" | "mistral" => Way::Account,
        _ => return None,
    })
}

/// What one test request said.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Outcome {
    Works,
    /// Rate limited: the key may use it, just not this minute.
    Busy,
    NeedsCredits,
    Unavailable,
    BadKey,
    /// No answer: asked again later.
    Unknown,
}

fn outcome(result: &Result<(), Failure>) -> Outcome {
    let Err(failure) = result else { return Outcome::Works };
    match (failure.status, failure.code.as_deref()) {
        (None, _) => Outcome::Unknown,
        (_, Some("invalid_api_key")) => Outcome::BadKey,
        (_, Some("insufficient_quota")) => Outcome::NeedsCredits,
        _ if failure.busy() => Outcome::Busy,
        // No access, not a chat model, or gone.
        (Some(400 | 403 | 404 | 410 | 422), _) => Outcome::Unavailable,
        _ => Outcome::Unknown,
    }
}

fn account_of(outcome: Outcome) -> Account {
    match outcome {
        Outcome::Works | Outcome::Busy => Account::Paid,
        Outcome::NeedsCredits => Account::NoCredits,
        Outcome::BadKey => Account::Invalid,
        Outcome::Unavailable | Outcome::Unknown => Account::Unknown,
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Tells keys apart without keeping them: 64 bits of a hash of a long random key.
fn fingerprint(target: &Target) -> Option<String> {
    let key = target.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty())?;
    let hash = Sha256::digest(format!("maurf model access\n{}\n{key}", target.provider).as_bytes());
    Some(hash[..8].iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Default)]
struct Store {
    /// By "provider fingerprint".
    reports: HashMap<String, Report>,
    /// Each provider's key now, by fingerprint; a run for an older key stops.
    current: HashMap<String, String>,
    file: Option<PathBuf>,
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(Mutex::default);

fn store() -> MutexGuard<'static, Store> {
    STORE.lock().unwrap_or_else(|e| e.into_inner())
}

fn ensure_loaded(app: &AppHandle) {
    static LOADED: Once = Once::new();
    LOADED.call_once(|| {
        let file = app.path().app_cache_dir().ok().map(|dir| dir.join(FILE));
        let bytes = file.as_deref().and_then(|f| std::fs::read(f).ok());
        let mut reports: HashMap<String, Report> = bytes.and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        reports.values_mut().for_each(Report::settle);
        let mut store = store();
        // Anything learned before the file was read wins.
        reports.extend(store.reports.drain());
        store.reports = reports;
        store.file = file;
    });
}

fn save() {
    {
        let mut store = store();
        let Store { reports, current, .. } = &mut *store;
        let old: Vec<_> = reports.iter().filter(|(_, r)| current.get(&r.provider) != Some(&r.fingerprint)).map(|(k, r)| (r.checked_at, k.clone())).collect();
        if old.len() > KEPT {
            let mut old = old;
            old.sort();
            for (_, key) in &old[..old.len() - KEPT] {
                reports.remove(key);
            }
        }
    }
    tauri::async_runtime::spawn_blocking(|| {
        // One write at a time, of the state as it is then: Windows refuses
        // a rename onto a file another rename is replacing.
        static WRITING: Mutex<()> = Mutex::new(());
        let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
        let saved = {
            let store = store();
            let mut copy = store.reports.clone();
            copy.values_mut().for_each(Report::settle);
            store.file.clone().zip(serde_json::to_vec(&copy).ok())
        };
        let Some((file, bytes)) = saved else { return };
        let written = file.parent().map_or(Ok(()), |dir| std::fs::create_dir_all(dir)).and_then(|()| write_atomic(&file, &bytes));
        if let Err(e) = written {
            log::warn!("could not save model access: {e}");
        }
    });
}

/// Changes a report and tells the app.
fn update(app: &AppHandle, key: &str, change: impl FnOnce(&mut Report)) {
    let report = {
        let mut store = store();
        let Some(report) = store.reports.get_mut(key) else { return };
        change(report);
        report.clone()
    };
    let _ = app.emit(EVENT, &report);
}

fn still_current(provider: &str, fingerprint: &str) -> bool {
    store().current.get(provider).is_some_and(|fp| fp == fingerprint)
}

/// The models to ask about now, if any: all when forced or a day old, else
/// those not known yet.
fn due(report: &Report, models: &[Candidate], force: bool, now: u64) -> Option<Vec<String>> {
    if report.running {
        return None;
    }
    let stale = force || now.saturating_sub(report.checked_at) > FRESH;
    let todo: Vec<_> = models.iter().filter(|m| stale || !report.models.contains_key(&m.id)).map(|m| m.id.clone()).collect();
    (!todo.is_empty()).then_some(todo)
}

/// What the key may use, as far as known, and a check in the background when
/// one is due. `ai-access` events carry each change.
#[tauri::command]
pub async fn ai_access_check(app: AppHandle, target: Target, models: Vec<Candidate>, force: bool) -> Result<Report, String> {
    let way = way(&target.provider).ok_or("This provider's models aren't checked.")?;
    let fp = fingerprint(&target).ok_or("There is no API key to check.")?;
    let loading = app.clone();
    blocking(move || {
        ensure_loaded(&loading);
        ai_models::ensure_loaded(&loading);
        Ok(())
    })
    .await?;
    let key = format!("{} {fp}", target.provider);
    let (report, todo) = {
        let mut store = store();
        store.current.insert(target.provider.clone(), fp.clone());
        let report = store.reports.entry(key.clone()).or_insert_with(|| Report::new(&target.provider, &fp));
        let todo = due(report, &models, force, now());
        if let Some(todo) = &todo {
            report.running = true;
            // A day-old answer stays shown until the new one comes.
            for id in todo {
                if force || !report.models.contains_key(id) {
                    report.models.insert(id.clone(), Access::Checking);
                }
            }
        }
        (report.clone(), todo)
    };
    if let Some(todo) = todo {
        tauri::async_runtime::spawn(run(app, target, way, models, todo, key, fp));
    }
    Ok(report)
}

async fn run(app: AppHandle, target: Target, way: Way, models: Vec<Candidate>, todo: Vec<String>, key: String, fp: String) {
    match way {
        Way::Prices => prices(&app, &target, &models, &key).await,
        Way::Account => account(&app, &target, &models, &key).await,
        Way::EachModel => each_model(&app, &target, todo, &key, &fp).await,
    }
    update(&app, &key, |r| {
        r.settle();
        r.checked_at = now();
    });
    save();
}

/// A GET next to the provider's base URL, with its key.
async fn get(target: &Target, path: &str) -> Result<Value, Failure> {
    let provider = target.provider().map_err(Failure::new)?;
    let url = Url::parse(&format!("{}{path}", provider.base_url().unwrap_or_default())).map_err(|e| Failure::new(e.to_string()))?;
    let response = net::send("GET", url, target.all_headers(provider), None, target.reach())
        .await
        .map_err(|cause| Failure::unreachable(target, &cause))?;
    let status = response.status().as_u16();
    if !response.status().is_success() {
        return Err(Failure::refused(target, status, Headers::new(), &error_body(response).await));
    }
    serde_json::from_slice(&read_up_to(response, 16 << 20).await).map_err(|e| Failure::new(e.to_string()))
}

/// One tiny request to one model, and whether the answer spoke of a free tier.
async fn probe(target: &Target, model: &str) -> (Outcome, bool) {
    let target = Target { model: model.to_owned(), ..target.clone() };
    let result = match tokio::time::timeout(PATIENCE, open(&target, &hello())).await {
        Ok(result) => result.map(drop),
        Err(_) => return (Outcome::Unknown, false),
    };
    let free_tier = result.as_ref().err().is_some_and(|f| f.message.contains("free_tier"));
    (outcome(&result), free_tier)
}

async fn prices(app: &AppHandle, target: &Target, models: &[Candidate], key: &str) {
    let account = openrouter_account(target).await;
    update(app, key, |r| {
        r.account = account;
        for m in models {
            let access = match (m.free, account) {
                (true, _) => Some(Access::Free),
                (false, Account::Paid) => Some(Access::Paid),
                (false, Account::NoCredits) => Some(Access::NeedsCredits),
                _ => None,
            };
            r.set(&m.id, access);
        }
    });
}

async fn openrouter_account(target: &Target) -> Account {
    let info = match get(target, "/key").await {
        Ok(info) => info,
        Err(failure) => return account_of(outcome(&Err(failure))),
    };
    // Only a management key may read the account's balance.
    if info["data"]["is_management_key"] == true {
        if let Ok(credits) = get(target, "/credits").await {
            let data = &credits["data"];
            if let Some((bought, used)) = data["total_credits"].as_f64().zip(data["total_usage"].as_f64()) {
                return if bought > used { Account::Paid } else { Account::NoCredits };
            }
        }
    }
    openrouter_credits(&info["data"])
}

/// OpenRouter's key info: `is_free_tier` means credits were never bought, and
/// a key may have its own spending cap.
fn openrouter_credits(data: &Value) -> Account {
    let capped = data["limit_remaining"].as_f64().is_some_and(|left| left <= 0.0);
    if data["is_free_tier"] == true || capped { Account::NoCredits } else { Account::Paid }
}

async fn account(app: &AppHandle, target: &Target, models: &[Candidate], key: &str) {
    let price = |m: &&Candidate| usage::list_price(&target.provider, &m.id).unwrap_or(f64::MAX);
    let mut cheapest: Vec<_> = models.iter().collect();
    cheapest.sort_by(|a, b| price(a).total_cmp(&price(b)));
    let mut found = Account::Unknown;
    let mut gone = HashSet::new();
    for (i, m) in cheapest.iter().take(3).enumerate() {
        if i > 0 {
            tokio::time::sleep(PACE).await;
        }
        match probe(target, &m.id).await.0 {
            Outcome::Unavailable => {
                gone.insert(m.id.clone());
            }
            outcome => {
                found = account_of(outcome);
                break;
            }
        }
    }
    let access = match found {
        Account::Paid => Some(Access::Paid),
        Account::NoCredits => Some(Access::NeedsCredits),
        _ => None,
    };
    update(app, key, |r| {
        r.account = found;
        for m in models {
            r.set(&m.id, if gone.contains(&m.id) { Some(Access::Unavailable) } else { access });
        }
    });
}

/// Gemini's models that answer prompts.
fn chat_models(list: &Value) -> HashSet<String> {
    let chats = |m: &&Value| m["supportedGenerationMethods"].as_array().is_some_and(|all| all.iter().any(|v| v == "generateContent"));
    let names = list["models"].as_array().into_iter().flatten().filter(chats).filter_map(|m| m["name"].as_str());
    names.map(|n| n.strip_prefix("models/").unwrap_or(n).to_owned()).collect()
}

async fn each_model(app: &AppHandle, target: &Target, mut todo: Vec<String>, key: &str, fp: &str) {
    let google = target.provider == "google";
    if google {
        match get(target, "/models?pageSize=1000").await.map_err(|failure| outcome(&Err(failure))) {
            Ok(list) => {
                let chat = chat_models(&list);
                let (keep, gone): (Vec<_>, Vec<_>) = todo.into_iter().partition(|id| chat.contains(id));
                update(app, key, |r| gone.iter().for_each(|id| r.set(id, Some(Access::Unavailable))));
                todo = keep;
            }
            Err(Outcome::BadKey) => return update(app, key, |r| r.account = Account::Invalid),
            Err(_) => {}
        }
    }
    // NVIDIA's hosted models are free to try. A Gemini key is on the free tier
    // when an answer says so; without one, its project pays.
    let known_free = store().reports.get(key).is_some_and(|r| r.account == Account::Free);
    let mut free_tier = !google || known_free;
    let mut held: Vec<String> = Vec::new();
    let (mut works, mut broke) = (false, false);
    let mut again = Vec::new();
    for pass in 0..2 {
        let asking = if pass == 0 { std::mem::take(&mut todo) } else { std::mem::take(&mut again) };
        if asking.is_empty() {
            break;
        }
        if pass == 1 {
            tokio::time::sleep(LATER).await;
        }
        for (i, id) in asking.iter().enumerate() {
            if !still_current(&target.provider, fp) {
                return;
            }
            if i > 0 {
                tokio::time::sleep(PACE).await;
            }
            let (outcome, says_free_tier) = probe(target, id).await;
            if says_free_tier && !free_tier {
                free_tier = true;
                let released = std::mem::take(&mut held);
                update(app, key, |r| released.iter().for_each(|id| r.set(id, Some(Access::Free))));
            }
            let access = match outcome {
                Outcome::BadKey => return update(app, key, |r| r.account = Account::Invalid),
                Outcome::Works | Outcome::Busy => {
                    works = true;
                    if outcome == Outcome::Busy && pass == 0 {
                        again.push(id.clone());
                    }
                    if !free_tier {
                        held.push(id.clone());
                        continue;
                    }
                    Some(Access::Free)
                }
                Outcome::NeedsCredits => {
                    broke = true;
                    Some(Access::NeedsCredits)
                }
                Outcome::Unavailable => Some(Access::Unavailable),
                Outcome::Unknown if pass == 0 => {
                    again.push(id.clone());
                    continue;
                }
                Outcome::Unknown => None,
            };
            update(app, key, |r| r.set(id, access));
        }
    }
    let tier = if free_tier { Access::Free } else { Access::Paid };
    update(app, key, |r| {
        held.iter().for_each(|id| r.set(id, Some(tier)));
        r.account = match (works, broke) {
            (true, _) if free_tier => Account::Free,
            (true, _) => Account::Paid,
            (false, true) => Account::NoCredits,
            (false, false) => r.account,
        };
    });
}

/// A chat request was refused for want of credits, or the model is gone: the
/// next check would say the same, so it is known now.
pub(super) fn learn(app: &AppHandle, target: &Target, failure: &Failure) {
    let access = match failure.code.as_deref() {
        Some("insufficient_quota") => Access::NeedsCredits,
        Some("model_not_found") if target.built_in() => Access::Unavailable,
        _ => return,
    };
    let (Some(way), Some(fp)) = (way(&target.provider), fingerprint(target)) else { return };
    ensure_loaded(app);
    let key = format!("{} {fp}", target.provider);
    store().reports.entry(key.clone()).or_insert_with(|| Report::new(&target.provider, &fp));
    update(app, &key, |r| learned(r, way, &target.model, access));
    save();
}

fn learned(report: &mut Report, way: Way, model: &str, access: Access) {
    report.set(model, Some(access));
    // Where models aren't free, one out of credits means all are.
    if access == Access::NeedsCredits && way != Way::EachModel {
        report.account = Account::NoCredits;
        report.models.values_mut().filter(|a| **a == Access::Paid).for_each(|a| *a = Access::NeedsCredits);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::tests::{custom, serve, target};
    use super::*;

    fn said(status: u16, body: &str) -> Outcome {
        outcome(&Err(Failure::refused(&target("google", "m"), status, Headers::new(), body)))
    }

    #[test]
    fn answers_are_told_apart() {
        // Payment, credits and a free tier without the model.
        assert_eq!(said(402, r#"{"error":{"code":402,"message":"Insufficient credits"}}"#), Outcome::NeedsCredits);
        assert_eq!(said(429, r#"{"error":{"code":"insufficient_quota","type":"insufficient_quota"}}"#), Outcome::NeedsCredits);
        assert_eq!(said(429, r#"{"error":{"code":"credit_balance_exhausted","type":"insufficient_quota"}}"#), Outcome::NeedsCredits);
        let anthropic = r#"{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}"#;
        assert_eq!(said(400, anthropic), Outcome::NeedsCredits);
        let gemini_zero = r#"{"error":{"code":429,"message":"Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-3.1-pro","status":"RESOURCE_EXHAUSTED"}}"#;
        assert_eq!(said(429, gemini_zero), Outcome::NeedsCredits);
        // A rate limit is never a bill.
        let gemini_busy = r#"{"error":{"code":429,"message":"Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-3.5-flash","status":"RESOURCE_EXHAUSTED"}}"#;
        assert_eq!(said(429, gemini_busy), Outcome::Busy);
        assert_eq!(said(429, r#"{"error":{"code":429,"message":"Rate limit exceeded","metadata":{"error_type":"rate_limit_exceeded"}}}"#), Outcome::Busy);
        assert_eq!(said(402, r#"{"error":{"code":402,"metadata":{"reason":"in_flight_budget_exhausted"}}}"#), Outcome::Unknown);
        // No access, wrong key, no answer.
        assert_eq!(said(404, r#"{"error":{"message":"Function not found for account"}}"#), Outcome::Unavailable);
        assert_eq!(said(403, "{}"), Outcome::Unavailable);
        assert_eq!(said(401, "{}"), Outcome::BadKey);
        assert_eq!(said(400, r#"{"error":{"message":"API key not valid.","status":"INVALID_ARGUMENT"}}"#), Outcome::BadKey);
        assert_eq!(said(503, "down"), Outcome::Unknown);
        assert_eq!(outcome(&Err(Failure::unreachable(&target("nvidia", "m"), "offline"))), Outcome::Unknown);
    }

    #[tokio::test]
    async fn a_probe_reads_the_providers_answer() {
        let (base, requests) = serve(vec![
            (200, "data: {}\n\n"),
            (402, r#"{"error":{"message":"Add credits to keep going"}}"#),
            (404, r#"{"error":{"message":"not found"}}"#),
        ]);
        let target = Target { api_key: Some("sk-probe".into()), ..custom(&base, "first") };
        assert_eq!(probe(&target, "a").await.0, Outcome::Works);
        let sent = requests.recv().unwrap();
        assert!(sent.contains(r#""model":"a""#) && sent.contains(r#""max_tokens":16"#) && sent.contains(r#""hi""#), "{sent}");
        assert_eq!(probe(&target, "b").await.0, Outcome::NeedsCredits);
        assert_eq!(probe(&target, "c").await.0, Outcome::Unavailable);
    }

    #[test]
    fn openrouter_credits_come_from_the_key() {
        assert_eq!(openrouter_credits(&json!({ "is_free_tier": true, "limit_remaining": null })), Account::NoCredits);
        assert_eq!(openrouter_credits(&json!({ "is_free_tier": false, "limit_remaining": 0.0 })), Account::NoCredits);
        assert_eq!(openrouter_credits(&json!({ "is_free_tier": false, "limit_remaining": 4.5 })), Account::Paid);
        assert_eq!(openrouter_credits(&json!({ "is_free_tier": false })), Account::Paid);
    }

    #[test]
    fn only_gemini_models_that_answer_prompts_are_asked() {
        let list = json!({ "models": [
            { "name": "models/gemini-3.5-flash", "supportedGenerationMethods": ["generateContent", "countTokens"] },
            { "name": "models/text-embedding-005", "supportedGenerationMethods": ["embedContent"] },
            { "name": "models/imagen", "supportedGenerationMethods": ["predict"] },
        ] });
        assert_eq!(chat_models(&list), HashSet::from(["gemini-3.5-flash".to_owned()]));
    }

    #[test]
    fn checks_are_due_for_new_models_and_after_a_day() {
        let models = [Candidate { id: "a".into(), free: false }, Candidate { id: "b".into(), free: true }];
        let mut report = Report::new("nvidia", "f");
        assert_eq!(due(&report, &models, false, 100), Some(vec!["a".into(), "b".into()]));
        report.models.insert("a".into(), Access::Free);
        report.checked_at = 100;
        assert_eq!(due(&report, &models, false, 200), Some(vec!["b".into()]));
        report.models.insert("b".into(), Access::Unavailable);
        assert_eq!(due(&report, &models, false, 200), None);
        assert_eq!(due(&report, &models, false, 100 + FRESH + 1).map(|t| t.len()), Some(2));
        assert_eq!(due(&report, &models, true, 200).map(|t| t.len()), Some(2));
        report.running = true;
        assert_eq!(due(&report, &models, true, 200), None);
    }

    #[test]
    fn a_payment_error_in_chat_is_learned() {
        let mut report = Report::new("openai", "f");
        report.models = BTreeMap::from([("big".into(), Access::Paid), ("small".into(), Access::Paid)]);
        learned(&mut report, Way::Account, "big", Access::NeedsCredits);
        assert_eq!(report.account, Account::NoCredits);
        assert!(report.models.values().all(|a| *a == Access::NeedsCredits));

        let mut report = Report::new("nvidia", "f");
        report.models = BTreeMap::from([("a".into(), Access::Free), ("b".into(), Access::Free)]);
        learned(&mut report, Way::EachModel, "a", Access::NeedsCredits);
        assert_eq!((report.models["a"], report.models["b"], report.account), (Access::NeedsCredits, Access::Free, Account::Unknown));
    }

    #[test]
    fn the_fingerprint_never_holds_the_key() {
        let with = |key: &str| Target { api_key: Some(key.into()), ..target("openrouter", "m") };
        let one = fingerprint(&with("sk-or-v1-abcdef123456")).unwrap();
        assert_eq!(one.len(), 16);
        assert!(!one.contains("abcdef"));
        assert_ne!(one, fingerprint(&with("sk-or-v1-abcdef123457")).unwrap());
        assert_eq!(one, fingerprint(&with(" sk-or-v1-abcdef123456 ")).unwrap());
        assert_eq!(fingerprint(&with("  ")), None);
    }
}
