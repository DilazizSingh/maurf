//! Anthropic's Messages API, and servers that copy it.

use std::collections::HashMap;

use reqwest::Url;
use serde_json::{json, Value};

use super::call::{image_type, safe_id, Call, Message, Part, ToolChoice};
use super::stream::Emitter;
use super::{endpoint, has_version, Decoder, Headers, Provider, Target};
use crate::modules::ai_models::Effort;

pub struct Messages;

/// Anthropic requires a limit. This is plenty for one reply where the model's
/// own maximum is far beyond it.
const ENOUGH: u64 = 64_000;

/// Claude 4.6 and later decide themselves how much to think, within an effort.
/// Older ones, and other models behind this API, take a number of tokens.
fn adaptive(model: &str) -> bool {
    let Some(name) = model.split("claude-").nth(1) else { return false };
    let mut numbers = name.split(['-', '.']).skip(1).map_while(|n| n.parse::<u32>().ok());
    match (numbers.next(), numbers.next()) {
        (Some(4), Some(minor)) => (6..100).contains(&minor),
        (Some(major), _) => (5..100).contains(&major),
        _ => false,
    }
}

fn thinking(model: &str, effort: Option<Effort>, shown: bool, max_tokens: u64, messages: &[Value]) -> Option<Value> {
    if adaptive(model) {
        // Sonnet 5.5 has its own word for it, which no other model takes.
        let off = if model.contains("sonnet-5-5") || model.contains("sonnet-5.5") { "between_tools" } else { "disabled" };
        return match effort {
            Some(Effort::Off) => Some(json!({ "type": off })),
            _ if shown => Some(json!({ "type": "adaptive", "display": "summarized" })),
            Some(_) => Some(json!({ "type": "adaptive" })),
            None => None,
        };
    }
    let wanted = match effort? {
        Effort::Off => return None,
        Effort::Low => 4_096,
        Effort::Medium => 12_000,
        Effort::High => 32_000,
    };
    // The answer needs room as well, and Anthropic takes no less than this.
    let budget = Some(wanted.min(max_tokens / 4 * 3)).filter(|n| *n >= 1_024)?;
    // Between a tool call and its result the model has to go on the way it
    // started, so thinking waits for the next prompt.
    let calling = messages.last().is_some_and(|m| m["content"][0]["type"] == "tool_result");
    let started = messages.iter().rfind(|m| m["role"] == "assistant").map(|m| &m["content"][0]["type"]);
    let thought = started.is_some_and(|kind| kind == "thinking" || kind == "redacted_thinking");
    (!calling || thought).then(|| json!({ "type": "enabled", "budget_tokens": budget }))
}

impl Provider for Messages {
    fn base_url(&self) -> Option<&'static str> {
        Some("https://api.anthropic.com/v1")
    }

    fn url(&self, base: &Url, _model: &str) -> Url {
        let path = base.path();
        let whole = path.ends_with("/messages") || has_version(path);
        endpoint(base, if whole { "/messages" } else { "/v1/messages" })
    }

    fn headers(&self, key: Option<&str>) -> Headers {
        let mut headers = Headers::from([("anthropic-version".into(), "2023-06-01".into())]);
        if let Some(key) = key {
            headers.insert("x-api-key".into(), key.into());
        }
        headers
    }

    fn body(&self, target: &Target, call: &Call) -> Result<Value, String> {
        let (system, messages) = conversation(target, call)?;
        let caps = target.caps();
        let max_tokens = target.max_output(call, &caps).unwrap_or(caps.max_output.unwrap_or(32_000).min(ENOUGH));
        let effort = call.effort(&caps);
        let thinking = thinking(&target.model, effort, caps.reasoning && call.shows_thinking(), max_tokens, &messages);
        let mut body = json!({
            "model": target.model,
            "max_tokens": max_tokens,
            "messages": messages,
            "stream": true,
        });
        if !system.is_empty() {
            body["system"] = system.into();
        }
        let thinks = thinking.as_ref().is_some_and(|t| t["type"] == "adaptive" || t["type"] == "enabled");
        if caps.temperature && !thinks {
            for (name, value) in [("temperature", target.temperature(call, &caps)), ("top_p", target.top_p(call, &caps))] {
                if let Some(value) = value {
                    body[name] = value.clamp(0.0, 1.0).into();
                }
            }
        }
        if let Some(effort) = effort.filter(|e| *e != Effort::Off && adaptive(&target.model)) {
            body["output_config"] = json!({ "effort": effort.name() });
        }
        if let Some(thinking) = thinking {
            body["thinking"] = thinking;
        }
        if !call.tools.is_empty() {
            body["tools"] = call
                .tools
                .iter()
                .map(|t| {
                    let mut tool = json!({ "name": t.name, "description": t.description, "input_schema": t.input_schema });
                    // Streams long file contents as they are written. Copies of
                    // the API may refuse the field.
                    if target.built_in() {
                        tool["eager_input_streaming"] = true.into();
                    }
                    tool
                })
                .collect();
            body["tool_choice"] = match &call.tool_choice {
                None | Some(ToolChoice::Auto) => json!({ "type": "auto" }),
                Some(ToolChoice::None) => json!({ "type": "none" }),
                Some(ToolChoice::Required) => json!({ "type": "any" }),
                Some(ToolChoice::Tool { tool_name }) => json!({ "type": "tool", "name": tool_name }),
            };
        }
        Ok(body)
    }

    fn probe(&self) -> Option<&'static str> {
        Some("/models?limit=1")
    }

    fn decoder(&self) -> Box<dyn Decoder> {
        Box::new(MessagesDecoder::default())
    }
}

