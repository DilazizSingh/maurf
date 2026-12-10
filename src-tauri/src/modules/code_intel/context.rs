//! Picks the code sent along with a prompt: what the user mentioned or pinned,
//! then the best-ranked functions and types, then the types those use, within a
//! token budget. Files the AI read policy refuses are never in the index nor
//! read here, and literal secrets inside code are masked.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::{Deserialize, Serialize};
use tauri::Manager;

use super::chunk::{self, Chunk};
use super::index::{content_hash, parse_source, Buffers, Index, MAX_FILE_BYTES};
use super::parse::{Facts, Lang, NONE};
use super::query::{is_test_file, Sym};
use super::rank::{self, Doc, Key, Query, Reason, Signals, WEIGHTS};
use super::{authorize_root, state, warm, CodeIntelState, FRESH};
use crate::modules::ai_budget::{attached_blocks, code_budget, count, typed_text};
use crate::modules::fs::file::ReadResult;
use crate::modules::fs::{ai, blocking, display_path, to_canon};
use crate::modules::memory;
use crate::modules::shell::diagnose;
use crate::modules::shell::redact::{redact, redact_code};
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};

const MAX_ITEMS: usize = 14;
const MAX_PER_FILE: usize = 5;
const MAX_USED_TYPES: usize = 4;
/// Share of the budget one automatic pick may take (the best match, the others).
const ITEM_SHARE: (f32, f32) = (0.4, 0.2);
/// Share project memory may take.
const MEMORY_SHARE: f32 = 0.2;
/// Share held back for the types the picks use.
const TYPES_SHARE: f32 = 0.15;
/// Files outside the index (Markdown, CSS, configs) considered when open or named.
const MAX_EXTRA: usize = 12;
const MAX_EXTRA_BYTES: usize = 200_000;
const MAX_ERRORS: usize = 8;
const TERMINAL_BYTES: usize = 60_000;
const MAX_TRACE: usize = 40;
/// Following calls and types stops here, so a large project never delays a prompt.
const DEADLINE: Duration = Duration::from_millis(80);
/// Edits older than this are not "recent".
const RECENT: Duration = Duration::from_secs(24 * 3600);
const RECENT_FILES: usize = 10;
/// More files than this written in the same few seconds is a checkout, not editing.
const BULK_FILES: usize = 12;

const ERRORS_ID: &str = ":errors";
const NOTE: &str = "Picked for this prompt from the project, most relevant first. Code may be partial or masked: read a file before editing it.";

#[derive(Deserialize)]
pub struct Selected {
    path: String,
    /// 1-based lines.
    from: u32,
    to: u32,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Ask {
    /// The message as it is sent, attachments included.
    prompt: String,
    /// Earlier prompts of the chat, newest first.
    earlier: Vec<String>,
    active: Option<String>,
    open: Vec<String>,
    selection: Option<Selected>,
    terminal: Option<String>,
    cwd: Option<String>,
    /// Item ids: kept by the user, taken out by the user, sent last time.
    pinned: Vec<String>,
    removed: Vec<String>,
    previous: Vec<String>,
    window: u32,
    provider: String,
    /// Tokens the conversation already takes.
    used: u32,
    /// List the picks without their text.
    preview: bool,
    /// Also read the project memory kept inside the project.
    share_memory: bool,
    /// The agent's own copy of the project: the code is sent as it is there.
    copy: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// Stable across edits: `rel#Type::name`, or `rel` for a whole file.
    pub id: String,
    pub path: String,
    pub rel: String,
    pub symbol: Option<String>,
    /// 1-based lines.
    pub start: u32,
    pub end: u32,
    pub tokens: usize,
    /// full | partial | signatures
    pub form: &'static str,
    /// attached | mention | pin | auto | type | memory
    pub origin: &'static str,
    pub why: String,
}

#[derive(Serialize, Debug)]
pub struct Trace {
    id: String,
    score: f32,
    reasons: Vec<Reason>,
    outcome: &'static str,
}

#[derive(Serialize, Debug, Default)]
pub struct Built {
    /// The project index is still being built; only what needs no index is listed.
    building: bool,
    text: Option<String>,
    items: Vec<Item>,
    /// The best candidates and why each was or was not used.
    ranking: Vec<Trace>,
    tokens: usize,
    budget: usize,
    ms: f32,
}

/// How paths are read and shown, so the selection itself runs without the app.
struct Files<'a> {
    root: &'a Path,
    /// A path as the app, the terminal or the prompt gives it, made canonical.
    locate: &'a dyn Fn(&str) -> Option<PathBuf>,
    /// What the AI may see of a file: the unsaved buffer or the disk copy.
    read: &'a dyn Fn(&Path) -> Option<Arc<str>>,
    show: &'a dyn Fn(&Path) -> String,
}

/// A file outside the index.
struct Extra {
    rel: String,
    text: Arc<str>,
    facts: Facts,
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Pick {
    doc: u32,
    /// The item, or NONE for a whole file or a piece of plain text.
    def: u32,
    start: u32,
    end: u32,
    whole: bool,
}

struct Fresh {
    text: Arc<str>,
    /// Set when the file changed since it was indexed.
    facts: Option<Facts>,
}

struct Project<'a> {
    ix: Option<&'a Index>,
    files: &'a Files<'a>,
    extras: &'a [Extra],
    docs: Vec<Doc<'a>>,
    texts: HashMap<u32, Option<Rc<Fresh>>>,
}

fn rel_of(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).map_or_else(|_| to_canon(path), to_canon)
}

fn extra(files: &Files, path: &Path) -> Option<Extra> {
    let text = (files.read)(path).filter(|t| t.len() <= MAX_EXTRA_BYTES)?;
    let facts = match Lang::from_path(path) {
        Some(lang) => parse_source(&mut tree_sitter::Parser::new(), lang, &text)?,
        None => chunk::index_plain(&text),
    };
    Some(Extra { rel: rel_of(files.root, path), text, facts })
}

