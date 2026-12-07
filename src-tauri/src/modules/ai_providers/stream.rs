//! Server-sent events in, AI SDK stream parts (one JSON object per line) out.
//! Every provider's decoder writes through the same `Emitter`, so blocks, tool
//! calls, usage and errors look identical to the agent whoever sent them.

use serde_json::{json, Map, Value};

/// Splits a response body into the data of its server-sent events. A server
/// that can't stream sends one JSON object, which counts as one event.
#[derive(Default)]
pub struct Sse {
    line: Vec<u8>,
    data: Vec<u8>,
    /// Decided by the first character.
    whole: Option<bool>,
}

/// One event never gets near this; a body that does is not an event stream.
const MAX_EVENT_BYTES: usize = 32 * 1024 * 1024;

impl Sse {
    pub fn feed(&mut self, mut chunk: &[u8], mut each: impl FnMut(&[u8])) -> Result<(), String> {
        if self.whole.is_none() {
            self.whole = chunk.iter().find(|b| !b.is_ascii_whitespace()).map(|b| *b == b'{');
        }
        if self.whole == Some(true) {
            self.data.extend_from_slice(chunk);
            chunk = &[];
        }
        while let Some(at) = chunk.iter().position(|b| *b == b'\n') {
            self.line.extend_from_slice(&chunk[..at]);
            chunk = &chunk[at + 1..];
            self.end_line(&mut each);
        }
        self.line.extend_from_slice(chunk);
        if self.line.len() + self.data.len() > MAX_EVENT_BYTES {
            return Err("the provider sent an oversized event".into());
        }
        Ok(())
    }

    /// Servers may close without the blank line that ends the last event.
    pub fn end(&mut self, mut each: impl FnMut(&[u8])) {
        self.end_line(&mut each);
        self.end_line(&mut each);
    }

    fn end_line(&mut self, each: &mut impl FnMut(&[u8])) {
        let line = self.line.strip_suffix(b"\r").unwrap_or(&self.line);
        if line.is_empty() {
            if !self.data.is_empty() {
                each(&self.data);
                self.data.clear();
            }
        } else if let Some(value) = line.strip_prefix(b"data:") {
            if !self.data.is_empty() {
                self.data.push(b'\n');
            }
            self.data.extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
        }
        self.line.clear();
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Block {
    Text,
    Reasoning,
}

impl Block {
    fn name(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Reasoning => "reasoning",
        }
    }
}

/// Counts as a provider reports them; absent ones stay unknown, not zero.
#[derive(Default)]
pub struct Usage {
    pub input: Option<u64>,
    pub cache_read: Option<u64>,
    pub cache_write: Option<u64>,
    pub output: Option<u64>,
    pub reasoning: Option<u64>,
}

impl Usage {
    fn json(&self) -> Value {
        let some = |pairs: [(&str, Option<u64>); 4]| -> Value {
            pairs
                .into_iter()
                .filter_map(|(k, v)| Some((k.to_owned(), json!(v?))))
                .collect::<Map<_, _>>()
                .into()
        };
        let fresh = self.input.map(|n| n.saturating_sub(self.cache_read.unwrap_or(0) + self.cache_write.unwrap_or(0)));
        json!({
            "inputTokens": some([("total", self.input), ("noCache", fresh), ("cacheRead", self.cache_read), ("cacheWrite", self.cache_write)]),
            "outputTokens": some([
                ("total", self.output),
                ("text", self.output.map(|n| n.saturating_sub(self.reasoning.unwrap_or(0)))),
                ("reasoning", self.reasoning),
                ("", None),
            ]),
        })
    }
}

pub struct Emitter {
    out: Vec<u8>,
    /// Who wrote this reply, kept on its reasoning and signatures: they mean
    /// nothing to another model (see `Target::wrote`).
    stamp: Value,
    secrets: Vec<String>,
    open: Option<Block>,
    blocks: usize,
    /// Metadata for the open block, sent when it closes.
    note: Map<String, Value>,
    pub usage: Usage,
    pub finish: (&'static str, Option<String>),
    pub called_tool: bool,
    /// What the model wrote, for counting tokens when the provider doesn't.
    pub said: String,
    /// What the request cost (usage.rs), sent with the finish part.
    pub cost: Option<Value>,
}

impl Emitter {
    pub fn new(stamp: Value, secrets: Vec<String>) -> Self {
        let mut emitter = Self {
            out: Vec::new(),
            stamp,
            secrets,
            open: None,
            blocks: 0,
            note: Map::new(),
            usage: Usage::default(),
            finish: ("other", None),
            called_tool: false,
            said: String::new(),
            cost: None,
        };
        emitter.push(&json!({ "type": "stream-start", "warnings": [] }));
        emitter
    }

    pub fn take(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.out)
    }

    fn push(&mut self, part: &Value) {
        let _ = serde_json::to_writer(&mut self.out, part);
        self.out.push(b'\n');
    }

    fn enter(&mut self, block: Block) {
        if self.open == Some(block) {
            return;
        }
        self.close();
        self.open = Some(block);
        self.blocks += 1;
        self.push(&json!({ "type": format!("{}-start", block.name()), "id": self.blocks.to_string() }));
    }

    fn write(&mut self, block: Block, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.enter(block);
        self.said.push_str(delta);
        self.push(&json!({ "type": format!("{}-delta", block.name()), "id": self.blocks.to_string(), "delta": delta }));
    }

