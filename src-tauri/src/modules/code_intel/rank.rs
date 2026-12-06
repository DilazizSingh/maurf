//! Ranks the project's code for a prompt. Every signal (words, names, paths,
//! the selection, recent errors, open and recently edited files, what the last
//! prompt used, graph neighbors of the best matches) adds weight × strength to
//! a chunk, and each contribution is kept so the ranking can be explained.

use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Instant;

use regex::Regex;
use serde::Serialize;

use super::chunk::{self, Chunk};
use super::index::{dir_of, Index};
use super::parse::{Facts, Kind, RefKind};
use super::query::{self, is_test_file, Mode, Resolver, Sym};

/// All ranking knobs. A signal's strength is 0 to 1, so a weight is the most it can add.
pub struct Weights {
    /// Words of the prompt found in the code and its comments (BM25).
    pub keyword: f32,
    /// A symbol the prompt names, or whose name is made of the prompt's words.
    pub symbol: f32,
    /// A file or folder the prompt names, or whose name is made of its words.
    pub path: f32,
    pub selection: f32,
    /// A location in recent error output.
    pub error: f32,
    /// The file in the active tab.
    pub active: f32,
    pub open: f32,
    pub recent: f32,
    /// Sent with the previous prompt of the chat.
    pub carried: f32,
    /// Callers, callees, imports and types of the strongest matches.
    pub graph: f32,
    /// Share of a signal kept when the prompt does not point at it ("this file", "the error").
    pub unasked: f32,
    /// Words of earlier prompts and attached selections, relative to the prompt's own.
    pub soft_terms: f32,
    /// Multiplies test code unless the prompt is about tests.
    pub test: f32,
    /// Multiplies the top of a file (imports, module comment).
    pub header: f32,
    /// Code scoring below this, or below this share of the best match, is left out.
    pub min_score: f32,
    pub min_share: f32,
}

pub const WEIGHTS: Weights = Weights {
    keyword: 1.0,
    symbol: 1.5,
    path: 0.7,
    selection: 1.6,
    error: 1.5,
    active: 0.9,
    open: 0.2,
    recent: 0.25,
    carried: 0.7,
    graph: 0.6,
    unasked: 0.3,
    soft_terms: 0.35,
    test: 0.6,
    header: 0.6,
    min_score: 0.6,
    min_share: 0.35,
};

const K1: f32 = 1.2;
const B: f32 = 0.6;
/// Matched rarity (summed idf) at which a keyword match counts in full: about
/// one rare word plus one common one. Less in a tiny project, where no word is rare.
const SOLID_IDF: f32 = 9.0;
const MAX_KEYWORD_HITS: usize = 400;
const MAX_SEEDS: usize = 6;
const MAX_SEED_REFS: usize = 60;
const MAX_CALLERS: usize = 6;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Keyword,
    Symbol,
    Path,
    Selection,
    Error,
    Active,
    Open,
    Recent,
    Carried,
    Graph,
}

#[derive(Clone, Debug, Serialize)]
pub struct Reason {
    pub source: Source,
    /// Points added to the score.
    pub value: f32,
    pub note: String,
}

/// A file the ranking covers: every indexed one, then open files outside the index.
pub struct Doc<'a> {
    pub rel: &'a str,
    pub facts: &'a Facts,
}

pub type Key = (u32, u16);

pub struct Ranked {
    pub key: Key,
    pub score: f32,
    pub reasons: Vec<Reason>,
}

#[derive(Default)]
pub struct Ranking {
    pub ranked: Vec<Ranked>,
    /// Types a strong match uses, by the match.
    pub types: HashMap<Key, Vec<Key>>,
    /// Weight of each search term, for picking lines out of a long chunk.
    pub idf: HashMap<u32, f32>,
}

// ---- the prompt ---------------------------------------------------------------

struct Term {
    id: u32,
    word: String,
    weight: f32,
}

struct Name {
    owner: Option<String>,
    name: String,
    /// Written like code (`foo_bar`, `Foo::bar`, backticks), not a plain word.
    strong: bool,
    weight: f32,
}