/// `rel#Type::name`, numbered when a file defines the same name again.
fn def_id(rel: &str, facts: &Facts, def: u32) -> String {
    let title = facts.title(def);
    let same = (0..def).filter(|&d| facts.defs[d as usize].kind.is_chunk() && facts.title(d) == title).count();
    if same == 0 {
        format!("{rel}#{title}")
    } else {
        format!("{rel}#{title}~{}", same + 1)
    }
}

impl<'a> Project<'a> {
    fn new(ix: Option<&'a Index>, files: &'a Files<'a>, extras: &'a [Extra]) -> Project<'a> {
        let indexed = ix.map_or(&[][..], |ix| &ix.files);
        let docs = indexed
            .iter()
            .map(|f| Doc { rel: &f.rel, facts: &f.facts })
            .chain(extras.iter().map(|e| Doc { rel: &e.rel, facts: &e.facts }))
            .collect();
        Project { ix, files, extras, docs, texts: HashMap::new() }
    }

    fn doc(&self, rel: &str) -> Option<u32> {
        let indexed = self.ix.and_then(|ix| ix.by_rel.get(rel).copied());
        indexed.or_else(|| {
            let i = self.extras.iter().position(|e| e.rel == rel)?;
            Some((self.docs.len() - self.extras.len() + i) as u32)
        })
    }

    /// The document at a path given by the app or a terminal.
    fn at(&self, path: &str) -> Option<u32> {
        self.doc(&rel_of(self.files.root, &(self.files.locate)(path)?))
    }

    fn abs(&self, doc: u32) -> PathBuf {
        self.files.root.join(self.docs[doc as usize].rel)
    }

    fn def(&self, doc: u32, def: u32) -> Pick {
        let d = &self.docs[doc as usize].facts.defs[def as usize];
        Pick { doc, def, start: d.start, end: d.end_line, whole: false }
    }

    fn chunk(&self, (doc, c): Key) -> Pick {
        let c = &self.docs[doc as usize].facts.chunks[usize::from(c)];
        Pick { doc, def: c.def, start: c.start, end: c.end, whole: false }
    }

    fn whole(&self, doc: u32) -> Pick {
        let end = self.docs[doc as usize].facts.chunks.iter().map(|c| c.end).max().unwrap_or(0);
        Pick { doc, def: NONE, start: 0, end, whole: true }
    }

    fn id(&self, p: Pick) -> String {
        let Doc { rel, facts } = self.docs[p.doc as usize];
        if p.whole {
            rel.to_string()
        } else if p.def == NONE {
            format!("{rel}#:{}", p.start)
        } else {
            def_id(rel, facts, p.def)
        }
    }

    fn by_id(&self, id: &str) -> Option<Pick> {
        let Some((rel, name)) = id.rsplit_once('#') else { return Some(self.whole(self.doc(id)?)) };
        let doc = self.doc(rel)?;
        let facts = self.docs[doc as usize].facts;
        if let Some(start) = name.strip_prefix(':') {
            let c = facts.chunk_at(start.parse().ok()?)?;
            return Some(self.chunk((doc, c)));
        }
        let def = find_def(rel, facts, id)?;
        Some(self.def(doc, def))
    }

    /// The text of `doc` now, with its facts when they differ from the indexed ones.
    fn text(&mut self, doc: u32) -> Option<Rc<Fresh>> {
        if let Some(known) = self.texts.get(&doc) {
            return known.clone();
        }
        let fresh = match self.ix.and_then(|ix| ix.files.get(doc as usize)) {
            Some(entry) => (self.files.read)(&self.abs(doc)).map(|text| {
                let facts = (content_hash(text.as_bytes()) != entry.hash)
                    .then(|| parse_source(&mut tree_sitter::Parser::new(), entry.lang, &text))
                    .flatten();
                Rc::new(Fresh { text, facts })
            }),
            None => {
                let e = &self.extras[doc as usize - (self.docs.len() - self.extras.len())];
                Some(Rc::new(Fresh { text: e.text.clone(), facts: None }))
            }
        };
        self.texts.insert(doc, fresh.clone());
        fresh
    }

    /// `pick` in at most `max` tokens: whole, cut down to what matters, or its
    /// signature. Moves the pick to where the code is now. None: gone, or too long.
    fn render(&mut self, pick: &mut Pick, max: usize, score: &dyn Fn(u32, u32, &str) -> f32) -> Option<(String, usize, &'static str)> {
        let fresh = self.text(pick.doc)?;
        let Doc { rel, facts } = self.docs[pick.doc as usize];
        let facts = match &fresh.facts {
            Some(now) => {
                if pick.def != NONE {
                    let def = find_def(rel, now, &def_id(rel, facts, pick.def))?;
                    (pick.def, pick.start, pick.end) = (def, now.defs[def as usize].start, now.defs[def as usize].end_line);
                }
                now
            }
            None => facts,
        };
        let (doc, lines) = (pick.doc, fresh.text.lines().collect::<Vec<&str>>());
        if lines.is_empty() || pick.start as usize >= lines.len() {
            return None;
        }
        pick.end = pick.end.min(lines.len() as u32 - 1);
        let sized = |text: String, form: &'static str| {
            let text = redact_code(&text).into_owned();
            let tokens = count(&text);
            (tokens <= max && !text.trim().is_empty()).then_some((text, tokens, form))
        };
        // A long type whose members are listed one by one reads better as an outline.
        let def = facts.defs.get(pick.def as usize);
        let split = def.is_some_and(|d| d.kind.is_type())
            && facts.chunks.iter().any(|c| c.start > pick.start && c.end <= pick.end);
        let whole = (!split).then(|| sized(chunk::full(&lines, pick.start, pick.end), "full")).flatten();
        whole
            .or_else(|| {
                if pick.whole {
                    return sized(chunk::outline(rel, &fresh.text)?, "signatures");
                }
                let c = Chunk { def: pick.def, start: pick.start, end: pick.end, len: 0 };
                let text = chunk::focused(&lines, facts, &c, &|row| lines.get(row as usize).map_or(0.0, |l| score(doc, row, l)));
                sized(text, if split { "signatures" } else { "partial" })
            })
            .or_else(|| {
                let d = def?;
                sized(chunk::full(&lines, d.line, d.sig.min(d.line + 12)), "signatures")
            })
    }
}

