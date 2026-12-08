//! Conversations and run summaries as portable files a team shares through
//! Git: Markdown to read, with the same record as JSON inside for Maurf to
//! import. No links, no server.
//!
//! The app hands over what it has (messages, a run's board, diffs); this cuts
//! it into items the user previews and can drop, masks every likely secret,
//! and refuses to write a file that still looks like it holds one. Imported
//! files are masked again: they came from someone else.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;

use crate::modules::agent_defs::slug;
use crate::modules::fs::file::write_atomic;
use crate::modules::line_diff::unified;
use crate::modules::shell::redact::{scrub, secret_kind};
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};

const FORMAT: &str = "maurf-conversation";
pub const DIR: &str = ".maurf/conversations";
const MAX_ITEM: usize = 12_000;
const MAX_TOOL: usize = 4_000;
const MAX_DIFF_LINES: usize = 400;
const MAX_FILE: u64 = 8 * 1024 * 1024;
const MAX_ITEMS: usize = 2_000;

/// What the app has, to export.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Source {
    pub title: String,
    /// "chat" or "run".
    pub kind: String,
    /// The chat's messages as the app keeps them.
    pub messages: Vec<Value>,
    /// A run's board.
    pub run: Option<Value>,
    /// What the agents changed.
    pub diffs: Vec<FileDiff>,
    /// How it ended, in words.
    pub outcome: Option<String>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct FileDiff {
    pub file: String,
    pub diff: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Item {
    pub id: usize,
    /// prompt, context, reply, tool, diff or outcome.
    pub kind: String,
    pub title: String,
    pub text: String,
    /// Secrets masked in it.
    #[serde(default)]
    pub redacted: usize,
}

/// One exported conversation or run: the file's JSON.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Shared {
    pub format: String,
    pub version: u32,
    pub title: String,
    pub kind: String,
    pub created_ms: u64,
    pub items: Vec<Item>,
}

fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let at = text.floor_char_boundary(max);
    format!("{}\n[… {} more characters left out …]", &text[..at], text.len() - at)
}

static CONTEXT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?s)<(selection|file|snippet|env)\b([^>]*)>(.*?)</(?:selection|file|snippet|env)>"#).expect("context pattern"));
static ATTR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?:path|name|source|title)="([^"]*)""#).expect("attr pattern"));

struct Builder {
    items: Vec<Item>,
}

impl Builder {
    fn add(&mut self, kind: &str, title: impl Into<String>, text: &str) {
        let text = text.trim();
        if text.is_empty() || self.items.len() >= MAX_ITEMS {
            return;
        }
        let (title, a) = scrub(&title.into());
        let (text, b) = scrub(&clip(text, MAX_ITEM));
        self.items.push(Item { id: self.items.len(), kind: kind.into(), title, text, redacted: a + b });
    }

    fn user(&mut self, text: &str) {
        for c in CONTEXT.captures_iter(text) {
            let name = ATTR.captures(&c[2]).map_or_else(|| c[1].to_string(), |a| a[1].to_string());
            self.add("context", format!("{} · {name}", &c[1]), &c[3]);
        }
        self.add("prompt", "You", &CONTEXT.replace_all(text, ""));
    }

    fn tool(&mut self, name: &str, part: &Value) {
        let input = &part["input"];
        let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let mut diff = |path: String, old: &str, new: &str| {
            let u = unified(old, new, MAX_DIFF_LINES);
            self.add("diff", path, &u.text);
        };
        match name {
            "edit" => return diff(s(&input["path"]), &s(&input["old_string"]), &s(&input["new_string"])),
            "write_file" => return diff(s(&input["path"]), "", &s(&input["content"])),
            "multi_edit" => {
                let path = s(&input["path"]);
                for e in input["edits"].as_array().into_iter().flatten() {
                    diff(path.clone(), &s(&e["old_string"]), &s(&e["new_string"]));
                }
                return;
            }
            _ => {}
        }
        let output = match &part["output"] {
            Value::Null => s(&part["errorText"]),
            Value::String(text) => text.clone(),
            v if v["stdout"].is_string() || v["stderr"].is_string() => format!("{}{}", s(&v["stdout"]), s(&v["stderr"])),
            v => serde_json::to_string_pretty(v).unwrap_or_default(),
        };
        let asked = match input["command"].as_str() {
            Some(command) => format!("$ {command}"),
            None => clip(&serde_json::to_string(input).unwrap_or_default(), 600),
        };
        self.add("tool", name.to_string(), &format!("{asked}\n\n{}", clip(&output, MAX_TOOL)));
    }