#[derive(Default)]
pub struct Query {
    terms: Vec<Term>,
    names: Vec<Name>,
    /// Files and folders named, with a line when one was given.
    pub paths: Vec<(String, Option<u32>)>,
    /// `@name` as typed.
    pub mentions: Vec<String>,
    /// Points at what is on screen ("this function").
    pub refers: bool,
    pub errors: bool,
    tests: bool,
    words: Vec<String>,
}

/// Words that say nothing about which code is meant.
const STOP: &str = " a about above add after again all also always an and any app apply are as ask at be been before being \
below best better but by bug call can change check clean code come component correct could create current currently did do \
does doing don done down each easy else ensure error errors even every example explain fail failed failing feature file files \
find first fix fixed following for from function functions get gets give go good great have hello help here hey hi how i if \
implement implementation improve in into is issue it its just keep know last less let like line lines little ll look looks \
make makes many may me mean method might more most move much must my name need needed needs new nice no not now of off ok \
okay old on once one only open or other our out over own part place please possible problem project properly put re really \
remove right run same say see seem seems set should show so some something still stop such sure take tell than thank thanks \
that the their them then there these they thing things think this those through to today together too try two under understand \
until up update us use used user uses using ve very want was way we well were what when where whether which while who why will \
with within without won work working works would write wrong yes yet you your ";

static REFERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:this|the|current|open|active|selected)\s+(?:open\s+|current\s+|active\s+|selected\s+)?(?:file|function|component|class|method|module|code|page|hook|struct|type|script|line|selection)\b|\b(?:this|here|it)\s*[?.!]*\s*$",
    )
    .expect("refers pattern")
});
static ERRORS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:errors?|fail(?:s|ed|ing|ure|ures)?|crash\w*|panic\w*|broken|bug|bugs|exception|stack ?trace|warnings?|not working|doesn'?t work|compile|compiles|build)\b")
        .expect("errors pattern")
});
static TESTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\b(?:unit |e2e )?(?:tests?|testing|specs?|coverage)\b").expect("tests pattern"));
static FILE_NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^[\w@.\-/\\\[\]()]*[\w\])]\.(?:rs|tsx?|jsx?|mjs|cjs|mts|cts|pyi?|go|md|mdx|json|toml|css|scss|html|ya?ml|svelte|vue|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|sql|sh|ps1|txt|lua|zig)$")
        .expect("file name pattern")
});

fn is_name(text: &str) -> bool {
    text.chars().all(chunk::is_word) && text.starts_with(|c: char| c.is_alphabetic() || c == '_' || c == '$')
}

fn is_stop(word: &str) -> bool {
    STOP.contains(&format!(" {word} "))
}

impl Query {
    /// `soft` text (earlier prompts, attached selections) only supports the prompt's own words.
    pub fn new(prompt: &str, soft: &[&str], weights: &Weights) -> Query {
        let mut q = Query {
            refers: REFERS.is_match(prompt),
            errors: ERRORS.is_match(prompt),
            tests: TESTS.is_match(prompt),
            words: chunk::words(prompt).take(200).map(str::to_lowercase).collect(),
            ..Query::default()
        };
        q.read(prompt, 1.0);
        // A follow-up ("now do the same there") leans on what came before.
        let soft_weight = if q.vague() { 2.0 * weights.soft_terms } else { weights.soft_terms };
        let mentions = q.mentions.len();
        let paths = q.paths.len();
        for text in soft {
            q.read(text, soft_weight);
        }
        q.mentions.truncate(mentions);
        q.paths.truncate(paths);
        q
    }

    /// Too few words of its own to search by.
    pub fn vague(&self) -> bool {
        self.terms.iter().filter(|t| t.weight >= 1.0).count() < 2 && self.paths.is_empty() && self.mentions.is_empty()
    }

    /// Summed weight of the prompt's words, each scaled by `share` of its term.
    pub fn overlap(&self, share: impl Fn(u32) -> f32) -> f32 {
        self.terms.iter().map(|t| t.weight * share(t.id)).sum()
    }

