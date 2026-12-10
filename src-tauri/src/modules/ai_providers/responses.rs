//! OpenAI's Responses API. Nothing is stored at OpenAI: reasoning comes back
//! encrypted and travels with the chat instead.

use std::collections::HashMap;

use reqwest::Url;
use serde_json::{json, Value};

use super::call::{image_type, safe_id, Call, Message, Part, ToolChoice};
use super::stream::Emitter;
use super::{endpoint, Decoder, Headers, Provider, Target};

pub struct Responses;

impl Provider for Responses {
    fn base_url(&self) -> Option<&'static str> {
        Some("https://api.openai.com/v1")
    }

    fn url(&self, base: &Url, _model: &str) -> Url {
        endpoint(base, "/responses")
    }

    fn headers(&self, key: Option<&str>) -> Headers {
        key.map(|key| ("authorization".to_owned(), format!("Bearer {key}"))).into_iter().collect()
    }

    fn body(&self, target: &Target, call: &Call) -> Result<Value, String> {
        let caps = target.caps();
        let reasons = caps.reasoning;
        let mut body = json!({
            "model": target.model,
            "input": input(target, call, reasons)?,
            "stream": true,
            "store": false,
        });
        if let Some(limit) = target.max_output(call, &caps) {
            body["max_output_tokens"] = limit.into();
        }
        if reasons {
            body["include"] = json!(["reasoning.encrypted_content"]);
            let effort = call.effort(&caps);
            if let Some(effort) = effort {
                body["reasoning"]["effort"] = effort.name().into();
            }
            // Without a summary nothing of the thinking is shown.
            if call.shows_thinking() && caps.thinks(effort) {
                body["reasoning"]["summary"] = "auto".into();
            }
        }
        if caps.temperature {
            for (name, value) in [("temperature", call.temperature), ("top_p", call.top_p)] {
                if let Some(value) = value {
                    body[name] = value.into();
                }
            }
        }
        if !call.tools.is_empty() {
            body["tools"] = call
                .tools
                .iter()
                .map(|t| json!({ "type": "function", "name": t.name, "description": t.description, "parameters": t.input_schema }))
                .collect();
            body["tool_choice"] = match &call.tool_choice {
                None | Some(ToolChoice::Auto) => "auto".into(),
                Some(ToolChoice::None) => "none".into(),
                Some(ToolChoice::Required) => "required".into(),
                Some(ToolChoice::Tool { tool_name }) => json!({ "type": "function", "name": tool_name }),
            };
        }
        Ok(body)
    }

    fn probe(&self) -> Option<&'static str> {
        Some("/models")
    }

    fn decoder(&self) -> Box<dyn Decoder> {
        Box::new(ResponsesDecoder::default())
    }
}

fn input(target: &Target, call: &Call, reasons: bool) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    for message in &call.prompt {
        match message {
            Message::System { content, .. } => {
                out.push(json!({ "role": if reasons { "developer" } else { "system" }, "content": content }));
            }
            Message::User { content, .. } => {
                let mut blocks = Vec::new();
                for part in content {
                    match part {
                        Part::Text { text, .. } => blocks.push(json!({ "type": "input_text", "text": text })),
                        Part::File { data, media_type, .. } => {
                            let kind = image_type(media_type)?;
                            blocks.push(json!({ "type": "input_image", "image_url": format!("data:{kind};base64,{data}") }));
                        }
                        _ => {}
                    }
                }
                out.push(json!({ "role": "user", "content": blocks }));
            }
            Message::Assistant { content, .. } => {
                for part in content {
                    match part {
                        Part::Text { text, options } if !text.is_empty() => {
                            let mut item = json!({ "role": "assistant", "content": [{ "type": "output_text", "text": text }] });
                            let phase = &options["openai"]["phase"];
                            if phase.is_string() && target.wrote(options) {
                                item["phase"] = phase.clone();
                            }
                            out.push(item);
                        }
                        Part::Reasoning { text, options } => {
                            let encrypted = &options["openai"]["reasoningEncryptedContent"];
                            if reasons && encrypted.is_string() && target.wrote(options) {
                                let summary: Vec<_> =
                                    Some(text).filter(|t| !t.is_empty()).map(|t| json!({ "type": "summary_text", "text": t })).into_iter().collect();
                                out.push(json!({ "type": "reasoning", "encrypted_content": encrypted, "summary": summary }));
                            }
                        }
                        Part::ToolCall { tool_call_id, tool_name, input, .. } => out.push(json!({
                            "type": "function_call", "call_id": safe_id(tool_call_id), "name": tool_name, "arguments": input.to_string(),
                        })),
                        _ => {}
                    }
                }
            }
            Message::Tool { content, .. } => {
                for part in content {
                    if let Part::ToolResult { tool_call_id, output, .. } = part {
                        out.push(json!({ "type": "function_call_output", "call_id": safe_id(tool_call_id), "output": output.text() }));
                    }
                }
            }
        }
    }
    Ok(out)
}

