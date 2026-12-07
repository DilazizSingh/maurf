//! What each model can do, and how Maurf talks to it.
//!
//! `caps` answers from three layers, best first: what the user set in Settings,
//! what the provider's own model list says (`ai_providers::catalog`, kept for a
//! day), and the built-in table (`models.toml`). `adapters` turns the answer
//! into a prompt, tool format and parameters for that kind of model, and
//! `routing` picks a model for a request when the user leaves that to Maurf.
//!
//! The provider layer reads this for every request, so a capability only has to
//! be right here.

mod adapters;
pub mod judge;
pub mod routing;
pub mod scores;
mod tasks;

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Once, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use regex::{Regex, RegexSet};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::modules::ai_providers::{catalog, Target};
use crate::modules::fs::{blocking, file::write_atomic};
use crate::modules::net;

pub use adapters::adapt;

const OVERRIDES: &str = "model-overrides.json";
const FETCHED: &str = "model-capabilities.json";
const CHANGED: &str = "maurf:models-changed";
/// Model lists change every few days at most.
const FRESH: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    /// Built for code, not merely good at it.
    Coding,
    General,
    Reasoning,
    Fast,
}

/// How long a model may think. `Off` is the least it accepts.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    Off,
    Low,
    Medium,
    High,
}

impl Effort {
    /// The name most providers use.
    pub fn name(self) -> &'static str {
        match self {
            Self::Off => "none",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }
}

/// What one source says about a model. Absent means it doesn't say.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Known {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vision: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub streaming: Option<bool>,
    /// Whether it takes sampling settings at all.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<Category>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub efforts: Option<Vec<Effort>>,
    /// What the model does when no effort is sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<Effort>,
    /// Billions of parameters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
}

impl Known {
    /// Takes from `other` what is still unknown.
    fn fill(&mut self, other: &Known) {
        self.context_window = self.context_window.or(other.context_window);
        self.max_output = self.max_output.or(other.max_output);
        self.tools = self.tools.or(other.tools);
        self.vision = self.vision.or(other.vision);
        self.reasoning = self.reasoning.or(other.reasoning);
        self.streaming = self.streaming.or(other.streaming);
        self.temperature = self.temperature.or(other.temperature);
        self.category = self.category.or(other.category);
        self.default_effort = self.default_effort.or(other.default_effort);
        self.size = self.size.or(other.size);
        if self.efforts.is_none() {
            self.efforts.clone_from(&other.efforts);
        }
    }
}

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Caps {
    pub context_window: u64,
    pub max_output: Option<u64>,
    pub tools: bool,
    pub vision: bool,
    pub reasoning: bool,
    pub streaming: bool,
    pub temperature: bool,
    pub category: Category,
    /// What the effort control offers, lowest first; empty when it can't be
    /// changed.
    pub efforts: Vec<Effort>,
    pub default_effort: Option<Effort>,
    /// The output limit the user set, which is sent; `max_output` is only known.
    pub output_limit: Option<u64>,
    /// Runs on this computer or the user's own network.
    pub local: bool,
    /// Known not to take images, rather than not known to.
    #[serde(skip)]
    pub blind: bool,
    #[serde(skip)]
    pub size: Option<f64>,
}

impl Caps {
    /// The closest to `asked` that the model can do.
    pub fn nearest(&self, asked: Effort) -> Option<Effort> {
        self.efforts.iter().rfind(|e| **e <= asked).or(self.efforts.first()).copied()
    }

    /// Whether a request with this effort makes the model think.
    pub fn thinks(&self, effort: Option<Effort>) -> bool {
        self.reasoning && effort.or(self.default_effort) != Some(Effort::Off)
    }
}

/// Which model is meant: ids repeat across providers and servers.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelRef {
    pub provider: String,
    pub model: String,
    /// Only for servers the user runs or picks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    /// The window from the model's own settings, when it has them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
}

impl ModelRef {
    /// Who serves it. Two servers can offer different models under one name.
    fn source(&self) -> String {
        let url = self.base_url.as_deref().and_then(|b| reqwest::Url::parse(b.trim()).ok());
        match url.as_ref().and_then(|u| Some((u.host_str()?, u.port_or_known_default()?))) {
            Some((host, port)) => format!("{} {host}:{port}", self.provider),
            None => self.provider.clone(),
        }
    }

    fn key(&self) -> String {
        format!("{} {}", self.source(), self.model)
    }

