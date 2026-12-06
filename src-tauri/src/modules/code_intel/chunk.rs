//! Cuts a file at item boundaries (functions, types, constants) and records
//! the words of each piece, so prompts are matched against functions and not
//! whole files. Both live in the file's facts: they are saved with the index
//! and rebuilt only when the file changes. Also renders a piece in full, cut
//! down to its matching lines, or as signatures only.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::parse::{Def, Facts, Kind, Lang, NONE};

/// An item inside a longer one (a method, a nested function) is its own chunk
/// only when the outer item is longer than this.
const SPLIT_LINES: u32 = 60;
const MIN_NESTED_LINES: u32 = 3;
const MAX_POSTINGS: usize = 60_000;
const MAX_WORD: usize = 40;

/// Lines of context kept around a match in a chunk too long to show whole.
const FOCUS_RADIUS: u32 = 10;
const FOCUS_WINDOWS: usize = 3;
const MAX_SIGNATURE_LINES: u32 = 12;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Chunk {
    /// The item, or NONE for the top of the file (and all of one without items).
    pub def: u32,
    pub start: u32,
    /// Last row, inclusive.
    pub end: u32,
    /// Words, for length normalization.
    pub len: u32,
}

impl Chunk {
    pub fn lines(&self) -> u32 {
        self.end + 1 - self.start
    }
}

/// `tf` uses of a word in a chunk; sorted by (term, chunk).
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Posting {
    pub term: u32,
    pub chunk: u16,
    pub tf: u16,
}

fn hash(text: &str) -> u32 {
    text.bytes().fold(0x811c_9dc5, |h, b| (h ^ u32::from(b)).wrapping_mul(0x0100_0193))
}

/// Folds simple English endings together ("ranked", "ranking", "ranks"). Crude,
/// but the same on both sides of a match.
fn stem(word: &str) -> &str {
    let mut w = word;
    if w.len() >= 4 && w.ends_with('s') && !w.ends_with("ss") {
        w = &w[..w.len() - 1];
    }
    let verb = if w.len() >= 6 { w.strip_suffix("ing") } else { None }
        .or_else(|| if w.len() >= 5 { w.strip_suffix("ed") } else { None });
    if let Some(root) = verb {
        w = root;
        // "running" is run, but "calling" is call.
        let b = w.as_bytes();
        if b.len() > 3 && b[b.len() - 1] == b[b.len() - 2] && !matches!(b[b.len() - 1], b'l' | b's' | b'z') {
            w = w.get(..w.len() - 1).unwrap_or(w);
        }
    }
    if w.len() >= 4 {
        w = w.strip_suffix('e').unwrap_or(w);
    }
    w
}

/// The lowercase parts of an identifier: `readHTTPFile_v2` is read, http, file, v2.
pub fn parts(word: &str) -> Vec<String> {
    let chars: Vec<char> = word.chars().collect();
    let mut out = Vec::new();
    let mut part = String::new();
    for (i, &c) in chars.iter().enumerate() {
        let starts = c.is_uppercase()
            && i > 0
            && (!chars[i - 1].is_uppercase() || chars.get(i + 1).is_some_and(|n| n.is_lowercase()));
        if (c == '_' || c == '$' || starts) && !part.is_empty() {
            out.push(std::mem::take(&mut part));
        }
        if c != '_' && c != '$' {
            part.extend(c.to_lowercase());
        }
    }
    if !part.is_empty() {
        out.push(part);
    }
    out
}

pub fn term(word: &str) -> Option<u32> {
    (word.len() >= 2 && word.len() <= MAX_WORD).then(|| hash(stem(word)))
}

/// Search terms of one word as written: its parts, and the whole when it has several.
pub fn terms(word: &str) -> Vec<u32> {
    let parts = parts(word);
    let mut out: Vec<u32> = parts.iter().filter_map(|p| term(p)).collect();
    if parts.len() > 1 {
        out.extend(term(&parts.concat()));
    }
    out
}

pub fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '$'
}

pub fn words(line: &str) -> impl Iterator<Item = &str> {
    line.split(|c| !is_word(c)).filter(|w| w.len() > 1 && w.len() <= 2 * MAX_WORD)
}