    /// About building, running or testing.
    pub fn runs(&self) -> bool {
        self.tests || self.errors || self.words.iter().any(|w| matches!(w.as_str(), "run" | "start" | "install" | "deploy" | "release" | "lint"))
    }

    fn read(&mut self, text: &str, weight: f32) {
        for raw in text.split_whitespace().take(4_000) {
            let token = raw.trim_matches(|c: char| "`'\"()[]{}<>,;:!?*=".contains(c)).trim_end_matches('.');
            let marked = raw.contains('`') || raw.contains("()");
            let token = match token.strip_prefix('@') {
                Some(mention) if !mention.is_empty() => {
                    self.mentions.push(mention.to_string());
                    mention
                }
                _ => token,
            };
            let (path, line) = match token.split_once(':') {
                Some((p, rest)) if !rest.starts_with(':') => {
                    (p, rest.split(':').next().and_then(|n| n.parse().ok()))
                }
                _ => (token, None),
            };
            let is_path = FILE_NAME.is_match(path) || (path.contains('/') && path.len() > 3);
            if is_path {
                self.paths.push((path.replace('\\', "/").trim_start_matches("./").to_string(), line));
            }
            let segments: Vec<&str> = token.split("::").flat_map(|s| s.split(['.', '#'])).collect();
            if !is_path && !token.is_empty() && segments.iter().all(|s| is_name(s)) {
                let name = segments[segments.len() - 1];
                let owner = segments.len().checked_sub(2).map(|i| segments[i].to_string());
                let coded = marked
                    || owner.is_some()
                    || name.trim_matches('_').contains('_')
                    || name.chars().skip(1).any(char::is_uppercase) && name.chars().any(char::is_lowercase);
                let plain = name.len() >= 4 && !is_stop(&name.to_lowercase());
                if (coded || plain) && !self.names.iter().any(|n| n.name == name && n.owner == owner) {
                    self.names.push(Name { owner, name: name.to_string(), strong: coded, weight });
                }
            }
            for word in chunk::words(token) {
                let parts = chunk::parts(word);
                let whole = if parts.len() > 1 { Some(parts.concat()) } else { None };
                for word in parts.into_iter().filter(|p| !is_stop(p)).chain(whole) {
                    let Some(id) = chunk::term(&word) else { continue };
                    if let Some(known) = self.terms.iter_mut().find(|t| t.id == id) {
                        known.weight = known.weight.max(weight);
                    } else if self.terms.len() < 64 {
                        self.terms.push(Term { id, word, weight });
                    }
                }
            }
        }
    }
}

// ---- what is on screen ------------------------------------------------------------

/// What the user is looking at, as document numbers and 0-based rows.
#[derive(Default)]
pub struct Signals {
    pub active: Option<u32>,
    pub open: Vec<u32>,
    /// With the recency, 1 for just now.
    pub recent: Vec<(u32, f32)>,
    pub selection: Option<(u32, u32, u32)>,
    /// Most relevant first, with the message.
    pub errors: Vec<(u32, u32, String)>,
    pub carried: Vec<Key>,
}

// ---- ranking ------------------------------------------------------------------------

#[derive(Default)]
struct Board(HashMap<Key, Vec<Reason>>);

impl Board {
    /// The strongest reason of each source counts.
    fn add(&mut self, key: Key, source: Source, value: f32, note: impl FnOnce() -> String) {
        if value < 0.01 {
            return;
        }
        let reasons = self.0.entry(key).or_default();
        match reasons.iter_mut().find(|r| r.source == source) {
            Some(r) if r.value >= value => {}
            Some(r) => (r.value, r.note) = (value, note()),
            None => reasons.push(Reason { source, value, note: note() }),
        }
    }

    fn sorted(&self, docs: &[Doc], q: &Query, w: &Weights) -> Vec<(Key, f32)> {
        let mut out: Vec<(Key, f32)> = self
            .0
            .iter()
            .map(|(&key, reasons)| (key, reasons.iter().map(|r| r.value).sum::<f32>() * factor(docs, key, q, w)))
            .collect();
        out.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        out
    }
}