    fn is_local(&self) -> bool {
        // Ollama passes these on to its own cloud.
        let passed_on = self.provider == "ollama" && (self.model.ends_with("-cloud") || self.model.ends_with(":cloud"));
        let url = self.base_url.as_deref().and_then(|b| reqwest::Url::parse(b.trim()).ok());
        !passed_on && url.is_some_and(|url| net::on_own_network(&url))
    }

    /// The id without its vendor, lower case: `Qwen/Qwen3-Coder` is
    /// `qwen3-coder`.
    fn short(&self) -> String {
        self.model.rsplit('/').next().unwrap_or_default().to_lowercase()
    }
}

/// Billions of parameters from a model's name: `qwen3:8b`, `mixtral-8x7b`. The
/// active part of a mixture (`30b-a3b`) is not its size.
fn size_in(name: &str) -> Option<f64> {
    static SIZE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:^|[^a-z0-9.])e?(?:(\d+)x)?(\d+(?:\.\d+)?)b(?:[^a-z0-9]|$)").expect("size pattern"));
    let found = SIZE.captures(name)?;
    let experts = found.get(1).map_or(Some(1.0), |n| n.as_str().parse().ok())?;
    Some(experts * found[2].parse::<f64>().ok()?)
}

#[derive(Deserialize)]
struct Line {
    #[serde(rename = "match")]
    pattern: String,
    #[serde(default)]
    provider: Vec<String>,
    #[serde(flatten)]
    known: Known,
}

#[derive(Deserialize)]
struct Table {
    models: Vec<Line>,
    autocomplete: Vec<String>,
}

static TABLE: LazyLock<(Table, RegexSet)> = LazyLock::new(|| {
    let table: Table = toml::from_str(include_str!("models.toml")).expect("built-in model table");
    let patterns = RegexSet::new(table.models.iter().map(|m| &m.pattern)).expect("model patterns");
    (table, patterns)
});

/// One provider's model list.
#[derive(Serialize, Deserialize, Clone, Default)]
struct Fetched {
    /// Unix seconds.
    at: u64,
    models: HashMap<String, Known>,
}

#[derive(Default)]
struct Registry {
    overrides: BTreeMap<String, Known>,
    fetched: HashMap<String, Fetched>,
}

static REGISTRY: LazyLock<RwLock<Registry>> = LazyLock::new(RwLock::default);

fn read() -> std::sync::RwLockReadGuard<'static, Registry> {
    REGISTRY.read().unwrap_or_else(|e| e.into_inner())
}

fn write() -> std::sync::RwLockWriteGuard<'static, Registry> {
    REGISTRY.write().unwrap_or_else(|e| e.into_inner())
}

impl Registry {
    fn caps(&self, model: &ModelRef, with_overrides: bool) -> Caps {
        let set = self.overrides.get(&model.key()).filter(|_| with_overrides);
        let mut known = set.cloned().unwrap_or_default();
        let output_limit = known.max_output;
        let told_it_reasons = known.reasoning == Some(true);
        known.context_window = known.context_window.or(model.context_window);
        if let Some(listed) = self.fetched.get(&model.source()).and_then(|f| f.models.get(&model.model)) {
            known.fill(listed);
        }
        // These run models with a window of their own choosing, often a smaller one.
        let own_window = matches!(model.provider.as_str(), "ollama" | "lmstudio" | "mlx" | "nvidia");
        let window = known.context_window;
        let (table, patterns) = &*TABLE;
        for at in &patterns.matches(&model.short()) {
            let line = &table.models[at];
            if line.provider.is_empty() || line.provider.contains(&model.provider) {
                known.fill(&line.known);
            }
        }
        if own_window {
            known.context_window = window;
        }
        let reasoning = known.reasoning.unwrap_or(false);
        let mut efforts = known.efforts.filter(|_| reasoning).unwrap_or_default();
        if efforts.is_empty() && told_it_reasons {
            efforts = vec![Effort::Low, Effort::Medium, Effort::High];
        }
        efforts.sort();
        let default_effort = known.default_effort.filter(|e| efforts.contains(e));
        Caps {
            context_window: known.context_window.unwrap_or(match model.provider.as_str() {
                "ollama" | "lmstudio" | "mlx" => 32_000,
                "openrouter" => 256_000,
                _ => 128_000,
            }),
            max_output: known.max_output,
            // The agent is built on tools, so only a clear no takes them away.
            tools: known.tools.unwrap_or(true),
            vision: known.vision.unwrap_or(false),
            reasoning,
            streaming: known.streaming.unwrap_or(true),
            temperature: known.temperature.unwrap_or(true),
            category: known.category.unwrap_or(Category::General),
            default_effort: default_effort.or_else(|| efforts.get(efforts.len() / 2).copied()),
            efforts,
            output_limit,
            local: model.is_local(),
            blind: known.vision == Some(false),
            size: known.size.or_else(|| size_in(&model.short())),
        }
    }
}

