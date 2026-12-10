//! Google's Gemini API.

use reqwest::Url;
use serde_json::{json, Map, Value};

use super::call::{image_type, new_id, Call, Message, Part, ToolChoice};
use super::stream::Emitter;
use super::{endpoint, has_version, Decoder, Headers, Provider, Target};
use crate::modules::ai_models::{Caps, Effort};

pub struct Gemini;

/// Google's documented stand-in for a signature the caller never had, such as
/// on calls another model made.
const NO_SIGNATURE: &str = "skip_thought_signature_validator";

fn gemini_version(model: &str) -> Option<u32> {
    let version = model.rsplit('/').next()?.strip_prefix("gemini-")?;
    version.split(['.', '-']).next()?.parse().ok()
}

/// Gemini 3 and later refuse a tool call in the history without a signature.
fn needs_signatures(model: &str) -> bool {
    gemini_version(model).is_some_and(|n| n >= 3)
}

/// Gemini 2.5 takes a number of tokens, everything since then (and Gemma) a level.
fn thinking_config(model: &str, caps: &Caps, call: &Call) -> Option<Value> {
    let effort = call.effort(caps);
    let mut config = Map::new();
    if let Some(effort) = effort {
        let (name, value) = if gemini_version(model).is_some_and(|n| n < 3) {
            let budget = match effort {
                Effort::Off => 0,
                Effort::Low => 2_048,
                Effort::Medium => 8_192,
                Effort::High => 24_576,
            };
            ("thinkingBudget", budget.into())
        } else {
            ("thinkingLevel", if effort == Effort::Off { "minimal" } else { effort.name() }.into())
        };
        config.insert(name.into(), value);
    }
    if call.shows_thinking() && caps.thinks(effort) {
        config.insert("includeThoughts".into(), true.into());
    }
    (!config.is_empty()).then(|| config.into())
}

impl Provider for Gemini {
    fn base_url(&self) -> Option<&'static str> {
        Some("https://generativelanguage.googleapis.com/v1beta")
    }

    fn url(&self, base: &Url, model: &str) -> Url {
        let model = if model.contains('/') { model.to_owned() } else { format!("models/{model}") };
        let version = if has_version(base.path()) { "" } else { "/v1beta" };
        let mut url = endpoint(base, &format!("{version}/{model}:streamGenerateContent"));
        url.query_pairs_mut().append_pair("alt", "sse");
        url
    }

    fn headers(&self, key: Option<&str>) -> Headers {
        key.map(|key| ("x-goog-api-key".to_owned(), key.to_owned())).into_iter().collect()
    }

    fn body(&self, target: &Target, call: &Call) -> Result<Value, String> {
        let (system, contents) = conversation(target, call)?;
        let mut body = json!({ "contents": contents });
        if !system.is_empty() {
            body["systemInstruction"] = json!({ "parts": [{ "text": system }] });
        }
        let caps = target.caps();
        let mut config = Map::new();
        for (name, value) in [
            ("maxOutputTokens", target.max_output(call, &caps).map(Value::from)),
            ("temperature", target.temperature(call, &caps).map(Value::from)),
            ("topP", target.top_p(call, &caps).map(Value::from)),
            ("thinkingConfig", thinking_config(&target.model, &caps, call)),
        ] {
            config.extend(value.map(|v| (name.to_owned(), v)));
        }
        if !config.is_empty() {
            body["generationConfig"] = config.into();
        }
        if !call.tools.is_empty() {
            let declarations = call.tools.iter().map(|t| {
                let mut declaration = json!({ "name": t.name, "description": t.description });
                // A tool without inputs must not declare an empty object.
                if !is_empty_object(&t.input_schema) {
                    declaration["parameters"] = schema(&t.input_schema);
                }
                declaration
            });
            body["tools"] = json!([{ "functionDeclarations": declarations.collect::<Vec<_>>() }]);
            let mode = match &call.tool_choice {
                None | Some(ToolChoice::Auto) => json!({ "mode": "AUTO" }),
                Some(ToolChoice::None) => json!({ "mode": "NONE" }),
                Some(ToolChoice::Required) => json!({ "mode": "ANY" }),
                Some(ToolChoice::Tool { tool_name }) => json!({ "mode": "ANY", "allowedFunctionNames": [tool_name] }),
            };
            body["toolConfig"] = json!({ "functionCallingConfig": mode });
        }
        Ok(body)
    }

    fn probe(&self) -> Option<&'static str> {
        Some("/models?pageSize=1")
    }

    fn decoder(&self) -> Box<dyn Decoder> {
        Box::new(GeminiDecoder)
    }
}