fn chunk_of<'a>(docs: &[Doc<'a>], key: Key) -> &'a Chunk {
    &docs[key.0 as usize].facts.chunks[usize::from(key.1)]
}

fn factor(docs: &[Doc], key: Key, q: &Query, w: &Weights) -> f32 {
    let doc = &docs[key.0 as usize];
    let def = doc.facts.defs.get(chunk_of(docs, key).def as usize);
    let test = is_test_file(doc.rel) || def.is_some_and(|d| d.test);
    (if test && !q.tests { w.test } else { 1.0 })
        * (if def.is_none() && !doc.facts.defs.is_empty() { w.header } else { 1.0 })
}

/// Does `rel` end with the path as written in the prompt (2), or lie in that folder (1)?
fn path_match(rel: &str, path: &str) -> u8 {
    let (rel, path) = (rel.to_lowercase(), path.trim_matches('/').to_lowercase());
    if path.is_empty() {
        0
    } else if rel == path || rel.ends_with(&format!("/{path}")) {
        2
    } else {
        u8::from(path.contains('/') && format!("/{rel}").contains(&format!("/{path}/")))
    }
}

/// Files the prompt names in full, at most a handful per path.
pub fn named_files(docs: &[Doc], path: &str) -> Vec<u32> {
    let found: Vec<u32> = (0..docs.len() as u32).filter(|&d| path_match(docs[d as usize].rel, path) == 2).collect();
    if found.len() > 4 { Vec::new() } else { found }
}

/// Definitions called `name` (as written: `Foo::bar`, `foo.bar`, `bar`).
pub fn named_symbols(docs: &[Doc], owner: Option<&str>, name: &str) -> Vec<Sym> {
    let mut out = Vec::new();
    for (d, doc) in docs.iter().enumerate() {
        let Some(id) = doc.facts.id(name) else { continue };
        for (i, def) in doc.facts.defs.iter().enumerate().filter(|(_, def)| def.name == id) {
            // `rank::score` may name the module's file instead of a type.
            let fits = owner.is_none_or(|o| {
                doc.facts.opt(def.container) == Some(o)
                    || doc.rel.rsplit('/').take(2).any(|part| part.split('.').next() == Some(o))
            });
            if fits && def.kind != Kind::Module {
                out.push(Sym { file: d as u32, def: i as u32 });
            }
        }
    }
    out
}

/// Something in the prompt points at it; being open or just edited is not enough.
pub fn tied(reasons: &[Reason], q: &Query) -> bool {
    reasons.iter().any(|r| match r.source {
        Source::Open | Source::Recent => false,
        Source::Active => q.refers,
        _ => true,
    })
}

pub fn rank(ix: Option<&Index>, docs: &[Doc], q: &Query, signals: &Signals, w: &Weights, deadline: Instant) -> Ranking {
    let mut board = Board::default();
    let idf = keywords(docs, q, w, &mut board);
    names(docs, q, w, &mut board);
    for (path, line) in &q.paths {
        for d in named_files(docs, path) {
            let at = line.and_then(|l| docs[d as usize].facts.chunk_at(l.saturating_sub(1)));
            for c in 0..docs[d as usize].facts.chunks.len() as u16 {
                let strength = if at.is_none_or(|at| at == c) { 1.0 } else { 0.5 };
                board.add((d, c), Source::Path, w.path * strength, || format!("you named {path}"));
            }
        }
        for (d, doc) in docs.iter().enumerate().filter(|(_, doc)| path_match(doc.rel, path) == 1).take(60) {
            for c in 0..doc.facts.chunks.len() as u16 {
                board.add((d as u32, c), Source::Path, w.path * 0.5, || format!("in {path}, which you named"));
            }
        }
    }
    on_screen(docs, q, signals, w, &mut board);
    let seeds: Vec<(Key, f32)> = board
        .sorted(docs, q, w)
        .into_iter()
        .take_while(|(_, score)| *score >= w.min_score)
        .filter(|(key, _)| board.0.get(key).is_some_and(|reasons| tied(reasons, q)))
        .filter(|(key, _)| ix.is_some_and(|ix| (key.0 as usize) < ix.files.len()))
        .take(MAX_SEEDS)
        .collect();
    let types = match ix {
        Some(ix) => neighbors(ix, docs, &seeds, w, &mut board, deadline),
        None => HashMap::new(),
    };
    let ranked = board
        .sorted(docs, q, w)
        .into_iter()
        .map(|(key, score)| {
            let mut reasons = board.0.remove(&key).unwrap_or_default();
            reasons.sort_by(|a, b| b.value.total_cmp(&a.value));
            Ranked { key, score, reasons }
        })
        .collect();
    Ranking { ranked, types, idf }
}