pub fn caps(model: &ModelRef) -> Caps {
    read().caps(model, true)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// A broken file is set aside rather than overwritten by the next change.
fn load_json<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    let Ok(text) = fs::read_to_string(path) else { return T::default() };
    serde_json::from_str(&text).unwrap_or_else(|_| {
        let _ = fs::rename(path, path.with_extension("json.bak"));
        T::default()
    })
}

fn save_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let text = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    write_atomic(path, &text).map_err(|e| e.to_string())
}

fn overrides_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join(OVERRIDES))
}

fn fetched_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_cache_dir().map_err(|e| e.to_string())?.join(FETCHED))
}

/// Reads the saved files once, before anything asks about a model.
pub fn ensure_loaded(app: &AppHandle) {
    static LOADED: Once = Once::new();
    LOADED.call_once(|| {
        let overrides = overrides_file(app).map(|p| load_json(&p)).unwrap_or_default();
        let fetched = fetched_file(app).map(|p| load_json(&p)).unwrap_or_default();
        *write() = Registry { overrides, fetched };
        if let Ok(dir) = app.path().app_config_dir() {
            adapters::reload(&dir);
        }
    });
}

#[tauri::command]
pub async fn ai_models_resolve(app: AppHandle, models: Vec<ModelRef>) -> Result<Vec<Caps>, String> {
    blocking(move || {
        ensure_loaded(&app);
        let registry = read();
        Ok(models.iter().map(|m| registry.caps(m, true)).collect())
    })
    .await
}

#[derive(Serialize)]
pub struct Detail {
    /// What the user set.
    set: Known,
    /// What Maurf would use without it.
    detected: Caps,
}

#[tauri::command]
pub async fn ai_model_detail(app: AppHandle, model: ModelRef) -> Result<Detail, String> {
    blocking(move || {
        ensure_loaded(&app);
        let registry = read();
        let set = registry.overrides.get(&model.key()).cloned().unwrap_or_default();
        Ok(Detail { set, detected: registry.caps(&model, false) })
    })
    .await
}

/// Saves what the user set for a model; nothing set goes back to what is
/// detected.
#[tauri::command]
pub async fn ai_model_override(app: AppHandle, model: ModelRef, set: Known) -> Result<(), String> {
    if set.context_window.is_some_and(|n| n < 1_000) || set.max_output == Some(0) {
        return Err("That limit is too small to work with.".into());
    }
    blocking(move || {
        ensure_loaded(&app);
        let mut registry = write();
        let mut next = registry.overrides.clone();
        if set == Known::default() {
            next.remove(&model.key());
        } else {
            next.insert(model.key(), set);
        }
        save_json(&overrides_file(&app)?, &next)?;
        registry.overrides = next;
        drop(registry);
        let _ = app.emit(CHANGED, ());
        Ok(())
    })
    .await
}

/// Asks the connected providers what their models can do. A provider that
/// doesn't answer is skipped: the table still does.
#[tauri::command]
pub async fn ai_models_refresh(app: AppHandle, targets: Vec<Target>) -> Result<(), String> {
    let loading = app.clone();
    blocking(move || {
        ensure_loaded(&loading);
        Ok(())
    })
    .await?;
    let due = |target: &&Target| {
        let model = target.model_ref();
        // A local server's models change whenever the user loads another one.
        let local = model.base_url.is_some();
        let age = read().fetched.get(&model.source()).map(|f| now().saturating_sub(f.at));
        local || age.is_none_or(|age| age > FRESH.as_secs())
    };
    let asked = targets.iter().filter(due).map(|target| async move {
        let list = tokio::time::timeout(Duration::from_secs(20), catalog::list(target)).await.ok().flatten();
        Some((target.model_ref().source(), list?))
    });
    let lists: Vec<_> = futures_util::future::join_all(asked).await.into_iter().flatten().collect();
    if lists.is_empty() {
        return Ok(());
    }
    blocking(move || {
        let fetched = {
            let mut registry = write();
            for (source, models) in lists {
                let entry = registry.fetched.entry(source).or_default();
                // Ollama answers for one model at a time, so lists add up.
                entry.models.extend(models);
                entry.at = now();
            }
            registry.fetched.clone()
        };
        let _ = app.emit(CHANGED, ());
        save_json(&fetched_file(&app)?, &fetched)
    })
    .await
}