    fn message(&mut self, m: &Value) {
        let user = m["role"] == "user";
        for part in m["parts"].as_array().into_iter().flatten() {
            let kind = part["type"].as_str().unwrap_or_default();
            if kind == "text" {
                let text = part["text"].as_str().unwrap_or_default();
                if user { self.user(text) } else { self.add("reply", "Maurf", text) }
            } else if let Some(name) = kind.strip_prefix("tool-") {
                self.tool(name, part);
            } else if kind == "dynamic-tool" {
                self.tool(part["toolName"].as_str().unwrap_or("tool"), part);
            }
        }
    }

    fn run(&mut self, b: &Value) {
        let mut out = format!("Goal: {}\nState: {}\n", b["goal"].as_str().unwrap_or_default(), b["state"].as_str().unwrap_or_default());
        if let Some(cost) = b["cost"].as_f64() {
            out.push_str(&format!("Cost: ${cost:.4} · {} tokens\n", b["tokens"].as_u64().unwrap_or(0)));
        }
        out.push_str("\nSubtasks:\n");
        for s in b["subtasks"].as_array().into_iter().flatten() {
            let report = clip(s["result"].as_str().unwrap_or_default().trim(), 800);
            out.push_str(&format!("- {} ({}): {}{}\n", s["title"].as_str().unwrap_or_default(), s["role"].as_str().unwrap_or_default(), s["state"].as_str().unwrap_or_default(), if report.is_empty() { String::new() } else { format!(". {}", report.replace('\n', " ")) }));
        }
        let merge = &b["merge"];
        if merge.is_object() {
            out.push_str(&format!("\nMerged result: {}\n", merge["state"].as_str().unwrap_or_default()));
            for c in merge["checks"].as_array().into_iter().flatten() {
                out.push_str(&format!("- `{}`: {}\n", c["command"].as_str().unwrap_or_default(), c["state"].as_str().unwrap_or_default()));
            }
        }
        self.add("outcome", "Run", &out);
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// The export as the user previews it.
pub fn preview(src: &Source) -> Shared {
    let mut b = Builder { items: Vec::new() };
    for m in &src.messages {
        b.message(m);
    }
    if let Some(run) = &src.run {
        b.run(run);
    }
    for d in &src.diffs {
        b.add("diff", d.file.clone(), &d.diff);
    }
    if let Some(outcome) = &src.outcome {
        b.add("outcome", "Outcome", outcome);
    }
    let (title, _) = scrub(src.title.trim());
    Shared {
        format: FORMAT.into(),
        version: 1,
        title: if title.is_empty() { "Conversation".into() } else { clip(&title, 200) },
        kind: if src.kind == "run" { "run".into() } else { "chat".into() },
        created_ms: now_ms(),
        items: b.items,
    }
}

/// Masks everything again: before writing, and after reading someone else's file.
fn cleaned(mut s: Shared) -> Result<Shared, String> {
    if s.format != FORMAT {
        return Err("this is not a Maurf conversation file".into());
    }
    s.items.truncate(MAX_ITEMS);
    s.title = scrub(&s.title).0;
    for (i, item) in s.items.iter_mut().enumerate() {
        let (title, a) = scrub(&item.title);
        let (text, b) = scrub(&clip(&item.text, MAX_ITEM));
        (item.id, item.title, item.text, item.redacted) = (i, title, text, item.redacted + a + b);
    }
    Ok(s)
}

fn fence(text: &str) -> String {
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    "`".repeat(longest.max(2) + 1)
}

fn date(ms: u64) -> String {
    let (y, m, d) = crate::modules::memory::civil((ms / 86_400_000) as i64);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Markdown for people, with the record for Maurf at the end.
pub fn render(s: &Shared) -> Result<String, String> {
    let mut md = format!(
        "# {}\n\n_{} exported from Maurf on {} · {} items. Likely secrets were masked. Import it in Maurf to read it there or go on from it._\n",
        s.title,
        if s.kind == "run" { "A multi-agent run" } else { "A conversation" },
        date(s.created_ms),
        s.items.len()
    );
    for item in &s.items {
        let block = |lang: &str| format!("{f}{lang}\n{}\n{f}\n", item.text, f = fence(&item.text));
        md.push('\n');
        md.push_str(&match item.kind.as_str() {
            "prompt" => format!("## You\n\n{}\n", item.text),
            "reply" => format!("## Maurf\n\n{}\n", item.text),
            "context" => format!("### Context · {}\n\n{}", item.title, block("text")),
            "tool" => format!("### Tool · {}\n\n{}", item.title, block("text")),
            "diff" => format!("### Changes · {}\n\n{}", item.title, block("diff")),
            _ => format!("## {}\n\n{}\n", item.title, item.text),
        });
    }
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    let f = fence(&json);
    md.push_str(&format!("\n<details>\n<summary>Data for Maurf</summary>\n\n{f}json {FORMAT}\n{json}\n{f}\n\n</details>\n"));
    if let Some(kind) = secret_kind(&md) {
        return Err(format!("Not saved: it still holds what looks like a {kind}. Remove the item it is in."));
    }
    Ok(md)
}

/// The record inside a file `render` wrote.
pub fn parse(text: &str) -> Result<Shared, String> {
    let open = Regex::new(&format!(r"(?m)^(`{{3,}})json {FORMAT}\r?$")).expect("open pattern");
    let c = open.captures(text).ok_or("this file has no Maurf data in it")?;
    let fence = &c[1];
    let body = &text[c.get(0).map_or(0, |m| m.end())..];
    let end = body.lines().scan(0, |at, l| {
        let here = *at;
        *at += l.len() + 1;
        Some((here, l))
    });
    let at = end.into_iter().find(|(_, l)| l.trim_end() == fence).map(|(at, _)| at).ok_or("the Maurf data in this file is cut off")?;
    let shared: Shared = serde_json::from_str(&body[..at]).map_err(|e| format!("the Maurf data is damaged: {e}"))?;
    cleaned(shared)
}

/// What to put into a new chat to go on from it: prompts as the user's turns,
/// the rest as Maurf's.
#[derive(Serialize, Debug, PartialEq)]
pub struct Turn {
    pub role: &'static str,
    pub text: String,
}

pub fn turns(s: &Shared) -> Vec<Turn> {
    let mut out: Vec<Turn> = Vec::new();
    let mut context = String::new();
    for item in &s.items {
        let (role, text) = match item.kind.as_str() {
            "context" => {
                context.push_str(&format!("\n\n<context title=\"{}\">\n{}\n</context>", item.title, item.text));
                continue;
            }
            "prompt" => ("user", format!("{}{}", item.text, std::mem::take(&mut context))),
            "reply" => ("assistant", item.text.clone()),
            "diff" => ("assistant", format!("Changed {}:\n```diff\n{}\n```", item.title, item.text)),
            _ => ("assistant", format!("{}:\n```\n{}\n```", item.title, item.text)),
        };
        match out.last_mut() {
            Some(last) if last.role == role => {
                last.text.push_str("\n\n");
                last.text.push_str(&text);
            }
            _ => out.push(Turn { role, text }),
        }
    }
    out
}

#[derive(Serialize, Debug)]
pub struct Opened {
    pub shared: Shared,
    pub turns: Vec<Turn>,
    pub file: String,
}

fn open_file(path: &Path) -> Result<Opened, String> {
    if fs::metadata(path).map_err(|e| e.to_string())?.len() > MAX_FILE {
        return Err("that file is too large to be a conversation".into());
    }
    let shared = parse(&fs::read_to_string(path).map_err(|e| e.to_string())?)?;
    Ok(Opened { turns: turns(&shared), shared, file: path.to_string_lossy().into_owned() })
}

/// Writes the export into the project's conversations folder, under a new name.
fn save_in_project(root: &Path, s: &Shared) -> Result<PathBuf, String> {
    let dir = root.join(DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = format!("{}-{}", date(s.created_ms), slug(&s.title));
    let path = (1..).map(|n| dir.join(if n == 1 { format!("{stem}.md") } else { format!("{stem}-{n}.md") })).find(|p| !p.exists()).expect("a free name");
    write_atomic(&path, render(s)?.as_bytes()).map_err(|e| e.to_string())?;
    Ok(path)
}

#[derive(Serialize, Debug)]
pub struct Listed {
    pub file: String,
    pub title: String,
    pub kind: String,
    pub created_ms: u64,
    pub items: usize,
}

fn list(root: &Path) -> Vec<Listed> {
    let mut out: Vec<Listed> = fs::read_dir(root.join(DIR))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "md"))
        .filter_map(|p| {
            let s = open_file(&p).ok()?.shared;
            Some(Listed { file: p.to_string_lossy().into_owned(), title: s.title, kind: s.kind, created_ms: s.created_ms, items: s.items.len() })
        })
        .collect();
    out.sort_by_key(|l| std::cmp::Reverse(l.created_ms));
    out
}

fn project(app: &tauri::AppHandle, root: &str, workspace: Option<WorkspaceEnv>) -> Result<PathBuf, String> {
    let dir = fs::canonicalize(resolve_path(root, &WorkspaceEnv::from_option(workspace))).map_err(|e| e.to_string())?;
    if !app.state::<WorkspaceRegistry>().is_authorized(&dir) {
        return Err("that folder is not an open project".into());
    }
    Ok(dir)
}

#[tauri::command]
pub async fn share_preview(source: Source) -> Result<Shared, String> {
    crate::modules::fs::blocking(move || Ok(preview(&source))).await
}

/// Writes the items the user kept, to `path` or into the project. Returns where.
#[tauri::command]
pub async fn share_save(
    app: tauri::AppHandle,
    shared: Shared,
    path: Option<String>,
    root: Option<String>,
    workspace: Option<WorkspaceEnv>,
) -> Result<String, String> {
    let project = match (&path, root) {
        (None, Some(root)) => Some(project(&app, &root, workspace)?),
        (None, None) => return Err("choose where to save it".into()),
        _ => None,
    };
    crate::modules::fs::blocking(move || {
        let shared = cleaned(shared)?;
        let written = match (path, project) {
            (Some(path), _) => {
                write_atomic(Path::new(&path), render(&shared)?.as_bytes()).map_err(|e| e.to_string())?;
                PathBuf::from(path)
            }
            (None, Some(root)) => save_in_project(&root, &shared)?,
            (None, None) => unreachable!("checked above"),
        };
        Ok(written.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn share_list(app: tauri::AppHandle, root: String, workspace: Option<WorkspaceEnv>) -> Result<Vec<Listed>, String> {
    let dir = project(&app, &root, workspace)?;
    crate::modules::fs::blocking(move || Ok(list(&dir))).await
}

#[tauri::command]
pub async fn share_open(path: String) -> Result<Opened, String> {
    crate::modules::fs::blocking(move || open_file(Path::new(&path))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chat() -> Source {
        Source {
            title: "Fix the login".into(),
            kind: "chat".into(),
            messages: vec![
                json!({ "role": "user", "parts": [{ "type": "text", "text": "Why does login fail?\n<file path=\"src/auth.ts\">const KEY = \"sk-proj-abcdefghijklmnopqrstuvwx\";</file>" }] }),
                json!({ "role": "assistant", "parts": [
                    { "type": "reasoning", "text": "hmm" },
                    { "type": "text", "text": "The key is read too late." },
                    { "type": "tool-bash_run", "state": "output-available", "input": { "command": "npm test" }, "output": { "stdout": "1 failed ```", "exit_code": 1 } },
                    { "type": "tool-edit", "state": "output-available", "input": { "path": "src/auth.ts", "old_string": "a\nb", "new_string": "a\nc" } },
                ]}),
            ],
            outcome: Some("Done: 1 file changed. password: hunter2!".into()),
            ..Default::default()
        }
    }

    #[test]
    fn a_chat_becomes_items_without_secrets() {
        let s = preview(&chat());
        let kinds: Vec<&str> = s.items.iter().map(|i| i.kind.as_str()).collect();
        assert_eq!(kinds, ["context", "prompt", "reply", "tool", "diff", "outcome"]);
        assert_eq!(s.items[0].title, "file · src/auth.ts");
        assert!(s.items[0].redacted == 1 && !s.items[0].text.contains("sk-proj"));
        assert_eq!(s.items[1].text, "Why does login fail?");
        assert!(s.items[3].text.starts_with("$ npm test\n\n1 failed"));
        assert!(s.items[4].text.contains("-b\n+c"));
        assert!(!s.items[5].text.contains("hunter2"));
    }

    #[test]
    fn the_file_reads_as_markdown_and_round_trips() {
        let mut s = preview(&chat());
        s.items.retain(|i| i.kind != "context");
        let md = render(&s).unwrap();
        assert!(md.starts_with("# Fix the login\n"));
        assert!(md.contains("## You\n\nWhy does login fail?") && md.contains("```diff\n"));
        assert!(md.contains("````text\n$ npm test"), "a longer fence around text with backticks");
        let back = parse(&md).unwrap();
        assert_eq!(back.items, s.items.iter().enumerate().map(|(i, it)| Item { id: i, ..it.clone() }).collect::<Vec<_>>());
        let t = turns(&back);
        assert_eq!(t.iter().map(|t| t.role).collect::<Vec<_>>(), ["user", "assistant"]);
        assert!(t[1].text.contains("Changed src/auth.ts"));
    }

    #[test]
    fn imports_are_masked_again_and_checked() {
        let mut s = preview(&chat());
        s.items[2].text = "use ghp_abcdefghijklmnopqrstuvwxyz0123456789".into();
        let raw = format!("# x\n\n```json {FORMAT}\n{}\n```\n", serde_json::to_string(&s).unwrap());
        let back = parse(&raw).unwrap();
        assert!(back.items[2].text.contains("<REDACTED:github-token>") && back.items[2].redacted >= 1);
        assert!(parse("# just notes").is_err());
        assert!(parse(&raw.replace(FORMAT, "other-format")).is_err());
        let mut bad = s.clone();
        bad.format = "nope".into();
        assert!(cleaned(bad).is_err());
    }

    #[test]
    fn runs_and_project_folders() {
        let src = Source {
            title: "Ship sign-in".into(),
            kind: "run".into(),
            run: Some(json!({ "goal": "Ship sign-in", "state": "done", "cost": 0.5, "tokens": 900,
                "subtasks": [{ "title": "API", "role": "backend", "state": "done", "result": "Added routes." }],
                "merge": { "state": "passed", "checks": [{ "command": "cargo test", "state": "passed" }] } })),
            diffs: vec![FileDiff { file: "src/api.rs".into(), diff: "@@ -1 +1 @@\n-a\n+b".into() }],
            ..Default::default()
        };
        let s = preview(&src);
        assert_eq!(s.kind, "run");
        assert!(s.items[0].text.contains("- API (backend): done. Added routes.") && s.items[0].text.contains("`cargo test`: passed"));
        let tmp = tempfile::tempdir().unwrap();
        let a = save_in_project(tmp.path(), &s).unwrap();
        let b = save_in_project(tmp.path(), &s).unwrap();
        assert_ne!(a, b);
        assert!(a.starts_with(tmp.path().join(DIR)) && a.to_string_lossy().contains("ship-sign-in"));
        let listed = list(tmp.path());
        assert_eq!(listed.len(), 2);
        assert_eq!((listed[0].title.as_str(), listed[0].kind.as_str()), ("Ship sign-in", "run"));
    }
}
