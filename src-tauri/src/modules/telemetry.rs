//! Anonymous usage analytics, sent to Maurf's own server (maurf.com/api/collect,
//! maurf-website/site/public/api). On by default; Settings > General turns it off.
//!
//! What leaves the computer, and nothing else: a random install id, a random id
//! per app launch, the app version, OS family, OS major version and CPU arch,
//! launch / heartbeat / close times, named feature events whose properties are
//! picked from fixed lists (`sanitize`), and token counts per model. Never code,
//! prompts, file or project names, keys, or anything the user typed.
//!
//! Sending happens on a background task: batched, kept on disk while offline,
//! retried with each heartbeat, and silent on any failure.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

const SETTINGS_FILE: &str = "telemetry.json";
const QUEUE_FILE: &str = "telemetry-queue.json";
/// Where release builds send; `MAURF_TELEMETRY_URL` (build or run time) overrides it.
const DEFAULT_URL: &str = "https://maurf.com/api/collect";
const HEARTBEAT: Duration = Duration::from_secs(5 * 60);
const FIRST_SEND: Duration = Duration::from_secs(15);
const TIMEOUT: Duration = Duration::from_secs(10);
/// Events kept while offline; the oldest go first.
const MAX_QUEUE: usize = 1000;
/// Events per request (the server takes at most 100).
const BATCH: usize = 100;
/// Requests per heartbeat while catching up on a backlog.
const MAX_BATCHES: usize = 5;

/// Specialist roles that ship with Maurf (agent_roles.toml, lib/agents.ts); others count as "custom".
const ROLES: &[&str] = &[
    "coder", "architect", "reviewer", "security", "designer", "frontend", "backend", "testing", "custom", "none",
];
const CLI_AGENTS: &[&str] = &["claude", "codex", "gemini", "aider", "opencode", "pi", "grok", "custom"];
/// Providers whose model names are the user's own and may be private: sent as these words instead.
const PRIVATE_MODELS: &[(&str, &str)] =
    &[("openai-compatible", "custom"), ("ollama", "local"), ("lmstudio", "local"), ("mlx", "local")];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    enabled: bool,
    install_id: String,
    /// The one-time in-app notice that analytics exist was shown.
    notice_shown: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { enabled: true, install_id: String::new(), notice_shown: false }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Event {
    id: String,
    session: String,
    name: String,
    ts: u64,
    #[serde(default)]
    props: Map<String, Value>,
}

#[derive(Default, Clone, Copy, Debug, PartialEq)]
struct Tokens {
    requests: u64,
    input: u64,
    output: u64,
    cached: u64,
}

struct Inner {
    settings: Settings,
    queue: Vec<Event>,
    /// Token counts since the last heartbeat, by (provider, model).
    tokens: BTreeMap<(String, String), Tokens>,
}

struct Telemetry {
    dir: PathBuf,
    session: String,
    started: SystemTime,
    url: String,
    /// Debug builds only send when MAURF_TELEMETRY=1, so development never counts.
    allowed: bool,
    inner: Mutex<Inner>,
}

static STATE: OnceLock<Telemetry> = OnceLock::new();

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    if getrandom::fill(&mut buf).is_err() {
        // Unique enough for an event id; install ids are only made once, after this works.
        let n = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        return format!("{n:0width$x}", width = bytes * 2).chars().take(bytes * 2).collect();
    }
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn read_json<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_json<T: Serialize>(path: &Path, value: &T) {
    let Ok(bytes) = serde_json::to_vec(value) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = crate::modules::fs::file::write_atomic(path, &bytes);
}

/// One property from a fixed list, or `fallback` for anything else.
fn pick(value: Option<&Value>, allowed: &[&str], fallback: Option<&'static str>) -> Option<Value> {
    let s = value.and_then(Value::as_str).unwrap_or("");
    let lower = s.to_ascii_lowercase();
    let lower = lower.strip_prefix("builtin:").unwrap_or(&lower);
    if let Some(hit) = allowed.iter().find(|a| **a == lower) {
        return Some(Value::from(*hit));
    }
    fallback.filter(|_| !s.is_empty()).map(Value::from)
}

