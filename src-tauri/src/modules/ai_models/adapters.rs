//! Rules that fit the prompt, the tool format and the parameters to a kind of
//! model. They live in `<app config>/model-adapters.toml`, written from
//! `adapters.toml`, so changing how Maurf talks to a model family is an edit to
//! that file. A broken file never leaves the user without rules: the built-in
//! ones apply and the error is reported.

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, LazyLock, RwLock};

use globset::{Glob, GlobSet, GlobSetBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::{Caps, Category, ModelRef};
use crate::modules::ai_providers::call::Call;
use crate::modules::fs::file::write_atomic;

const FILE: &str = "model-adapters.toml";
/// Git may have checked the file out with CRLF.
static DEFAULTS: LazyLock<String> = LazyLock::new(|| include_str!("adapters.toml").replace("\r\n", "\n"));
static BUILT_IN: LazyLock<Arc<Adapters>> =
    LazyLock::new(|| Arc::new(parse(&DEFAULTS).expect("built-in adapters")));
static CURRENT: LazyLock<RwLock<Arc<Adapters>>> = LazyLock::new(|| RwLock::new(BUILT_IN.clone()));

const MARK: &str = "# Maurf's defaults, version ";
const NO_TOOLS: &str = "You have no tools with this model: you can't read files, edit them or run commands. \
    Work from what is in the conversation, and give changes and commands as code blocks for the user to apply.";

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum Tools {
    Full,
    Simple,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Rule {
    name: String,
    models: Vec<String>,
    providers: Vec<String>,
    category: Vec<Category>,
    max_size: Option<f64>,
    prompt: Option<String>,
    append: Option<String>,
    tools: Option<Tools>,
    temperature: Option<f64>,
    top_p: Option<f64>,
    #[serde(skip)]
    ids: GlobSet,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Adapters {
    #[serde(default)]
    prompts: HashMap<String, String>,
    #[serde(default)]
    rule: Vec<Rule>,
}

/// What all matching rules add up to.
#[derive(Default)]
struct Plan<'a> {
    prompt: Option<&'a str>,
    append: Vec<&'a str>,
    tools: Option<Tools>,
    temperature: Option<f64>,
    top_p: Option<f64>,
}

fn parse(text: &str) -> Result<Adapters, String> {
    let mut file: Adapters = toml::from_str(text).map_err(|e| e.to_string())?;
    for rule in &mut file.rule {
        let problem = |what: String| format!("rule {:?}: {what}", rule.name);
        let mut ids = GlobSetBuilder::new();
        for pattern in &rule.models {
            ids.add(Glob::new(&pattern.to_lowercase()).map_err(|e| problem(e.to_string()))?);
        }
        let ids = ids.build().map_err(|e| problem(e.to_string()))?;
        if let Some(name) = rule.prompt.as_deref().filter(|p| !matches!(*p, "full" | "compact") && !file.prompts.contains_key(*p)) {
            return Err(problem(format!("there is no prompt called {name:?}")));
        }
        if rule.temperature.is_some_and(|t| !(0.0..=2.0).contains(&t)) {
            return Err(problem("temperature goes from 0 to 2".into()));
        }
        if rule.top_p.is_some_and(|p| !(0.0..=1.0).contains(&p)) {
            return Err(problem("top_p goes from 0 to 1".into()));
        }
        rule.ids = ids;
    }
    Ok(file)
}

impl Adapters {
    fn plan(&self, model: &ModelRef, caps: &Caps) -> Plan<'_> {
        let (id, short) = (model.model.to_lowercase(), model.short());
        let mut plan = Plan::default();
        for rule in &self.rule {
            let fits = (rule.models.is_empty() || rule.ids.is_match(&short) || rule.ids.is_match(&id))
                && (rule.providers.is_empty() || rule.providers.contains(&model.provider))
                && (rule.category.is_empty() || rule.category.contains(&caps.category))
                && rule.max_size.is_none_or(|max| caps.size.is_some_and(|size| size <= max));
            if fits {
                plan.prompt = plan.prompt.or(rule.prompt.as_deref());
                plan.append.extend(rule.append.as_deref().map(str::trim));
                plan.tools = plan.tools.or(rule.tools);
                plan.temperature = plan.temperature.or(rule.temperature);
                plan.top_p = plan.top_p.or(rule.top_p);
            }
        }
        plan
    }

    /// A file without one of Maurf's own prompts gets the built-in text.
    fn prompt(&self, name: &str) -> &str {
        self.prompts.get(name).or_else(|| BUILT_IN.prompts.get(name)).map_or("", |p| p.trim())
    }

    fn instructions(&self, model: &ModelRef, caps: &Caps) -> String {
        let plan = self.plan(model, caps);
        let mut text = self.prompt(plan.prompt.unwrap_or("full")).to_owned();
        for extra in plan.append.into_iter().chain((!caps.tools).then_some(NO_TOOLS)) {
            text.push_str(if extra.starts_with("- ") { "\n" } else { "\n\n" });
            text.push_str(extra);
        }
        text
    }

    fn adapt(&self, model: &ModelRef, caps: &Caps, call: &mut Call) {
        let plan = self.plan(model, caps);
        if !caps.tools {
            call.tools.clear();
            call.tool_choice = None;
        }
        if plan.tools == Some(Tools::Simple) {
            for tool in &mut call.tools {
                tool.description = first_sentence(&tool.description);
                tool.input_schema = simple_schema(&tool.input_schema);
            }
        }
        if !caps.thinks(call.effort(caps)) {
            call.temperature = call.temperature.or(plan.temperature);
            call.top_p = call.top_p.or(plan.top_p);
        }
    }
}

fn current() -> Arc<Adapters> {
    CURRENT.read().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Maurf's instructions for a model.
pub fn prompt(model: &ModelRef, caps: &Caps) -> String {
    current().instructions(model, caps)
}

/// Fits a call's tools and parameters to the model. What the call or the user
/// already set stays.
pub fn adapt(model: &ModelRef, caps: &Caps, call: &mut Call) {
    current().adapt(model, caps, call);
}

fn first_sentence(text: &str) -> String {
    let text = text.trim();
    // "e.g. this" is not the end of one.
    let ends = |rest: &str| rest.starts_with('\n') || rest.strip_prefix(". ").is_some_and(|next| next.starts_with(char::is_uppercase));
    let end = text.match_indices(['.', '\n']).find(|(at, _)| ends(&text[*at..]));
    end.map_or(text, |(at, _)| &text[..at]).trim_end_matches('.').to_owned()
}

/// The parts of a JSON Schema that small models follow: no unions with null, no
/// formats or limits. The tool still checks its input against the whole schema.
fn simple_schema(schema: &Value) -> Value {
    let options = schema["anyOf"].as_array().or(schema["oneOf"].as_array());
    if let Some(only) = options.and_then(|o| o.iter().find(|o| o["type"] != "null")) {
        let mut simple = simple_schema(only);
        if let Some(text) = schema["description"].as_str() {
            simple["description"] = first_sentence(text).into();
        }
        return simple;
    }
    let mut out = Map::new();
    for key in ["type", "enum", "required"] {
        if !schema[key].is_null() {
            out.insert(key.into(), schema[key].clone());
        }
    }
    if let Some(kind) = schema["type"].as_array().and_then(|t| t.iter().find(|t| *t != "null")) {
        out.insert("type".into(), kind.clone());
    }
    if let Some(value) = schema.get("const") {
        out.insert("enum".into(), json!([value]));
    }
    if let Some(text) = schema["description"].as_str() {
        out.insert("description".into(), first_sentence(text).into());
    }
    if let Some(properties) = schema["properties"].as_object() {
        let properties: Map<_, _> = properties.iter().map(|(name, p)| (name.clone(), simple_schema(p))).collect();
        out.insert("properties".into(), properties.into());
    }
    if schema["items"].is_object() {
        out.insert("items".into(), simple_schema(&schema["items"]));
    }
    out.into()
}

#[derive(Serialize, Debug)]
pub struct Loaded {
    /// The file to edit.
    path: String,
    /// Why the file was not used (the built-in rules apply instead).
    error: Option<String>,
}

fn version(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().take(6).map(|b| format!("{b:02x}")).collect()
}

/// The defaults under a line that tells them from a file the user changed.
fn marked(text: &str) -> String {
    format!("{MARK}{}\n{text}", version(text))
}

fn untouched(file: &str) -> bool {
    let Some((mark, text)) = file.strip_prefix(MARK).and_then(|rest| rest.split_once('\n')) else { return false };
    mark == version(text)
}

fn load(dir: &Path) -> (Arc<Adapters>, Loaded) {
    let path = dir.join(FILE);
    let shown = path.to_string_lossy().into_owned();
    let defaults = marked(&DEFAULTS);
    let found = fs::read_to_string(&path);
    let missing = found.as_ref().is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
    if missing || found.as_ref().is_ok_and(|text| untouched(text) && *text != defaults) {
        let written = fs::create_dir_all(dir).map_err(|e| e.to_string()).and_then(|_| write_atomic(&path, defaults.as_bytes()).map_err(|e| e.to_string()));
        let error = written.err().map(|e| format!("could not write {FILE}: {e}"));
        return (BUILT_IN.clone(), Loaded { path: shown, error });
    }
    match found.map_err(|e| e.to_string()).and_then(|text| parse(&text.replace("\r\n", "\n"))) {
        Ok(adapters) => (Arc::new(adapters), Loaded { path: shown, error: None }),
        Err(e) => (BUILT_IN.clone(), Loaded { path: shown, error: Some(format!("{FILE}: {e}. Using the built-in rules.")) }),
    }
}

pub fn reload(dir: &Path) -> Loaded {
    let (adapters, loaded) = load(dir);
    *CURRENT.write().unwrap_or_else(|e| e.into_inner()) = adapters;
    loaded
}

#[cfg(test)]
mod tests {
    use super::super::tests::model;
    use super::super::{Effort, Registry};
    use super::*;

    fn caps(model: &ModelRef) -> Caps {
        Registry::default().caps(model, true)
    }

    fn instructions(provider: &str, id: &str) -> String {
        let model = model(provider, id);
        BUILT_IN.instructions(&model, &caps(&model))
    }

    #[test]
    fn each_family_gets_its_prompt() {
        let full = BUILT_IN.prompt("full");
        let compact = BUILT_IN.prompt("compact");
        assert!(full.starts_with("You are Maurf") && full.len() > 3 * compact.len());
        assert_eq!(instructions("anthropic", "claude-opus-5-5"), full);
        assert_eq!(instructions("anthropic", "claude-haiku-4-5"), compact);
        assert_eq!(instructions("groq", "llama-3.3-70b-versatile"), compact);
        assert_eq!(instructions("ollama", "llama3.3:70b"), full);
        let small = instructions("ollama", "qwen2.5-coder:7b");
        assert!(small.starts_with(compact) && small.contains("one tool at a time"));
        let gpt = instructions("openai", "gpt-5.6");
        assert!(gpt.starts_with(full) && gpt.contains("nested lists"));
    }

    #[test]
    fn small_local_models_get_simple_tools_and_coding_models_a_low_temperature() {
        let schema = json!({
            "$schema": "x", "type": "object", "additionalProperties": false, "required": ["path"],
            "properties": {
                "path": { "type": "string", "minLength": 1, "description": "File to read, e.g. src/a.rs. Relative to the cwd." },
                "limit": { "anyOf": [{ "type": "integer", "maximum": 9 }, { "type": "null" }], "description": "Lines." },
                "modes": { "type": "array", "items": { "const": "x", "type": "string" } },
            },
        });
        let call = |id: &str, provider: &str, options: Value| {
            let mut call: Call = serde_json::from_value(json!({
                "tools": [{ "name": "read_file", "description": "Reads a file.\nLong story.", "inputSchema": schema }],
                "providerOptions": options,
            }))
            .unwrap();
            let model = model(provider, id);
            BUILT_IN.adapt(&model, &caps(&model), &mut call);
            call
        };
        let small = call("qwen2.5-coder:7b", "ollama", Value::Null);
        assert_eq!(small.tools[0].description, "Reads a file");
        assert_eq!(
            small.tools[0].input_schema,
            json!({ "type": "object", "required": ["path"], "properties": {
                "path": { "type": "string", "description": "File to read, e.g. src/a.rs" },
                "limit": { "type": "integer", "description": "Lines" },
                "modes": { "type": "array", "items": { "type": "string", "enum": ["x"] } },
            } })
        );
        assert_eq!(small.temperature, Some(0.2));
        let large = call("claude-sonnet-5", "anthropic", Value::Null);
        assert_eq!((&large.tools[0].input_schema, large.temperature), (&schema, None));
        // Thinking models are left at their own temperature.
        assert_eq!(call("moonshotai/kimi-k2.7-code", "openrouter", Value::Null).temperature, None);
    }

    #[test]
    fn a_model_without_tools_is_told_so() {
        let model = model("ollama", "phi4:14b");
        let caps = Caps { tools: false, ..caps(&model) };
        let mut call: Call = serde_json::from_value(json!({ "tools": [{ "name": "a" }], "toolChoice": { "type": "auto" } })).unwrap();
        BUILT_IN.adapt(&model, &caps, &mut call);
        assert!(call.tools.is_empty() && call.tool_choice.is_none());
        assert!(BUILT_IN.instructions(&model, &caps).ends_with(NO_TOOLS));
        assert!(!caps.thinks(Some(Effort::Off)));
    }

    #[test]
    fn the_file_follows_updates_until_it_is_edited() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        assert!(load(dir.path()).1.error.is_none());
        assert_eq!(fs::read_to_string(&path).unwrap(), marked(&DEFAULTS));
        // An older version's defaults.
        fs::write(&path, marked("[prompts]\nfull = 'old'\n")).unwrap();
        load(dir.path());
        assert_eq!(fs::read_to_string(&path).unwrap(), marked(&DEFAULTS));
        let edited = format!("{MARK}0\r\n[prompts]\r\nfull = 'mine'\r\n[[rule]]\r\nmodels = ['gpt-*']\r\nprompt = 'compact'\r\n");
        fs::write(&path, &edited).unwrap();
        let (mine, loaded) = load(dir.path());
        assert!(loaded.error.is_none(), "{:?}", loaded.error);
        assert_eq!(fs::read_to_string(&path).unwrap(), edited);
        let gpt = model("openai", "gpt-5.6");
        assert_eq!(mine.instructions(&gpt, &caps(&gpt)), BUILT_IN.prompt("compact"));
        let opus = model("anthropic", "claude-opus-5-5");
        assert_eq!(mine.instructions(&opus, &caps(&opus)), "mine");
        for broken in ["nope", "[[rule]]\nprompt = 'missing'", "[[rule]]\ntemperature = 3", "[[rule]]\ntypo = 1", "[[rule]]\nmodels = ['a[']"] {
            fs::write(&path, broken).unwrap();
            let (rules, loaded) = load(dir.path());
            assert!(loaded.error.unwrap().contains("built-in"), "{broken}");
            assert_eq!(rules.rule.len(), BUILT_IN.rule.len());
            assert_eq!(fs::read_to_string(&path).unwrap(), broken);
        }
    }
}
