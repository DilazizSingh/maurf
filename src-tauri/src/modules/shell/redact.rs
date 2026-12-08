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

static PRIVATE_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)(-----BEGIN [A-Z ]*PRIVATE KEY-----).*?(-----END [A-Z ]*PRIVATE KEY-----|\z)").expect("private-key pattern")
});

/// A quoted value given to a secret-looking name. Unlike `ENV_ASSIGN` it needs
/// the quotes, so types and expressions (`apiKey: string`, `password = read()`) stay.
static CODE_ASSIGN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(\b\w*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE[_-]?KEY|CREDENTIALS?)\w*["']?\s*(?::\s*&?(?:'static )?\w+\s*)?[:=]>?\s*)(["'`])[^\s"'`$<>{}]{8,}["'`]"#,
    )
    .expect("code-assign pattern")
});

/// Prose and settings: `the password is x`, `token: x`, `API_KEY=x`.
static STATED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(pass(?:word|wd|phrase|code)?|pwd|secret|token|credentials?|(?:api|access|private|signing|encryption)[ _-]?key|\bpin)\w*["'`]?\s*(?:[:=]|\bis\b|\bare\b)\s*["'`]?([^\s"'`,;]{4,})"#,
    )
    .expect("stated pattern")
});
static URL_LOGIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\w+://[^\s/:@]+:([^\s/@]+)@").expect("url-login pattern"));
static LONG_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_+=-]{32,}").expect("long-word pattern"));

/// A reference to a secret (`$TOKEN`, `<token>`, `process.env.X`), not the secret.
fn is_placeholder(value: &str) -> bool {
    value.starts_with(['$', '<', '{', '%', '*']) || value.contains("env.") || value.contains("env[") || value.contains("...")
}

/// What kind of secret `text` seems to hold. Stricter than `redact`: it decides
/// what may be kept on disk, where a false alarm only asks for other words.
pub fn secret_kind(text: &str) -> Option<&'static str> {
    if let Some((kind, _)) = PATTERNS.iter().find(|(_, re)| re.is_match(text)) {
        return Some(kind);
    }
    if PRIVATE_KEY.is_match(text) {
        return Some("private key");
    }
    if URL_LOGIN.captures_iter(text).any(|c| !is_placeholder(&c[1])) {
        return Some("password in a URL");
    }
    let stated = STATED.captures_iter(text).any(|c| {
        let value = &c[2];
        // "the token is stored in ..." is fine; a value has digits or odd characters.
        let odd = value.chars().any(|c| c.is_ascii_digit() || "!@#$%^&*+=~".contains(c));
        let assigned = c[1].to_lowercase().starts_with("pass") && c[0].contains(['=', ':']) && value.len() >= 6;
        !is_placeholder(value) && (odd || assigned)
    });
    if stated {
        return Some("password or key");
    }
    let random = LONG_WORD.find_iter(text).any(|m| {
        let w = m.as_str();
        w.bytes().filter(u8::is_ascii_digit).count() >= 3
            && w.bytes().any(|b| b.is_ascii_uppercase())
            && w.bytes().any(|b| b.is_ascii_lowercase())
    });
    random.then_some("random token")
}

// Owned only when something matched, so clean output is never copied.
fn replace<'t>(text: Cow<'t, str>, re: &Regex, with: &str) -> Cow<'t, str> {
    match re.replace_all(&text, with) {
        Cow::Owned(s) => Cow::Owned(s),
        Cow::Borrowed(_) => text,
    }
}

fn tokens(text: &str) -> Cow<'_, str> {
    PATTERNS
        .iter()
        .fold(Cow::Borrowed(text), |out, (kind, re)| replace(out, re, &format!("<REDACTED:{kind}>")))
}

pub fn redact(text: &str) -> Cow<'_, str> {
    replace(tokens(text), &ENV_ASSIGN, "${1}=${2}<REDACTED>${2}")
}

/// `redact` for source code sent to a model: literal secrets go, code stays readable.
pub fn redact_code(text: &str) -> Cow<'_, str> {
    let out = replace(tokens(text), &PRIVATE_KEY, "${1}<REDACTED>${2}");
    replace(out, &CODE_ASSIGN, "${1}${2}<REDACTED>${2}")
}

/// Masks everything `secret_kind` would find, for text that leaves the
/// machine in a shared file. Returns the text and how many secrets it masked.
pub fn scrub(text: &str) -> (String, usize) {
    let mut n = 0;
    let mut out = |text: Cow<'_, str>, re: &Regex, with: &dyn Fn(&regex::Captures) -> String| -> String {
        re.replace_all(&text, |c: &regex::Captures| {
            let masked = with(c);
            if masked != c[0] {
                n += 1;
            }
            masked
        })
        .into_owned()
    };
    let mut s = text.to_string();
    for (kind, re) in PATTERNS.iter() {
        s = out(Cow::Owned(s), re, &|_| format!("<REDACTED:{kind}>"));
    }
    s = out(Cow::Owned(s), &PRIVATE_KEY, &|_| "<REDACTED:private key>".into());
    s = out(Cow::Owned(s), &URL_LOGIN, &|c| if is_placeholder(&c[1]) { c[0].to_string() } else { c[0].replace(&c[1], "<REDACTED>") });
    s = out(Cow::Owned(s), &ENV_ASSIGN, &|c| if c[0].contains("<REDACTED") { c[0].to_string() } else { format!("{}={}<REDACTED>{}", &c[1], &c[2], &c[2]) });
    s = out(Cow::Owned(s), &STATED, &|c| {
        let value = &c[2];
        let odd = value.chars().any(|c| c.is_ascii_digit() || "!@#$%^&*+=~".contains(c));
        let assigned = c[1].to_lowercase().starts_with("pass") && c[0].contains(['=', ':']) && value.len() >= 6;
        if is_placeholder(value) || value.contains("REDACTED") || !(odd || assigned) { c[0].to_string() } else { c[0].replace(value, "<REDACTED>") }
    });
    s = out(Cow::Owned(s), &LONG_WORD, &|c| {
        let w = &c[0];
        let random = w.bytes().filter(u8::is_ascii_digit).count() >= 3 && w.bytes().any(|b| b.is_ascii_uppercase()) && w.bytes().any(|b| b.is_ascii_lowercase());
        if random { "<REDACTED:token>".into() } else { w.to_string() }
    });
    (s, n)
}

#[cfg(test)]
mod tests {
    use super::{redact, redact_code, scrub, secret_kind};

    #[test]
    fn scrub_leaves_nothing_secret_kind_would_find() {
        let leaky = "use sk-proj-abcdefghijklmnopqrstuvwx, the password is hunter2!, \
            https://me:s3cret@host/x, OPENAI_API_KEY=abc123, id Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lm here, \
            -----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----";
        assert!(secret_kind(leaky).is_some());
        let (clean, n) = scrub(leaky);
        assert_eq!(secret_kind(&clean), None, "{clean}");
        assert!(n >= 5, "{n}: {clean}");
        let plain = "Run cargo test, then read the token docs. The password is stored in the keychain.";
        assert_eq!(scrub(plain), (plain.to_string(), 0));
    }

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
    fn code_loses_literal_secrets_but_keeps_types_and_expressions() {
        let code = "interface A { apiKey: string; token?: string }
let password = read_password(path);
const label = \"Enter your API key\";
const TOKEN_LABEL = \"Paste the token\";
if (token === \"\") {}
url: `${base}?token=${token}`";
        assert!(matches!(redact_code(code), std::borrow::Cow::Borrowed(_)), "{}", redact_code(code));
        for secret in [
            "const API_KEY = \"hunter2hunter2\";",
            "const DB_PASSWORD: &str = \"hunter2hunter2\";",
            "{ \"client_secret\": \"hunter2hunter2\" }",
            "password='hunter2hunter2'",
            "-----BEGIN RSA PRIVATE KEY-----
hunter2hunter2
-----END RSA PRIVATE KEY-----",
            "key = \"ghp_abcdefghijklmnopqrstuvwxyz0123hunter2\"",
        ] {
            let out = redact_code(secret);
            assert!(out.contains("<REDACTED") && !out.contains("hunter2"), "{out}");
        }
    }

    #[test]
    fn stored_text_is_scanned_for_stated_secrets() {
        for secret in [
            "The staging password is hunter2!",
            "password: swordfish",
            "DB_TOKEN=abc123",
            "api key: 9f8e7d6c",
            "postgres://admin:s3cret@db/app",
            "Use Zm9vYmFyMTIzNDU2Nzg5MEFCQ0RFRkdISUpLTE1O for staging",
            "deploy with ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        ] {
            assert!(secret_kind(secret).is_some(), "{secret}");
        }
        for fine in [
            "The token is stored in the OS keyring.",
            "API keys are read from process.env.OPENAI_KEY",
            "Set password: $DB_PASSWORD in the shell",
            "Passwords are hashed with argon2id",
            "postgres://$USER:$PASS@db/app",
            "Fixed in 27794d88aabbccddeeff00112233445566778899",
            "Use useGhosttyTerminalSessionControllerFactory for panes",
            "The secret scan is in redact.rs",
        ] {
            assert_eq!(secret_kind(fine), None, "{fine}");
        }
    }

    #[test]
    fn leaves_ordinary_output_alone_without_copying() {
        let text = "Compiling maurf v0.9.0\n   Finished dev [unoptimized] in 3.2s";
        assert!(matches!(redact(text), std::borrow::Cow::Borrowed(_)));
    }
}
