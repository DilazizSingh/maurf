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

    /// Whether somebody reads the model's thinking as it is written.
    pub fn shows_thinking(&self) -> bool {
        self.provider_options["maurf"]["thoughts"] == true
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
    /// `data` is base64.
    File {
        data: String,
        media_type: String,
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
