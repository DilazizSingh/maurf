//! WiFi passwords and tokens in firmware sources and serial output, hidden from
//! the model. A file the agent reads shows each secret as `<REDACTED#n>`; when
//! it writes the file back, `restore` puts the real values in again, so an edit
//! never replaces a password with its marker.

use std::path::Path;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use tauri::{AppHandle, Manager};

use super::{lock, EmbeddedProject, EmbeddedState};

/// `const char* password = "..."`, `#define WIFI_PASS "..."`, `char ssid_pwd[] = "..."`.
static FIRMWARE_SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)((?:#define\s+)?\b\w*(?:pass|psk|pwd|secret|token|api_?key|auth)\w*(?:\s*\[\s*\d*\s*\])?\s*=?\s*)"[^"\n]*""#).expect("firmware secret pattern")
});
/// `WiFi.begin("ssid", "password")`, `WiFi.softAP(ssid, "password")`.
static WIFI_BEGIN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(\b(?:begin|softAP)\s*\(\s*(?:"[^"\n]*"|[\w.]+)\s*,\s*)"[^"\n]*""#).expect("wifi begin pattern")
});
/// What `redact` leaves in place of a secret.
static MARKER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<REDACTED(?::[\w .-]+)?>").expect("marker pattern"));
/// A secret of the file the agent read, numbered in reading order.
static NUMBERED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<REDACTED#(\d+)>").expect("numbered marker pattern"));

/// A quoted value that is a marker already is left as it is.
fn mask(c: &Captures) -> String {
    let quoted = &c[0][c[1].len()..];
    if quoted.starts_with("\"<REDACTED") {
        c[0].to_string()
    } else {
        format!("{}\"<REDACTED>\"", &c[1])
    }
}

/// Masks secrets in toolchain and serial output and in sources sent to a model;
/// compilers quote source lines, and sketches keep WiFi passwords as string literals.
pub fn redact(text: &str) -> String {
    let text = crate::modules::shell::redact::redact_code(text);
    let text = FIRMWARE_SECRET.replace_all(&text, mask);
    WIFI_BEGIN.replace_all(&text, mask).into_owned()
}

/// The file as the agent sees it, each secret numbered; None when it holds none.
pub fn view(text: &str) -> Option<String> {
    let redacted = redact(text);
    if redacted == text {
        return None;
    }
    let mut n = 0;
    Some(
        MARKER
            .replace_all(&redacted, |_: &Captures| {
                n += 1;
                format!("<REDACTED#{n}>")
            })
            .into_owned(),
    )
}

/// The secrets of `original`, in the order `view` numbers them. None when they
/// cannot be told apart (two with nothing between them).
fn values(original: &str) -> Option<Vec<String>> {
    let redacted = redact(original);
    let marks: Vec<_> = MARKER.find_iter(&redacted).collect();
    let (mut values, mut at, mut last) = (Vec::new(), 0, 0);
    for (i, m) in marks.iter().enumerate() {
        let before = &redacted[last..m.start()];
        if !original[at..].starts_with(before) {
            return None;
        }
        at += before.len();
        let after = &redacted[m.end()..marks.get(i + 1).map_or(redacted.len(), |n| n.start())];
        // Each pattern ends a secret at a character it may not hold, so the text
        // after it is found where the secret ends.
        let end = match (after.is_empty(), i + 1 == marks.len()) {
            (true, true) => original.len(),
            (true, false) => return None,
            _ => at + original[at..].find(after)?,
        };
        values.push(original[at..end].to_string());
        (at, last) = (end, m.end());
    }
    (original[at..] == redacted[last..]).then_some(values)
}

/// `edited`, the agent's new version of the file it read through `view`, with
/// the real secrets of `original` put back in place of their markers.
pub fn restore(original: &str, edited: &str) -> Result<String, String> {
    if !edited.contains("<REDACTED") {
        return Ok(edited.to_string());
    }
    // A bare marker the file did not have would overwrite a secret with it.
    if MARKER.find_iter(edited).count() > MARKER.find_iter(original).count() {
        return Err("Not written: it would replace a hidden secret with <REDACTED>. Keep each <REDACTED#n> exactly as read_file showed it.".into());
    }
    if !NUMBERED.is_match(edited) {
        return Ok(edited.to_string());
    }
    let values = values(original).ok_or("Not written: the hidden secrets of this file could not be matched up. Ask the user to make this change.")?;
    let mut unknown = None;
    let out = NUMBERED.replace_all(edited, |c: &Captures| {
        match c[1].parse::<usize>().ok().and_then(|n| values.get(n.wrapping_sub(1))) {
            Some(v) => v.clone(),
            None => {
                unknown.get_or_insert_with(|| c[0].to_string());
                c[0].to_string()
            }
        }
    });
    match unknown {
        Some(m) => Err(format!("Not written: {m} is not a secret of this file. Read the file again and keep its <REDACTED#n> markers as they are.")),
        None => Ok(out.into_owned()),
    }
}

fn same_or_under(path: &str, root: &str) -> bool {
    let norm = |s: &str| {
        let s = s.replace('\\', "/");
        let s = s.trim_end_matches('/');
        if cfg!(windows) { s.to_lowercase() } else { s.to_string() }
    };
    let (path, root) = (norm(path), norm(root));
    path == root || path.starts_with(&format!("{root}/"))
}

/// The open firmware project's root, if any.
fn project_root(app: &AppHandle) -> Option<String> {
    let project = lock(&app.state::<EmbeddedState>().open).project.clone()?;
    Some(match project {
        EmbeddedProject::Arduino { root, .. } | EmbeddedProject::Platformio { root, .. } | EmbeddedProject::Rust { root, .. } => root,
    })
}

/// Whether `path` belongs to the open firmware project.
pub fn covers(app: &AppHandle, path: &str) -> bool {
    project_root(app).is_some_and(|root| same_or_under(path, &root) || same_or_under(&crate::modules::fs::to_canon(Path::new(path)), &root))
}

/// `text` from `path` as a model may see it.
pub fn for_model(app: &AppHandle, path: &str, text: String) -> String {
    if covers(app, path) {
        redact(&text)
    } else {
        text
    }
}

/// Every string in a tool's result, redacted.
fn redact_value(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::String(s) if s.contains(['"', '-']) || s.len() >= 32 => {
            let r = redact(s);
            if r != *s {
                *s = r;
            }
        }
        serde_json::Value::Array(items) => items.iter_mut().for_each(redact_value),
        serde_json::Value::Object(map) => map.values_mut().for_each(redact_value),
        _ => {}
    }
}