fn find_def(rel: &str, facts: &Facts, id: &str) -> Option<u32> {
    let (title, _) = id.rsplit_once('#')?.1.split_once('~').unwrap_or((id.rsplit_once('#')?.1, ""));
    let name = facts.id(title.rsplit("::").next()?)?;
    (0..facts.defs.len() as u32).find(|&d| facts.defs[d as usize].name == name && def_id(rel, facts, d) == id)
}

/// Files being worked on: unsaved buffers, then the latest edits.
fn recent(ix: &Index) -> Vec<(u32, f32)> {
    let now = SystemTime::now();
    let mut edits: Vec<(Duration, u32)> = Vec::new();
    for (i, f) in ix.files.iter().enumerate() {
        let age = if f.buffer { Some(Duration::ZERO) } else { f.stamp.0.map(|t| now.duration_since(t).unwrap_or_default()) };
        edits.extend(age.filter(|a| *a < RECENT).map(|a| (a, i as u32)));
    }
    edits.sort_unstable();
    let mut burst: HashMap<u64, usize> = HashMap::new();
    for (age, _) in &edits {
        *burst.entry(age.as_secs() / 5).or_default() += 1;
    }
    edits
        .into_iter()
        .filter(|(age, _)| *age == Duration::ZERO || burst[&(age.as_secs() / 5)] <= BULK_FILES)
        .take(RECENT_FILES)
        .map(|(age, f)| (f, 1.0 / (1.0 + age.as_secs_f32() / 7200.0)))
        .collect()
}

/// Compiler errors, crashes and failed tests on the terminal: document, 0-based row, message.
fn errors(project: &Project, text: &str, cwd: &str) -> Vec<(u32, u32, String)> {
    let tail = &text[text.ceil_char_boundary(text.len().saturating_sub(TERMINAL_BYTES))..];
    let (mut problems, tests) = diagnose::analyze(tail, Path::new(cwd));
    problems.sort_by_key(|p| p.severity != "error");
    let failed = tests.into_iter().flat_map(|t| t.failures).filter_map(|f| Some((f.file?, f.line?, format!("{}: {}", f.name, f.message))));
    let mut out: Vec<(u32, u32, String)> = Vec::new();
    for (file, line, message) in failed.chain(problems.into_iter().map(|p| (p.file, p.line, p.message))) {
        let Some(doc) = project.at(&file) else { continue };
        let row = line.saturating_sub(1);
        if out.len() < MAX_ERRORS && !out.iter().any(|e| (e.0, e.1) == (doc, row)) {
            let first = message.lines().next().unwrap_or("").chars().take(200).collect::<String>();
            out.push((doc, row, redact(&first).into_owned()));
        }
    }
    out
}

/// Attribute values and code must not be able to close the block they sit in.
fn attr(text: &str) -> String {
    text.replace(['"', '<', '>', '\n'], "")
}

fn guard(code: &str) -> String {
    code.replace("</project_context", "<\\/project_context").replace("\n</code>", "\n </code>")
}

struct Chosen {
    items: Vec<Item>,
    picks: Vec<Pick>,
    blocks: Vec<String>,
    seen: HashSet<u64>,
    tokens: usize,
}

impl Chosen {
    /// Lists something sent that is not code.
    fn note(&mut self, id: String, title: String, tokens: usize, origin: &'static str, why: &str) {
        self.picks.push(Pick { doc: u32::MAX, def: NONE, start: 0, end: 0, whole: false });
        self.items.push(Item {
            id,
            path: String::new(),
            rel: String::new(),
            symbol: Some(title),
            start: 0,
            end: 0,
            tokens,
            form: "full",
            origin,
            why: why.into(),
        });
    }

    /// Why `pick` adds nothing to what is already there.
    fn covered(&self, pick: &Pick, is_type: bool) -> Option<&'static str> {
        for (p, item) in self.picks.iter().zip(&self.items).filter(|(p, _)| p.doc == pick.doc) {
            let inside = p.start <= pick.start && pick.end <= p.end;
            let around = pick.start <= p.start && p.end <= pick.end;
            if inside && (item.form != "signatures" || item.origin == "attached" || *p == *pick) {
                return Some(match item.origin {
                    "attached" => "already attached",
                    _ if *p == *pick => "used",
                    _ => "part of another pick",
                });
            }
            if around && !inside && !is_type {
                return Some("covered by its parts");
            }
        }
        None
    }

    fn add(&mut self, project: &Project, pick: Pick, (text, tokens, form): (String, usize, &'static str), origin: &'static str, why: String) -> bool {
        let squeezed: String = text.split_whitespace().collect();
        if !self.seen.insert(content_hash(squeezed.as_bytes())) {
            return false;
        }
        let Doc { rel, facts } = project.docs[pick.doc as usize];
        // `render` moved the pick to the file's current facts.
        let now = project.texts.get(&pick.doc).and_then(|t| t.as_ref()).and_then(|t| t.facts.as_ref()).unwrap_or(facts);
        let symbol = (pick.def != NONE).then(|| now.title(pick.def));
        let named = symbol.as_ref().map_or(String::new(), |s| format!(" symbol=\"{}\"", attr(s)));
        let partial = if form == "full" { String::new() } else { format!(" shown=\"{form}\"") };
        self.blocks.push(format!(
            "<code path=\"{}\" lines=\"{}-{}\"{named}{partial}>\n{}\n</code>\n",
            attr(rel),
            pick.start + 1,
            pick.end + 1,
            guard(text.trim_end()),
        ));
        self.tokens += tokens;
        self.items.push(Item {
            id: if symbol.is_some() { def_id(rel, now, pick.def) } else { project.id(pick) },
            path: (project.files.show)(&project.abs(pick.doc)),
            rel: rel.to_string(),
            symbol,
            start: pick.start + 1,
            end: pick.end + 1,
            tokens,
            form,
            origin,
            why,
        });
        self.picks.push(pick);
        true
    }
}