/// The fast model inline completion uses until the user picks one, from the
/// models that can run now.
fn autocomplete_for(connected: &[ModelRef], category: impl Fn(&ModelRef) -> Category) -> Option<ModelRef> {
    for (provider, model) in TABLE.0.autocomplete.iter().filter_map(|p| p.split_once('/')) {
        if connected.iter().any(|c| c.provider == provider) {
            return Some(ModelRef { provider: provider.into(), model: model.into(), ..Default::default() });
        }
    }
    let quick = connected.iter().find(|m| matches!(category(m), Category::Fast | Category::Coding));
    quick.or(connected.first()).cloned()
}

#[tauri::command]
pub async fn ai_autocomplete_model(app: AppHandle, connected: Vec<ModelRef>) -> Result<Option<ModelRef>, String> {
    blocking(move || {
        ensure_loaded(&app);
        Ok(autocomplete_for(&connected, |m| caps(m).category))
    })
    .await
}

#[derive(Serialize)]
pub struct Profile {
    caps: Caps,
    /// Maurf's instructions, in the form that suits this model.
    prompt: String,
}

#[tauri::command]
pub async fn ai_model_profile(app: AppHandle, model: ModelRef) -> Result<Profile, String> {
    blocking(move || {
        ensure_loaded(&app);
        let caps = caps(&model);
        Ok(Profile { prompt: adapters::prompt(&model, &caps), caps })
    })
    .await
}

/// Reads the adapter rules again after the user edited them.
#[tauri::command]
pub async fn ai_adapters_load(app: AppHandle) -> Result<adapters::Loaded, String> {
    blocking(move || {
        ensure_loaded(&app);
        let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
        Ok(adapters::reload(&dir))
    })
    .await
}

#[cfg(test)]
pub mod tests {
    use super::Category::*;
    use super::Effort::*;
    use super::*;

    pub fn model(provider: &str, id: &str) -> ModelRef {
        ModelRef { provider: provider.into(), model: id.into(), ..Default::default() }
    }

    fn table(provider: &str, id: &str) -> Caps {
        Registry::default().caps(&model(provider, id), true)
    }

    #[test]
    fn local_means_the_users_own_machines() {
        let at = |provider: &str, id: &str, base: &str| ModelRef { base_url: Some(base.into()), ..model(provider, id) }.is_local();
        for base in ["http://localhost:11434/v1", "http://127.0.0.1:1234", "http://[::1]:80/v1", "http://192.168.1.20:8000/v1", "http://studio.local/v1", "http://nas:8080"] {
            assert!(at("openai-compatible", "m", base), "{base}");
        }
        for base in ["https://api.example.com/v1", "http://8.8.8.8/v1", "http://localhost.example.com", "http://169.254.169.254", ""] {
            assert!(!at("openai-compatible", "m", base), "{base}");
        }
        assert!(!at("ollama", "gpt-oss:120b-cloud", "http://localhost:11434/v1"));
        assert!(!model("openai", "gpt-5.6").is_local());
    }

