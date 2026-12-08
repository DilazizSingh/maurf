//! Project memory: short facts about one project (conventions, decisions, how
//! to build and test, pitfalls, preferences) that carry over between chats.
//!
//! One Markdown file per project in the app's data directory, which the user can
//! read and edit by hand. With sharing on, a copy is kept in the project at
//! `.maurf/memory.md` so a team can commit it; entries others add or delete
//! there are picked up. Every change re-reads the file first and replaces it
//! atomically. Text that looks like a secret is never written.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager;

use super::ai_budget::count;
use super::code_intel::authorize_root;
use super::code_intel::chunk;
use super::code_intel::rank::Query;
use super::fs::file::write_atomic;
use super::fs::{blocking, to_canon};
use super::shell::redact::{redact, redact_code, secret_kind};
use super::workspace::WorkspaceEnv;

const MAX_ENTRIES: usize = 200;
const MAX_TITLE: usize = 120;
const MAX_TEXT: usize = 2_000;
const MAX_WHY: usize = 240;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// Share of words two entries have in common to count as the same one.
const SAME: f32 = 0.8;
const STALE_DAYS: i64 = 180;

/// Sent with one prompt, at most: entries, tokens, titles of the others.
const MAX_SENT: usize = 8;
const MAX_SENT_TOKENS: usize = 1_500;
const MAX_TITLES: usize = 15;
const MIN_SCORE: f32 = 0.45;

const SHARED_FILE: &str = ".maurf/memory.md";
const HEADER: &str = "What the Maurf agent remembers about this project. Each \"##\" heading is one entry; edit or delete them freely.";

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Convention,
    Decision,
    Build,
    Pitfall,
    Preference,
    #[default]
    Note,
}

impl Kind {
    const ALL: [(Kind, &'static str); 6] = [
        (Kind::Convention, "convention"),
        (Kind::Decision, "decision"),
        (Kind::Build, "build"),
        (Kind::Pitfall, "pitfall"),
        (Kind::Preference, "preference"),
        (Kind::Note, "note"),
    ];

    fn name(self) -> &'static str {
        Kind::ALL.iter().find(|(k, _)| *k == self).map_or("note", |(_, n)| n)
    }

