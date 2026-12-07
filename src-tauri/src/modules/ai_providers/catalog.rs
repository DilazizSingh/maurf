//! What providers say about their own models. Every list has its own shape, so
//! one reader takes each fact from wherever it may be.

use std::collections::HashMap;

use reqwest::Url;
use serde_json::{json, Value};

use super::{net, read_up_to, Target};
use crate::modules::ai_models::{Effort, Known};

const MAX_LIST_BYTES: usize = 16 * 1024 * 1024;
/// Ollama starts a model with far less than it can take, unless told otherwise.
const OLLAMA_WINDOW: u64 = 32_000;

/// `None` when the provider's list says no more than names, or can't be had.
pub async fn list(target: &Target) -> Option<HashMap<String, Known>> {
    let provider = target.provider().ok()?;
    let base = target.base(provider).ok()?;
    let ask = async |path: &str, query: Option<&str>, body: Option<Value>| -> Option<Value> {
        let mut url = base.clone();
        url.set_path(path);
        url.set_query(query.or(base.query()));
        let method = if body.is_some() { "POST" } else { "GET" };
        let body = body.map(|b| b.to_string().into());
        let response = net::send(method, url, target.all_headers(provider), body, target.reach()).await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        serde_json::from_slice(&read_up_to(response, MAX_LIST_BYTES).await).ok()
    };
    let models = models_path(&provider.url(&base, "m"))?;
    let list = match target.provider.as_str() {
        "openrouter" | "groq" | "mistral" | "openai-compatible" => ask(&models, None, None).await?,
        "anthropic" => ask(&models, Some("limit=1000"), None).await?,
        "google" => ask(&models, Some("pageSize=1000"), None).await?,
        "xai" => ask("/v1/language-models", None, None).await?,
        "lmstudio" => ask("/api/v0/models", None, None).await?,
        "ollama" => {
            let shown = ask("/api/show", None, Some(json!({ "model": target.model }))).await?;
            return Some(HashMap::from([(target.model.clone(), ollama(&target.model, &shown))]));
        }
        _ => return None,
    };
    let known: HashMap<_, _> = read(&list).filter(|(_, known)| *known != Known::default()).collect();
    (!known.is_empty()).then_some(known)
}

/// The list next to the address that answers prompts.
fn models_path(url: &Url) -> Option<String> {
    let path = url.path();
    let root = ["/chat/completions", "/messages", "/responses"].iter().find_map(|end| path.strip_suffix(end));
    Some(format!("{}/models", root.or_else(|| Some(path.split_once("/models/")?.0))?))
}

fn read(list: &Value) -> impl Iterator<Item = (String, Known)> + '_ {
    let entries = list.as_array().or(list["data"].as_array()).or(list["models"].as_array());
    entries.into_iter().flatten().filter_map(|m| {
        let id = m["id"].as_str().or(m["name"].as_str())?;
        Some((id.strip_prefix("models/").unwrap_or(id).to_owned(), entry(m)))
    })
}

