//! What the agent asks for, before any provider's format: the AI SDK's
//! `LanguageModelV3CallOptions`, limited to the parts Maurf uses.

use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::modules::ai_models::{Caps, Effort};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Call {
    pub prompt: Vec<Message>,
    pub max_output_tokens: Option<u64>,
    pub temperature: Option<f64>,
    pub top_p: Option<f64>,
    pub tools: Vec<Tool>,
    pub tool_choice: Option<ToolChoice>,
    pub provider_options: Value,
}

impl Call {
    /// How long to think, when the caller says, as far as the model can.
    pub fn effort(&self, caps: &Caps) -> Option<Effort> {
        let asked = Effort::deserialize(&self.provider_options["maurf"]["effort"]).ok()?;
        caps.nearest(asked)
    }

    /// Everything the model reads as text, for counting tokens when the
    /// provider doesn't. Images are left out.
    pub fn text(&self) -> String {
        let mut out = String::new();
        let mut add = |text: &str| {
            out.push_str(text);
            out.push('\n');
        };
        for message in &self.prompt {
            let parts = match message {
                Message::System { content, .. } => {
                    add(content);
                    continue;
                }
                Message::User { content, .. } | Message::Assistant { content, .. } | Message::Tool { content, .. } => content,
            };
            for part in parts {
                match part {
                    Part::Text { text, .. } | Part::Reasoning { text, .. } => add(text),
                    Part::ToolCall { tool_name, input, .. } => add(&format!("{tool_name} {input}")),
                    Part::ToolResult { output, .. } => add(&output.text()),
                    Part::File { .. } | Part::Other => {}
                }
            }
        }
        for tool in &self.tools {
            add(&format!("{} {} {}", tool.name, tool.description, tool.input_schema));
        }
        out
    }

    /// Whether somebody reads the model's thinking as it is written.
    pub fn shows_thinking(&self) -> bool {
        self.provider_options["maurf"]["thoughts"] == true
    }