fn count(value: Option<&Value>, max: u64) -> Option<Value> {
    value.and_then(Value::as_u64).map(|n| Value::from(n.min(max)))
}

/// The event as it may be sent: a known name, and only known properties with
/// values from fixed lists or bounded counts. None for an unknown event.
fn sanitize(name: &str, props: &Map<String, Value>) -> Option<Map<String, Value>> {
    let mut out = Map::new();
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(v) = value {
            out.insert(key.to_string(), v);
        }
    };
    match name {
        "app_started" | "heartbeat" => {}
        "app_closed" => put("duration", count(props.get("duration"), 30 * 24 * 3600)),
        "agent_run" => {
            put("mode", pick(props.get("mode"), &["ask", "plan", "agent", "debug"], None));
            put("role", pick(props.get("role"), ROLES, Some("custom")));
        }
        "specialist_picked" => put("role", pick(props.get("role"), ROLES, Some("custom"))),
        "firmware_tool" => put("tool", pick(props.get("tool"), &["verify", "upload", "serial_monitor"], None)),
        "diff_review" => {
            put("action", pick(props.get("action"), &["accept", "reject"], None));
            put("files", count(props.get("files"), 1000));
        }
        "cli_agent_started" => put("agent", pick(props.get("agent"), CLI_AGENTS, Some("custom"))),
        _ => return None,
    }
    Some(out)
}

/// A model name as it may be sent: the user's own endpoints and local models
/// become "custom" / "local"; anything unusual becomes "other".
fn model_name(provider: &str, model: &str, local: bool) -> (String, String) {
    let slug = |s: &str, max: usize| {
        !s.is_empty()
            && s.len() <= max
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:/@+-".contains(&b))
    };
    let provider = provider.to_ascii_lowercase();
    let provider = if !provider.is_empty() && provider.len() <= 24 && provider.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        provider
    } else {
        "other".into()
    };
    if let Some((_, word)) = PRIVATE_MODELS.iter().find(|(p, _)| *p == provider) {
        return (provider, (*word).into());
    }
    if local {
        return (provider, "local".into());
    }
    let model = if slug(model, 96) { model.to_string() } else { "other".into() };
    (provider, model)
}

impl Telemetry {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn active(&self, inner: &Inner) -> bool {
        self.allowed && inner.settings.enabled
    }

    fn push(&self, inner: &mut Inner, name: &str, props: Map<String, Value>) {
        if !self.active(inner) {
            return;
        }
        inner.queue.push(Event {
            id: random_hex(16),
            session: self.session.clone(),
            name: name.into(),
            ts: now_secs(),
            props,
        });
        let over = inner.queue.len().saturating_sub(MAX_QUEUE);
        inner.queue.drain(..over);
    }

    /// Token counts become one `tokens` event per model.
    fn take_tokens(&self, inner: &mut Inner) {
        let tokens = std::mem::take(&mut inner.tokens);
        for ((provider, model), t) in tokens {
            let mut props = Map::new();
            props.insert("provider".into(), provider.into());
            props.insert("model".into(), model.into());
            props.insert("requests".into(), t.requests.into());
            props.insert("input".into(), t.input.into());
            props.insert("output".into(), t.output.into());
            props.insert("cached".into(), t.cached.into());
            self.push(inner, "tokens", props);
        }
    }

    fn save_queue(&self, inner: &Inner) {
        write_json(&self.dir.join(QUEUE_FILE), &inner.queue);
    }

    fn save_settings(&self, inner: &Inner) {
        write_json(&self.dir.join(SETTINGS_FILE), &inner.settings);
    }

    fn envelope(&self, inner: &Inner, events: &[Event]) -> Value {
        json!({
            "v": 1,
            "install": inner.settings.install_id,
            "app": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "osVersion": os_version(),
            "arch": std::env::consts::ARCH,
            "events": events,
        })
    }
}