fn entry(m: &Value) -> Known {
    let number = |paths: &[&str]| paths.iter().find_map(|p| m.pointer(p)?.as_u64()).filter(|n| *n > 0);
    let flag = |paths: &[&str]| paths.iter().find_map(|p| m.pointer(p)?.as_bool());
    let has = |path: &str, what: &str| m.pointer(path).and_then(Value::as_array).map(|all| all.iter().any(|v| v == what));
    let reasoning = has("/supported_parameters", "reasoning").or(flag(&["/capabilities/reasoning", "/capabilities/thinking/supported", "/thinking"]));
    let (efforts, default_effort) = efforts(&m["reasoning"]);
    let local = m.get("loaded_context_length").is_some() || m.get("max_context_length").is_some() && m.get("state").is_some();
    Known {
        // LM Studio runs a model with the window it was loaded with.
        context_window: if local {
            number(&["/loaded_context_length"])
        } else {
            number(&[
                "/top_provider/context_length",
                "/context_length",
                "/context_window",
                "/max_context_length",
                "/max_model_len",
                "/max_input_tokens",
                "/inputTokenLimit",
            ])
        },
        max_output: number(&["/top_provider/max_completion_tokens", "/max_completion_tokens", "/max_output_tokens", "/outputTokenLimit"])
            // Only Anthropic means the model's limit by this.
            .or_else(|| m.get("max_input_tokens").and_then(|_| number(&["/max_tokens"]))),
        tools: has("/supported_parameters", "tools")
            .or(flag(&["/capabilities/function_calling"]))
            .or(has("/capabilities", "tool_use").filter(|yes| *yes)),
        vision: has("/architecture/input_modalities", "image")
            .or(has("/input_modalities", "image"))
            .or(flag(&["/capabilities/vision", "/capabilities/image_input/supported"]))
            .or((m["type"] == "vlm").then_some(true)),
        temperature: has("/supported_parameters", "temperature"),
        reasoning,
        efforts,
        default_effort,
        ..Default::default()
    }
}

/// OpenRouter's `reasoning` object. A model without named levels can at most be
/// switched off.
fn efforts(r: &Value) -> (Option<Vec<Effort>>, Option<Effort>) {
    if !r.is_object() {
        return (None, None);
    }
    let optional = r["mandatory"] == false;
    let mut efforts = Vec::new();
    match r["supported_efforts"].as_array() {
        Some(names) => {
            let named = [Effort::Off, Effort::Low, Effort::Medium, Effort::High];
            efforts.extend(named.into_iter().filter(|e| names.iter().any(|n| *n == e.name())));
        }
        None if optional => efforts.extend([Effort::Off, Effort::High]),
        None => {}
    }
    let default = match r["default_effort"].as_str() {
        _ if r["default_enabled"] == false => Effort::Off,
        Some("low" | "minimal") => Effort::Low,
        Some("medium") => Effort::Medium,
        _ => Effort::High,
    };
    (Some(efforts), Some(default))
}