    /// Providers refuse tool calls in the history of a request that offers no
    /// tools, so there they are told as text.
    pub fn without_tools(&mut self) {
        let used = |m: &Message| match m {
            Message::Assistant { content, .. } => content.iter().any(|p| matches!(p, Part::ToolCall { .. })),
            m => matches!(m, Message::Tool { .. }),
        };
        if !self.tools.is_empty() || !self.prompt.iter().any(used) {
            return;
        }
        let say = |text: String| Part::Text { text, options: Value::Null };
        for message in std::mem::take(&mut self.prompt) {
            let message = match message {
                Message::Assistant { content, options } => {
                    let told = content.into_iter().filter_map(|part| match part {
                        // Signed for the calls that followed it.
                        Part::Reasoning { .. } => None,
                        Part::ToolCall { tool_name, input, .. } => Some(say(format!("[Used {tool_name} with {input}]"))),
                        part => Some(part),
                    });
                    Message::Assistant { content: told.collect(), options }
                }
                Message::Tool { content, options } => {
                    let told = content.into_iter().filter_map(|part| match part {
                        Part::ToolResult { tool_name, output, .. } => {
                            Some(say(format!("<tool_result tool=\"{tool_name}\">\n{}\n</tool_result>", output.text())))
                        }
                        _ => None,
                    });
                    Message::User { content: told.collect(), options }
                }
                message => message,
            };
            match (self.prompt.last_mut(), message) {
                // Some servers insist that the roles take turns.
                (Some(Message::User { content, options }), Message::User { content: more, options: newer }) => {
                    content.extend(more);
                    *options = newer;
                }
                (_, message) => self.prompt.push(message),
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "role", rename_all = "lowercase")]
pub enum Message {
    System {
        content: String,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
    User {
        content: Vec<Part>,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
    Assistant {
        content: Vec<Part>,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
    Tool {
        content: Vec<Part>,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Part {
    Text {
        text: String,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
    Reasoning {
        text: String,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
    /// `data` is base64. `providerOptions.maurf.image` names a stored image
    /// (see ai_images) that replaces it before sending.
    File {
        data: String,
        media_type: String,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
    ToolCall {
        tool_call_id: String,
        tool_name: String,
        input: Value,
        #[serde(default, rename = "providerOptions")]
        options: Value,
    },
    ToolResult {
        tool_call_id: String,
        tool_name: String,
        output: Output,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Output {
    Text { value: String },
    Json { value: Value },
    ErrorText { value: String },
    ErrorJson { value: Value },
    ExecutionDenied { reason: Option<String> },
    Content { value: Value },
}

impl Output {
    pub fn text(&self) -> String {
        match self {
            Self::Text { value } | Self::ErrorText { value } => value.clone(),
            Self::Json { value } | Self::ErrorJson { value } | Self::Content { value } => value.to_string(),
            Self::ExecutionDenied { reason } => reason.clone().unwrap_or_else(|| "Tool execution denied.".into()),
        }
    }

    pub fn is_error(&self) -> bool {
        matches!(self, Self::ErrorText { .. } | Self::ErrorJson { .. })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_schema: Value,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum ToolChoice {
    Auto,
    None,
    Required,
    Tool { tool_name: String },
}

/// The composer only attaches images; text files travel inside the prompt.
pub fn image_type(media_type: &str) -> Result<&str, String> {
    match media_type {
        "image/*" => Ok("image/jpeg"),
        t if t.starts_with("image/") => Ok(t),
        t => Err(format!("Models can't read {t} attachments.")),
    }
}

fn digest(id: &str) -> String {
    Sha256::digest(id.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Tool-call ids from one provider can be illegal at another. The mapping is
/// a pure function of the id, so a call and its result always agree.
pub fn safe_id(id: &str) -> String {
    let legal = !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if legal { id.to_owned() } else { format!("call_{}", &digest(id)[..32]) }
}

/// Mistral takes exactly nine letters or digits.
pub fn short_id(id: &str) -> String {
    let legal = id.len() == 9 && id.bytes().all(|b| b.is_ascii_alphanumeric());
    if legal { id.to_owned() } else { digest(id)[..9].to_owned() }
}

pub fn new_id() -> String {
    let mut bytes = [0u8; 12];
    let _ = getrandom::fill(&mut bytes);
    format!("call_{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_tools_the_history_tells_what_they_did() {
        let mut call = crate::modules::ai_providers::tests::history();
        call.without_tools();
        assert!(call.prompt.iter().any(|m| matches!(m, Message::Tool { .. })), "a request with tools keeps its calls");
        call.tools.clear();
        call.without_tools();
        let (mut told, mut last) = (String::new(), "");
        for message in &call.prompt {
            let (role, content) = match message {
                Message::System { .. } => continue,
                Message::User { content, .. } => ("user", content),
                Message::Assistant { content, .. } => ("assistant", content),
                Message::Tool { .. } => panic!("a tool message is left"),
            };
            assert_ne!(std::mem::replace(&mut last, role), role, "roles take turns");
            for part in content {
                match part {
                    Part::Text { text, .. } => told += text,
                    Part::File { .. } => {}
                    _ => panic!("only text and images are left"),
                }
            }
        }
        assert!(told.contains(r#"[Used read_file with {"path":"a.rs"}]"#), "{told}");
        assert!(told.contains("<tool_result tool=\"read_file\">\nfn main() {}\n</tool_result>") && told.contains("Not now"), "{told}");
    }

    #[test]
    fn foreign_tool_ids_become_legal_and_stay_paired() {
        assert_eq!(safe_id("toolu_01AbC"), "toolu_01AbC");
        let kimi = safe_id("functions.bash_run:0");
        assert_eq!(kimi, safe_id("functions.bash_run:0"));
        assert_ne!(kimi, safe_id("functions.bash_run:1"));
        assert!(kimi.len() <= 64 && kimi.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'));
        assert!(safe_id(&"x".repeat(80)).len() <= 64);
        assert_eq!(short_id("abcDEF123"), "abcDEF123");
        assert_eq!(short_id("toolu_01AbC").len(), 9);
    }
}