    /// Relevance before any word matches. Preferences always apply.
    fn base(self) -> f32 {
        match self {
            Kind::Preference => 0.5,
            Kind::Convention => 0.3,
            Kind::Build => 0.25,
            _ => 0.1,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Author {
    User,
    Agent,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entry {
    pub id: String,
    pub kind: Kind,
    pub title: String,
    pub text: String,
    /// Why it was added.
    pub why: String,
    pub by: Author,
    /// UTC, `2026-12-06 14:05`; empty when the entry was written by hand.
    pub added: String,
    pub updated: String,
    pub disabled: bool,
    /// Was in the project's copy: missing there now means someone deleted it.
    #[serde(skip)]
    shared: bool,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Change {
    Add {
        kind: Kind,
        title: String,
        text: String,
        #[serde(default)]
        why: String,
    },
    Update {
        id: String,
        kind: Option<Kind>,
        title: Option<String>,
        text: Option<String>,
        why: Option<String>,
        disabled: Option<bool>,
    },
    Delete {
        ids: Vec<String>,
    },
    Clear,
}

// ---- dates ------------------------------------------------------------------------

/// Days since the epoch to year, month, day (Howard Hinnant's civil_from_days).
pub(crate) fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, doy - (153 * mp + 2) / 5 + 1)
}

fn days_of(date: &str) -> Option<i64> {
    let mut parts = date.get(..10)?.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    let y = if m <= 2 { y - 1 } else { y };
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    Some(y.div_euclid(400) * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468)
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

fn stamp(secs: i64) -> String {
    let (y, m, d) = civil(secs.div_euclid(86_400));
    let minutes = secs.rem_euclid(86_400) / 60;
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}", minutes / 60, minutes % 60)
}

// ---- Markdown -----------------------------------------------------------------------

fn hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())[..4].iter().map(|b| format!("{b:02x}")).collect()
}

fn is_fence(line: &str) -> bool {
    line.trim_start().starts_with("```")
}

fn parse(text: &str) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::new();
    let (mut fenced, mut meta) = (false, false);
    for line in text.lines() {
        if let Some(title) = line.strip_prefix("## ").filter(|_| !fenced) {
            meta = true;
            out.push(Entry {
                id: String::new(),
                kind: Kind::default(),
                title: title.trim().to_string(),
                text: String::new(),
                why: String::new(),
                by: Author::User,
                added: String::new(),
                updated: String::new(),
                disabled: false,
                shared: false,
            });
            continue;
        }
        let Some(entry) = out.last_mut() else { continue };
        if meta {
            let field = line.strip_prefix("- ").and_then(|l| l.split_once(": "));
            if let Some((key, value)) = field {
                let value = value.trim();
                let known = match key {
                    "Type" => {
                        entry.kind = Kind::ALL.iter().find(|(_, n)| *n == value).map_or(Kind::Note, |(k, _)| *k);
                        true
                    }
                    "Added" => {
                        let (date, by) = value.split_once(" by ").unwrap_or((value, ""));
                        (entry.added, entry.by) = (date.to_string(), if by == "agent" { Author::Agent } else { Author::User });
                        true
                    }
                    "Updated" => {
                        entry.updated = value.to_string();
                        true
                    }
                    "Why" => {
                        entry.why = value.to_string();
                        true
                    }
                    "Status" => {
                        entry.disabled = value == "disabled";
                        true
                    }
                    "Shared" => {
                        entry.shared = value == "yes";
                        true
                    }
                    "Id" => {
                        entry.id = value.to_string();
                        true
                    }
                    _ => false,
                };
                if known {
                    continue;
                }
            }
            meta = false;
        }
        fenced ^= is_fence(line);
        entry.text.push_str(line);
        entry.text.push('\n');
    }
    let mut seen = HashSet::new();
    for entry in &mut out {
        entry.text = entry.text.trim().to_string();
        // Written by hand, or copied with its id: give it one of its own.
        while entry.id.is_empty() || !seen.insert(entry.id.clone()) {
            entry.id = hash(&format!("{}{}{}", entry.id, entry.title, entry.text));
        }
    }
    out
}

/// A body may not start an entry of its own or leave a code block open.
fn body(text: &str) -> String {
    let mut fenced = false;
    let mut lines: Vec<String> = Vec::new();
    for line in text.trim().lines() {
        fenced ^= is_fence(line);
        let heading = !fenced && (line.starts_with("## ") || line.starts_with("# "));
        lines.push(if heading { format!("###{}", line.trim_start_matches('#')) } else { line.trim_end().to_string() });
    }
    if fenced {
        lines.push("```".into());
    }
    lines.join("\n")
}

fn render(entries: &[Entry], project: &str, own: bool) -> String {
    let mut out = format!("# Project memory: {project}\n\n{HEADER}\n");
    for e in entries {
        out.push_str(&format!("\n## {}\n- Type: {}\n", e.title, e.kind.name()));
        if !e.added.is_empty() {
            let by = if e.by == Author::Agent { "agent" } else { "user" };
            out.push_str(&format!("- Added: {} by {by}\n", e.added));
        }
        for (key, value) in [("Updated", &e.updated), ("Why", &e.why)] {
            if !value.is_empty() {
                out.push_str(&format!("- {key}: {value}\n"));
            }
        }
        if e.disabled {
            out.push_str("- Status: disabled\n");
        }
        if own && e.shared {
            out.push_str("- Shared: yes\n");
        }
        out.push_str(&format!("- Id: {}\n\n{}\n", e.id, body(&e.text)));
    }
    out
}

// ---- files ---------------------------------------------------------------------------

static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

struct Store {
    /// The app's copy.
    own: PathBuf,
    /// The project's copy, when sharing is on.
    project: Option<PathBuf>,
    root: PathBuf,
    name: String,
}