/// What `@name` in the prompt refers to: a file, or a symbol.
fn mentioned(project: &Project, name: &str) -> Vec<Pick> {
    let (path, symbol) = name.split_once('#').unwrap_or((name, ""));
    let named = rank::named_files(&project.docs, path);
    if symbol.is_empty() && !named.is_empty() {
        return named.into_iter().take(2).map(|d| project.whole(d)).collect();
    }
    let text = if symbol.is_empty() { path } else { symbol };
    let parts: Vec<&str> = text.split("::").flat_map(|s| s.split('.')).collect();
    let owner = parts.len().checked_sub(2).map(|i| parts[i]);
    let mut found = rank::named_symbols(&project.docs, owner, parts[parts.len() - 1]);
    if !symbol.is_empty() {
        found.retain(|s| named.contains(&s.file));
    }
    let chunky = |s: &Sym| project.docs[s.file as usize].facts.defs[s.def as usize].kind.is_chunk();
    found.sort_by_key(|s| is_test_file(project.docs[s.file as usize].rel));
    found.iter().filter(|s| chunky(s)).take(3).map(|s| project.def(s.file, s.def)).collect()
}

fn select(ix: Option<&Index>, files: &Files, memory: &[memory::Entry], ask: &Ask) -> Built {
    let began = Instant::now();
    let typed = typed_text(&ask.prompt);
    let attached = attached_blocks(&ask.prompt);
    let earlier: Vec<String> = ask.earlier.iter().take(2).map(|p| typed_text(p)).collect();
    let mut soft: Vec<&str> = earlier.iter().map(String::as_str).collect();
    soft.extend(attached.iter().filter(|a| a.tag == "selection").map(|a| &a.body[..a.body.floor_char_boundary(2_000)]));
    let mut q = Query::new(&typed, &soft, &WEIGHTS);

    // Files in play that the index does not hold.
    let wanted = ask.active.iter().chain(ask.selection.as_ref().map(|s| &s.path)).chain(&ask.open);
    let mut paths: Vec<PathBuf> = wanted.filter_map(|p| (files.locate)(p)).collect();
    let written = q.paths.iter().map(|(p, _)| p.as_str()).chain(q.mentions.iter().map(|m| m.split('#').next().unwrap_or(m)));
    let kept = ask.pinned.iter().chain(&ask.previous).map(|id| id.rsplit_once('#').map_or(id.as_str(), |(rel, _)| rel));
    paths.splice(0..0, written.chain(kept).filter_map(|rel| (files.locate)(&files.root.join(rel).to_string_lossy())));
    let mut extras: Vec<Extra> = Vec::new();
    for path in paths {
        let rel = rel_of(files.root, &path);
        let known = ix.is_some_and(|ix| ix.by_rel.contains_key(&rel)) || extras.iter().any(|e| e.rel == rel);
        if !known && extras.len() < MAX_EXTRA {
            extras.extend(extra(files, &path));
        }
    }
    let mut project = Project::new(ix, files, &extras);

    let mut chosen = Chosen { items: Vec::new(), picks: Vec::new(), blocks: Vec::new(), seen: HashSet::new(), tokens: 0 };
    for a in &attached {
        let Some(path) = a.attr("path") else { continue };
        let Some(doc) = project.at(path) else { continue };
        let lines = a.attr("lines").and_then(|l| l.split_once('-')).and_then(|(f, t)| Some((f.parse::<u32>().ok()?, t.parse::<u32>().ok()?)));
        let mut pick = project.whole(doc);
        if let Some((from, to)) = lines {
            (pick.start, pick.end, pick.whole) = (from.saturating_sub(1), to.saturating_sub(1), false);
        }
        let rel = project.docs[doc as usize].rel.to_string();
        chosen.items.push(Item {
            id: format!("attached:{}:{}", rel, pick.start),
            path: (files.show)(&project.abs(doc)),
            symbol: a.attr("symbol").map(str::to_string),
            start: pick.start + 1,
            end: pick.end + 1,
            tokens: count(a.body),
            form: "full",
            origin: "attached",
            why: "you attached it".into(),
            rel: rel.clone(),
        });
        chosen.picks.push(pick);
        // Its neighbors are as good as those of a file the prompt names.
        q.paths.push((rel, lines.map(|l| l.0)));
    }
    let attachments = chosen.picks.len();

    let errors = match &ask.terminal {
        Some(text) => errors(&project, text, ask.cwd.as_deref().unwrap_or("")),
        None => Vec::new(),
    };
    let active = ask.active.as_deref().and_then(|p| project.at(p));
    let selection = ask.selection.as_ref().and_then(|s| Some((project.at(&s.path)?, s.from.saturating_sub(1), s.to.saturating_sub(1))));
    let signals = Signals {
        active,
        open: ask.open.iter().filter_map(|p| project.at(p)).collect(),
        recent: ix.map(recent).unwrap_or_default(),
        selection,
        carried: ask
            .previous
            .iter()
            .filter_map(|id| project.by_id(id))
            .filter(|p| !p.whole)
            .filter_map(|p| Some((p.doc, project.docs[p.doc as usize].facts.chunk_at(p.start)?)))
            .collect(),
        errors: errors.clone(),
    };
    let ranking = rank::rank(ix, &project.docs, &q, &signals, &WEIGHTS, Instant::now() + DEADLINE);

    let budget = code_budget(ask.window, &ask.provider, ask.used);
    let row_score = |doc: u32, row: u32, line: &str| {
        let words: HashSet<u32> = chunk::words(line).flat_map(chunk::terms).collect();
        words.iter().filter_map(|t| ranking.idf.get(t)).sum::<f32>()
            + if selection.is_some_and(|(d, from, to)| d == doc && from <= row && row <= to) { 100.0 } else { 0.0 }
            + if errors.iter().any(|e| (e.0, e.1) == (doc, row)) { 50.0 } else { 0.0 }
    };

    let top = ranking.ranked.iter().find(|r| chosen.covered(&project.chunk(r.key), true).is_none()).map_or(0.0, |r| r.score);
    let least = WEIGHTS.min_score.max(top * WEIGHTS.min_share);
    let mut text = String::new();
    let in_play: Vec<&str> = ranking
        .ranked
        .iter()
        .take(MAX_ITEMS)
        .filter(|r| r.score >= least && rank::tied(&r.reasons, &q))
        .map(|r| project.docs[r.key.0 as usize].rel)
        .collect();
    let memories = memory::relevant(memory, &q, &in_play, &ask.pinned, &ask.removed, (budget as f32 * MEMORY_SHARE) as usize);
    if let Some((block, picked)) = memories {
        chosen.tokens += count(&block);
        text.push_str(&block);
        for m in picked {
            chosen.note(m.id, m.title, m.tokens, "memory", m.why);
        }
    }
    if q.errors && !errors.is_empty() && !ask.removed.iter().any(|id| id == ERRORS_ID) {
        let lines: Vec<String> =
            errors.iter().map(|(d, row, message)| format!("{}:{}: {message}", project.docs[*d as usize].rel, row + 1)).collect();
        let block = format!("<recent_errors>\n{}\n</recent_errors>\n", guard(&lines.join("\n")));
        let tokens = count(&block);
        chosen.tokens += tokens;
        text.push_str(&block);
        chosen.note(ERRORS_ID.into(), "Recent errors".into(), tokens, "auto", "errors in recent terminal output");
    }

    // The user's own choices first, whatever the ranking says.
    let asked = q.mentions.iter().flat_map(|m| mentioned(&project, m)).map(|p| (p, "mention", "you mentioned it"));
    let pins = ask.pinned.iter().filter_map(|id| project.by_id(id)).map(|p| (p, "pin", "pinned"));
    for (mut pick, origin, why) in asked.chain(pins).collect::<Vec<_>>() {
        if chosen.picks.contains(&pick) || chosen.covered(&pick, true).is_some() {
            continue;
        }
        let room = budget.saturating_sub(chosen.tokens);
        if let Some(body) = project.render(&mut pick, room, &row_score) {
            chosen.add(&project, pick, body, origin, why.into());
        }
    }

    let for_code = (budget as f32 * (1.0 - TYPES_SHARE)) as usize;
    let mut per_file: HashMap<u32, usize> = HashMap::new();
    let mut trace = Vec::new();
    let mut used_types: Vec<(Key, String)> = Vec::new();
    let mut picked = 0;
    for r in &ranking.ranked {
        if r.score < least && trace.len() >= MAX_TRACE {
            break;
        }
        let mut pick = project.chunk(r.key);
        let id = project.id(pick);
        let facts = project.docs[pick.doc as usize].facts;
        let is_type = facts.defs.get(pick.def as usize).is_some_and(|d| d.kind.is_type());
        let outcome = if r.score < least {
            "low score"
        } else if !rank::tied(&r.reasons, &q) {
            "nothing ties it to the prompt"
        } else if ask.removed.contains(&id) {
            "you removed it"
        } else if let Some(why) = chosen.covered(&pick, is_type) {
            why
        } else if picked >= MAX_ITEMS {
            "enough picked"
        } else if per_file.get(&pick.doc).is_some_and(|n| *n >= MAX_PER_FILE) {
            "enough from this file"
        } else {
            let share = if picked == 0 { ITEM_SHARE.0 } else { ITEM_SHARE.1 };
            let room = for_code.saturating_sub(chosen.tokens).min((budget as f32 * share) as usize);
            match project.render(&mut pick, room, &row_score) {
                None => "over budget",
                Some(body) => {
                    let why = r.reasons.first().map_or(String::new(), |r| r.note.clone());
                    if chosen.add(&project, pick, body, "auto", why) {
                        picked += 1;
                        *per_file.entry(pick.doc).or_default() += 1;
                        if picked <= MAX_USED_TYPES {
                            let name = facts.title(project.chunk(r.key).def);
                            used_types.extend(ranking.types.get(&r.key).into_iter().flatten().take(2).map(|t| (*t, name.clone())));
                        }
                        "used"
                    } else {
                        "same code as another pick"
                    }
                }
            }
        };
        if trace.len() < MAX_TRACE {
            trace.push(Trace { id, score: r.score, reasons: r.reasons.clone(), outcome });
        }
    }
    for (key, user) in used_types.into_iter().take(2 * MAX_USED_TYPES) {
        let mut pick = project.chunk(key);
        let id = project.id(pick);
        if ask.removed.contains(&id) || chosen.covered(&pick, true).is_some() {
            continue;
        }
        let room = budget.saturating_sub(chosen.tokens).min((budget as f32 * ITEM_SHARE.1) as usize);
        if let Some(body) = project.render(&mut pick, room, &row_score) {
            if chosen.add(&project, pick, body, "type", format!("type used by {user}")) {
                if let Some(t) = trace.iter_mut().find(|t| t.id == id) {
                    t.outcome = "used";
                }
            }
        }
    }

    text.extend(chosen.blocks.iter().map(String::as_str));
    let sent = chosen.items.len() > attachments;
    Built {
        building: false,
        text: (sent && !ask.preview).then(|| format!("<project_context note=\"{NOTE}\">\n{text}</project_context>")),
        items: chosen.items,
        ranking: trace,
        tokens: chosen.tokens,
        budget,
        ms: began.elapsed().as_secs_f32() * 1000.0,
    }
}

