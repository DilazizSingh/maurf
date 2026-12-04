//! Masks likely secrets in command output before the chat panel shows it.
//! Same patterns as `src/modules/ai/lib/redact.ts` (which guards terminal
//! buffers sent to the model); keep the two in step.

use std::borrow::Cow;
use std::sync::LazyLock;

use regex::Regex;

static PATTERNS: LazyLock<Vec<(&'static str, Regex)>> = LazyLock::new(|| {
    [
        ("openai-key", r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b"),
        ("anthropic-key", r"\bsk-ant-[A-Za-z0-9_-]{20,}\b"),
        ("aws-access-key", r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
        ("github-token", r"\bgh[opsur]_[A-Za-z0-9]{36,}\b"),
        ("github-pat", r"\bgithub_pat_[A-Za-z0-9_]{40,}\b"),
        ("google-api-key", r"\bAIza[0-9A-Za-z_-]{35}\b"),
        ("slack-token", r"\bxox[bpsare]-[A-Za-z0-9-]{10,}\b"),
        (
            "stripe-key",
            r"\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b",
        ),
        (
            "jwt",
            r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b",
        ),
        ("bearer", r"\bBearer\s+[A-Za-z0-9._-]{20,}"),
    ]
    .into_iter()
    .map(|(kind, re)| (kind, Regex::new(re).expect("redact pattern")))
    .collect()
});

static ENV_ASSIGN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)\b((?:[A-Z][A-Z0-9_]*)?(?:API[_-]?KEY|SECRET(?:[_-]?KEY)?|ACCESS[_-]?TOKEN|AUTH[_-]?TOKEN|PASSWORD|PASSWD|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET)[A-Z0-9_]*)\s*[:=]\s*(["']?)[^\s"';|&]+["']?"#,
    )
    .expect("env-assign pattern")
});

pub fn redact(text: &str) -> Cow<'_, str> {
    // Owned only when something matched, so clean output is never copied.
    fn owned(c: Cow<'_, str>) -> Option<String> {
        match c {
            Cow::Owned(s) => Some(s),
            Cow::Borrowed(_) => None,
        }
    }
    let mut out = Cow::Borrowed(text);
    for (kind, re) in PATTERNS.iter() {
        if let Some(s) = owned(re.replace_all(&out, format!("<REDACTED:{kind}>").as_str())) {
            out = Cow::Owned(s);
        }
    }
    if let Some(s) = owned(ENV_ASSIGN.replace_all(&out, "${1}=${2}<REDACTED>${2}")) {
        out = Cow::Owned(s);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::redact;

    #[test]
    fn masks_known_token_shapes_and_assignments() {
        let out = redact(
            "key sk-proj-abcdefghijklmnopqrstuvwx and ghp_abcdefghijklmnopqrstuvwxyz0123456789 \
             export OPENAI_API_KEY=\"hunter2hunter2\" password: swordfish",
        );
        assert!(!out.contains("abcdefghijklmnopqrstuvwx"));
        assert!(out.contains("<REDACTED:openai-key>"));
        assert!(out.contains("<REDACTED:github-token>"));
        assert!(out.contains("OPENAI_API_KEY=\"<REDACTED>\""));
        assert!(!out.contains("swordfish"));
    }

    #[test]
    fn leaves_ordinary_output_alone_without_copying() {
        let text = "Compiling maurf v0.9.0\n   Finished dev [unoptimized] in 3.2s";
        assert!(matches!(redact(text), std::borrow::Cow::Borrowed(_)));
    }
}
