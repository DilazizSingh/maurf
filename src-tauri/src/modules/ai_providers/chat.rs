//! Chat Completions: the format OpenAI started and most providers, gateways
//! and local servers speak, each with small differences.

use reqwest::Url;
use serde_json::{json, Value};

use super::call::{image_type, new_id, short_id, Call, Message, Part, ToolChoice};
use super::stream::Emitter;
use super::{endpoint, Decoder, Headers, Provider, Target};

pub struct Chat {
    id: &'static str,
    base: Option<&'static str>,
    /// A free request that only a valid key can make.
    probe: Option<&'static str>,
    /// Where earlier reasoning goes; `None` where it is refused.
    reasoning: Option<&'static str>,
    max_tokens: &'static str,
}

const fn cloud(id: &'static str, base: &'static str, reasoning: Option<&'static str>) -> Chat {
    Chat { id, base: Some(base), probe: Some("/models"), reasoning, max_tokens: "max_tokens" }
}

const fn server(id: &'static str) -> Chat {
    Chat { id, base: None, probe: None, reasoning: Some("reasoning_content"), max_tokens: "max_tokens" }
}

static ALL: &[Chat] = &[
    Chat { max_tokens: "max_completion_tokens", ..cloud("xai", "https://api.x.ai/v1", None) },
    cloud("groq", "https://api.groq.com/openai/v1", Some("reasoning")),
    cloud("cerebras", "https://api.cerebras.ai/v1", Some("reasoning")),
    cloud("deepseek", "https://api.deepseek.com", Some("reasoning_content")),
    cloud("mistral", "https://api.mistral.ai/v1", None),
    Chat { probe: Some("/key"), ..cloud("openrouter", "https://openrouter.ai/api/v1", Some("reasoning")) },
    // NVIDIA lists its models without a key, so only a real request proves one.
    Chat { probe: None, ..cloud("nvidia", "https://integrate.api.nvidia.com/v1", Some("reasoning_content")) },
    Chat { reasoning: Some("reasoning"), ..server("ollama") },
    server("lmstudio"),
    server("mlx"),
    server("openai-compatible"),
];

pub fn find(id: &str) -> Option<&'static dyn Provider> {
    ALL.iter().find(|c| c.id == id).map(|c| c as &dyn Provider)
}

impl Provider for Chat {
    fn base_url(&self) -> Option<&'static str> {
        self.base
    }

    fn url(&self, base: &Url, _model: &str) -> Url {
        endpoint(base, "/chat/completions")
    }

    fn headers(&self, key: Option<&str>) -> Headers {
        let mut headers = Headers::new();
        if let Some(key) = key {
            headers.insert("authorization".into(), format!("Bearer {key}"));
        }
        if self.id == "openrouter" {
            headers.insert("http-referer".into(), "https://maurf.ai".into());
            headers.insert("x-title".into(), "Maurf".into());
        }
        headers
    }

    fn probe(&self) -> Option<&'static str> {
        self.probe
    }

    fn body(&self, target: &Target, call: &Call) -> Result<Value, String> {
        let caps = target.caps();
        let mut body = json!({ "model": target.model, "messages": self.messages(target, call)?, "stream": caps.streaming });
        // Mistral always reports usage and refuses fields it doesn't know.
        if self.id != "mistral" && caps.streaming {
            body["stream_options"] = json!({ "include_usage": true });
        }
        let fields = [
            (self.max_tokens, target.max_output(call, &caps).map(Value::from)),
            ("temperature", target.temperature(call, &caps).map(Value::from)),
            ("top_p", target.top_p(call, &caps).map(Value::from)),
            ("reasoning_effort", call.effort(&caps).map(|e| e.name().into())),
            // Groq leaves thinking in the answer otherwise. gpt-oss refuses the field.
            ("reasoning_format", (self.id == "groq" && caps.reasoning && !target.model.contains("gpt-oss")).then(|| "parsed".into())),
        ];
        for (name, value) in fields {
            if let Some(value) = value {
                body[name] = value;
            }
        }
        if !call.tools.is_empty() {
            body["tools"] = call
                .tools
                .iter()
                .map(|t| {
                    let mut schema = t.input_schema.clone();
                    if self.id == "xai" {
                        allow_extra_properties(&mut schema);
                    }
                    json!({ "type": "function", "function": { "name": t.name, "description": t.description, "parameters": schema } })
                })
                .collect();
            body["tool_choice"] = match &call.tool_choice {
                None | Some(ToolChoice::Auto) => "auto".into(),
                Some(ToolChoice::None) => "none".into(),
                Some(ToolChoice::Required) => "required".into(),
                Some(ToolChoice::Tool { tool_name }) => json!({ "type": "function", "function": { "name": tool_name } }),
            };
        }
        Ok(body)
    }

    fn decoder(&self) -> Box<dyn Decoder> {
        Box::new(ChatDecoder { xai: self.id == "xai", calls: Vec::new(), details: Vec::new(), answer: Answer::Start(String::new()) })
    }
}