/// Paths and scores only: no code, and none of the prompt's words.
fn log_ranking(built: &Built) {
    if !log::log_enabled!(log::Level::Debug) {
        return;
    }
    log::debug!("context: {} items, {} of {} tokens, {:.1} ms", built.items.len(), built.tokens, built.budget, built.ms);
    for t in built.ranking.iter().take(15) {
        let parts: Vec<String> = t.reasons.iter().map(|r| format!("{:?} {:.2}", r.source, r.value)).collect();
        log::debug!("context: {:.2} {} ({}): {}", t.score, t.id, parts.join(", "), t.outcome);
    }
}

impl CodeIntelState {
    /// The index as it is, without waiting. Starts or refreshes it in the
    /// background when it is missing, or old and not covered by the watcher.
    fn peek(&self, app: &tauri::AppHandle, root: &Path) -> Option<Arc<Index>> {
        let (index, refresh) = match self.lock().iter_mut().find(|s| s.root == root) {
            Some(s) => {
                s.used = Instant::now();
                let due = s.index.is_none() || (!s.covered && s.checked.elapsed() >= FRESH);
                (s.index.clone(), due && !s.building)
            }
            None => (None, true),
        };
        if refresh {
            warm(app, root);
        }
        index
    }
}

/// What the AI may see of `path` right now.
fn read(registry: &WorkspaceRegistry, buffers: &Buffers, path: &Path) -> Option<Arc<str>> {
    let path = ai::authorized(registry, path).ok()?;
    if let Some(buffer) = buffers.get(&to_canon(&path)) {
        return Some(buffer.clone());
    }
    match ai::read_file(registry, &path, MAX_FILE_BYTES) {
        Ok(ReadResult::Text { content, .. }) => Some(content.into()),
        _ => None,
    }
}