/// BM25 over chunks, plus names and paths made of the prompt's words.
fn keywords(docs: &[Doc], q: &Query, w: &Weights, board: &mut Board) -> HashMap<u32, f32> {
    let chunks: usize = docs.iter().map(|d| d.facts.chunks.len()).sum();
    let words: u64 = docs.iter().flat_map(|d| &d.facts.chunks).map(|c| u64::from(c.len)).sum();
    let average = (words as f32 / chunks.max(1) as f32).max(1.0);
    struct Hit {
        score: f32,
        covered: f32,
        terms: Vec<(u32, f32)>,
    }
    let solid = SOLID_IDF.min(1.2 * (1.0 + chunks as f32 / 1.5).ln());
    let mut hits: HashMap<Key, Hit> = HashMap::new();
    let mut idf = HashMap::new();
    for (t, term) in q.terms.iter().enumerate() {
        let found: Vec<(u32, &[chunk::Posting])> = docs
            .iter()
            .enumerate()
            .map(|(d, doc)| (d as u32, doc.facts.uses(term.id)))
            .filter(|(_, uses)| !uses.is_empty())
            .collect();
        let df = found.iter().map(|(_, uses)| uses.len()).sum::<usize>() as f32;
        // In a fifth of the code or more: says nothing about where.
        if df == 0.0 || (chunks > 50 && df > chunks as f32 / 5.0) {
            continue;
        }
        let rarity = (1.0 + (chunks as f32 - df + 0.5) / (df + 0.5)).ln() * term.weight;
        idf.insert(term.id, rarity);
        for (d, uses) in found {
            for p in uses {
                let len = docs[d as usize].facts.chunks[usize::from(p.chunk)].len as f32;
                let tf = f32::from(p.tf);
                let hit = hits.entry((d, p.chunk)).or_insert_with(|| Hit { score: 0.0, covered: 0.0, terms: Vec::new() });
                hit.score += rarity * tf * (K1 + 1.0) / (tf + K1 * (1.0 - B + B * len / average));
                hit.covered += rarity;
                hit.terms.push((t as u32, rarity));
            }
        }
    }
    let mut best: Vec<(Key, Hit)> = hits.into_iter().collect();
    best.sort_by(|a, b| b.1.score.total_cmp(&a.1.score).then(a.0.cmp(&b.0)));
    best.truncate(MAX_KEYWORD_HITS);
    let top = best.first().map_or(1.0, |(_, h)| h.score);
    for (key, mut hit) in best {
        let strength = hit.score / top * (hit.covered / solid).min(1.0);
        hit.terms.sort_by(|a, b| b.1.total_cmp(&a.1));
        board.add(key, Source::Keyword, w.keyword * strength, || {
            let words: Vec<&str> = hit.terms.iter().take(4).map(|(t, _)| q.terms[*t as usize].word.as_str()).collect();
            format!("matches {}", words.join(", "))
        });
        let doc = &docs[key.0 as usize];
        let made_of = |text: &str| {
            let parts = chunk::parts(text);
            let found: Vec<f32> = parts.iter().filter_map(|p| idf.get(&chunk::term(p)?)).copied().collect();
            let share = found.len() as f32 / parts.len().max(1) as f32;
            if share < 0.5 { 0.0 } else { share * (found.iter().sum::<f32>() / solid).min(1.0) }
        };
        if let Some(def) = doc.facts.defs.get(chunk_of(docs, key).def as usize) {
            let name = doc.facts.name(def.name);
            board.add(key, Source::Symbol, w.symbol * 0.6 * made_of(name), || format!("name fits: {name}"));
        }
        let stem = doc.rel.rsplit('/').next().and_then(|n| n.split('.').next()).unwrap_or("");
        let folder = dir_of(doc.rel).rsplit('/').next().unwrap_or("");
        let fit = made_of(&stem.replace('-', "_")).max(0.6 * made_of(&folder.replace('-', "_")));
        board.add(key, Source::Path, w.path * 0.7 * fit, || format!("path fits: {}", doc.rel));
    }
    idf
}