/// Anthropic alternates user and assistant turns, and tool results are part of
/// the user's.
fn conversation(target: &Target, call: &Call) -> Result<(Vec<Value>, Vec<Value>), String> {
    let mut system = Vec::new();
    let mut turns: Vec<(&str, Vec<Value>)> = Vec::new();
    for message in &call.prompt {
        let (role, content, options) = match message {
            Message::System { content, options } => {
                system.push(cached(json!({ "type": "text", "text": content }), options));
                continue;
            }
            Message::Assistant { content, options } => ("assistant", content, options),
            Message::User { content, options } | Message::Tool { content, options } => ("user", content, options),
        };
        let mut blocks = Vec::new();
        for part in content {
            blocks.extend(block(target, part)?);
        }
        if let Some(last) = blocks.pop() {
            let thinking = last["type"] == "thinking" || last["type"] == "redacted_thinking";
            blocks.push(if thinking { last } else { cached(last, options) });
        }
        match turns.last_mut() {
            Some((last, merged)) if *last == role => merged.extend(blocks),
            _ if blocks.is_empty() => {}
            _ => turns.push((role, blocks)),
        }
    }
    let turns = turns.into_iter().map(|(role, content)| json!({ "role": role, "content": content }));
    Ok((system, turns.collect()))
}

fn block(target: &Target, part: &Part) -> Result<Option<Value>, String> {
    Ok(Some(match part {
        // Empty text, which other providers allow, is refused here.
        Part::Text { text, .. } if !text.trim().is_empty() => json!({ "type": "text", "text": text }),
        Part::File { data, media_type, .. } => json!({
            "type": "image",
            "source": { "type": "base64", "media_type": image_type(media_type)?, "data": data },
        }),
        // Claude models can read each other's thinking; nobody else's is valid.
        Part::Reasoning { text, options } if target.same_source(options) => {
            let own = &options["anthropic"];
            if own["signature"].is_string() {
                json!({ "type": "thinking", "thinking": text, "signature": own["signature"] })
            } else if own["redactedData"].is_string() {
                json!({ "type": "redacted_thinking", "data": own["redactedData"] })
            } else {
                return Ok(None);
            }
        }
        Part::ToolCall { tool_call_id, tool_name, input, .. } => {
            // A call whose arguments never parsed is kept as raw text.
            let input = if input.is_object() { input.clone() } else { json!({ "input": input }) };
            json!({ "type": "tool_use", "id": safe_id(tool_call_id), "name": tool_name, "input": input })
        }
        Part::ToolResult { tool_call_id, output, .. } => {
            let mut result = json!({ "type": "tool_result", "tool_use_id": safe_id(tool_call_id), "content": output.text() });
            if output.is_error() {
                result["is_error"] = true.into();
            }
            result
        }
        _ => return Ok(None),
    }))
}

fn cached(mut block: Value, options: &Value) -> Value {
    let control = &options["anthropic"]["cacheControl"];
    if !control.is_null() {
        block["cache_control"] = control.clone();
    }
    block
}

struct OpenCall {
    id: String,
    name: String,
    input: String,
}

#[derive(Default)]
struct MessagesDecoder {
    calls: HashMap<u64, OpenCall>,
    uncached: u64,
}

impl MessagesDecoder {
    /// Input arrives at the start and again, possibly corrected, at the end.
    fn usage(&mut self, usage: &Value, out: &mut Emitter) {
        let count = |key: &str| usage[key].as_u64();
        self.uncached = count("input_tokens").unwrap_or(self.uncached);
        out.usage.cache_read = count("cache_read_input_tokens").or(out.usage.cache_read);
        out.usage.cache_write = count("cache_creation_input_tokens").or(out.usage.cache_write);
        out.usage.input = Some(self.uncached + out.usage.cache_read.unwrap_or(0) + out.usage.cache_write.unwrap_or(0));
        out.usage.output = count("output_tokens").or(out.usage.output);
        out.usage.reasoning = usage["output_tokens_details"]["thinking_tokens"].as_u64().or(out.usage.reasoning);
    }
}