fn in_copy(path: &Path, root: &Path, copy: Option<&Path>) -> PathBuf {
    match (copy, path.strip_prefix(root)) {
        (Some(copy), Ok(rel)) => copy.join(rel),
        _ => path.to_path_buf(),
    }
}

/// The code to send with a prompt, and why.
#[tauri::command]
pub async fn ai_context_build(app: tauri::AppHandle, root: String, ask: Ask, workspace: Option<WorkspaceEnv>) -> Result<Built, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let root_path = authorize_root(&app, &root, &workspace)?;
        let registry = app.state::<WorkspaceRegistry>();
        let state = state(&app);
        let index = state.peek(&app, &root_path);
        let memory = memory::load(&app, &root_path, ask.share_memory);
        let buffers = state.buffers().clone();
        let copy = ask.copy.as_deref().map(|c| resolve_path(c, &workspace));
        let files = Files {
            root: &root_path,
            locate: &|path| ai::authorized(&registry, &resolve_path(path, &workspace)).ok(),
            read: &|path| read(&registry, &buffers, &in_copy(path, &root_path, copy.as_deref())),
            show: &|path| display_path(path, &root_path, &root, &workspace),
        };
        let mut built = select(index.as_deref(), &files, &memory, &ask);
        built.building = index.is_none();
        built.text = built.text.map(|t| crate::modules::embedded::secrets::for_model(&app, &root_path.to_string_lossy(), t));
        log_ranking(&built);
        Ok(built)
    })
    .await
}

#[derive(Serialize, Debug)]
pub struct SymbolHit {
    id: String,
    name: String,
    kind: super::parse::Kind,
    rel: String,
    /// 1-based.
    line: u32,
}

fn find_symbols(ix: &Index, query: &str, limit: usize) -> Vec<SymbolHit> {
    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let mut matcher = Matcher::new(Config::DEFAULT);
    let mut buf = Vec::new();
    let mut found: Vec<(u32, usize, Sym)> = Vec::new();
    for (f, file) in ix.files.iter().enumerate() {
        let test = is_test_file(&file.rel);
        for (d, def) in file.facts.defs.iter().enumerate().filter(|(_, d)| d.kind.is_chunk() && !d.test) {
            let name = file.facts.name(def.name);
            // The owner only matters when it is typed (`Foo::ba`).
            let title = if query.contains("::") { file.facts.title(d as u32) } else { name.to_string() };
            if let Some(score) = pattern.score(Utf32Str::new(&title, &mut buf), &mut matcher) {
                let score = if test { score / 2 } else { score + u32::from(def.exported) };
                found.push((score, name.len(), Sym { file: f as u32, def: d as u32 }));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then((a.2.file, a.2.def).cmp(&(b.2.file, b.2.def))));
    found
        .into_iter()
        .take(limit)
        .map(|(_, _, s)| {
            let file = ix.file(s.file);
            let def = &file.facts.defs[s.def as usize];
            SymbolHit {
                id: def_id(&file.rel, &file.facts, s.def),
                name: file.facts.title(s.def),
                kind: def.kind,
                rel: file.rel.clone(),
                line: def.line + 1,
            }
        })
        .collect()
}

/// Symbols for the `@` picker. Empty while the index is still being built.
#[tauri::command]
pub async fn ai_symbol_search(
    app: tauri::AppHandle,
    root: String,
    query: String,
    limit: usize,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<SymbolHit>, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let root = authorize_root(&app, &root, &workspace)?;
        let query = query.trim();
        let index = state(&app).peek(&app, &root);
        Ok(index.filter(|_| !query.is_empty() && query.len() <= 200).map_or_else(Vec::new, |ix| find_symbols(&ix, query, limit.min(50))))
    })
    .await
}

#[derive(Serialize)]
pub struct SymbolText {
    path: String,
    text: String,
    /// 1-based lines.
    start: u32,
    end: u32,
}