/// Fills `chunks` and `postings` from the definitions and the text.
pub fn index_text(facts: &mut Facts, src: &str) {
    let last = (src.lines().count() as u32).saturating_sub(1);
    let mut order: Vec<u32> = (0..facts.defs.len() as u32).filter(|&d| facts.defs[d as usize].kind.is_chunk()).collect();
    order.sort_by_key(|&d| {
        let def = &facts.defs[d as usize];
        (def.start, std::cmp::Reverse(def.end_line))
    });
    let mut chunks = vec![Chunk { def: NONE, start: 0, end: last, len: 0 }];
    let mut open: Vec<usize> = Vec::new();
    for d in order {
        let def = &facts.defs[d as usize];
        let chunk = Chunk { def: d, start: def.start, end: def.end_line.min(last), len: 0 };
        while open.last().is_some_and(|&c| chunks[c].end < chunk.start) {
            open.pop();
        }
        if let Some(&outer) = open.last() {
            let outer = chunks[outer];
            // Overlapping or identical extents (`const a = 1, b = 2`) stay with the first.
            let nested = chunk.end <= outer.end && chunk.lines() < outer.lines();
            if !nested || outer.lines() <= SPLIT_LINES || chunk.lines() < MIN_NESTED_LINES {
                continue;
            }
        }
        if chunk.end < chunk.start || chunks.len() >= usize::from(u16::MAX) {
            continue;
        }
        open.push(chunks.len());
        chunks.push(chunk);
    }
    if let Some(first) = chunks.get(1) {
        chunks[0].end = first.start.saturating_sub(1);
    }
    facts.postings = count_words(&mut chunks, src);
    facts.chunks = chunks;
}

/// For files without a grammar (Markdown, CSS, configs): pieces cut at headings and blank lines.
pub fn index_plain(src: &str) -> Facts {
    let mut chunks: Vec<Chunk> = Vec::new();
    let mut start = 0;
    let mut last = 0;
    for (i, line) in src.lines().enumerate() {
        let i = i as u32;
        let size = i - start;
        if size >= 80 || (size >= 40 && line.trim().is_empty()) || (size >= 8 && line.starts_with('#')) {
            chunks.push(Chunk { def: NONE, start, end: i - 1, len: 0 });
            start = i;
        }
        last = i;
    }
    chunks.push(Chunk { def: NONE, start, end: last, len: 0 });
    chunks.truncate(usize::from(u16::MAX));
    let mut facts = Facts::default();
    facts.postings = count_words(&mut chunks, src);
    facts.chunks = chunks;
    facts
}

/// Credits each line's words to the innermost chunk holding it.
fn count_words(chunks: &mut [Chunk], src: &str) -> Vec<Posting> {
    let rows = chunks.iter().map(|c| c.end as usize + 1).max().unwrap_or(0);
    let mut owner = vec![0u16; rows];
    for (i, c) in chunks.iter().enumerate().skip(1) {
        owner[c.start as usize..=c.end as usize].fill(i as u16);
    }
    let mut counts: HashMap<(u32, u16), u16> = HashMap::new();
    let mut memo: HashMap<&str, Vec<u32>> = HashMap::new();
    for (row, line) in src.lines().enumerate() {
        let chunk = owner.get(row).copied().unwrap_or(0);
        for word in words(line) {
            let found = memo.entry(word).or_insert_with(|| terms(word));
            chunks[usize::from(chunk)].len += 1;
            for &t in found.iter() {
                if counts.len() < MAX_POSTINGS || counts.contains_key(&(t, chunk)) {
                    let tf = counts.entry((t, chunk)).or_default();
                    *tf = tf.saturating_add(1);
                }
            }
        }
    }
    let mut postings: Vec<Posting> = counts.into_iter().map(|((term, chunk), tf)| Posting { term, chunk, tf }).collect();
    postings.sort_unstable_by_key(|p| (p.term, p.chunk));
    postings
}

impl Facts {
    /// Chunks using `term`.
    pub fn uses(&self, term: u32) -> &[Posting] {
        let from = self.postings.partition_point(|p| p.term < term);
        let to = from + self.postings[from..].partition_point(|p| p.term == term);
        &self.postings[from..to]
    }

    /// The innermost chunk holding `row`.
    pub fn chunk_at(&self, row: u32) -> Option<u16> {
        (0..self.chunks.len() as u16).rev().find(|&c| {
            let c = &self.chunks[usize::from(c)];
            c.start <= row && row <= c.end
        })
    }