/// Symbols the prompt names outright.
fn names(docs: &[Doc], q: &Query, w: &Weights, board: &mut Board) {
    for n in &q.names {
        let found = named_symbols(docs, n.owner.as_deref(), &n.name);
        // A plain word that happens to name many things is just a word.
        if found.is_empty() || (!n.strong && found.len() > 3) {
            continue;
        }
        let strength = n.weight * if n.strong { 1.0 } else { 0.4 } / (1.0 + (found.len() as f32).ln());
        for sym in found.into_iter().take(40) {
            let facts = docs[sym.file as usize].facts;
            if let Some(c) = facts.chunk_at(facts.defs[sym.def as usize].line) {
                board.add((sym.file, c), Source::Symbol, w.symbol * strength, || format!("you named {}", facts.title(sym.def)));
            }
        }
    }
}

fn on_screen(docs: &[Doc], q: &Query, s: &Signals, w: &Weights, board: &mut Board) {
    let mut whole = |d: u32, source: Source, value: f32, note: &str| {
        for c in 0..docs[d as usize].facts.chunks.len() as u16 {
            board.add((d, c), source, value, || note.to_string());
        }
    };
    if let Some(d) = s.active {
        let asked = q.refers && s.selection.is_none();
        whole(d, Source::Active, w.active * if asked { 1.0 } else { w.unasked }, "in the active tab");
    }
    for &d in &s.open {
        whole(d, Source::Open, w.open, "open in a tab");
    }
    for &(d, recency) in &s.recent {
        whole(d, Source::Recent, w.recent * recency, "edited recently");
    }
    if let Some((d, from, to)) = s.selection {
        let facts = docs[d as usize].facts;
        let mut held: Vec<u16> = (from..=to.min(from + 2_000)).filter_map(|row| facts.chunk_at(row)).collect();
        held.dedup();
        for c in held {
            board.add((d, c), Source::Selection, w.selection, || "holds your selection".into());
        }
    }
    for (i, (d, row, message)) in s.errors.iter().enumerate() {
        let asked = if q.errors { 1.0 } else { w.unasked };
        if let Some(c) = docs[*d as usize].facts.chunk_at(*row) {
            let value = w.error * asked * 0.85f32.powi(i as i32);
            board.add((*d, c), Source::Error, value, || format!("line {} in recent output: {message}", row + 1));
        }
    }
    for &key in &s.carried {
        let asked = if q.vague() { 1.0 } else { w.unasked };
        board.add(key, Source::Carried, w.carried * asked, || "sent with your last prompt".into());
    }
}