/// The code of one symbol as it is now, for an `@symbol` attachment.
#[tauri::command]
pub async fn ai_symbol_read(app: tauri::AppHandle, root: String, id: String, workspace: Option<WorkspaceEnv>) -> Result<SymbolText, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let root_path = authorize_root(&app, &root, &workspace)?;
        let rel = id.rsplit_once('#').ok_or("not a symbol")?.0;
        let path = ai::authorized(&app.state::<WorkspaceRegistry>(), &root_path.join(rel))?;
        let lang = Lang::from_path(&path).ok_or("not a source file")?;
        let buffers = state(&app).buffers().clone();
        let text = read(&app.state::<WorkspaceRegistry>(), &buffers, &path).ok_or("the file cannot be read")?;
        let facts = parse_source(&mut tree_sitter::Parser::new(), lang, &text).ok_or("the file cannot be parsed")?;
        let def = &facts.defs[find_def(rel, &facts, &id).ok_or("the symbol is no longer in the file")? as usize];
        let lines: Vec<&str> = text.lines().collect();
        Ok(SymbolText {
            path: display_path(&path, &root_path, &root, &workspace),
            text: crate::modules::embedded::secrets::for_model(&app, &path.to_string_lossy(), redact_code(chunk::full(&lines, def.start, def.end_line).trim_end()).into_owned()),
            start: def.start + 1,
            end: def.end_line + 1,
        })
    })
    .await
}