    /// `Type::name`, or the name alone.
    pub fn title(&self, def: u32) -> String {
        let Some(def) = self.defs.get(def as usize) else { return String::new() };
        match self.opt(def.container) {
            Some(owner) => format!("{owner}::{}", self.name(def.name)),
            None => self.name(def.name).to_string(),
        }
    }
}

/// Rows of `def`'s signature without its comments; long ones are cut.
fn signature(def: &Def) -> std::ops::RangeInclusive<u32> {
    def.line..=def.sig.min(def.line + MAX_SIGNATURE_LINES)
}

fn push(out: &mut String, lines: &[&str], rows: std::ops::RangeInclusive<u32>) {
    for row in rows {
        if let Some(line) = lines.get(row as usize) {
            out.push_str(line);
            out.push('\n');
        }
    }
}

fn gap(out: &mut String) {
    if !out.ends_with("…\n") {
        out.push_str("…\n");
    }
}

pub fn full(lines: &[&str], start: u32, end: u32) -> String {
    let mut out = String::new();
    push(&mut out, lines, start..=end);
    out
}

/// A long chunk cut down: the signature, then the lines around the rows that
/// matter (`score` per row; 0 is irrelevant). Types list their members instead.
pub fn focused(lines: &[&str], facts: &Facts, c: &Chunk, score: &dyn Fn(u32) -> f32) -> String {
    let mut out = String::new();
    let def = facts.defs.get(c.def as usize);
    let head = match def {
        Some(def) if def.kind.is_type() && members(facts, def).next().is_some() => return outline_type(lines, facts, def),
        Some(def) => signature(def),
        None => c.start..=c.start,
    };
    let after = *head.end() + 1;
    push(&mut out, lines, head);
    let mut scored: Vec<(u32, f32)> = (after..=c.end).map(|r| (r, score(r))).filter(|(_, s)| *s > 0.0).collect();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    let mut picked: Vec<u32> = Vec::new();
    for (row, _) in scored {
        if picked.len() >= FOCUS_WINDOWS {
            break;
        }
        if picked.iter().all(|p| p.abs_diff(row) > FOCUS_RADIUS) {
            picked.push(row);
        }
    }
    picked.sort_unstable();
    let mut next = after;
    for row in picked {
        let from = row.saturating_sub(FOCUS_RADIUS).max(next);
        if from > next {
            gap(&mut out);
        }
        let to = (row + FOCUS_RADIUS).min(c.end);
        push(&mut out, lines, from..=to);
        next = to + 1;
    }
    if next <= c.end {
        gap(&mut out);
    }
    out
}

/// Members written inside `def`'s own braces.
fn members<'f>(facts: &'f Facts, def: &'f Def) -> impl Iterator<Item = &'f Def> {
    facts.defs.iter().filter(|m| m.container == def.name && m.line >= def.line && m.end_line <= def.end_line && m.line != def.line)
}

fn outline_type(lines: &[&str], facts: &Facts, def: &Def) -> String {
    let mut out = String::new();
    push(&mut out, lines, signature(def));
    let mut next = def.sig + 1;
    for m in members(facts, def) {
        if m.line < next {
            continue;
        }
        let rows = signature(m);
        next = m.end_line.max(*rows.end()) + 1;
        push(&mut out, lines, rows);
        if m.end_line > m.sig && m.kind == Kind::Method {
            gap(&mut out);
        }
    }
    push(&mut out, lines, def.end_line.max(next)..=def.end_line);
    out
}