/// The OS release, coarse: macOS and Linux kernels by major number, Windows as 10 or 11.
fn os_version() -> String {
    let full = tauri_plugin_os::version().to_string();
    let mut parts = full.split('.').filter_map(|p| p.parse::<u64>().ok());
    let major = parts.next().unwrap_or(0);
    if cfg!(windows) {
        let build = full.split('.').nth(2).and_then(|b| b.parse::<u64>().ok()).unwrap_or(0);
        return if build >= 22000 { "11".into() } else { major.to_string() };
    }
    if major == 0 { String::new() } else { major.to_string() }
}

fn endpoint() -> String {
    let url = std::env::var("MAURF_TELEMETRY_URL")
        .ok()
        .or_else(|| option_env!("MAURF_TELEMETRY_URL").map(str::to_string))
        .unwrap_or_else(|| DEFAULT_URL.into());
    // Only HTTPS, or a local test server.
    if url.starts_with("https://") || url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost") {
        url
    } else {
        DEFAULT_URL.into()
    }
}

/// Loads the settings and queue, records the launch and starts the sender.
pub fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let mut settings: Settings = read_json(&dir.join(SETTINGS_FILE));
    let fresh = !valid_id(&settings.install_id);
    if fresh {
        settings.install_id = random_hex(16);
    }
    let queue: Vec<Event> = if settings.enabled { read_json(&dir.join(QUEUE_FILE)) } else { Vec::new() };
    let telemetry = Telemetry {
        dir,
        session: random_hex(16),
        started: SystemTime::now(),
        url: endpoint(),
        allowed: !cfg!(debug_assertions) || std::env::var("MAURF_TELEMETRY").as_deref() == Ok("1"),
        inner: Mutex::new(Inner { settings, queue, tokens: BTreeMap::new() }),
    };
    {
        let mut inner = telemetry.lock();
        if fresh {
            telemetry.save_settings(&inner);
        }
        telemetry.push(&mut inner, "app_started", Map::new());
    }
    if STATE.set(telemetry).is_err() {
        return;
    }
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(FIRST_SEND).await;
        let client = {
            crate::modules::net::ensure_crypto_provider();
            match reqwest::Client::builder()
                .timeout(TIMEOUT)
                .user_agent(concat!("Maurf/", env!("CARGO_PKG_VERSION")))
                .build()
            {
                Ok(client) => client,
                Err(_) => return,
            }
        };
        loop {
            send(&client).await;
            tokio::time::sleep(HEARTBEAT).await;
            if let Some(t) = STATE.get() {
                let mut inner = t.lock();
                t.push(&mut inner, "heartbeat", Map::new());
                t.take_tokens(&mut inner);
            }
        }
    });
}

/// Sends the queue in batches. Anything not delivered stays for the next heartbeat.
async fn send(client: &reqwest::Client) {
    let Some(t) = STATE.get() else { return };
    for _ in 0..MAX_BATCHES {
        let (body, sent) = {
            let inner = t.lock();
            if !t.active(&inner) || inner.queue.is_empty() {
                t.save_queue(&inner);
                return;
            }
            let batch = &inner.queue[..inner.queue.len().min(BATCH)];
            (t.envelope(&inner, batch), batch.iter().map(|e| e.id.clone()).collect::<Vec<_>>())
        };
        let status = match client.post(&t.url).json(&body).send().await {
            Ok(response) => response.status(),
            Err(_) => break,
        };
        // Delivered, or refused as invalid (retrying it would never succeed).
        let done = status.is_success() || (status.is_client_error() && status.as_u16() != 429);
        if !done {
            break;
        }
        let mut inner = t.lock();
        inner.queue.retain(|e| !sent.contains(&e.id));
    }
    if let Some(t) = STATE.get() {
        t.save_queue(&t.lock());
    }
}

/// A feature was used. Unknown names are dropped; properties are cut down to fixed lists.
pub fn track(name: &str, props: &Map<String, Value>) {
    let Some(t) = STATE.get() else { return };
    let Some(props) = sanitize(name, props) else { return };
    let mut inner = t.lock();
    t.push(&mut inner, name, props);
}

/// `track` with one property, for Rust callers.
pub fn track_one(name: &str, key: &str, value: &str) {
    let mut props = Map::new();
    props.insert(key.into(), value.into());
    track(name, &props);
}