fn ollama(model: &str, shown: &Value) -> Known {
    let can = |what: &str| shown["capabilities"].as_array().map(|all| all.iter().any(|c| c == what));
    let info = shown["model_info"].as_object();
    let most = info.and_then(|i| i.iter().find(|(key, _)| key.ends_with(".context_length"))?.1.as_u64());
    let set = shown["parameters"].as_str().and_then(|p| p.lines().find_map(|l| l.trim().strip_prefix("num_ctx")?.trim().parse().ok()));
    let size = shown["details"]["parameter_size"].as_str();
    // gpt-oss has levels, which the table knows; the others only on and off.
    let switch = can("thinking") == Some(true) && !model.contains("gpt-oss");
    Known {
        context_window: set.or(most.map(|n| n.min(OLLAMA_WINDOW))),
        tools: can("tools"),
        vision: can("vision"),
        reasoning: can("thinking"),
        efforts: switch.then(|| vec![Effort::Off, Effort::High]),
        default_effort: switch.then_some(Effort::High),
        size: size.and_then(|s| match s.strip_suffix('B') {
            Some(billions) => billions.parse().ok(),
            None => s.strip_suffix('M')?.parse::<f64>().ok().map(|n| n / 1_000.0),
        }),
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(list: Value) -> (String, Known) {
        let mut all: Vec<_> = read(&list).collect();
        assert_eq!(all.len(), 1);
        all.remove(0)
    }

    #[test]
    fn reads_every_providers_list() {
        let (id, m) = one(json!({ "data": [{
            "id": "deepseek/deepseek-v4-pro", "context_length": 1_000_000, "architecture": { "input_modalities": ["text"] },
            "top_provider": { "context_length": 900_000, "max_completion_tokens": 64_000 },
            "supported_parameters": ["tools", "reasoning", "temperature"],
            "reasoning": { "mandatory": false, "supported_efforts": ["xhigh", "high", "none"], "default_effort": "high" },
        }] }));
        assert_eq!(id, "deepseek/deepseek-v4-pro");
        assert_eq!((m.context_window, m.max_output), (Some(900_000), Some(64_000)));
        assert_eq!((m.tools, m.vision, m.reasoning, m.temperature), (Some(true), Some(false), Some(true), Some(true)));
        assert_eq!((m.efforts, m.default_effort), (Some(vec![Effort::Off, Effort::High]), Some(Effort::High)));

        let (_, m) = one(json!({ "data": [{
            "id": "claude-opus-5-5", "max_input_tokens": 1_000_000, "max_tokens": 128_000,
            "capabilities": { "image_input": { "supported": true }, "thinking": { "supported": true } },
        }] }));
        assert_eq!((m.context_window, m.max_output, m.vision, m.reasoning), (Some(1_000_000), Some(128_000), Some(true), Some(true)));
        assert_eq!(m.efforts, None);

        let (id, m) = one(json!({ "models": [{ "name": "models/gemini-4-argon", "inputTokenLimit": 5_000, "outputTokenLimit": 600, "thinking": true }] }));
        assert_eq!((id.as_str(), m.context_window, m.max_output, m.reasoning), ("gemini-4-argon", Some(5_000), Some(600), Some(true)));

        let (_, m) = one(json!({ "data": [{ "id": "codestral", "max_context_length": 256_000, "capabilities": { "function_calling": true, "vision": false } }] }));
        assert_eq!((m.context_window, m.tools, m.vision), (Some(256_000), Some(true), Some(false)));

        // A vLLM server; `max_tokens` means something else there.
        let (_, m) = one(json!({ "data": [{ "id": "m", "max_model_len": 40_000, "max_tokens": 16 }] }));
        assert_eq!((m.context_window, m.max_output), (Some(40_000), None));
        assert_eq!(one(json!({ "data": [{ "id": "only-a-name", "object": "model" }] })).1, Known::default());
    }

    #[test]
    fn local_servers_tell_the_window_they_run_with() {
        let studio = |loaded: Value| {
            let mut m = json!({ "id": "qwen", "type": "vlm", "state": "loaded", "max_context_length": 262_144, "capabilities": ["tool_use"] });
            m["loaded_context_length"] = loaded;
            one(json!({ "data": [m] })).1
        };
        assert_eq!((studio(json!(8_192)).context_window, studio(json!(8_192)).vision), (Some(8_192), Some(true)));
        assert_eq!(studio(Value::Null).context_window, None);

        let shown = |parameters: &str| {
            json!({ "parameters": parameters, "details": { "parameter_size": "3.2B" },
                "model_info": { "llama.context_length": 131_072 }, "capabilities": ["completion", "tools", "thinking"] })
        };
        let m = ollama("llama3.2", &shown("stop \"x\"\nnum_ctx   65536"));
        assert_eq!((m.context_window, m.size, m.tools, m.vision), (Some(65_536), Some(3.2), Some(true), Some(false)));
        assert_eq!(m.efforts, Some(vec![Effort::Off, Effort::High]));
        assert_eq!(ollama("gpt-oss:20b", &shown("")).efforts, None);
        assert_eq!(ollama("llama3.2", &shown("")).context_window, Some(OLLAMA_WINDOW));
    }

    #[test]
    fn the_list_is_next_to_the_prompt_address() {
        for (url, path) in [
            ("https://a.com/v1/chat/completions", "/v1/models"),
            ("https://a.com/anthropic/v1/messages", "/anthropic/v1/models"),
            ("https://a.com/v1beta/models/m:streamGenerateContent?alt=sse", "/v1beta/models"),
        ] {
            assert_eq!(models_path(&Url::parse(url).unwrap()).unwrap(), path);
        }
    }
}