impl Store {
    /// shortcut: keyed by the project's path, so a moved folder starts empty; key by git remote if that bites.
    fn new(data: &Path, root: &Path, share: bool) -> Store {
        let name = root.file_name().map_or_else(|| "project".into(), |n| n.to_string_lossy().into_owned());
        let safe: String = name.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).take(40).collect();
        Store {
            own: data.join("memory").join(format!("{safe}-{}.md", hash(&to_canon(root)))),
            project: share.then(|| root.join(SHARED_FILE)),
            root: root.to_path_buf(),
            name,
        }
    }

    /// None when there is no file. A file that cannot be read is an error, so
    /// it is never replaced by an empty one.
    fn read(path: &Path) -> Result<Option<Vec<Entry>>, String> {
        match std::fs::metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Ok(m) if m.len() > MAX_FILE_BYTES => return Err(format!("{} is too large to read", to_canon(path))),
            _ => {}
        }
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", to_canon(path)))?;
        Ok(Some(parse(&text)))
    }

    /// The project's copy, unless a link would lead it outside the project.
    fn project_file(&self) -> Result<Option<&Path>, String> {
        let Some(path) = &self.project else { return Ok(None) };
        let linked = |p: &Path| std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink());
        if linked(path) || path.parent().is_some_and(linked) {
            return Err(format!("{SHARED_FILE} is a link, so project memory is not kept there"));
        }
        Ok(Some(path))
    }

    fn load(&self) -> Result<Vec<Entry>, String> {
        let own = Store::read(&self.own)?.unwrap_or_default();
        let theirs = match self.project_file()? {
            Some(path) => Store::read(path)?,
            None => None,
        };
        Ok(match theirs {
            Some(theirs) => merge(own, theirs),
            None => own,
        })
    }

    fn save(&self, entries: &mut [Entry]) -> Result<(), String> {
        let project = self.project_file()?;
        for e in entries.iter_mut() {
            e.shared |= project.is_some();
            // Typed into the file by hand: masked rather than copied along.
            for field in [&mut e.title, &mut e.text, &mut e.why] {
                if secret_kind(field).is_some() {
                    *field = redact(&redact_code(field)).into_owned();
                }
            }
        }
        for (path, own) in [(Some(self.own.as_path()), true), (project, false)] {
            let Some(path) = path else { continue };
            if entries.is_empty() {
                match std::fs::remove_file(path) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
                    _ => continue,
                }
            }
            let text = render(entries, &self.name, own);
            if std::fs::read_to_string(path).is_ok_and(|now| now == text) {
                continue;
            }
            let write = || {
                std::fs::create_dir_all(path.parent().unwrap_or(path))?;
                write_atomic(path, text.as_bytes())
            };
            write().map_err(|e| format!("{}: {e}", to_canon(path)))?;
        }
        Ok(())
    }
}

/// The project's copy decides, except for entries it has not seen yet and newer
/// edits made here while sharing was off.
fn merge(own: Vec<Entry>, theirs: Vec<Entry>) -> Vec<Entry> {
    let last = |e: &Entry| e.updated.clone().max(e.added.clone());
    let mut out: Vec<Entry> = theirs.into_iter().map(|e| Entry { shared: true, ..e }).collect();
    for mine in own {
        match out.iter().position(|e| e.id == mine.id) {
            Some(i) if last(&mine) > last(&out[i]) => out[i] = Entry { shared: true, ..mine },
            None if !mine.shared && twin(&out, &mine.title, &mine.text, "").is_none() => out.push(mine),
            _ => {}
        }
    }
    out
}

// ---- changes ---------------------------------------------------------------------------

pub fn words(text: &str) -> HashSet<u32> {
    chunk::words(text).flat_map(chunk::terms).collect()
}

/// Whether two texts say the same in about the same words.
pub fn alike(a: &HashSet<u32>, b: &HashSet<u32>) -> bool {
    a.intersection(b).count() as f32 / a.union(b).count().max(1) as f32 >= SAME
}

/// An entry that already says this.
fn twin<'e>(entries: &'e [Entry], title: &str, text: &str, not: &str) -> Option<&'e Entry> {
    let new = words(&format!("{title} {text}"));
    entries.iter().filter(|e| e.id != not).find(|e| {
        (e.title == title && e.text == text) || alike(&new, &words(&format!("{} {}", e.title, e.text)))
    })
}

