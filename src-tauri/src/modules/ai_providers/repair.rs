//! Servers behind one wire format disagree on details: a field one requires,
//! the next rejects. A refused request is fixed from what the refusal says and
//! sent again, and the fix is remembered for that model so later requests are
//! right the first time.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use regex::Regex;
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Fix {
    /// A field, or one inside it: `reasoning.summary`.
    Drop(&'static str),
    /// OpenAI's newer models renamed `max_tokens`.
    RenameMaxTokens,
    MaxTokens(u64),
    Reasoning,
    Images,
    /// Thinking is bound to the conversation it was written in, and Maurf
    /// refreshes the context around older prompts.
    OldThinking,
    AllThinking,
}

static NO_IMAGES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)unknown variant `?image|(support|accept)\w*[^.]{0,30}(image|vision|multimodal)|(image|vision)[^.]{0,40}(not |n't |un)(be )?(support|accept|allow)|content must be a string|not a (vision|multimodal) model")
        .expect("image pattern")
});
static MAX_OUTPUT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"max_tokens`?: \d+ > (\d+), which is the maximum").expect("limit pattern"));

/// Complaints about the thinking setting, not about thinking in the history.
static THINKING_SETTING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)thinking\.|budget_tokens|adaptive|"thinking: |expected [`'"]?thinking|support[^.]*thinking|thinking[^.]*(support|permitted|unknown)|(unknown|unrecognized|unexpected)[^.]*thinking"#)
        .expect("thinking pattern")
});

const IMAGE_NOTE: &str = "[An image was attached here, but this model can't see images.]";

/// What to change in `body` after a server refused it with `problem`.
pub fn plan(body: &Value, problem: &str) -> Option<Fix> {
    let would_change = |fix: Fix| apply(&mut body.clone(), fix);
    let lower = problem.to_lowercase();
    if !lower.contains("signature") && THINKING_SETTING.is_match(problem) && !body["thinking"].is_null() {
        return Some(Fix::Drop("thinking"));
    }
    for field in ["stream_options", "reasoning_effort", "reasoning_format", "output_config", "top_p", "temperature"] {
        if problem.contains(field) && !body[field].is_null() {
            return Some(Fix::Drop(field));
        }
    }
    // OpenAI shows summaries only to verified organizations.
    if body["reasoning"].is_object() && lower.contains("reasoning") {
        let about_summary = lower.contains("summar") && !body["reasoning"]["summary"].is_null();
        let field = if about_summary { "reasoning.summary" } else { "reasoning.effort" };
        if would_change(Fix::Drop(field)) {
            return Some(Fix::Drop(field));
        }
    }
    if (lower.contains("thinking") || lower.contains("budget")) && would_change(Fix::Drop("generationConfig.thinkingConfig")) {
        return Some(Fix::Drop("generationConfig.thinkingConfig"));
    }
    let about_history = lower.contains("reasoning_content") || lower.contains("reasoning_details");
    if (lower.contains("reasoning") || lower.contains("thinking")) && !about_history && !body["reasoning_effort"].is_null() {
        return Some(Fix::Drop("reasoning_effort"));
    }
    if problem.contains("max_completion_tokens") && !body["max_tokens"].is_null() {
        return Some(Fix::RenameMaxTokens);
    }
    if let Some(limit) = MAX_OUTPUT.captures(problem).and_then(|c| c[1].parse().ok()) {
        return (body["max_tokens"].as_u64() > Some(limit)).then_some(Fix::MaxTokens(limit));
    }
    if problem.contains("thinking") || problem.contains("signature") {
        if let Some(fix) = [Fix::OldThinking, Fix::AllThinking].into_iter().find(|f| would_change(*f)) {
            return Some(fix);
        }
    }
    if problem.contains("reasoning") && would_change(Fix::Reasoning) {
        return Some(Fix::Reasoning);
    }
    (NO_IMAGES.is_match(problem) && would_change(Fix::Images)).then_some(Fix::Images)
}