fn conversation(target: &Target, call: &Call) -> Result<(String, Vec<Value>), String> {
    let mut system: Vec<&str> = Vec::new();
    let mut contents: Vec<Value> = Vec::new();
    for message in &call.prompt {
        let (role, content) = match message {
            Message::System { content, .. } => {
                system.push(content);
                continue;
            }
            Message::Assistant { content, .. } => ("model", content),
            Message::User { content, .. } | Message::Tool { content, .. } => ("user", content),
        };
        let mut parts = Vec::new();
        for item in content {
            parts.extend(part(target, item)?);
        }
        if !parts.is_empty() {
            contents.push(json!({ "role": role, "parts": parts }));
        }
    }
    let system = system.join("\n\n");
    // Gemma takes its instructions as part of the first prompt.
    if target.model.to_lowercase().starts_with("gemma-") && !system.is_empty() {
        if let Some(parts) = contents.first_mut().and_then(|c| c["parts"].as_array_mut()) {
            parts.insert(0, json!({ "text": format!("{system}\n\n") }));
            return Ok((String::new(), contents));
        }
    }
    Ok((system, contents))
}

fn part(target: &Target, part: &Part) -> Result<Option<Value>, String> {
    let signed = |mut part: Value, options: &Value| {
        let signature = &options["google"]["thoughtSignature"];
        if signature.is_string() && target.wrote(options) {
            part["thoughtSignature"] = signature.clone();
        }
        part
    };
    Ok(Some(match part {
        Part::Text { text, options } if !text.is_empty() => signed(json!({ "text": text }), options),
        Part::Reasoning { text, options }
            if !text.is_empty() && !options["google"].is_null() && target.wrote(options) =>
        {
            signed(json!({ "text": text, "thought": true }), options)
        }
        Part::File { data, media_type, .. } => {
            json!({ "inlineData": { "mimeType": image_type(media_type)?, "data": data } })
        }
        Part::ToolCall { tool_call_id, tool_name, input, options } => {
            let args = if input.is_object() { input.clone() } else { json!({ "input": input }) };
            let call = json!({ "functionCall": { "id": tool_call_id, "name": tool_name, "args": args } });
            let mut call = signed(call, options);
            if call["thoughtSignature"].is_null() && needs_signatures(&target.model) {
                call["thoughtSignature"] = NO_SIGNATURE.into();
            }
            call
        }
        Part::ToolResult { tool_call_id, tool_name, output } => json!({ "functionResponse": {
            "id": tool_call_id,
            "name": tool_name,
            "response": { "name": tool_name, "content": output.text() },
        } }),
        _ => return Ok(None),
    }))
}

fn is_empty_object(schema: &Value) -> bool {
    let no_properties = schema["properties"].as_object().is_none_or(Map::is_empty);
    let closed = matches!(&schema["additionalProperties"], Value::Null | Value::Bool(false));
    schema.is_null() || (schema["type"] == "object" && no_properties && closed)
}

/// Gemini takes an OpenAPI subset of JSON Schema and refuses the rest.
fn schema(source: &Value) -> Value {
    if !source.is_object() {
        return json!({ "type": "boolean", "properties": {} });
    }
    let mut out = Map::new();
    for key in ["description", "required", "format", "enum", "minLength"] {
        if !source[key].is_null() {
            out.insert(key.into(), source[key].clone());
        }
    }
    if let Some(value) = source.get("const") {
        out.insert("enum".into(), json!([value]));
    }
    match &source["type"] {
        Value::Array(types) => {
            let kinds: Vec<_> = types.iter().filter(|t| *t != "null").collect();
            if kinds.is_empty() {
                out.insert("type".into(), "null".into());
            } else {
                out.insert("anyOf".into(), kinds.iter().map(|t| json!({ "type": t })).collect());
                if kinds.len() < types.len() {
                    out.insert("nullable".into(), true.into());
                }
            }
        }
        Value::Null => {}
        kind => {
            out.insert("type".into(), kind.clone());
        }
    }
    if let Some(properties) = source["properties"].as_object().filter(|p| !p.is_empty()) {
        let properties: Map<_, _> = properties.iter().map(|(k, v)| (k.clone(), schema(v))).collect();
        out.insert("properties".into(), properties.into());
    }
    match &source["items"] {
        Value::Array(items) => {
            out.insert("items".into(), items.iter().map(schema).collect());
        }
        Value::Null => {}
        items => {
            out.insert("items".into(), schema(items));
        }
    }
    for key in ["allOf", "oneOf"] {
        if let Some(options) = source[key].as_array() {
            out.insert(key.into(), options.iter().map(schema).collect());
        }
    }
    if let Some(options) = source["anyOf"].as_array() {
        let kinds: Vec<_> = options.iter().filter(|o| o["type"] != "null").map(schema).collect();
        let nullable = kinds.len() < options.len();
        if nullable {
            out.insert("nullable".into(), true.into());
        }
        match kinds.as_slice() {
            [Value::Object(only)] if nullable => out.extend(only.clone()),
            _ => {
                out.insert("anyOf".into(), kinds.into());
            }
        }
    }
    out.into()
}