/// xAI refuses schemas with `additionalProperties: false`.
fn allow_extra_properties(schema: &mut Value) {
    match schema {
        Value::Object(map) => {
            if map.get("additionalProperties") == Some(&Value::Bool(false)) {
                map.remove("additionalProperties");
            }
            map.values_mut().for_each(allow_extra_properties);
        }
        Value::Array(items) => items.iter_mut().for_each(allow_extra_properties),
        _ => {}
    }
}

impl Chat {
    fn tool_id(&self, id: &str) -> String {
        if self.id == "mistral" { short_id(id) } else { id.to_owned() }
    }

    fn messages(&self, target: &Target, call: &Call) -> Result<Vec<Value>, String> {
        let mut out: Vec<Value> = Vec::new();
        // Many chat templates allow one system message, and only first.
        let system: Vec<&str> = call
            .prompt
            .iter()
            .filter_map(|m| match m {
                Message::System { content, .. } => Some(content.as_str()),
                _ => None,
            })
            .collect();
        if !system.is_empty() {
            out.push(json!({ "role": "system", "content": system.join("\n\n") }));
        }
        for message in &call.prompt {
            match message {
                Message::System { .. } => {}
                Message::User { content, .. } => out.push(json!({ "role": "user", "content": user_content(content)? })),
                Message::Assistant { content, .. } => out.extend(self.assistant(target, content)),
                Message::Tool { content, .. } => {
                    for part in content {
                        if let Part::ToolResult { tool_call_id, output, .. } = part {
                            out.push(json!({ "role": "tool", "tool_call_id": self.tool_id(tool_call_id), "content": output.text() }));
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    fn assistant(&self, target: &Target, content: &[Part]) -> Option<Value> {
        let (mut text, mut reasoning, mut details, mut calls) = (String::new(), String::new(), Vec::new(), Vec::new());
        for part in content {
            match part {
                Part::Text { text: t, .. } => text.push_str(t),
                Part::Reasoning { text: t, options } => {
                    let foreign = ["anthropic", "google", "openai"].iter().any(|p| !options[p].is_null());
                    if !foreign && target.wrote(options) {
                        reasoning.push_str(t);
                        details.extend(options["openrouter"]["reasoningDetails"].as_array().into_iter().flatten().cloned());
                    }
                }
                Part::ToolCall { tool_call_id, tool_name, input, options } => {
                    let mut call = json!({
                        "id": self.tool_id(tool_call_id),
                        "type": "function",
                        "function": { "name": tool_name, "arguments": input.to_string() },
                    });
                    // Gemini behind an OpenAI-style URL wants its signature back.
                    let signature = &options["google"]["thoughtSignature"];
                    if signature.is_string() && !options["maurf"].is_null() && target.wrote(options) {
                        call["extra_content"] = json!({ "google": { "thought_signature": signature } });
                    }
                    calls.push(call);
                }
                _ => {}
            }
        }
        if text.is_empty() && calls.is_empty() {
            return None;
        }
        let has_calls = !calls.is_empty();
        let mut message = json!({ "role": "assistant", "content": if text.is_empty() { Value::Null } else { text.into() } });
        if has_calls {
            message["tool_calls"] = calls.into();
        }
        if !details.is_empty() {
            message["reasoning_details"] = details.into();
            return Some(message);
        }
        if self.id == "mistral" && !reasoning.is_empty() {
            let thinking = json!({ "type": "thinking", "thinking": [{ "type": "text", "text": reasoning }] });
            let answer = message["content"].as_str().map(|t| json!({ "type": "text", "text": t }));
            message["content"] = std::iter::once(thinking).chain(answer).collect();
        }
        // DeepSeek refuses its own tool calls without the field, even empty.
        if let Some(field) = self.reasoning.filter(|_| !reasoning.is_empty() || (has_calls && self.id == "deepseek")) {
            message[field] = reasoning.into();
        }
        Some(message)
    }
}

fn user_content(content: &[Part]) -> Result<Value, String> {
    let mut blocks = Vec::new();
    let mut plain = Vec::new();
    for part in content {
        match part {
            Part::Text { text, .. } => {
                plain.push(text.as_str());
                blocks.push(json!({ "type": "text", "text": text }));
            }
            Part::File { data, media_type, .. } => {
                let kind = image_type(media_type)?;
                blocks.push(json!({ "type": "image_url", "image_url": { "url": format!("data:{kind};base64,{data}") } }));
            }
            _ => {}
        }
    }
    Ok(if plain.len() == blocks.len() { plain.join("\n\n").into() } else { blocks.into() })
}

#[derive(Default)]
struct PendingCall {
    index: Option<u64>,
    id: String,
    name: String,
    input: String,
    signature: Option<String>,
    done: bool,
}

const THINK: (&str, &str) = ("<think>", "</think>");

/// Where in the answer we are: some servers leave the thinking at its start,
/// between tags. Holds the text that may still turn out to be a tag.
enum Answer {
    Start(String),
    Thinking(String),
    Text,
}

struct ChatDecoder {
    xai: bool,
    calls: Vec<PendingCall>,
    /// OpenRouter's own record of the thinking, which has to go back unchanged.
    details: Vec<Value>,
    answer: Answer,
}

impl ChatDecoder {
    fn content(&mut self, text: &str, out: &mut Emitter) {
        match &mut self.answer {
            Answer::Text => out.text(text),
            Answer::Start(held) => {
                held.push_str(text);
                let seen = held.trim_start();
                if let Some(rest) = seen.strip_prefix(THINK.0) {
                    let rest = rest.trim_start().to_owned();
                    self.answer = Answer::Thinking(String::new());
                    self.content(&rest, out);
                } else if !THINK.0.starts_with(seen) {
                    out.text(held);
                    self.answer = Answer::Text;
                }
            }
            Answer::Thinking(held) => {
                held.push_str(text);
                if let Some((thought, answer)) = held.split_once(THINK.1) {
                    out.reasoning(thought);
                    out.text(answer.trim_start());
                    self.answer = Answer::Text;
                } else {
                    let tag = (1..THINK.1.len()).rev().find(|n| held.ends_with(&THINK.1[..*n])).unwrap_or(0);
                    let ready = held.len() - tag;
                    out.reasoning(&held[..ready]);
                    held.drain(..ready);
                }
            }
        }
    }

    /// Long entries arrive in pieces.
    fn detail(&mut self, piece: &Value) {
        let encrypted = piece["type"] == "reasoning.encrypted";
        let open = self.details.iter_mut().rfind(|d| !encrypted && d["type"] == piece["type"] && d["index"] == piece["index"]);
        let (Some(open), Some(fields)) = (open, piece.as_object()) else { return self.details.push(piece.clone()) };
        for (name, value) in fields.iter().filter(|(_, v)| !v.is_null()) {
            match (&mut open[name], value) {
                (Value::String(text), Value::String(more)) if name == "text" || name == "summary" => text.push_str(more),
                (field, value) => *field = value.clone(),
            }
        }
    }

    fn finish_call(call: &mut PendingCall, out: &mut Emitter) {
        if !std::mem::replace(&mut call.done, true) {
            let note = call.signature.take().map(|s| ("google", json!({ "thoughtSignature": s })));
            out.tool_call(&call.id, &call.name, &call.input, note);
        }
    }

    fn tool_delta(&mut self, delta: &Value, out: &mut Emitter) {
        let index = delta["index"].as_u64();
        let function = &delta["function"];
        let id = delta["id"].as_str().filter(|id| !id.is_empty());
        // Some servers send no index: then a new id or a name starts a call.
        let known = match index {
            Some(_) => self.calls.iter().position(|c| c.index == index),
            None if id.is_some() => self.calls.iter().position(|c| Some(c.id.as_str()) == id),
            None if function["name"].is_string() => None,
            None => self.calls.len().checked_sub(1),
        };
        let at = known.unwrap_or_else(|| {
            // The one before is complete, so it can start running already.
            if let Some(last) = self.calls.last_mut().filter(|c| serde_json::from_str::<Value>(&c.input).is_ok()) {
                Self::finish_call(last, out);
            }
            let name = function["name"].as_str().unwrap_or_default().to_owned();
            let id = id.map_or_else(new_id, str::to_owned);
            out.tool_start(&id, &name);
            self.calls.push(PendingCall { index, id, name, ..Default::default() });
            self.calls.len() - 1
        });
        let call = &mut self.calls[at];
        if let Some(signature) = delta["extra_content"]["google"]["thought_signature"].as_str() {
            call.signature = Some(signature.to_owned());
        }
        let arguments = match &function["arguments"] {
            Value::String(s) => s.clone(),
            whole @ Value::Object(_) => whole.to_string(),
            _ => return,
        };
        if !call.done {
            out.tool_delta(&call.id, &arguments);
            call.input.push_str(&arguments);
        }
    }

    fn usage(&self, usage: &Value, out: &mut Emitter) {
        let reasoning = usage["completion_tokens_details"]["reasoning_tokens"].as_u64();
        let cached = usage["prompt_tokens_details"]["cached_tokens"].as_u64().or(usage["prompt_cache_hit_tokens"].as_u64());
        out.usage.input = usage["prompt_tokens"].as_u64();
        out.usage.cache_read = cached;
        // xAI counts reasoning next to the completion, everyone else inside it.
        out.usage.output = usage["completion_tokens"].as_u64().map(|n| if self.xai { n + reasoning.unwrap_or(0) } else { n });
        out.usage.reasoning = reasoning;
    }
}

impl Decoder for ChatDecoder {
    fn event(&mut self, event: &Value, out: &mut Emitter) {
        let error = &event["error"];
        if !error.is_null() {
            let message = error["message"].as_str().or(error.as_str()).unwrap_or("The provider stopped with an error.");
            return out.error(error["code"].as_str(), message);
        }
        for usage in [&event["usage"], &event["x_groq"]["usage"]] {
            if usage.is_object() {
                self.usage(usage, out);
            }
        }
        let choice = &event["choices"][0];
        let delta = if choice["delta"].is_object() { &choice["delta"] } else { &choice["message"] };
        for detail in delta["reasoning_details"].as_array().into_iter().flatten() {
            self.detail(detail);
        }
        if let Some(text) = delta["reasoning_content"].as_str().or(delta["reasoning"].as_str()) {
            out.reasoning(text);
        }
        match &delta["content"] {
            Value::String(text) => self.content(text, out),
            // Mistral's reasoning models send typed pieces.
            Value::Array(pieces) => {
                for piece in pieces {
                    if let Some(text) = piece["text"].as_str() {
                        out.text(text);
                    }
                    for thought in piece["thinking"].as_array().into_iter().flatten() {
                        out.reasoning(thought["text"].as_str().unwrap_or_default());
                    }
                }
            }
            _ => {}
        }
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            self.tool_delta(call, out);
        }
        if let Some(reason) = choice["finish_reason"].as_str() {
            let unified = match reason {
                "stop" => "stop",
                "length" => "length",
                "content_filter" => "content-filter",
                "tool_calls" | "function_call" => "tool-calls",
                "error" => "error",
                _ => "other",
            };
            out.finish = (unified, Some(reason.to_owned()));
        }
    }

    fn end(&mut self, out: &mut Emitter) {
        match std::mem::replace(&mut self.answer, Answer::Text) {
            Answer::Start(held) if !held.trim().is_empty() => out.text(&held),
            Answer::Thinking(held) => out.reasoning(&held),
            _ => {}
        }
        // Plain thinking goes back as text; only these need the whole record.
        if self.details.iter().any(|d| d["signature"].is_string() || d["data"].is_string()) {
            out.open_reasoning();
            out.note("openrouter", json!({ "reasoningDetails": self.details }));
        }
        for call in &mut self.calls {
            Self::finish_call(call, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::stream::tests::{decode, joined, of};
    use super::super::tests::{history, target};
    use super::*;

    fn body(provider: &str) -> Value {
        let target = target(provider, "m");
        find(provider).unwrap().body(&target, &history()).unwrap()
    }

    #[test]
    fn history_from_other_providers_becomes_chat_messages() {
        let body = body("openai-compatible");
        let messages = body["messages"].as_array().unwrap();
        let roles: Vec<_> = messages.iter().map(|m| m["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["system", "user", "assistant", "tool", "tool", "assistant", "user"]);
        assert_eq!(messages[0]["content"], "rules\n\nmode");
        assert_eq!(messages[1]["content"][1]["image_url"]["url"], "data:image/png;base64,AAAA");
        let call = &messages[2];
        assert!(call["content"].is_null());
        // Thinking signed by another provider stays behind.
        assert!(call["reasoning_content"].is_null());
        assert_eq!(call["tool_calls"][0]["function"]["arguments"], r#"{"path":"a.rs"}"#);
        assert_eq!(call["tool_calls"][0]["id"], messages[3]["tool_call_id"]);
        assert_eq!(messages[3]["content"], "fn main() {}");
        assert_eq!(messages[4]["content"], "Not now");
        assert_eq!(messages[6]["content"], "go on");
        assert_eq!(body["tools"][0]["function"]["parameters"]["additionalProperties"], false);
        assert_eq!(body["tool_choice"], "auto");
    }

    #[test]
    fn each_provider_gets_its_own_details() {
        let mistral = body("mistral");
        assert!(mistral["stream_options"].is_null());
        let id = mistral["messages"][2]["tool_calls"][0]["id"].as_str().unwrap();
        assert_eq!(id.len(), 9);
        assert_eq!(mistral["messages"][3]["tool_call_id"], id);
        assert_eq!(body("deepseek")["messages"][2]["reasoning_content"], "");
        let xai = body("xai");
        assert!(xai["tools"][0]["function"]["parameters"]["additionalProperties"].is_null());
        let mut own = target("openai-compatible", "m");
        (own.temperature, own.top_p, own.max_output_tokens) = (Some(0.2), Some(0.9), Some(100));
        let call = Call { temperature: Some(1.0), max_output_tokens: Some(500), ..history() };
        let body = find("openai-compatible").unwrap().body(&own, &call).unwrap();
        assert_eq!((&body["temperature"], &body["top_p"], &body["max_tokens"]), (&json!(0.2), &json!(0.9), &json!(100)));
    }

    #[test]
    fn its_own_reasoning_goes_back() {
        let wrote = |model: &str| json!([{ "role": "assistant", "content": [
            { "type": "reasoning", "text": "hm", "providerOptions": { "maurf": { "source": "groq", "model": model } } },
            { "type": "text", "text": "hi" },
        ] }]);
        for (model, expected) in [("m", json!("hm")), ("other", Value::Null)] {
            let call = Call { prompt: serde_json::from_value(wrote(model)).unwrap(), ..Default::default() };
            let body = find("groq").unwrap().body(&target("groq", "m"), &call).unwrap();
            assert_eq!(body["messages"][0]["reasoning"], expected);
        }
    }

    #[test]
    fn the_effort_goes_out_in_each_providers_words() {
        let sent = |provider: &str, model: &str, effort: &str| {
            let call = Call { temperature: Some(0.2), provider_options: json!({ "maurf": { "effort": effort, "thoughts": true } }), ..history() };
            let body = find(provider).unwrap().body(&target(provider, model), &call).unwrap();
            (body["reasoning_effort"].clone(), body["reasoning_format"].clone(), body["temperature"].clone())
        };
        let none = Value::Null;
        assert_eq!(sent("xai", "grok-4.5", "off"), (json!("low"), none.clone(), json!(0.2)));
        assert_eq!(sent("deepseek", "deepseek-v4-pro", "medium"), (json!("low"), none.clone(), json!(0.2)));
        assert_eq!(sent("groq", "qwen/qwen3.8-27b", "off"), (json!("none"), json!("parsed"), json!(0.2)));
        assert_eq!(sent("groq", "openai/gpt-oss-20b", "high"), (json!("high"), none.clone(), json!(0.2)));
        assert_eq!(sent("openrouter", "openai/gpt-5.6", "high"), (json!("high"), none.clone(), none.clone()));
        assert_eq!(sent("groq", "llama-3.3-70b-versatile", "high"), (none.clone(), none, json!(0.2)));
    }

    #[test]
    fn openrouters_record_of_the_thinking_returns_unchanged() {
        let delta = |d: Value| json!({ "choices": [{ "delta": d }] });
        let text = |t: &str, signature: Value| json!([{ "type": "reasoning.text", "index": 0, "text": t, "signature": signature, "format": "anthropic-claude-v1" }]);
        let events = [
            delta(json!({ "reasoning": "let me ", "reasoning_details": text("let me ", Value::Null) })),
            delta(json!({ "reasoning": "see", "reasoning_details": text("see", Value::Null) })),
            delta(json!({ "content": "Hi", "reasoning_details": text("", json!("sig")) })),
        ];
        let parts = decode(find("openrouter").unwrap().decoder(), &events);
        assert_eq!(joined(&parts, "reasoning-delta"), "let me see");
        let mut options = of(&parts, "reasoning-end").last().unwrap()["providerMetadata"].clone();
        options["maurf"] = json!({ "source": "openrouter", "model": "m" });
        let prompt = json!([{ "role": "assistant", "content": [
            { "type": "reasoning", "text": "let me see", "providerOptions": { "maurf": options["maurf"] } },
            { "type": "text", "text": "Hi" },
            { "type": "reasoning", "text": "", "providerOptions": options },
        ] }]);
        let call = Call { prompt: serde_json::from_value(prompt).unwrap(), ..Default::default() };
        let sent = |model: &str| find("openrouter").unwrap().body(&target("openrouter", model), &call).unwrap()["messages"][0].clone();
        assert_eq!(sent("m")["reasoning_details"], text("let me see", json!("sig")));
        assert!(sent("m")["reasoning"].is_null() && sent("other")["reasoning_details"].is_null());
        // Without a signature the text alone is enough.
        let plain = decode(find("openrouter").unwrap().decoder(), &events[..2]);
        assert!(of(&plain, "reasoning-end")[0]["providerMetadata"]["openrouter"].is_null());
    }

    #[test]
    fn mistral_gets_its_thinking_back_as_a_piece() {
        let prompt = json!([{ "role": "assistant", "content": [
            { "type": "reasoning", "text": "hm", "providerOptions": { "maurf": { "source": "mistral", "model": "m" } } },
            { "type": "text", "text": "hi" },
        ] }]);
        let call = Call { prompt: serde_json::from_value(prompt).unwrap(), ..Default::default() };
        let body = find("mistral").unwrap().body(&target("mistral", "m"), &call).unwrap();
        assert_eq!(
            body["messages"][0]["content"],
            json!([{ "type": "thinking", "thinking": [{ "type": "text", "text": "hm" }] }, { "type": "text", "text": "hi" }])
        );
    }

    #[test]
    fn thinking_between_tags_is_told_from_the_answer() {
        let read = |reply: &str, size: usize| {
            let chars: Vec<char> = reply.chars().collect();
            let events: Vec<_> = chars.chunks(size).map(|c| json!({ "choices": [{ "delta": { "content": c.iter().collect::<String>() } }] })).collect();
            let parts = decode(find("lmstudio").unwrap().decoder(), &events);
            (joined(&parts, "reasoning-delta").trim_start().to_owned(), joined(&parts, "text-delta").trim_start().to_owned())
        };
        for size in 1..12 {
            assert_eq!(read("\n<think>\na < b </thin é</think>\n\nYes <think>", size), ("a < b </thin é".into(), "Yes <think>".into()), "{size}");
            assert_eq!(read("<thing> is a tag", size), (String::new(), "<thing> is a tag".into()));
            assert_eq!(read("<thi", size), (String::new(), "<thi".into()));
            assert_eq!(read("<think>cut off</", size).0, "cut off</");
        }
    }

    #[test]
    fn streams_reasoning_text_parallel_calls_and_usage() {
        let delta = |d: Value| json!({ "choices": [{ "delta": d }] });
        let parts = decode(
            find("openrouter").unwrap().decoder(),
            &[
                delta(json!({ "role": "assistant", "content": "" })),
                delta(json!({ "reasoning": "let me " })),
                delta(json!({ "reasoning": "see" })),
                delta(json!({ "content": "Reading" })),
                delta(json!({ "tool_calls": [{ "index": 0, "id": "c1", "function": { "name": "read_file", "arguments": "" } }] })),
                delta(json!({ "tool_calls": [{ "index": 0, "function": { "arguments": "{\"path\":" } }] })),
                delta(json!({ "tool_calls": [{ "index": 0, "function": { "arguments": "\"a\"}" } }] })),
                delta(json!({ "tool_calls": [{ "index": 1, "id": "c2", "function": { "name": "list", "arguments": "" } }] })),
                json!({ "choices": [{ "delta": {}, "finish_reason": "tool_calls" }] }),
                json!({ "choices": [], "usage": { "prompt_tokens": 10, "completion_tokens": 7,
                    "prompt_tokens_details": { "cached_tokens": 4 }, "completion_tokens_details": { "reasoning_tokens": 2 } } }),
            ],
        );
        assert_eq!(joined(&parts, "reasoning-delta"), "let me see");
        assert_eq!(of(&parts, "reasoning-end")[0]["providerMetadata"]["maurf"]["model"], "m");
        assert_eq!(joined(&parts, "text-delta"), "Reading");
        let calls = of(&parts, "tool-call");
        assert_eq!((&calls[0]["input"], &calls[1]["input"]), (&json!("{\"path\":\"a\"}"), &json!("{}")));
        let finish = of(&parts, "finish")[0];
        assert_eq!(finish["finishReason"], json!({ "unified": "tool-calls", "raw": "tool_calls" }));
        assert_eq!(finish["usage"]["inputTokens"], json!({ "total": 10, "noCache": 6, "cacheRead": 4 }));
        assert_eq!(finish["usage"]["outputTokens"], json!({ "total": 7, "text": 5, "reasoning": 2 }));
    }

    #[test]
    fn tolerates_missing_indexes_whole_arguments_and_typed_content() {
        let parts = decode(
            find("ollama").unwrap().decoder(),
            &[
                json!({ "choices": [{ "delta": { "content": [{ "type": "thinking", "thinking": [{ "type": "text", "text": "a" }] }, { "type": "text", "text": "b" }] } }] }),
                json!({ "choices": [{ "delta": { "tool_calls": [
                    { "function": { "name": "x", "arguments": { "n": 1 } }, "extra_content": { "google": { "thought_signature": "sig" } } },
                    { "function": { "name": "y", "arguments": "{}" } },
                ] } }] }),
            ],
        );
        assert_eq!((joined(&parts, "reasoning-delta"), joined(&parts, "text-delta")), ("a".into(), "b".into()));
        let calls = of(&parts, "tool-call");
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0]["input"], "{\"n\":1}");
        assert_eq!(calls[0]["providerMetadata"]["google"]["thoughtSignature"], "sig");
        assert_ne!(calls[0]["toolCallId"], calls[1]["toolCallId"]);
    }

    #[test]
    fn an_error_in_the_stream_is_reported() {
        let parts = decode(find("openrouter").unwrap().decoder(), &[json!({ "error": { "code": 502, "message": "upstream sk-secret died" } })]);
        assert_eq!(of(&parts, "error")[0]["error"]["message"], "upstream [redacted] died");
        assert_eq!(of(&parts, "finish")[0]["finishReason"]["unified"], "error");
    }
}