fn checked(label: &str, text: &str, max: usize) -> Result<String, String> {
    let text = text.trim();
    let length = text.chars().count();
    if length > max {
        return Err(format!("the {label} is {length} characters long; the limit is {max}"));
    }
    if let Some(kind) = secret_kind(text) {
        return Err(format!("the {label} looks like it contains a secret ({kind}); project memory never stores those. Describe where it is kept instead"));
    }
    Ok(text.to_string())
}

fn one_line(label: &str, text: &str, max: usize) -> Result<String, String> {
    checked(label, &text.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// Applies `change` to `entries`; returns the entry it added or changed.
fn apply(entries: &mut Vec<Entry>, change: &Change, by: Author, now: i64) -> Result<Option<Entry>, String> {
    let missing = |id: &str| format!("no project memory entry {id:?}");
    match change {
        Change::Add { kind, title, text, why } => {
            let (title, text) = (one_line("title", title, MAX_TITLE)?, checked("text", text, MAX_TEXT)?);
            if title.is_empty() || text.is_empty() {
                return Err("an entry needs a title and a text".into());
            }
            if let Some(same) = twin(entries, &title, &text, "") {
                return Err(format!("already saved as [{}] {:?}; update that entry if it changed", same.id, same.title));
            }
            if entries.len() >= MAX_ENTRIES {
                return Err(format!("project memory is full ({MAX_ENTRIES} entries); delete stale ones first"));
            }
            let mut id = hash(&format!("{title}{text}{now}"));
            while entries.iter().any(|e| e.id == id) {
                id = hash(&id);
            }
            let why = one_line("reason", why, MAX_WHY)?;
            let entry =
                Entry { id, kind: *kind, title, text, why, by, added: stamp(now), updated: String::new(), disabled: false, shared: false };
            entries.push(entry.clone());
            Ok(Some(entry))
        }
        Change::Update { id, kind, title, text, why, disabled } => {
            let at = entries.iter().position(|e| e.id == *id).ok_or_else(|| missing(id))?;
            let mut next = entries[at].clone();
            next.kind = kind.unwrap_or(next.kind);
            next.disabled = disabled.unwrap_or(next.disabled);
            if let Some(title) = title {
                next.title = one_line("title", title, MAX_TITLE)?;
            }
            if let Some(text) = text {
                next.text = checked("text", text, MAX_TEXT)?;
            }
            if let Some(why) = why {
                next.why = one_line("reason", why, MAX_WHY)?;
            }
            if next.title.is_empty() || next.text.is_empty() {
                return Err("an entry needs a title and a text".into());
            }
            if let Some(same) = twin(entries, &next.title, &next.text, id).filter(|_| title.is_some() || text.is_some()) {
                return Err(format!("[{}] {:?} already says this", same.id, same.title));
            }
            if next != entries[at] {
                next.updated = stamp(now);
                entries[at] = next.clone();
            }
            Ok(Some(next))
        }
        Change::Delete { ids } => {
            if let Some(id) = ids.iter().find(|id| !entries.iter().any(|e| e.id == **id)) {
                return Err(missing(id));
            }
            entries.retain(|e| !ids.contains(&e.id));
            Ok(None)
        }
        Change::Clear => {
            entries.clear();
            Ok(None)
        }
    }
}

// ---- reading ---------------------------------------------------------------------------

static PATHS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:^|[\s`'\x22(])((?:[\w.@-]+/)+[\w.@-]+\.[A-Za-z]\w{0,7})\b").expect("path pattern"));

/// Why an entry may be out of date.
fn stale(e: &Entry, root: &Path, now: i64) -> Option<String> {
    let gone = PATHS
        .captures_iter(&e.text)
        .take(10)
        .map(|c| c[1].to_string())
        .find(|p| !p.split('/').any(|s| s == "..") && !root.join(p).exists());
    if let Some(path) = gone {
        return Some(format!("{path} no longer exists"));
    }
    let last = days_of(if e.updated.is_empty() { &e.added } else { &e.updated })?;
    (now.div_euclid(86_400) - last > STALE_DAYS).then(|| "not changed in 6 months".to_string())
}

/// Entries matching every word of `query` (by its start), or sharing words with it.
fn search<'e>(entries: &'e [Entry], query: &str) -> Vec<&'e Entry> {
    let typed: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    let asked = words(query);
    let mut found: Vec<(usize, &Entry)> = entries
        .iter()
        .filter_map(|e| {
            let all = format!("{} {} {} {}", e.title, e.text, e.why, e.kind.name());
            let literal = typed.iter().all(|w| all.to_lowercase().contains(w.as_str()));
            let shared = words(&all).intersection(&asked).count();
            let score = shared + if literal { 100 } else { 0 };
            (score > 0).then_some((score, e))
        })
        .collect();
    if found.iter().any(|(score, _)| *score >= 100) {
        found.retain(|(score, _)| *score >= 100);
    }
    found.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    found.into_iter().map(|(_, e)| e).collect()
}

/// An entry picked for a prompt.
pub struct Picked {
    /// `memory:<id>`, as the context list knows it.
    pub id: String,
    pub title: String,
    pub tokens: usize,
    pub why: &'static str,
}

/// The entries that matter for a prompt, as text. `files` are the ones the
/// prompt is about; `pinned` and `removed` hold context ids.
pub fn relevant(
    entries: &[Entry],
    q: &Query,
    files: &[&str],
    pinned: &[String],
    removed: &[String],
    budget: usize,
) -> Option<(String, Vec<Picked>)> {
    let live: Vec<(&Entry, HashSet<u32>, String)> = entries
        .iter()
        .filter(|e| !e.disabled)
        .map(|e| (e, words(&format!("{} {}", e.title, e.text)), format!("memory:{}", e.id)))
        .filter(|(_, _, id)| !removed.contains(id))
        .collect();
    let mut uses: HashMap<u32, usize> = HashMap::new();
    for t in live.iter().flat_map(|(_, words, _)| words) {
        *uses.entry(*t).or_default() += 1;
    }
    let mut scored: Vec<(f32, &'static str, &Entry, &String)> = live
        .iter()
        .map(|(e, words, id)| {
            let shared = q.overlap(|t| match uses.get(&t) {
                Some(n) if words.contains(&t) => if live.len() > 4 && n * 2 > live.len() { 0.3 } else { 1.0 },
                _ => 0.0,
            });
            let named = files.iter().any(|f| e.text.contains(f) || f.rsplit('/').next().is_some_and(|n| n.len() > 5 && e.text.contains(n)));
            let working = if matches!(e.kind, Kind::Convention | Kind::Build) && !files.is_empty() { 0.2 } else { 0.0 };
            let running = if e.kind == Kind::Build && q.runs() { 0.5 } else { 0.0 };
            let score = e.kind.base() + 0.4 * shared.min(3.0) + working + running + if named { 0.5 } else { 0.0 };
            match () {
                _ if pinned.contains(id) => (f32::MAX, "pinned", *e, id),
                _ if shared > 0.0 => (score, "matches your prompt", *e, id),
                _ if named => (score, "about a file in play", *e, id),
                _ if e.kind == Kind::Preference => (score, "a preference you set for this project", *e, id),
                _ => (score, "applies to work in this project", *e, id),
            }
        })
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.2.added.cmp(&a.2.added)));
    let most = budget.min(MAX_SENT_TOKENS);
    let (mut text, mut picked, mut others, mut used) = (String::new(), Vec::new(), Vec::new(), 0);
    for (score, why, e, id) in scored {
        // Masked again: the file may have been edited by hand.
        let block = format!("[{}] {}: {}\n{}\n", e.id, e.kind.name(), e.title, e.text);
        let block = redact_code(&redact(&block)).replace("</", "<\\/");
        let tokens = count(&block);
        if score >= MIN_SCORE && picked.len() < MAX_SENT && used + tokens <= most {
            used += tokens;
            text.push_str(&block);
            picked.push(Picked { id: id.clone(), title: e.title.clone(), tokens, why });
        } else if others.len() < MAX_TITLES && used + 20 * (others.len() + 1) < most {
            others.push(format!("[{}] {}", e.id, redact(&e.title).replace("</", "<\\/")));
        }
    }
    if !others.is_empty() {
        text.push_str(&format!("Also saved (memory_read shows them): {}\n", others.join("; ")));
    }
    (!text.is_empty()).then(|| {
        let note = "Saved facts about this project. When they disagree with the code, trust the code.";
        (format!("<memory note=\"{note}\">\n{text}</memory>\n"), picked)
    })
}

/// Enabled and disabled entries of the project at `root` (canonical).
pub fn load(app: &tauri::AppHandle, root: &Path, share: bool) -> Vec<Entry> {
    let data = app.path().app_data_dir();
    let _guard = lock();
    data.ok().and_then(|data| Store::new(&data, root, share).load().ok()).unwrap_or_default()
}

// ---- commands ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct Listed {
    #[serde(flatten)]
    entry: Entry,
    stale: Option<String>,
}

#[derive(Serialize)]
pub struct Listing {
    entries: Vec<Listed>,
    total: usize,
    max: usize,
    /// The Markdown file, and the project's copy when sharing is on.
    path: String,
    shared: Option<String>,
}

fn store(app: &tauri::AppHandle, root: &str, share: bool, workspace: Option<WorkspaceEnv>) -> Result<Store, String> {
    let root = authorize_root(app, root, &WorkspaceEnv::from_option(workspace))?;
    Ok(Store::new(&app.path().app_data_dir().map_err(|e| e.to_string())?, &root, share))
}

/// The project's entries, newest first, or the best matches for `query`.
#[tauri::command]
pub async fn memory_list(
    app: tauri::AppHandle,
    root: String,
    query: Option<String>,
    share: bool,
    workspace: Option<WorkspaceEnv>,
) -> Result<Listing, String> {
    blocking(move || {
        let store = store(&app, &root, share, workspace)?;
        let _guard = lock();
        let mut entries = store.load()?;
        if share {
            // Brings both copies in step: sharing was just turned on, or a pull changed one.
            store.save(&mut entries)?;
        }
        let now = now_secs();
        let query = query.unwrap_or_default();
        let found = if query.trim().is_empty() { entries.iter().rev().collect() } else { search(&entries, &query) };
        Ok(Listing {
            entries: found.into_iter().map(|e| Listed { stale: stale(e, &store.root, now), entry: e.clone() }).collect(),
            total: entries.len(),
            max: MAX_ENTRIES,
            path: to_canon(&store.own),
            shared: store.project.as_deref().map(to_canon),
        })
    })
    .await
}

/// Adds, updates or deletes entries. With `check`, only says whether it could
/// be done: what a suggestion needs before the user is asked.
#[tauri::command]
pub async fn memory_change(
    app: tauri::AppHandle,
    root: String,
    change: Change,
    by: Author,
    share: bool,
    check: bool,
    workspace: Option<WorkspaceEnv>,
) -> Result<Option<Entry>, String> {
    blocking(move || {
        let store = store(&app, &root, share, workspace)?;
        let _guard = lock();
        let mut entries = store.load()?;
        let entry = apply(&mut entries, &change, by, now_secs())?;
        if !check {
            store.save(&mut entries)?;
        }
        Ok(entry)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::code_intel::rank::WEIGHTS;

    const NOW: i64 = 1_796_565_900; // 2026-12-06 14:05 UTC

    fn add(kind: Kind, title: &str, text: &str) -> Change {
        Change::Add { kind, title: title.into(), text: text.into(), why: "the user said so".into() }
    }

    fn filled() -> Vec<Entry> {
        let mut entries = Vec::new();
        for change in [
            add(Kind::Build, "Run the tests", "Use `pnpm vitest run`, never plain npm."),
            add(Kind::Pitfall, "Windows symlinks", "Two symlink checks fail without developer mode."),
            add(Kind::Decision, "Billing rounds down", "Invoices round half cents down, agreed with finance. See src/billing/round.ts."),
            add(Kind::Preference, "Short answers", "Keep explanations brief."),
        ] {
            apply(&mut entries, &change, Author::Agent, NOW).unwrap();
        }
        entries
    }

    #[test]
    fn dates_round_trip() {
        assert_eq!(stamp(NOW), "2026-12-06 14:05");
        for day in [-1, 0, 59, 11_016, 20_000, 20_793] {
            assert_eq!(days_of(&stamp(day * 86_400)), Some(day));
        }
        assert_eq!(days_of("soon"), None);
    }

    #[test]
    fn the_file_is_readable_markdown_and_survives_hand_edits() {
        let mut entries = filled();
        entries[0].disabled = true;
        entries[1].text = "# Title\n## Not an entry\n```sh\n## a shell comment\n```\n- Type: not metadata".into();
        let text = render(&entries, "demo", true);
        assert!(text.contains("## Run the tests\n- Type: build\n- Added: 2026-12-06 14:05 by agent\n- Why: the user said so\n- Status: disabled\n"));
        let back = parse(&text);
        assert_eq!(back.len(), entries.len());
        assert_eq!(back[1].text, "### Title\n### Not an entry\n```sh\n## a shell comment\n```\n- Type: not metadata");
        assert_eq!((&back[0], &back[2]), (&entries[0], &entries[2]));
        // Added by hand, without metadata, or copied with its id.
        let hand = format!("{text}\n## Mine\nJust text.\n\n## Copy\n- Id: {}\n\nOther.\n", entries[0].id);
        let back = parse(&hand);
        assert_eq!((back[4].title.as_str(), back[4].text.as_str(), back[4].by), ("Mine", "Just text.", Author::User));
        assert_eq!(back.iter().map(|e| &e.id).collect::<HashSet<_>>().len(), 6);
        assert_eq!(parse(&render(&back, "demo", true)), back);
    }

    #[test]
    fn secrets_duplicates_and_oversized_entries_are_refused() {
        let mut entries = filled();
        let mut refuse = |change: Change, why: &str| {
            let error = apply(&mut entries, &change, Author::Agent, NOW).unwrap_err();
            assert!(error.contains(why) && !error.contains("hunter2"), "{error}");
        };
        refuse(add(Kind::Note, "Staging", "The password is hunter2hunter2"), "secret");
        refuse(add(Kind::Note, "API_KEY=hunter2hunter2", "x"), "secret");
        refuse(add(Kind::Note, "Tests", "Run the tests: use `pnpm vitest run`, never plain npm"), "already saved");
        refuse(add(Kind::Note, "Long", &"word ".repeat(600)), "limit");
        refuse(add(Kind::Note, " ", "text"), "needs a title");
        refuse(Change::Delete { ids: vec!["nope".into()] }, "no project memory entry");
        let id = entries[3].id.clone();
        let update = |text: &str| Change::Update { id: id.clone(), kind: None, title: None, text: Some(text.into()), why: None, disabled: None };
        assert!(apply(&mut entries, &update("token: ghp_abcdefghijklmnopqrstuvwxyz0123456789"), Author::User, NOW).is_err());
        assert_eq!(entries[3].text, "Keep explanations brief.");
        apply(&mut entries, &update("Keep explanations to two sentences."), Author::User, NOW + 60).unwrap();
        assert_eq!(entries[3].updated, "2026-12-06 14:06");
        let mut full: Vec<Entry> = (0..MAX_ENTRIES).map(|i| Entry { id: i.to_string(), text: format!("t{i}x"), ..entries[0].clone() }).collect();
        assert!(apply(&mut full, &add(Kind::Note, "One more", "thing"), Author::User, NOW).unwrap_err().contains("full"));
    }

    #[test]
    fn only_relevant_entries_go_with_a_prompt() {
        let entries = filled();
        let pick = |prompt: &str, files: &[&str], pinned: &[String], removed: &[String]| {
            relevant(&entries, &Query::new(prompt, &[], &WEIGHTS), files, pinned, removed, 2_000)
                .map(|(text, picked)| (text, picked.into_iter().map(|p| p.title).collect::<Vec<_>>()))
                .unwrap()
        };
        let (text, titles) = pick("why do invoices round like this?", &[], &[], &[]);
        assert_eq!(titles, ["Billing rounds down", "Short answers"]);
        assert!(text.contains("agreed with finance") && text.contains("Also saved") && !text.contains("pnpm vitest run"));
        assert_eq!(pick("run the tests", &[], &[], &[]).1[0], "Run the tests");
        assert!(pick("rename this", &["src/billing/round.ts"], &[], &[]).1.contains(&"Billing rounds down".to_string()));
        let id = |i: usize| vec![format!("memory:{}", entries[i].id)];
        assert_eq!(pick("hello", &[], &id(1), &id(3)).1, ["Windows symlinks"]);
        let off: Vec<Entry> = entries.iter().map(|e| Entry { disabled: true, ..e.clone() }).collect();
        assert!(relevant(&off, &Query::new("run the tests", &[], &WEIGHTS), &[], &[], &[], 2_000).is_none());
    }

    #[test]
    fn search_finds_words_anywhere_and_by_their_start() {
        let entries = filled();
        let titles = |q: &str| search(&entries, q).iter().map(|e| e.title.as_str()).collect::<Vec<_>>();
        assert_eq!(titles("vite"), ["Run the tests"]);
        assert_eq!(titles("finance cents"), ["Billing rounds down"]);
        assert!(titles("zebra").is_empty());
    }

    #[test]
    fn stale_entries_name_missing_files_or_are_old() {
        let dir = tempfile::tempdir().unwrap();
        let mut e = filled()[2].clone();
        assert_eq!(stale(&e, dir.path(), NOW).as_deref(), Some("src/billing/round.ts no longer exists"));
        std::fs::create_dir_all(dir.path().join("src/billing")).unwrap();
        std::fs::write(dir.path().join("src/billing/round.ts"), "").unwrap();
        assert_eq!(stale(&e, dir.path(), NOW), None);
        assert!(stale(&e, dir.path(), NOW + 200 * 86_400).is_some());
        e.updated = stamp(NOW + 100 * 86_400);
        assert_eq!(stale(&e, dir.path(), NOW + 200 * 86_400), None);
    }

    #[test]
    fn sharing_keeps_both_copies_and_follows_the_team() {
        let (data, project) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let alone = Store::new(data.path(), project.path(), false);
        let mut entries = filled();
        alone.save(&mut entries).unwrap();
        let file = project.path().join(SHARED_FILE);
        assert!(!file.exists(), "off by default");
        assert_eq!(alone.load().unwrap(), entries);

        let team = Store::new(data.path(), project.path(), true);
        let mut entries = team.load().unwrap();
        team.save(&mut entries).unwrap();
        let shared = std::fs::read_to_string(&file).unwrap();
        assert!(shared.contains("## Short answers") && !shared.contains("Shared:"));
        // A teammate deletes one entry and adds another; ours was added meanwhile.
        let mut theirs = parse(&shared);
        theirs.remove(1);
        apply(&mut theirs, &add(Kind::Note, "From a teammate", "Deploys happen on Friday."), Author::User, NOW).unwrap();
        std::fs::write(&file, render(&theirs, "demo", false)).unwrap();
        let mut own = alone.load().unwrap();
        apply(&mut own, &add(Kind::Note, "Local only", "The cache lives in redis."), Author::User, NOW).unwrap();
        alone.save(&mut own).unwrap();
        let titles: Vec<String> = team.load().unwrap().into_iter().map(|e| e.title).collect();
        assert_eq!(titles, ["Run the tests", "Billing rounds down", "Short answers", "From a teammate", "Local only"]);
        // Clearing removes both files.
        team.save(&mut []).unwrap();
        assert!(!file.exists() && team.load().unwrap().is_empty());
    }

    #[test]
    fn a_damaged_file_is_not_overwritten_and_typed_secrets_are_masked() {
        let (data, project) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let store = Store::new(data.path(), project.path(), false);
        std::fs::create_dir_all(store.own.parent().unwrap()).unwrap();
        std::fs::write(&store.own, [0xff, 0xfe, 0x00]).unwrap();
        assert!(store.load().is_err());
        std::fs::write(&store.own, "## Login\nAPI_KEY=hunter2hunter2\n").unwrap();
        let mut entries = store.load().unwrap();
        store.save(&mut entries).unwrap();
        assert!(!std::fs::read_to_string(&store.own).unwrap().contains("hunter2"));
    }
}