/// One model request's tokens (usage.rs), summed per model until the next heartbeat.
pub fn record_tokens(provider: &str, model: &str, local: bool, input: u64, output: u64, cached: u64) {
    let Some(t) = STATE.get() else { return };
    let mut inner = t.lock();
    if !t.active(&inner) {
        return;
    }
    let entry = inner.tokens.entry(model_name(provider, model, local)).or_default();
    entry.requests += 1;
    entry.input += input;
    entry.output += output;
    entry.cached += cached;
}

/// The app is quitting: no network now; the close is kept on disk and sent at the next launch.
pub fn on_exit() {
    let Some(t) = STATE.get() else { return };
    let mut inner = t.lock();
    let duration = t.started.elapsed().map_or(0, |d| d.as_secs());
    let mut props = Map::new();
    props.insert("duration".into(), duration.into());
    t.take_tokens(&mut inner);
    t.push(&mut inner, "app_closed", props);
    t.save_queue(&inner);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    enabled: bool,
    notice_shown: bool,
}

#[tauri::command]
pub fn telemetry_settings() -> View {
    STATE.get().map_or(View { enabled: false, notice_shown: true }, |t| {
        let inner = t.lock();
        View { enabled: inner.settings.enabled, notice_shown: inner.settings.notice_shown }
    })
}

/// Off stops sending at once and deletes what was waiting to be sent.
#[tauri::command]
pub fn telemetry_set_enabled(enabled: bool) {
    let Some(t) = STATE.get() else { return };
    let mut inner = t.lock();
    inner.settings.enabled = enabled;
    if !enabled {
        inner.queue.clear();
        inner.tokens.clear();
        let _ = std::fs::remove_file(t.dir.join(QUEUE_FILE));
    }
    t.save_settings(&inner);
}

#[tauri::command]
pub fn telemetry_notice_seen() {
    let Some(t) = STATE.get() else { return };
    let mut inner = t.lock();
    inner.settings.notice_shown = true;
    t.save_settings(&inner);
}

#[tauri::command]
pub fn telemetry_track(name: String, props: Option<Map<String, Value>>) {
    track(&name, &props.unwrap_or_default());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn props(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn unknown_events_and_properties_never_pass() {
        assert_eq!(sanitize("prompt_text", &props(json!({"text": "secret"}))), None);
        let out = sanitize("agent_run", &props(json!({"mode": "agent", "role": "builtin:coder", "prompt": "x"}))).unwrap();
        assert_eq!(Value::Object(out), json!({"mode": "agent", "role": "coder"}));
    }

    #[test]
    fn free_text_becomes_a_fixed_word() {
        let out = sanitize("agent_run", &props(json!({"mode": "rm -rf", "role": "/home/me/secret-project"}))).unwrap();
        assert_eq!(Value::Object(out), json!({"role": "custom"}));
        let out = sanitize("cli_agent_started", &props(json!({"agent": "my-private-tool --key abc"}))).unwrap();
        assert_eq!(Value::Object(out), json!({"agent": "custom"}));
        let out = sanitize("diff_review", &props(json!({"action": "accept", "files": 99999}))).unwrap();
        assert_eq!(Value::Object(out), json!({"action": "accept", "files": 1000}));
    }

    #[test]
    fn private_model_names_stay_on_the_computer() {
        assert_eq!(model_name("openai-compatible", "acme-internal-ft", false), ("openai-compatible".into(), "custom".into()));
        assert_eq!(model_name("ollama", "llama3:8b", true), ("ollama".into(), "local".into()));
        assert_eq!(model_name("anthropic", "claude-sonnet-4-5", false), ("anthropic".into(), "claude-sonnet-4-5".into()));
        assert_eq!(model_name("openrouter", "vendor/model name with spaces", false).1, "other");
    }

    #[test]
    fn ids_are_32_lowercase_hex() {
        let id = random_hex(16);
        assert!(valid_id(&id), "{id}");
        assert!(!valid_id("ABC"));
    }
}