/// The call id of each output item being written.
#[derive(Default)]
struct ResponsesDecoder {
    calls: HashMap<u64, String>,
}

impl ResponsesDecoder {
    fn finish(response: &Value, out: &mut Emitter) {
        let usage = &response["usage"];
        out.usage.input = usage["input_tokens"].as_u64();
        out.usage.cache_read = usage["input_tokens_details"]["cached_tokens"].as_u64();
        out.usage.output = usage["output_tokens"].as_u64();
        out.usage.reasoning = usage["output_tokens_details"]["reasoning_tokens"].as_u64();
        let reason = response["incomplete_details"]["reason"].as_str();
        let unified = match reason {
            Some("max_output_tokens") => "length",
            Some("content_filter") => "content-filter",
            _ if out.called_tool => "tool-calls",
            None => "stop",
            Some(_) => "other",
        };
        out.finish = (unified, reason.map(str::to_owned));
    }
}

impl Decoder for ResponsesDecoder {
    fn event(&mut self, event: &Value, out: &mut Emitter) {
        let item = &event["item"];
        let call_id = item["call_id"].as_str().unwrap_or_default();
        let name = item["name"].as_str().unwrap_or_default();
        let delta = event["delta"].as_str().unwrap_or_default();
        match event["type"].as_str().unwrap_or_default() {
            "response.output_item.added" => match item["type"].as_str() {
                Some("function_call") => {
                    self.calls.insert(event["output_index"].as_u64().unwrap_or(0), call_id.to_owned());
                    out.tool_start(call_id, name);
                }
                Some("reasoning") => {
                    out.close();
                    out.open_reasoning();
                }
                _ => {}
            },
            "response.output_text.delta" | "response.refusal.delta" => out.text(delta),
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => out.reasoning(delta),
            "response.reasoning_summary_part.added" if event["summary_index"].as_u64() > Some(0) => out.reasoning("\n\n"),
            "response.function_call_arguments.delta" => {
                if let Some(id) = self.calls.get(&event["output_index"].as_u64().unwrap_or(0)) {
                    out.tool_delta(id, delta);
                }
            }
            "response.output_item.done" => match item["type"].as_str() {
                Some("function_call") => {
                    out.tool_call(call_id, name, item["arguments"].as_str().unwrap_or_default(), None);
                }
                Some("reasoning") => {
                    let encrypted = &item["encrypted_content"];
                    if encrypted.is_string() {
                        out.note("openai", json!({ "reasoningEncryptedContent": encrypted }));
                    }
                    out.close();
                }
                Some("message") => {
                    if item["phase"].is_string() {
                        out.note("openai", json!({ "phase": item["phase"] }));
                    }
                    out.close();
                }
                _ => {}
            },
            "response.completed" | "response.incomplete" => Self::finish(&event["response"], out),
            "response.failed" => {
                let error = &event["response"]["error"];
                out.error(error["code"].as_str(), error["message"].as_str().unwrap_or("OpenAI stopped with an error."));
            }
            "error" => {
                let error = if event["error"].is_object() { &event["error"] } else { event };
                out.error(error["code"].as_str(), error["message"].as_str().unwrap_or("OpenAI stopped with an error."));
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::stream::tests::{decode, joined, of};
    use super::super::tests::{history, target};
    use super::*;

    #[test]
    fn the_effort_is_sent_and_a_summary_asked_for_the_chat() {
        let reasoning = |model: &str, options: Value| {
            let call = Call { provider_options: json!({ "maurf": options }), ..history() };
            Responses.body(&target("openai", model), &call).unwrap()["reasoning"].clone()
        };
        assert_eq!(reasoning("gpt-5.6", json!({ "effort": "low", "thoughts": true })), json!({ "effort": "low", "summary": "auto" }));
        assert_eq!(reasoning("gpt-5.6", json!({ "effort": "off", "thoughts": true })), json!({ "effort": "none" }));
        // It can't do less.
        assert_eq!(reasoning("gpt-6-astra", json!({ "effort": "off" })), json!({ "effort": "low" }));
        assert_eq!(reasoning("gpt-5.6", json!({})), Value::Null);
        assert_eq!(reasoning("gpt-4.1", json!({ "effort": "high", "thoughts": true })), Value::Null);
    }

    #[test]
    fn history_becomes_input_items() {
        let call = Call { temperature: Some(0.1), ..history() };
        let body = Responses.body(&target("openai", "gpt-5.6"), &call).unwrap();
        assert!(body["temperature"].is_null());
        assert_eq!(body["store"], false);
        let kinds: Vec<_> = body["input"].as_array().unwrap().iter().map(|i| i["type"].as_str().or(i["role"].as_str()).unwrap()).collect();
        // Another provider's thinking is left out.
        assert_eq!(
            kinds,
            ["developer", "developer", "user", "function_call", "function_call", "function_call_output", "function_call_output", "assistant", "user"]
        );
        assert_eq!(body["input"][3]["call_id"], body["input"][5]["call_id"]);
        assert_eq!(Responses.body(&target("openai", "gpt-4.1"), &call).unwrap()["temperature"], 0.1);
    }

    #[test]
    fn encrypted_reasoning_returns_to_the_model_that_wrote_it() {
        let parts = decode(
            Responses.decoder(),
            &[
                json!({ "type": "response.output_item.added", "item": { "type": "reasoning", "id": "rs_1" } }),
                json!({ "type": "response.output_item.done", "item": { "type": "reasoning", "id": "rs_1", "encrypted_content": "enc", "summary": [] } }),
            ],
        );
        let mut meta = of(&parts, "reasoning-end")[0]["providerMetadata"].clone();
        meta["maurf"] = json!({ "source": "openai", "model": "gpt-5.6" });
        let prompt = json!([{ "role": "assistant", "content": [{ "type": "reasoning", "text": "", "providerOptions": meta }, { "type": "text", "text": "hi" }] }]);
        let call = Call { prompt: serde_json::from_value(prompt).unwrap(), ..Default::default() };
        let items = |model| Responses.body(&target("openai", model), &call).unwrap()["input"].clone();
        assert_eq!(items("gpt-5.6")[0], json!({ "type": "reasoning", "encrypted_content": "enc", "summary": [] }));
        assert_eq!(items("gpt-5.6-luna").as_array().unwrap().len(), 1);
    }

    #[test]
    fn streams_text_calls_and_usage() {
        let call = json!({ "type": "function_call", "call_id": "call_1", "name": "grep", "arguments": "{\"q\":1}" });
        let parts = decode(
            Responses.decoder(),
            &[
                json!({ "type": "response.output_text.delta", "delta": "Hi" }),
                json!({ "type": "response.output_item.done", "item": { "type": "message", "phase": "commentary" } }),
                json!({ "type": "response.output_item.added", "output_index": 1, "item": { "type": "function_call", "call_id": "call_1", "name": "grep" } }),
                json!({ "type": "response.function_call_arguments.delta", "output_index": 1, "delta": "{\"q\":" }),
                json!({ "type": "response.function_call_arguments.delta", "output_index": 1, "delta": "1}" }),
                json!({ "type": "response.output_item.done", "item": call }),
                json!({ "type": "response.completed", "response": { "usage": { "input_tokens": 5, "output_tokens": 3,
                    "input_tokens_details": { "cached_tokens": 1 }, "output_tokens_details": { "reasoning_tokens": 2 } } } }),
            ],
        );
        assert_eq!(joined(&parts, "text-delta"), "Hi");
        assert_eq!(of(&parts, "text-end")[0]["providerMetadata"]["openai"]["phase"], "commentary");
        assert_eq!(joined(&parts, "tool-input-delta"), "{\"q\":1}");
        assert_eq!(of(&parts, "tool-call")[0]["input"], "{\"q\":1}");
        let finish = of(&parts, "finish")[0];
        assert_eq!(finish["finishReason"]["unified"], "tool-calls");
        assert_eq!(finish["usage"]["outputTokens"]["reasoning"], 2);
        let failed = decode(Responses.decoder(), &[json!({ "type": "error", "error": { "code": "model_not_found", "message": "no" } })]);
        assert_eq!(of(&failed, "error")[0]["error"], json!({ "code": "model_not_found", "message": "no" }));
    }
}