/// Whether the fix changed anything.
pub fn apply(body: &mut Value, fix: Fix) -> bool {
    let Some(mut root) = body.as_object_mut() else { return false };
    match fix {
        Fix::Drop(path) => {
            let mut names = path.split('.');
            let last = names.next_back().unwrap_or_default();
            for name in names {
                match root.get_mut(name).and_then(Value::as_object_mut) {
                    Some(inner) => root = inner,
                    None => return false,
                }
            }
            root.remove(last).is_some()
        }
        Fix::RenameMaxTokens => match root.remove("max_tokens") {
            Some(limit) => root.insert("max_completion_tokens".into(), limit).is_none(),
            None => false,
        },
        Fix::MaxTokens(limit) => {
            let over = root.get("max_tokens").and_then(Value::as_u64).is_some_and(|n| n > limit);
            if over {
                root.insert("max_tokens".into(), limit.into());
            }
            over
        }
        Fix::Reasoning => each_message(body, |m| {
            let Some(m) = m.as_object_mut() else { return false };
            ["reasoning_content", "reasoning", "reasoning_details"].into_iter().fold(false, |changed, field| m.remove(field).is_some() | changed)
        }),
        Fix::Images => each_message(body, |m| {
            let mut changed = false;
            for block in m["content"].as_array_mut().into_iter().flatten() {
                if block["type"] == "image_url" || block["type"] == "image" {
                    *block = json!({ "type": "text", "text": IMAGE_NOTE });
                    changed = true;
                }
            }
            // Text-only servers often take nothing but a plain string.
            let text: Option<Vec<&str>> = m["content"].as_array().and_then(|c| c.iter().map(|b| b["text"].as_str()).collect());
            if let (true, Some(text)) = (changed, text) {
                m["content"] = text.join("\n\n").into();
            }
            changed
        }),
        Fix::OldThinking | Fix::AllThinking => {
            let Some(messages) = body["messages"].as_array_mut() else { return false };
            let asked = |m: &Value| m["role"] == "user" && m["content"][0]["type"] != "tool_result";
            let end = match fix {
                Fix::OldThinking => messages.iter().rposition(asked).unwrap_or(0),
                _ => messages.len(),
            };
            let mut changed = false;
            for blocks in messages[..end].iter_mut().filter_map(|m| m["content"].as_array_mut()) {
                let before = blocks.len();
                blocks.retain(|b| b["type"] != "thinking" && b["type"] != "redacted_thinking");
                changed |= blocks.len() != before;
            }
            messages.retain(|m| m["content"].as_array().is_none_or(|c| !c.is_empty()));
            changed
        }
    }
}

fn each_message(body: &mut Value, mut edit: impl FnMut(&mut Value) -> bool) -> bool {
    body["messages"].as_array_mut().into_iter().flatten().fold(false, |changed, m| edit(m) | changed)
}

static LEARNED: LazyLock<Mutex<HashMap<String, Vec<Fix>>>> = LazyLock::new(Mutex::default);

pub fn apply_learned(model: &str, body: &mut Value) {
    let learned = LEARNED.lock().unwrap_or_else(|e| e.into_inner());
    for fix in learned.get(model).into_iter().flatten() {
        apply(body, *fix);
    }
}