struct GeminiDecoder;

impl Decoder for GeminiDecoder {
    fn event(&mut self, event: &Value, out: &mut Emitter) {
        let error = &event["error"];
        if error.is_object() {
            let message = error["message"].as_str().unwrap_or("Google stopped with an error.");
            return out.error(error["status"].as_str(), message);
        }
        let usage = &event["usageMetadata"];
        if usage.is_object() {
            let count = |key: &str| usage[key].as_u64();
            out.usage.input = count("promptTokenCount");
            out.usage.cache_read = count("cachedContentTokenCount");
            out.usage.reasoning = count("thoughtsTokenCount");
            out.usage.output = Some(count("candidatesTokenCount").unwrap_or(0) + out.usage.reasoning.unwrap_or(0));
        }
        if let Some(reason) = event["promptFeedback"]["blockReason"].as_str() {
            return out.error(None, &format!("Google blocked this prompt ({reason})."));
        }
        let candidate = &event["candidates"][0];
        for part in candidate["content"]["parts"].as_array().into_iter().flatten() {
            let signature = part["thoughtSignature"].as_str().map(|s| json!({ "thoughtSignature": s }));
            if let Some(text) = part["text"].as_str() {
                if part["thought"] == true {
                    out.reasoning(text);
                } else {
                    out.text(text);
                }
                if let Some(signature) = signature {
                    out.note("google", signature);
                }
            } else if let Some(name) = part["functionCall"]["name"].as_str() {
                let call = &part["functionCall"];
                let id = call["id"].as_str().filter(|id| !id.is_empty()).map_or_else(new_id, str::to_owned);
                let input = if call["args"].is_object() { call["args"].to_string() } else { "{}".into() };
                out.tool_start(&id, name);
                out.tool_delta(&id, &input);
                out.tool_call(&id, name, &input, signature.map(|s| ("google", s)));
            }
        }
        if let Some(reason) = candidate["finishReason"].as_str() {
            let unified = match reason {
                "STOP" if out.called_tool => "tool-calls",
                "STOP" => "stop",
                "MAX_TOKENS" => "length",
                "IMAGE_SAFETY" | "RECITATION" | "SAFETY" | "BLOCKLIST" | "PROHIBITED_CONTENT" | "SPII" => "content-filter",
                "MALFORMED_FUNCTION_CALL" => "error",
                _ => "other",
            };
            out.finish = (unified, Some(reason.to_owned()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::stream::tests::{decode, joined, of};
    use super::super::tests::{history, target};
    use super::*;

    #[test]
    fn history_becomes_contents_with_signatures_where_needed() {
        let body = Gemini.body(&target("google", "gemini-4-argon"), &history()).unwrap();
        assert_eq!(body["systemInstruction"]["parts"][0]["text"], "rules\n\nmode");
        let contents = body["contents"].as_array().unwrap();
        let roles: Vec<_> = contents.iter().map(|m| m["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["user", "model", "user", "model", "user"]);
        assert_eq!(contents[0]["parts"][1]["inlineData"]["mimeType"], "image/png");
        // Another provider's thinking is gone, its calls get the stand-in.
        assert_eq!(contents[1]["parts"][0]["functionCall"]["args"], json!({ "path": "a.rs" }));
        assert_eq!(contents[1]["parts"][0]["thoughtSignature"], NO_SIGNATURE);
        assert_eq!(contents[2]["parts"][0]["functionResponse"]["response"]["content"], "fn main() {}");
        let old = Gemini.body(&target("google", "gemini-2.5-pro"), &history()).unwrap();
        assert!(old["contents"][1]["parts"][0]["thoughtSignature"].is_null());
        let gemma = Gemini.body(&target("google", "gemma-4-31b-it"), &history()).unwrap();
        assert!(gemma["systemInstruction"].is_null());
        assert_eq!(gemma["contents"][0]["parts"][0]["text"], "rules\n\nmode\n\n");
    }

    #[test]
    fn thinking_is_set_the_way_each_generation_takes_it() {
        let config = |model: &str, options: Value| {
            let call = Call { provider_options: json!({ "maurf": options }), ..history() };
            Gemini.body(&target("google", model), &call).unwrap()["generationConfig"]["thinkingConfig"].clone()
        };
        let shown = |effort: &str| json!({ "effort": effort, "thoughts": true });
        assert_eq!(config("gemini-4-carbon", shown("high")), json!({ "thinkingLevel": "high", "includeThoughts": true }));
        assert_eq!(config("gemini-4-carbon", json!({ "thoughts": true })), json!({ "includeThoughts": true }));
        assert_eq!(config("gemini-3.6-flash", shown("off")), json!({ "thinkingLevel": "minimal" }));
        assert_eq!(config("gemini-2.5-flash", shown("off")), json!({ "thinkingBudget": 0 }));
        assert_eq!(config("gemini-2.5-pro", shown("off")), json!({ "thinkingBudget": 2048, "includeThoughts": true }));
        assert_eq!(config("gemma-4-31b-it", shown("high"))["thinkingLevel"], "high");
        assert_eq!(config("gemini-4-carbon", json!({})), Value::Null);
    }

    #[test]
    fn a_signature_returns_only_to_its_model() {
        let call = json!({ "functionCall": { "name": "grep", "args": { "q": 1 } }, "thoughtSignature": "sig" });
        let parts = decode(
            Gemini.decoder(),
            &[json!({ "candidates": [{ "content": { "parts": [call] }, "finishReason": "STOP" }] })],
        );
        assert_eq!(of(&parts, "finish")[0]["finishReason"]["unified"], "tool-calls");
        let mut meta = of(&parts, "tool-call")[0]["providerMetadata"].clone();
        meta["maurf"] = json!({ "source": "google", "model": "gemini-3.8-flash" });
        let prompt = json!([{ "role": "assistant", "content": [
            { "type": "tool-call", "toolCallId": "c", "toolName": "grep", "input": {}, "providerOptions": meta },
        ] }]);
        let call = Call { prompt: serde_json::from_value(prompt).unwrap(), ..Default::default() };
        let signature = |model| {
            let body = Gemini.body(&target("google", model), &call).unwrap();
            body["contents"][0]["parts"][0]["thoughtSignature"].clone()
        };
        assert_eq!(signature("gemini-3.8-flash"), "sig");
        assert_eq!(signature("gemini-4-argon"), NO_SIGNATURE);
    }

    #[test]
    fn schemas_keep_what_gemini_understands() {
        let source = json!({
            "$schema": "x", "type": "object", "additionalProperties": false, "required": ["a"],
            "properties": {
                "a": { "type": "string", "minLength": 1, "pattern": "x" },
                "b": { "anyOf": [{ "type": "number" }, { "type": "null" }], "description": "n" },
                "c": { "type": ["string", "null"] },
                "d": { "type": "array", "items": { "const": "k", "type": "string" } },
                "e": { "type": "object", "properties": {}, "description": "free" },
            },
        });
        assert_eq!(
            schema(&source),
            json!({ "type": "object", "required": ["a"], "properties": {
                "a": { "type": "string", "minLength": 1 },
                "b": { "type": "number", "nullable": true, "description": "n" },
                "c": { "anyOf": [{ "type": "string" }], "nullable": true },
                "d": { "type": "array", "items": { "type": "string", "enum": ["k"] } },
                "e": { "type": "object", "description": "free" },
            } })
        );
    }

    #[test]
    fn urls_and_stream() {
        let url = |base: &str, model: &str| Gemini.url(&Url::parse(base).unwrap(), model).to_string();
        assert_eq!(
            url("https://generativelanguage.googleapis.com/v1beta", "gemini-3.8-flash"),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse"
        );
        assert_eq!(
            url("https://proxy.dev", "m"),
            "https://proxy.dev/v1beta/models/m:streamGenerateContent?alt=sse"
        );
        let text = |t: &str, thought: bool| {
            json!({ "candidates": [{ "content": { "parts": [{ "text": t, "thought": thought }] } }] })
        };
        let usage = json!({ "promptTokenCount": 8, "candidatesTokenCount": 2, "thoughtsTokenCount": 3 });
        let parts = decode(
            Gemini.decoder(),
            &[
                text("hm", true),
                text("Hel", false),
                text("lo", false),
                json!({ "candidates": [{ "finishReason": "STOP" }], "usageMetadata": usage }),
            ],
        );
        assert_eq!((joined(&parts, "reasoning-delta"), joined(&parts, "text-delta")), ("hm".into(), "Hello".into()));
        assert_eq!(
            of(&parts, "finish")[0]["usage"]["outputTokens"],
            json!({ "total": 5, "text": 2, "reasoning": 3 })
        );
        let blocked = decode(Gemini.decoder(), &[json!({ "promptFeedback": { "blockReason": "SAFETY" } })]);
        assert_eq!(of(&blocked, "error").len(), 1);
    }
}