/// A file of the open firmware project as the agent reads it; None when nothing is hidden.
#[tauri::command]
pub fn embedded_secret_view(app: AppHandle, path: String, text: String) -> Option<String> {
    covers(&app, &path).then(|| view(&text)).flatten()
}

/// The agent's new content for `path`, its hidden secrets put back from `original`.
#[tauri::command]
pub fn embedded_secret_restore(app: AppHandle, path: String, original: String, edited: String) -> Result<String, String> {
    if covers(&app, &path) {
        restore(&original, &edited)
    } else {
        Ok(edited)
    }
}

/// A tool result with secrets masked, while a firmware project is open.
#[tauri::command]
pub async fn embedded_redact_model(app: AppHandle, mut value: serde_json::Value) -> serde_json::Value {
    if project_root(&app).is_some() {
        value = tauri::async_runtime::spawn_blocking(move || {
            redact_value(&mut value);
            value
        })
        .await
        .unwrap_or(serde_json::Value::Null);
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    const SKETCH: &str = "#include <WiFi.h>\n#define WIFI_PASS \"hunter2!\"\nconst char* ssid = \"home\";\nconst char* password = \"p@ss word\";\nvoid setup() {\n  WiFi.begin(ssid, \"inline-secret\");\n  Serial.begin(115200);\n}\n";

    #[test]
    fn view_numbers_each_secret_and_hides_its_value() {
        let v = view(SKETCH).unwrap();
        assert!(v.contains("#define WIFI_PASS \"<REDACTED#1>\""), "{v}");
        assert!(v.contains("password = \"<REDACTED#2>\""), "{v}");
        assert!(v.contains("WiFi.begin(ssid, \"<REDACTED#3>\")"), "{v}");
        assert!(v.contains("ssid = \"home\"") && v.contains("Serial.begin(115200)"));
        for secret in ["hunter2!", "p@ss word", "inline-secret"] {
            assert!(!v.contains(secret));
        }
        assert_eq!(view("void loop() {}\n"), None);
        // Seen again (a tool result of a viewed file), the markers stay numbered.
        assert_eq!(redact(&v), v);
    }

    #[test]
    fn restore_puts_the_secrets_back_after_an_edit() {
        let v = view(SKETCH).unwrap();
        let edited = v.replace("Serial.begin(115200);", "Serial.begin(9600);\n  Serial.println(\"up\");").replace("const char* password", "static const char* password");
        let restored = restore(SKETCH, &edited).unwrap();
        assert_eq!(restored, SKETCH.replace("Serial.begin(115200);", "Serial.begin(9600);\n  Serial.println(\"up\");").replace("const char* password", "static const char* password"));
        // Moved lines keep their own secret.
        let moved = v.replace("#define WIFI_PASS \"<REDACTED#1>\"\n", "") + "#define WIFI_PASS \"<REDACTED#1>\"\n";
        assert!(restore(SKETCH, &moved).unwrap().ends_with("#define WIFI_PASS \"hunter2!\"\n"));
        assert!(restore(SKETCH, &v.replace("<REDACTED#2>", "<REDACTED>")).is_err());
        assert!(restore(SKETCH, &v.replace("<REDACTED#2>", "<REDACTED#9>")).is_err());
        assert_eq!(restore(SKETCH, "void loop() {}\n").unwrap(), "void loop() {}\n");
    }

    #[test]
    fn restore_handles_tokens_and_end_of_text() {
        let original = "const char* API_KEY = \"abcd1234efgh5678\";\n// gh: ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let v = view(original).unwrap();
        assert!(!v.contains("abcd1234efgh5678") && v.ends_with("<REDACTED#2>"), "{v}");
        assert_eq!(restore(original, &v).unwrap(), original);
    }

    #[test]
    fn paths_under_the_project_are_covered() {
        assert!(same_or_under("C:/p/Blink/Blink.ino", "C:\\p\\Blink"));
        assert!(same_or_under("C:/p/Blink", "C:/p/Blink/"));
        assert!(!same_or_under("C:/p/Blink2/x.ino", "C:/p/Blink"));
    }

    #[test]
    fn tool_results_are_redacted_deep() {
        let mut v = serde_json::json!({"matches": [{"line": "#define WIFI_PASS \"hunter2!\""}], "n": 1});
        redact_value(&mut v);
        assert_eq!(v["matches"][0]["line"], "#define WIFI_PASS \"<REDACTED>\"");
    }
}