/// Called once a fixed request was accepted.
pub fn learn(model: &str, fixes: Vec<Fix>) {
    let mut learned = LEARNED.lock().unwrap_or_else(|e| e.into_inner());
    let known = learned.entry(model.to_owned()).or_default();
    for fix in fixes {
        // Thinking from the turn in progress is normally valid.
        if fix != Fix::AllThinking && !known.contains(&fix) {
            known.push(fix);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixed(mut body: Value, problem: &str) -> Value {
        let fix = plan(&body, problem).unwrap_or_else(|| panic!("no fix for {problem}"));
        assert!(apply(&mut body, fix));
        body
    }

    #[test]
    fn rejected_fields_are_dropped_or_renamed() {
        let body = json!({ "stream_options": {}, "max_tokens": 9, "temperature": 1, "top_p": 1 });
        assert!(fixed(body.clone(), "Unrecognized field: stream_options")["stream_options"].is_null());
        assert_eq!(fixed(body.clone(), "Use 'max_completion_tokens' instead.")["max_completion_tokens"], 9);
        // Keeps the temperature when only one of the two may be set.
        let one = fixed(body.clone(), "`temperature` and `top_p` cannot both be specified");
        assert!(one["top_p"].is_null() && one["temperature"] == 1);
        assert_eq!(fixed(json!({ "max_tokens": 64000 }), "max_tokens: 64000 > 8192, which is the maximum allowed")["max_tokens"], 8192);
        assert_eq!(plan(&body, "prompt is too long"), None);
    }

    #[test]
    fn a_refused_thinking_setting_goes_and_the_history_stays() {
        let history = json!([{ "role": "assistant", "content": [{ "type": "thinking", "signature": "s" }, { "type": "text", "text": "a" }] }]);
        let claude = json!({ "thinking": { "type": "adaptive" }, "output_config": { "effort": "low" }, "messages": history });
        for problem in [
            r#""thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" instead."#,
            "adaptive thinking is not supported on this model",
            "messages.1.content.0.type: Expected `thinking` or `redacted_thinking`, but found `tool_use`.",
            r#"{"message":"thinking: Extra inputs are not permitted"}"#,
        ] {
            let body = fixed(claude.clone(), problem);
            assert!(body["thinking"].is_null() && body["messages"] == history, "{problem}");
        }
        let openai = json!({ "reasoning": { "effort": "none", "summary": "auto" } });
        let unverified = "Your organization must be verified to generate reasoning summaries.";
        assert_eq!(fixed(openai.clone(), unverified)["reasoning"], json!({ "effort": "none" }));
        let level = r#"{"message":"Unsupported value: 'none'","param":"reasoning.effort"}"#;
        assert_eq!(fixed(openai, level)["reasoning"], json!({ "summary": "auto" }));
        let gemini = json!({ "generationConfig": { "topP": 1, "thinkingConfig": { "thinkingLevel": "low" } } });
        assert_eq!(fixed(gemini, "Thinking level is not supported for this model.")["generationConfig"], json!({ "topP": 1 }));
        let chat = json!({ "reasoning_effort": "none", "messages": [{ "role": "assistant", "reasoning_content": "x" }] });
        assert!(fixed(chat.clone(), "Reasoning is mandatory for this endpoint and cannot be disabled.")["reasoning_effort"].is_null());
        assert!(fixed(chat, "Unknown field reasoning_content")["messages"][0]["reasoning_content"].is_null());
    }

    #[test]
    fn images_become_a_note_only_when_the_model_cannot_see() {
        let body = json!({ "messages": [{ "role": "user", "content": [
            { "type": "text", "text": "look" }, { "type": "image_url", "image_url": { "url": "data:" } },
        ] }] });
        for problem in [
            "messages[0]: unknown variant `image_url`, expected `text`",
            "No endpoints found that support image input",
            "messages[1].content must be a string",
            "This model does not support images.",
        ] {
            assert_eq!(fixed(body.clone(), problem)["messages"][0]["content"], format!("look\n\n{IMAGE_NOTE}"), "{problem}");
        }
        assert_eq!(plan(&body, "image exceeds 5 MB maximum"), None);
    }

    #[test]
    fn thinking_goes_oldest_first() {
        let thinking = json!({ "type": "thinking", "thinking": "", "signature": "s" });
        let body = json!({ "messages": [
            { "role": "user", "content": [{ "type": "text", "text": "a" }] },
            { "role": "assistant", "content": [thinking, { "type": "text", "text": "b" }] },
            { "role": "user", "content": [{ "type": "text", "text": "c" }] },
            { "role": "assistant", "content": [thinking, { "type": "tool_use" }] },
            { "role": "user", "content": [{ "type": "tool_result" }] },
        ] });
        let problem = "Invalid `signature` in `thinking` block. The block is bound to a different conversation.";
        let once = fixed(body, problem);
        assert_eq!(once["messages"][1]["content"].as_array().unwrap().len(), 1);
        assert_eq!(once["messages"][3]["content"].as_array().unwrap().len(), 2);
        let twice = fixed(once, problem);
        assert_eq!(twice["messages"][3]["content"].as_array().unwrap().len(), 1);
        assert_eq!(plan(&twice, problem), None);
    }

    #[test]
    fn accepted_fixes_apply_to_the_next_request() {
        learn("repair-test", vec![Fix::Drop("top_p"), Fix::AllThinking]);
        let mut body = json!({ "top_p": 1, "messages": [{ "role": "assistant", "content": [{ "type": "thinking" }] }] });
        apply_learned("repair-test", &mut body);
        assert!(body["top_p"].is_null());
        assert_eq!(body["messages"][0]["content"].as_array().unwrap().len(), 1);
    }
}