    pub fn text(&mut self, delta: &str) {
        self.write(Block::Text, delta);
    }

    pub fn reasoning(&mut self, delta: &str) {
        self.write(Block::Reasoning, delta);
    }

    /// Some reasoning is only a signature, with no text to show.
    pub fn open_reasoning(&mut self) {
        self.enter(Block::Reasoning);
    }

    /// Attaches provider data to the open block; without one there is nothing
    /// it could belong to.
    pub fn note(&mut self, provider: &str, value: Value) {
        if self.open.is_some() {
            self.note.insert(provider.into(), value);
        }
    }

    pub fn close(&mut self) {
        let Some(block) = self.open.take() else { return };
        let mut part = json!({ "type": format!("{}-end", block.name()), "id": self.blocks.to_string() });
        let note = std::mem::take(&mut self.note);
        if block == Block::Reasoning || !note.is_empty() {
            part["providerMetadata"] = self.stamped(note);
        }
        self.push(&part);
    }

    fn stamped(&self, mut note: Map<String, Value>) -> Value {
        note.insert("maurf".into(), self.stamp.clone());
        note.into()
    }

    pub fn tool_start(&mut self, id: &str, name: &str) {
        self.close();
        self.push(&json!({ "type": "tool-input-start", "id": id, "toolName": name }));
    }

    pub fn tool_delta(&mut self, id: &str, delta: &str) {
        if !delta.is_empty() {
            self.push(&json!({ "type": "tool-input-delta", "id": id, "delta": delta }));
        }
    }

    pub fn tool_call(&mut self, id: &str, name: &str, input: &str, note: Option<(&str, Value)>) {
        self.called_tool = true;
        let input = if input.trim().is_empty() { "{}" } else { input };
        self.said.push_str(name);
        self.said.push_str(input);
        self.push(&json!({ "type": "tool-input-end", "id": id }));
        let mut call = json!({ "type": "tool-call", "toolCallId": id, "toolName": name, "input": input });
        if let Some((provider, value)) = note {
            call["providerMetadata"] = self.stamped(Map::from_iter([(provider.to_owned(), value)]));
        }
        self.push(&call);
    }

    pub fn error(&mut self, code: Option<&str>, message: &str) {
        self.finish = ("error", None);
        let message = scrub(message, &self.secrets);
        self.push(&json!({ "type": "error", "error": { "code": code, "message": message } }));
    }

    pub fn end(&mut self) {
        self.close();
        let (unified, raw) = std::mem::replace(&mut self.finish, ("other", None));
        let mut reason = json!({ "unified": unified });
        if let Some(raw) = raw {
            reason["raw"] = raw.into();
        }
        let usage = self.usage.json();
        let mut part = json!({ "type": "finish", "finishReason": reason, "usage": usage });
        if let Some(cost) = self.cost.take() {
            part["providerMetadata"] = json!({ "maurf": { "usage": cost } });
        }
        self.push(&part);
    }
}

/// Provider replies sometimes quote what they were sent.
pub fn scrub(text: &str, secrets: &[String]) -> String {
    secrets
        .iter()
        .filter(|s| s.len() >= 4)
        .fold(text.to_owned(), |text, secret| text.replace(secret.as_str(), "[redacted]"))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::modules::ai_providers::Decoder;

    /// Every part a decoder emits for a list of events.
    pub fn decode(mut decoder: Box<dyn Decoder>, events: &[Value]) -> Vec<Value> {
        let mut out = Emitter::new(json!({ "source": "test", "model": "m" }), vec!["sk-secret".into()]);
        for event in events {
            decoder.event(event, &mut out);
        }
        decoder.end(&mut out);
        out.end();
        lines(&out.take())
    }

    pub fn lines(bytes: &[u8]) -> Vec<Value> {
        bytes.split(|b| *b == b'\n').filter(|l| !l.is_empty()).map(|l| serde_json::from_slice(l).unwrap()).collect()
    }

    pub fn of<'a>(parts: &'a [Value], kind: &str) -> Vec<&'a Value> {
        parts.iter().filter(|p| p["type"] == kind).collect()
    }

    pub fn joined(parts: &[Value], kind: &str) -> String {
        of(parts, kind).iter().map(|p| p["delta"].as_str().unwrap()).collect()
    }

    #[test]
    fn events_survive_any_chunking_line_ending_and_a_missing_last_blank_line() {
        let body = ": ping\r\nevent: x\r\ndata: {\"t\":\"é\"}\r\n\r\ndata: a\ndata: b\n\ndata:[DONE]".as_bytes();
        for size in 1..body.len() {
            let mut sse = Sse::default();
            let mut seen = Vec::new();
            for chunk in body.chunks(size) {
                sse.feed(chunk, |data| seen.push(String::from_utf8(data.to_vec()).unwrap())).unwrap();
            }
            sse.end(|data| seen.push(String::from_utf8(data.to_vec()).unwrap()));
            assert_eq!(seen, ["{\"t\":\"é\"}", "a\nb", "[DONE]"], "chunks of {size}");
        }
    }

    #[test]
    fn errors_never_carry_the_key() {
        let mut out = Emitter::new(Value::Null, vec!["sk-secret".into()]);
        out.error(Some("bad"), "key sk-secret was refused");
        assert!(!String::from_utf8(out.take()).unwrap().contains("sk-secret"));
    }
}