/// Masks literal secrets in text the user attaches by hand (a selection, an upload).
#[tauri::command]
pub async fn ai_redact(app: tauri::AppHandle, text: String) -> Result<String, String> {
    // While a firmware project is open, WiFi passwords in sketches go too.
    let firmware = app.state::<crate::modules::embedded::EmbeddedState>().is_open();
    blocking(move || Ok(if firmware { crate::modules::embedded::secrets::redact(&text) } else { redact_code(&text).into_owned() })).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::code_intel::index::build;
    use crate::modules::fs::read_policy::readable;

    const CART: &str = "import { Money } from './money';\n\nexport interface Discount {\n  code: string;\n  percent: number;\n}\n\n/** Applies a discount to the cart total. */\nexport function applyDiscount(total: Money, discount: Discount): Money {\n  return scaleMoney(total, 1 - discount.percent / 100);\n}\n\nexport function emptyCart() {\n  return [];\n}\n";
    const MONEY: &str = "export type Money = { cents: number };\n\nexport function scaleMoney(m: Money, by: number): Money {\n  return { cents: Math.round(m.cents * by) };\n}\n";
    const CHECKOUT: &str = "import { applyDiscount } from './cart';\n\nexport function checkout(total, discount) {\n  const API_TOKEN = \"hunter2hunter2\";\n  return applyDiscount(total, discount);\n}\n";

    struct Shop {
        dir: tempfile::TempDir,
        root: PathBuf,
        ix: Index,
    }

    fn shop() -> Shop {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        for (rel, text) in [
            ("src/cart.ts", CART),
            ("src/money.ts", MONEY),
            ("src/checkout.ts", CHECKOUT),
            ("src/weather.ts", "export function forecast() {\n  return 'rain';\n}\n"),
            ("notes.md", "# Release\nShip the forecast page.\n"),
            (".env", "DISCOUNT_SECRET=hunter2hunter2\n"),
        ] {
            let path = root.join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let ix = build(&root, None, &Buffers::default());
        Shop { dir, root, ix }
    }

    impl Shop {
        fn ask(&self, ask: Ask) -> Built {
            let ask = Ask { window: if ask.window == 0 { 200_000 } else { ask.window }, provider: "openai".into(), ..ask };
            let root = &self.root;
            let files = Files {
                root,
                locate: &|p| std::fs::canonicalize(root.join(p)).ok().filter(|p| readable(p).is_ok()),
                read: &|p| readable(p).ok().and_then(|_| std::fs::read_to_string(p).ok()).map(Arc::from),
                show: &|p| to_canon(p),
            };
            select(Some(&self.ix), &files, &[], &ask)
        }

        fn prompt(&self, prompt: &str) -> Built {
            self.ask(Ask { prompt: prompt.into(), ..Ask::default() })
        }
    }

    fn ids(b: &Built) -> Vec<&str> {
        b.items.iter().map(|i| i.id.as_str()).collect()
    }

    #[test]
    fn a_prompt_gets_the_function_it_is_about_with_its_types_and_neighbors() {
        let shop = shop();
        let b = shop.prompt("the discount is applied twice to the cart total, why?");
        assert_eq!(b.items[0].id, "src/cart.ts#applyDiscount", "{:?}", b.ranking);
        let found = ids(&b);
        assert!(found.contains(&"src/cart.ts#Discount") && found.contains(&"src/checkout.ts#checkout"), "{found:?}");
        assert!(!found.iter().any(|id| id.contains("forecast")), "{found:?}");
        let text = b.text.unwrap();
        assert!(text.contains("/** Applies a discount") && text.contains("symbol=\"applyDiscount\""));
        assert!(!text.contains("hunter2"), "secrets never leave: {text}");
        assert!(b.tokens <= b.budget);
        assert!(b.ranking.iter().any(|t| t.outcome == "used" && !t.reasons.is_empty()));
    }

    #[test]
    fn small_talk_gets_no_code_even_with_files_open() {
        let open = vec!["src/cart.ts".to_string()];
        let b = shop().ask(Ask { prompt: "hi, how are you?".into(), active: open.first().cloned(), open, ..Ask::default() });
        assert!(b.items.is_empty() && b.text.is_none(), "{:?}", b.items);
    }

    #[test]
    fn mentions_and_pins_win_and_removed_items_stay_out() {
        let shop = shop();
        let ask = |prompt: &str, pinned: &[&str], removed: &[&str]| {
            shop.ask(Ask {
                prompt: prompt.into(),
                pinned: pinned.iter().map(|s| s.to_string()).collect(),
                removed: removed.iter().map(|s| s.to_string()).collect(),
                ..Ask::default()
            })
        };
        let b = ask("how does the discount work", &["src/weather.ts#forecast"], &["src/cart.ts#applyDiscount"]);
        assert_eq!((b.items[0].id.as_str(), b.items[0].origin), ("src/weather.ts#forecast", "pin"));
        assert!(!ids(&b).contains(&"src/cart.ts#applyDiscount"));
        assert!(b.ranking.iter().any(|t| t.outcome == "you removed it"));
        // A mention beats an earlier removal.
        let b = ask("explain @applyDiscount", &[], &["src/cart.ts#applyDiscount"]);
        assert_eq!((b.items[0].id.as_str(), b.items[0].origin), ("src/cart.ts#applyDiscount", "mention"));
        // Whole files, inside the index or not; never a secret one.
        assert_eq!(ids(&ask("see @notes.md", &[], &[]))[0], "notes.md");
        let b = ask("read @.env and the discount secret in .env", &[], &[]);
        assert!(!ids(&b).iter().any(|id| id.contains(".env")) && !b.text.unwrap_or_default().contains("hunter2"));
    }

    #[test]
    fn attached_files_are_listed_but_not_sent_twice() {
        let b = shop().prompt(&format!("<file name=\"cart.ts\" path=\"src/cart.ts\" mediaType=\"text/plain\">\n{CART}\n</file>\n\nwhy is the discount applied twice?"));
        assert_eq!(b.items[0].origin, "attached");
        assert!(!ids(&b).iter().any(|id| id.starts_with("src/cart.ts#")), "{:?}", ids(&b));
        assert!(ids(&b).contains(&"src/checkout.ts#checkout"));
    }

    #[test]
    fn the_screen_and_the_terminal_count() {
        let shop = shop();
        let b = shop.ask(Ask {
            prompt: "what does this function do?".into(),
            selection: Some(Selected { path: "src/weather.ts".into(), from: 2, to: 2 }),
            ..Ask::default()
        });
        assert_eq!(b.items[0].id, "src/weather.ts#forecast");
        let b = shop.ask(Ask {
            prompt: "fix the build error".into(),
            terminal: Some("src/money.ts(4,10): error TS2322: Type 'string' is not assignable.\n".into()),
            ..Ask::default()
        });
        assert_eq!(ids(&b)[..2], [":errors", "src/money.ts#scaleMoney"], "{:?}", b.ranking);
        assert!(b.text.unwrap().contains("src/money.ts:4: TS2322"));
    }

    #[test]
    fn follow_ups_keep_the_code_of_the_last_prompt() {
        let b = shop().ask(Ask {
            prompt: "why?".into(),
            earlier: vec!["how does the discount work".into()],
            previous: vec!["src/cart.ts#applyDiscount".into()],
            ..Ask::default()
        });
        assert_eq!(b.items[0].id, "src/cart.ts#applyDiscount", "{:?}", b.ranking);
    }

    #[test]
    fn code_edited_since_indexing_is_sent_as_it_is_now() {
        let shop = shop();
        std::fs::write(shop.dir.path().join("src/cart.ts"), format!("// moved\n// down\n{}", CART.replace("/ 100", "/ 1000"))).unwrap();
        let b = shop.prompt("how does applyDiscount work");
        let item = b.items.iter().find(|i| i.id == "src/cart.ts#applyDiscount").unwrap();
        assert_eq!((item.start, item.end), (10, 13));
        assert!(b.text.unwrap().contains("/ 1000"));
    }

    #[test]
    fn an_agent_gets_the_code_of_its_own_copy() {
        let (root, copy) = (Path::new("/p"), Path::new("/w/1"));
        assert_eq!(in_copy(Path::new("/p/src/a.ts"), root, Some(copy)), Path::new("/w/1/src/a.ts"));
        assert_eq!(in_copy(Path::new("/p/src/a.ts"), root, None), Path::new("/p/src/a.ts"));
        assert_eq!(in_copy(Path::new("/q/a.ts"), root, Some(copy)), Path::new("/q/a.ts"));
    }

    #[test]
    fn a_small_window_gets_less_code() {
        let shop = shop();
        let big = format!("export function ledger(entries) {{\n{}  const balance = entries.total;\n{}}}\n", "  step(entries);\n".repeat(900), "  step(entries);\n".repeat(900));
        std::fs::write(shop.root.join("src/ledger.ts"), big).unwrap();
        let shop = Shop { ix: build(&shop.root, None, &Buffers::default()), ..shop };
        let b = shop.ask(Ask { prompt: "check the ledger balance".into(), window: 16_000, ..Ask::default() });
        let item = &b.items[0];
        assert_eq!((item.id.as_str(), item.form), ("src/ledger.ts#ledger", "partial"));
        assert!(b.tokens <= b.budget && b.text.unwrap().contains("const balance"));
    }

    #[test]
    fn symbols_are_found_by_fuzzy_name() {
        let shop = shop();
        let hits = find_symbols(&shop.ix, "appdisc", 5);
        assert_eq!((hits[0].id.as_str(), hits[0].line), ("src/cart.ts#applyDiscount", 9));
    }

    /// Not a check: prints the picks and timings for a real project.
    /// `MAURF_ROOT=<path> MAURF_PROMPTS="a|b" cargo test --release context_probe -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn context_probe() {
        let root = std::fs::canonicalize(std::env::var("MAURF_ROOT").unwrap()).unwrap();
        let ix = build(&root, None, &Buffers::default());
        let shop = Shop { dir: tempfile::tempdir().unwrap(), root, ix };
        for prompt in std::env::var("MAURF_PROMPTS").unwrap().split('|') {
            let b = shop.prompt(prompt);
            println!("\n## {prompt}\n{} items, {}/{} tokens, {:.1} ms", b.items.len(), b.tokens, b.budget, b.ms);
            for i in &b.items {
                println!("  {:<7} {:<10} {:>5}  {}  ({})", i.origin, i.form, i.tokens, i.id, i.why);
            }
            for t in b.ranking.iter().take(12) {
                let why: Vec<String> = t.reasons.iter().map(|r| format!("{:?} {:.2} {}", r.source, r.value, r.note)).collect();
                println!("    {:.2} {} [{}] {}", t.score, t.id, t.outcome, why.join("; "));
            }
        }
    }
}