impl Decoder for MessagesDecoder {
    fn event(&mut self, event: &Value, out: &mut Emitter) {
        let index = event["index"].as_u64().unwrap_or(0);
        match event["type"].as_str().unwrap_or_default() {
            "message_start" => self.usage(&event["message"]["usage"], out),
            "content_block_start" => {
                let block = &event["content_block"];
                let text = |key: &str| block[key].as_str().unwrap_or_default();
                out.close();
                match text("type") {
                    "text" => out.text(text("text")),
                    "thinking" => out.open_reasoning(),
                    "redacted_thinking" => {
                        out.open_reasoning();
                        out.note("anthropic", json!({ "redactedData": block["data"] }));
                    }
                    "tool_use" => {
                        let call = OpenCall { id: text("id").into(), name: text("name").into(), input: String::new() };
                        out.tool_start(&call.id, &call.name);
                        self.calls.insert(index, call);
                    }
                    _ => {}
                }
            }
            "content_block_delta" => {
                let delta = &event["delta"];
                let text = |key: &str| delta[key].as_str().unwrap_or_default();
                match text("type") {
                    "text_delta" => out.text(text("text")),
                    "thinking_delta" => out.reasoning(text("thinking")),
                    "signature_delta" => out.note("anthropic", json!({ "signature": delta["signature"] })),
                    "input_json_delta" => {
                        if let Some(call) = self.calls.get_mut(&index) {
                            out.tool_delta(&call.id, text("partial_json"));
                            call.input.push_str(text("partial_json"));
                        }
                    }
                    _ => {}
                }
            }
            "content_block_stop" => match self.calls.remove(&index) {
                Some(call) => out.tool_call(&call.id, &call.name, &call.input, None),
                None => out.close(),
            },
            "message_delta" => {
                self.usage(&event["usage"], out);
                if let Some(reason) = event["delta"]["stop_reason"].as_str() {
                    let unified = match reason {
                        "end_turn" | "stop_sequence" | "pause_turn" => "stop",
                        "tool_use" => "tool-calls",
                        "max_tokens" | "model_context_window_exceeded" => "length",
                        "refusal" => "content-filter",
                        _ => "other",
                    };
                    out.finish = (unified, Some(reason.to_owned()));
                }
            }
            "error" => {
                let error = &event["error"];
                let message = error["message"].as_str().unwrap_or("The provider stopped with an error.");
                out.error(error["type"].as_str(), message);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::stream::tests::{decode, joined, of};
    use super::super::tests::{custom, history, target};
    use super::*;

    #[test]
    fn thinking_is_set_the_way_each_model_takes_it() {
        let body = |model: &str, options: Value| {
            let call = Call { temperature: Some(0.3), provider_options: json!({ "maurf": options }), ..history() };
            let body = Messages.body(&target("anthropic", model), &call).unwrap();
            (body["thinking"].clone(), body["output_config"]["effort"].clone(), body["temperature"].clone())
        };
        let shown = |effort: &str| json!({ "effort": effort, "thoughts": true });
        let summarized = json!({ "type": "adaptive", "display": "summarized" });
        let none = Value::Null;
        assert_eq!(body("claude-opus-5-5", shown("low")), (summarized.clone(), json!("low"), none.clone()));
        assert_eq!(body("claude-opus-5-5", json!({ "thoughts": true })), (summarized.clone(), none.clone(), none.clone()));
        // It always thinks, so the least is low.
        assert_eq!(body("claude-opus-5-5", json!({ "effort": "off" })), (json!({ "type": "adaptive" }), json!("low"), none.clone()));
        assert_eq!(body("claude-opus-5-5", json!({})), (none.clone(), none.clone(), none.clone()));
        assert_eq!(body("claude-opus-5", shown("off")).0, json!({ "type": "disabled" }));
        assert_eq!(body("claude-sonnet-5-5", shown("off")).0, json!({ "type": "between_tools" }));
        // Takes a temperature, except while it thinks.
        assert_eq!(body("claude-sonnet-4-6", shown("high")), (summarized, json!("high"), none.clone()));
        assert_eq!(body("claude-sonnet-4-6", json!({})), (none.clone(), none.clone(), json!(0.3)));
        let budget = |tokens: u64| json!({ "type": "enabled", "budget_tokens": tokens });
        assert_eq!(body("claude-haiku-4-5", shown("medium")), (budget(12_000), none.clone(), none.clone()));
        assert_eq!(body("claude-opus-4-20250514", shown("high")).0, budget(24_000));
        assert_eq!(body("claude-haiku-4-5", json!({ "thoughts": true })), (none.clone(), none.clone(), json!(0.3)));
    }

    #[test]
    fn a_tool_loop_goes_on_the_way_it_started() {
        let turns = |first: &str| {
            [json!({ "role": "assistant", "content": [{ "type": first }, { "type": "tool_use" }] }), json!({ "role": "user", "content": [{ "type": "tool_result" }] })]
        };
        let set = |messages: &[Value], max| thinking("claude-haiku-4-5", Some(Effort::Low), true, max, messages).is_some();
        assert!(set(&turns("thinking"), 64_000));
        assert!(!set(&turns("text"), 64_000));
        assert!(!set(&[], 1_000));
    }

    #[test]
    fn history_becomes_alternating_turns() {
        let body = Messages.body(&target("anthropic", "claude-opus-5-5"), &history()).unwrap();
        assert_eq!(body["system"][0]["cache_control"], json!({ "type": "ephemeral" }));
        assert!(body["system"][1]["cache_control"].is_null());
        let messages = body["messages"].as_array().unwrap();
        let roles: Vec<_> = messages.iter().map(|m| m["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["user", "assistant", "user", "assistant", "user"]);
        assert_eq!(messages[0]["content"][1]["source"]["media_type"], "image/png");
        assert_eq!(messages[1]["content"][0], json!({ "type": "thinking", "thinking": "look", "signature": "sig" }));
        // Kimi-style ids are illegal here; call and result still match.
        assert_eq!(messages[1]["content"][1]["id"], messages[2]["content"][0]["tool_use_id"]);
        assert!(!messages[1]["content"][1]["id"].as_str().unwrap().contains(':'));
        assert_eq!(messages[2]["content"].as_array().unwrap().len(), 2);
        assert_eq!(messages[4]["content"][0]["cache_control"], json!({ "type": "ephemeral" }));
        assert_eq!(body["tools"][0]["eager_input_streaming"], true);
    }

    #[test]
    fn copies_of_the_api_get_plain_tools_and_their_own_url() {
        let mut target = custom("https://api.example.com/anthropic", "kimi");
        target.temperature = Some(1.4);
        let body = Messages.body(&target, &history()).unwrap();
        assert!(body["tools"][0]["eager_input_streaming"].is_null());
        assert_eq!(body["temperature"], 1.0);
        let url = |base: &str| Messages.url(&Url::parse(base).unwrap(), "m").to_string();
        assert_eq!(url("https://a.com/anthropic"), "https://a.com/anthropic/v1/messages");
        assert_eq!(url("https://a.com/v1/"), "https://a.com/v1/messages");
        assert_eq!(url("https://a.com/x/messages?k=1"), "https://a.com/x/messages?k=1");
    }

    #[test]
    fn streams_thinking_text_tools_and_usage() {
        let start = |i: u64, block: Value| json!({ "type": "content_block_start", "index": i, "content_block": block });
        let delta = |i: u64, d: Value| json!({ "type": "content_block_delta", "index": i, "delta": d });
        let stop = |i: u64| json!({ "type": "content_block_stop", "index": i });
        let usage = json!({
            "input_tokens": 3, "cache_read_input_tokens": 5, "cache_creation_input_tokens": 2, "output_tokens": 1,
        });
        let parts = decode(
            Messages.decoder(),
            &[
                json!({ "type": "message_start", "message": { "usage": usage } }),
                start(0, json!({ "type": "thinking", "thinking": "" })),
                delta(0, json!({ "type": "signature_delta", "signature": "sig" })),
                stop(0),
                start(1, json!({ "type": "text", "text": "" })),
                delta(1, json!({ "type": "text_delta", "text": "Hello" })),
                stop(1),
                start(2, json!({ "type": "tool_use", "id": "toolu_1", "name": "read_file", "input": {} })),
                delta(2, json!({ "type": "input_json_delta", "partial_json": "{\"path\":" })),
                delta(2, json!({ "type": "input_json_delta", "partial_json": "\"a\"}" })),
                stop(2),
                json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" },
                    "usage": { "output_tokens": 9, "output_tokens_details": { "thinking_tokens": 4 } } }),
            ],
        );
        // Thinking without visible text still carries its signature.
        assert_eq!(of(&parts, "reasoning-end")[0]["providerMetadata"]["anthropic"]["signature"], "sig");
        assert_eq!(joined(&parts, "text-delta"), "Hello");
        assert_eq!(of(&parts, "tool-call")[0]["input"], "{\"path\":\"a\"}");
        let finish = of(&parts, "finish")[0];
        assert_eq!(finish["finishReason"]["unified"], "tool-calls");
        assert_eq!(
            finish["usage"]["inputTokens"],
            json!({ "total": 10, "noCache": 3, "cacheRead": 5, "cacheWrite": 2 })
        );
        assert_eq!(finish["usage"]["outputTokens"], json!({ "total": 9, "text": 5, "reasoning": 4 }));
    }
}