    #[test]
    fn the_table_knows_the_catalog() {
        for (provider, id, window, reasoning, category) in [
            ("openai", "gpt-6-astra", 1_050_000, true, Reasoning),
            ("openai", "gpt-5.6", 1_050_000, true, Reasoning),
            ("openai", "gpt-5.6-terra", 1_050_000, true, General),
            ("openai", "gpt-5.6-luna", 1_050_000, true, Fast),
            ("openai", "gpt-5.5-pro", 1_050_000, true, Reasoning),
            ("openai", "gpt-5.4-mini", 400_000, true, Fast),
            ("openai", "gpt-5.3-codex", 400_000, true, Coding),
            ("openai", "gpt-4.1-mini", 1_047_576, false, Fast),
            ("anthropic", "claude-fable-5", 1_000_000, true, Reasoning),
            ("anthropic", "claude-sonnet-5", 1_000_000, true, General),
            ("anthropic", "claude-opus-4-7", 1_000_000, true, Reasoning),
            ("anthropic", "claude-haiku-4-5", 200_000, true, Fast),
            ("google", "gemini-4-carbon", 1_048_576, true, Reasoning),
            ("google", "gemini-3.8-flash", 1_048_576, true, Fast),
            ("google", "gemma-4-31b-it", 262_144, true, General),
            ("xai", "grok-4.5", 500_000, true, Reasoning),
            ("xai", "grok-4.20-non-reasoning", 2_000_000, false, Fast),
            ("xai", "grok-build-0.1", 256_000, false, Coding),
            ("deepseek", "deepseek-v4-pro", 1_000_000, true, General),
            ("deepseek", "deepseek-flash", 1_000_000, true, Fast),
            ("mistral", "codestral-latest", 256_000, false, Coding),
            ("cerebras", "gpt-oss-120b", 131_072, true, Fast),
            ("groq", "qwen/qwen3.8-27b", 131_072, true, Fast),
            ("openrouter", "qwen/qwen3-coder-next", 256_000, false, Coding),
            ("openrouter", "moonshotai/kimi-k2.7-code", 256_000, true, Coding),
            ("nvidia", "minimaxai/minimax-m2.7", 128_000, true, General),
            // A local server picks its own window.
            ("ollama", "gpt-oss:20b", 32_000, true, General),
            ("ollama", "qwen2.5-coder:7b", 32_000, false, Coding),
            ("lmstudio", "deepseek-coder-v2-lite-instruct", 32_000, false, Coding),
            ("openrouter", "someone/unheard-of", 256_000, false, General),
        ] {
            let c = table(provider, id);
            assert_eq!((c.context_window, c.reasoning, c.category), (window, reasoning, category), "{id}");
            assert!(c.tools && c.streaming, "{id}");
        }
    }

    #[test]
    fn sampling_is_left_out_where_it_is_refused() {
        for id in [
            "claude-opus-4-7",
            "claude-opus-4-8",
            "claude-sonnet-5",
            "claude-opus-5-5",
            "claude-fable-5-2",
            "anthropic/claude-haiku-5.5",
            "gpt-5.4-nano",
            "gpt-5",
            "gpt-5.2-chat-latest",
            "o4-mini",
        ] {
            assert!(!table("openrouter", id).temperature, "{id}");
        }
        for id in [
            "claude-sonnet-4-6",
            "claude-haiku-4-5-20251001",
            "claude-opus-4-20250514",
            "claude-3-haiku-20240307",
            "claude-3-5-sonnet-20241022",
            "claude-3-7-sonnet-20250219",
            "gpt-4.1-mini",
            "grok-4.5",
            "kimi-k2",
        ] {
            assert!(table("openrouter", id).temperature, "{id}");
        }
    }

    #[test]
    fn efforts_follow_the_model() {
        let all = vec![Off, Low, Medium, High];
        for (id, efforts, default) in [
            ("claude-opus-5-5", all[1..].to_vec(), Some(Medium)),
            ("claude-opus-5", all.clone(), Some(High)),
            ("claude-opus-4.8", all.clone(), Some(High)),
            ("claude-sonnet-5-5", all.clone(), Some(High)),
            ("claude-fable-5-2", all[1..].to_vec(), Some(High)),
            ("claude-haiku-4-5", all.clone(), Some(Off)),
            ("claude-opus-4-20250514", all.clone(), Some(Off)),
            ("claude-3-haiku-20240307", vec![], None),
            ("gpt-5.4-mini", all.clone(), Some(Off)),
            ("gpt-5.5-pro", vec![Medium, High], Some(High)),
            ("gpt-6-astra", all[1..].to_vec(), Some(Medium)),
            ("gemini-3.1-pro-preview", all[1..].to_vec(), Some(High)),
            ("gemini-3-flash-preview", all.clone(), Some(High)),
            ("gemini-2.5-flash", all.clone(), Some(Medium)),
            ("gpt-4.1-mini", vec![], None),
        ] {
            let c = table("any", id);
            assert_eq!((c.efforts, c.default_effort), (efforts, default), "{id}");
        }
        let max = |id: &str| table("anthropic", id).max_output.unwrap();
        assert_eq!(max("claude-3-haiku-20240307"), 4_096);
        assert_eq!(max("claude-3-5-sonnet-20241022"), 8_192);
        assert_eq!(max("claude-opus-4-20250514"), 32_000);
        assert_eq!(max("claude-opus-4-5"), 64_000);
        assert_eq!(max("claude-opus-4-6"), 128_000);
    }