/// A whole file as its signatures; None when its language is not parsed.
pub fn outline(name: &str, text: &str) -> Option<String> {
    let lang = Lang::from_path(Path::new(name))?;
    let facts = super::index::parse_source(&mut tree_sitter::Parser::new(), lang, text)?;
    let lines: Vec<&str> = text.lines().collect();
    let mut order: Vec<&Def> = facts.defs.iter().filter(|d| d.kind.is_chunk()).collect();
    order.sort_by_key(|d| (d.line, std::cmp::Reverse(d.end_line)));
    let mut out = String::new();
    let mut next = 0;
    for def in order {
        if def.line < next {
            continue;
        }
        if def.kind.is_type() && members(&facts, def).next().is_some() {
            out.push_str(&outline_type(&lines, &facts, def));
        } else {
            push(&mut out, &lines, signature(def));
            if def.end_line > def.sig {
                gap(&mut out);
            }
        }
        next = def.end_line + 1;
    }
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::code_intel::index::parse_source;

    fn facts(name: &str, src: &str) -> Facts {
        parse_source(&mut tree_sitter::Parser::new(), Lang::from_path(Path::new(name)).unwrap(), src).unwrap()
    }

    fn spans(f: &Facts) -> Vec<(String, u32, u32)> {
        f.chunks.iter().map(|c| (f.title(c.def), c.start, c.end)).collect()
    }

    #[test]
    fn identifiers_split_into_stemmed_parts() {
        assert_eq!(parts("readHTTPFile_v2"), ["read", "http", "file", "v2"]);
        assert_eq!(parts("__init__"), ["init"]);
        for (a, b) in [("ranked", "ranking"), ("files", "file"), ("cached", "cache"), ("calling", "call"), ("running", "run")] {
            assert_eq!(term(a), term(b), "{a} {b}");
        }
        assert_ne!(term("file"), term("fill"));
        // The compound is searchable whichever way it was written.
        assert_eq!(terms("useChatStore").last(), terms("use_chat_store").last());
    }

    #[test]
    fn chunks_carry_comments_attributes_and_exports() {
        let f = facts("a.rs", "//! Docs.\nuse std::io;\n\n/// Adds.\n#[inline]\npub fn add(\n    a: u32,\n) -> u32 {\n    a\n}\n\nconst MAX: u32 = 1;\n");
        assert_eq!(spans(&f), [(String::new(), 0, 2), ("add".into(), 3, 9), ("MAX".into(), 11, 11)]);
        assert_eq!(f.defs[0].sig, 7);
        let f = facts("a.ts", "// Opens.\nexport const open = async (p: string) => {\n  go(p);\n};\n");
        assert_eq!(spans(&f)[1], ("open".into(), 0, 3));
        let f = facts("a.py", "@cached\ndef f(a,\n      b):\n    return a\n");
        assert_eq!((spans(&f)[1].1, f.defs[0].sig), (0, 2));
    }

    #[test]
    fn only_long_items_are_split_and_words_stay_with_the_innermost() {
        let small = "class A {\n  one() {\n    return alpha;\n  }\n}\n";
        assert_eq!(spans(&facts("a.ts", small)).len(), 2);
        let filler = "    step();\n".repeat(70);
        let big = format!("class A {{\n  one() {{\n{filler}    return alpha;\n  }}\n  two() {{\n    return beta;\n  }}\n}}\n");
        let f = facts("a.ts", &big);
        assert_eq!(spans(&f).iter().map(|s| s.0.as_str()).collect::<Vec<_>>(), ["", "A", "A::one", "A::two"]);
        let hit = f.uses(term("beta").unwrap());
        assert_eq!(hit.iter().map(|p| p.chunk).collect::<Vec<_>>(), [3]);
        assert_eq!(f.chunk_at(75), Some(3));
    }

    #[test]
    fn long_code_collapses_to_signatures_and_matching_lines() {
        let filler = "    step();\n".repeat(40);
        let src = format!("fn long(a: u32) {{\n{filler}    needle();\n{filler}}}\n\nstruct S {{\n    id: u32,\n}}\n");
        let f = facts("a.rs", &src);
        let lines: Vec<&str> = src.lines().collect();
        let cut = focused(&lines, &f, &f.chunks[1], &|r| if lines[r as usize].contains("needle") { 1.0 } else { 0.0 });
        assert!(cut.starts_with("fn long(a: u32) {\n…\n") && cut.contains("needle") && cut.ends_with("…\n"), "{cut}");
        assert!(cut.lines().count() < 30);
        assert_eq!(outline("a.rs", &src).unwrap(), "fn long(a: u32) {\n…\nstruct S {\n    id: u32,\n}\n");
        assert_eq!(outline("a.txt", "hello"), None);
    }

    #[test]
    fn plain_files_are_cut_at_headings() {
        let src = format!("# One\n{}# Two\nsetup\n", "text\n".repeat(10));
        let f = index_plain(&src);
        assert_eq!(f.chunks.len(), 2);
        assert_eq!(f.uses(term("setup").unwrap())[0].chunk, 1);
        assert_eq!(index_plain("").chunks.len(), 1);
    }
}