/// What the strongest matches call, use and import, and who calls them.
fn neighbors(
    ix: &Index,
    docs: &[Doc],
    seeds: &[(Key, f32)],
    w: &Weights,
    board: &mut Board,
    deadline: Instant,
) -> HashMap<Key, Vec<Key>> {
    let resolver = Resolver::new(ix);
    let mut types: HashMap<Key, Vec<Key>> = HashMap::new();
    let mut common: HashMap<Sym, f32> = HashMap::new();
    // A helper used everywhere says little about this prompt.
    let mut rarity = |sym: Sym| {
        *common.entry(sym).or_insert_with(|| {
            let name = docs[sym.file as usize].facts.name(resolver.def(sym).name);
            let users = docs.iter().filter(|d| d.facts.id(name).is_some()).count() as f32;
            1.0 / (1.0 + (users / 6.0).max(1.0).ln())
        })
    };
    for &(key, score) in seeds {
        let facts = docs[key.0 as usize].facts;
        let c = chunk_of(docs, key);
        let title = facts.title(c.def);
        if title.is_empty() {
            continue;
        }
        let strength = w.graph * score.min(1.0);
        let mut seen = Vec::new();
        for r in facts.refs.iter().filter(|r| c.start <= r.line && r.line <= c.end) {
            if Instant::now() > deadline {
                return types;
            }
            let this = (r.name, r.qual);
            if seen.contains(&this) || seen.len() >= MAX_SEED_REFS {
                continue;
            }
            seen.push(this);
            let found = resolver.resolve(key.0, facts.name(r.name), facts.opt(r.qual), r.scope);
            if found.syms.len() > 2 {
                continue;
            }
            for sym in found.syms {
                let def = resolver.def(sym);
                let Some(target) = docs[sym.file as usize].facts.chunk_at(def.line) else { continue };
                let target = (sym.file, target);
                if target == key || !def.kind.is_chunk() {
                    continue;
                }
                let (share, verb) = match r.kind {
                    _ if def.kind.is_type() => (1.0, "type used by"),
                    RefKind::Call => (0.8, "called by"),
                    _ => (0.5, "imported by"),
                };
                let sure = if found.exact { 1.0 } else { 0.35 };
                board.add(target, Source::Graph, strength * share * sure * rarity(sym), || format!("{verb} {title}"));
                if found.exact && def.kind.is_type() {
                    let used = types.entry(key).or_default();
                    if !used.contains(&target) {
                        used.push(target);
                    }
                }
            }
        }
        let calls = query::run(&resolver, Mode::Callers, &[Sym { file: key.0, def: c.def }]);
        let fan = 1.0 / (1.0 + (calls.len() as f32 / 6.0).max(1.0).ln());
        for hit in calls.iter().take(MAX_CALLERS) {
            let sure = if hit.approximate { 0.35 } else { 1.0 };
            if let Some(c) = docs[hit.file as usize].facts.chunk_at(hit.line).filter(|&c| (hit.file, c) != key) {
                board.add((hit.file, c), Source::Graph, strength * 0.7 * sure * fan, || format!("calls {title}"));
            }
        }
    }
    types
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompts_split_into_names_paths_and_words() {
        let q = Query::new("Fix the resize bug in `splitPane` and Layout::resize, see src/app/App.tsx:42 and @store.ts", &[], &WEIGHTS);
        let names: Vec<_> = q.names.iter().filter(|n| n.strong).map(|n| (n.owner.as_deref(), n.name.as_str())).collect();
        assert_eq!(names, [(None, "splitPane"), (Some("Layout"), "resize")]);
        assert_eq!(q.paths, [("src/app/App.tsx".to_string(), Some(42)), ("store.ts".to_string(), None)]);
        assert_eq!(q.mentions, ["store.ts"]);
        assert!(q.errors && !q.refers && !q.tests && !q.vague());
        assert!(q.terms.iter().any(|t| t.word == "resize") && !q.terms.iter().any(|t| t.word == "the" || t.word == "fix"));
    }

    #[test]
    fn small_talk_and_follow_ups_have_nothing_of_their_own_to_search() {
        assert!(Query::new("hi, how are you today?", &[], &WEIGHTS).terms.is_empty());
        let q = Query::new("now do the same here", &["improve the scroll handling"], &WEIGHTS);
        assert!(q.vague() && q.refers);
        assert!(q.terms.iter().any(|t| t.word == "scroll" && t.weight < 1.0));
        assert!(Query::new("explain this function", &[], &WEIGHTS).refers);
        assert!(!Query::new("add this to the settings page later", &[], &WEIGHTS).vague());
    }

    #[test]
    fn paths_match_from_the_end_or_by_folder() {
        assert_eq!(path_match("src/app/App.tsx", "app/app.tsx"), 2);
        assert_eq!(path_match("src/app/MyApp.tsx", "App.tsx"), 0);
        assert_eq!(path_match("src/app/lib/x.ts", "app/lib"), 1);
    }
}