    #[test]
    fn sizes_come_from_the_name() {
        for (name, size) in [
            ("qwen2.5-coder:7b", Some(7.0)),
            ("llama-3.2-1b-instruct", Some(1.0)),
            ("qwen3:0.6b", Some(0.6)),
            ("mixtral-8x7b-instruct", Some(56.0)),
            ("nemotron-3.5-lightning-30b-a3b", Some(30.0)),
            ("mistral-large-4-1t-a52b", None),
            ("gemma3n:e4b", Some(4.0)),
            ("phi4:latest", None),
        ] {
            assert_eq!(size_in(name), size, "{name}");
        }
    }

    #[test]
    fn an_effort_the_model_lacks_becomes_the_closest() {
        assert_eq!(table("openai", "gpt-5.5-pro").nearest(Off), Some(Medium));
        assert_eq!(table("mistral", "mistral-small-latest").nearest(Medium), Some(Off));
        assert_eq!(table("openai", "gpt-4.1").nearest(High), None);
        assert!(table("openai", "gpt-5.6").thinks(None) && !table("openai", "gpt-5.4-mini").thinks(None));
    }

    #[test]
    fn the_user_wins_over_the_list_and_the_list_over_the_table() {
        let model = model("anthropic", "claude-opus-5-5");
        let mut registry = Registry::default();
        let listed = Known { context_window: Some(2_000_000), max_output: Some(200_000), ..Default::default() };
        registry.fetched.insert("anthropic".into(), Fetched { at: 0, models: [(model.model.clone(), listed)].into() });
        assert_eq!(registry.caps(&model, true).context_window, 2_000_000);
        let set = Known { context_window: Some(50_000), reasoning: Some(false), category: Some(Coding), ..Default::default() };
        registry.overrides.insert(model.key(), set);
        let c = registry.caps(&model, true);
        assert_eq!((c.context_window, c.max_output, c.category), (50_000, Some(200_000), Coding));
        assert!(!c.reasoning && c.efforts.is_empty() && c.output_limit.is_none());
        assert_eq!(registry.caps(&model, false).context_window, 2_000_000);
    }

    #[test]
    fn one_name_on_two_servers_is_two_models() {
        let at = |url: &str| ModelRef { base_url: Some(url.into()), ..model("openai-compatible", "m") };
        assert_ne!(at("http://localhost:1234/v1").key(), at("http://localhost:8000/v1").key());
        assert_eq!(at("http://localhost:1234/v1").key(), at(" http://localhost:1234/v1/ ").key());
        let mut registry = Registry::default();
        registry.overrides.insert(at("http://a/v1").key(), Known { reasoning: Some(true), ..Default::default() });
        // Told that it reasons, with nothing known about how much.
        assert_eq!(registry.caps(&at("http://a/v1"), true).efforts, [Low, Medium, High]);
        assert!(!registry.caps(&at("http://b/v1"), true).reasoning);
    }

    #[test]
    fn autocomplete_takes_a_fast_connected_model() {
        let pick = |refs: &[ModelRef]| autocomplete_for(refs, |m| table(&m.provider, &m.model).category).map(|m| m.model);
        assert_eq!(pick(&[model("anthropic", "claude-opus-5-5"), model("groq", "x")]).unwrap(), "openai/gpt-oss-20b");
        assert_eq!(pick(&[model("openrouter", "anthropic/claude-sonnet-5")]).unwrap(), "openai/gpt-5.4-nano");
        assert_eq!(pick(&[model("ollama", "llama3.3:70b"), model("lmstudio", "qwen2.5-coder-7b")]).unwrap(), "qwen2.5-coder-7b");
        assert_eq!(pick(&[model("ollama", "llama3.3:70b")]).unwrap(), "llama3.3:70b");
        assert_eq!(pick(&[]), None);
    }

    #[test]
    fn a_broken_file_is_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(OVERRIDES);
        let set = BTreeMap::from([("openai m".to_owned(), Known { vision: Some(true), ..Default::default() })]);
        save_json(&path, &set).unwrap();
        assert_eq!(load_json::<BTreeMap<String, Known>>(&path), set);
        fs::write(&path, "{ nope").unwrap();
        assert!(load_json::<BTreeMap<String, Known>>(&path).is_empty());
        assert_eq!(fs::read_to_string(path.with_extension("json.bak")).unwrap(), "{ nope");
    }
}
