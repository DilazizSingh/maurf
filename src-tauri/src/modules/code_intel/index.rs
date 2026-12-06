//! The project index: parsed facts for every source file under a root, plus
//! each import resolved to the files it names. A full build walks the tree; an
//! update re-lists only the directories that changed. Either way a file is
//! re-parsed only when its content hash moved, and a moved file keeps its facts.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::SystemTime;

use ignore::WalkBuilder;
use sha2::{Digest, Sha256};
use tree_sitter::Parser;

use super::arch;
use super::parse::{self, Facts, Import, Lang};
use super::query::Report;
use crate::modules::fs::index::PRUNE_DIRS;
use crate::modules::fs::read_policy::readable;
use crate::modules::fs::to_canon;

/// Bounds memory on huge trees; the index notes when it stopped short.
pub const MAX_FILES: usize = 20_000;
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_WORKERS: usize = 4;
/// Manifests and tool configs remembered for architecture detection.
const MAX_MANIFESTS: usize = 4_000;
const CONFIGS: [&str; 4] = ["Cargo.toml", "tsconfig.json", "jsconfig.json", "go.mod"];

/// (mtime, size). An unchanged stamp reuses a file without reading it.
pub type Stamp = (Option<SystemTime>, u64);
/// Unsaved editor buffers by canonical path (`to_canon`), indexed instead of the disk copy.
pub type Buffers = HashMap<String, Arc<str>>;

pub struct FileEntry {
    pub rel: String,
    pub lang: Lang,
    pub stamp: Stamp,
    pub hash: u64,
    /// Parsed from an unsaved editor buffer, not the file on disk.
    pub buffer: bool,
    pub facts: Arc<Facts>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    /// Project files the import names.
    Files(Vec<u32>),
    /// The path continues into an item of this file (an enum, an inline module).
    Inside(u32),
    /// A package or crate outside the project.
    External,
    /// Looks like a project path, but no file matches.
    Unresolved,
}

impl Target {
    pub fn files(&self) -> &[u32] {
        match self {
            Target::Files(files) => files,
            Target::Inside(file) => std::slice::from_ref(file),
            _ => &[],
        }
    }
}

#[derive(Default)]
struct TsConfig {
    dir: String,
    base: Option<String>,
    paths: Vec<(String, Vec<String>)>,
}

#[derive(Default)]
struct Config {
    /// (crate name with `-` as `_`, crate dir).
    rust_crates: Vec<(String, String)>,
    ts: Vec<TsConfig>,
    /// (module path, dir).
    go_mods: Vec<(String, String)>,
}

type Ignores = [Option<Stamp>; 2];

/// What a walk saw, kept so an update can patch it instead of walking again.
#[derive(Clone, Default)]
pub struct Walk {
    found: BTreeMap<String, (Lang, Stamp)>,
    /// Every directory walked (rel; "" is the root).
    pub dirs: BTreeSet<String>,
    configs: BTreeMap<String, Stamp>,
    /// `.gitignore` / `.ignore` stamps of the directories that have one.
    ignores: HashMap<String, Ignores>,
    /// Manifests, workspace files and tool configs (`arch::config_kind`).
    pub manifests: BTreeMap<String, Stamp>,
    /// Files per language, per directory, for every language and not only the parsed ones.
    pub languages: BTreeMap<String, BTreeMap<&'static str, u32>>,
    truncated: bool,
}

fn stamp_of(meta: Option<std::fs::Metadata>) -> Stamp {
    (meta.as_ref().and_then(|m| m.modified().ok()), meta.map_or(0, |m| m.len()))
}

fn ignores_in(dir: &Path) -> Ignores {
    [".gitignore", ".ignore"].map(|name| std::fs::metadata(dir.join(name)).ok().map(|m| stamp_of(Some(m))))
}

pub fn abs(root: &Path, rel: &str) -> PathBuf {
    if rel.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel)
    }
}

impl Walk {
    /// Records what lies under `start`, `depth` levels down; returns the directories seen.
    fn add(&mut self, root: &Path, start: &Path, depth: Option<usize>) -> Vec<String> {
        let mut seen = Vec::new();
        let walker = WalkBuilder::new(start)
            .hidden(true)
            .follow_links(false)
            .max_depth(depth)
            .max_filesize(Some(MAX_FILE_BYTES))
            .filter_entry(|entry| {
                let name = entry.file_name().to_str().unwrap_or("");
                !(entry.file_type().is_some_and(|t| t.is_dir()) && PRUNE_DIRS.contains(&name))
                    && readable(entry.path()).is_ok()
            })
            .build();
        for entry in walker.flatten() {
            let Ok(rel) = entry.path().strip_prefix(root) else { continue };
            let rel = to_canon(rel);
            let Some(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                match ignores_in(entry.path()) {
                    [None, None] => self.ignores.remove(&rel),
                    found => self.ignores.insert(rel.clone(), found),
                };
                self.dirs.insert(rel.clone());
                seen.push(rel);
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let stamp = stamp_of(entry.metadata().ok());
            if CONFIGS.contains(&rel.rsplit('/').next().unwrap_or("")) {
                self.configs.insert(rel.clone(), stamp);
            }
            if arch::config_kind(&rel).is_some() && self.manifests.len() < MAX_MANIFESTS {
                self.manifests.insert(rel.clone(), stamp);
            }
            if let Some(language) = arch::language(&rel) {
                *self.languages.entry(dir_of(&rel).to_string()).or_default().entry(language).or_default() += 1;
            }
            let Some(lang) = Lang::from_path(entry.path()) else { continue };
            if self.found.len() >= MAX_FILES && !self.found.contains_key(&rel) {
                self.truncated = true;
                continue;
            }
            self.found.insert(rel, (lang, stamp));
        }
        seen
    }

    fn remove_tree(&mut self, dir: &str) {
        self.found.retain(|rel, _| !under(rel, dir));
        self.configs.retain(|rel, _| !under(rel, dir));
        self.dirs.retain(|d| !under(d, dir));
        self.ignores.retain(|d, _| !under(d, dir));
        self.manifests.retain(|rel, _| !under(rel, dir));
        self.languages.retain(|d, _| !under(d, dir));
    }
}

pub struct Index {
    pub root: PathBuf,
    pub files: Vec<Arc<FileEntry>>,
    pub by_rel: HashMap<String, u32>,
    /// Per file, per import.
    pub resolved: Vec<Vec<Target>>,
    /// Source files per directory (Go packages, Python namespace checks).
    pub dirs: HashMap<String, Vec<u32>>,
    cfg: Config,
    pub truncated: bool,
    pub report: OnceLock<Arc<Report>>,
    pub walk: Walk,
    /// Files read and left out (minified, unparsable), skipped until their stamp moves.
    pub rejected: HashMap<String, Stamp>,
}

pub fn dir_of(rel: &str) -> &str {
    rel.rsplit_once('/').map_or("", |(dir, _)| dir)
}

/// Joins and normalizes `.`/`..`; None when it climbs above the root.
pub fn join(dir: &str, rest: &str) -> Option<String> {
    let mut parts: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

/// Stable across runs (it is saved with the index), unlike `DefaultHasher`.
pub fn content_hash(bytes: &[u8]) -> u64 {
    let digest = Sha256::digest(bytes);
    u64::from_le_bytes(digest[..8].try_into().expect("a sha256 digest has 8 bytes"))
}

pub fn workers() -> usize {
    let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
    (cores / 2).clamp(1, MAX_WORKERS)
}

/// Walks `root` and parses what changed since `prev`.
pub fn build(root: &Path, prev: Option<&Index>, buffers: &Buffers) -> Index {
    let mut walk = Walk::default();
    walk.add(root, root, None);
    assemble(root, walk, prev, buffers)
}

pub enum Update {
    /// Nothing the index records moved (a log file, a touch with no edit).
    Unchanged,
    Changed(Index),
    /// An ignore file moved: a whole subtree may list differently, so build instead.
    Rebuild,
}

/// Re-lists only the `touched` directories (rel) of `prev`, walking any new
/// subdirectory whole.
pub fn update(prev: &Index, touched: &BTreeSet<String>, buffers: &Buffers) -> Update {
    let root = prev.root.as_path();
    let mut walk = prev.walk.clone();
    let base = to_canon(root);
    let base = base.trim_end_matches('/');
    let mut buffered = false;
    for dir in touched {
        if !walk.dirs.contains(dir) {
            continue;
        }
        let path = abs(root, dir);
        if !path.is_dir() {
            walk.remove_tree(dir);
            continue;
        }
        if ignores_in(&path) != walk.ignores.get(dir).copied().unwrap_or_default() {
            return Update::Rebuild;
        }
        // A buffer opened or dropped here changes facts without moving a stamp.
        buffered |= prev.files.iter().any(|f| f.buffer && dir_of(&f.rel) == dir)
            || buffers.keys().any(|k| {
                k.strip_prefix(base).and_then(|r| r.strip_prefix('/')).is_some_and(|rel| dir_of(rel) == dir)
            });
        let before: Vec<String> = walk.dirs.iter().filter(|d| *d != dir && dir_of(d) == dir).cloned().collect();
        walk.found.retain(|rel, _| dir_of(rel) != dir);
        walk.configs.retain(|rel, _| dir_of(rel) != dir);
        walk.manifests.retain(|rel, _| dir_of(rel) != dir);
        walk.languages.remove(dir);
        let seen: BTreeSet<String> = walk.add(root, &path, Some(1)).into_iter().filter(|d| d != dir).collect();
        for gone in before.iter().filter(|d| !seen.contains(*d)) {
            walk.remove_tree(gone);
        }
        for new in seen.iter().filter(|d| !before.contains(d)) {
            walk.add(root, &abs(root, new), None);
        }
    }
    let same = !buffered
        && walk.found == prev.walk.found
        && walk.dirs == prev.walk.dirs
        && walk.configs == prev.walk.configs
        && walk.manifests == prev.walk.manifests
        && walk.languages == prev.walk.languages
        && walk.truncated == prev.walk.truncated;
    if same {
        return Update::Unchanged;
    }
    Update::Changed(assemble(root, walk, Some(prev), buffers))
}

enum Parsed {
    Entry(FileEntry),
    Rejected,
}

/// Turns a walk into an index, reusing from `prev` every file whose stamp or
/// content hash is unchanged (by path, or by content for a moved file).
fn assemble(root: &Path, walk: Walk, prev: Option<&Index>, buffers: &Buffers) -> Index {
    let base = to_canon(root);
    let key = |rel: &str| format!("{}/{rel}", base.trim_end_matches('/'));
    let old: HashMap<&str, &Arc<FileEntry>> =
        prev.map(|p| p.files.iter().map(|f| (f.rel.as_str(), f)).collect()).unwrap_or_default();
    let by_hash: HashMap<(u64, Lang), &Arc<Facts>> =
        prev.map(|p| p.files.iter().map(|f| ((f.hash, f.lang), &f.facts)).collect()).unwrap_or_default();
    let found: Vec<(&String, Lang, Stamp, Option<Arc<str>>)> = walk
        .found
        .iter()
        .map(|(rel, &(lang, stamp))| (rel, lang, stamp, buffers.get(&key(rel)).cloned()))
        .collect();

    let mut slots: Vec<Option<Arc<FileEntry>>> = vec![None; found.len()];
    let mut rejected = HashMap::new();
    let mut jobs = Vec::new();
    for (i, (rel, lang, stamp, buffer)) in found.iter().enumerate() {
        if buffer.is_none() {
            if let Some(entry) = old.get(rel.as_str()).filter(|e| !e.buffer && e.stamp == *stamp && e.lang == *lang) {
                slots[i] = Some(Arc::clone(entry));
                continue;
            }
            if prev.and_then(|p| p.rejected.get(*rel)) == Some(stamp) {
                rejected.insert((*rel).clone(), *stamp);
                continue;
            }
        }
        jobs.push(i);
    }

    let next = AtomicUsize::new(0);
    let parsed: Vec<(usize, Parsed)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers().min(jobs.len().max(1)))
            .filter_map(|_| {
                std::thread::Builder::new()
                    .name("code-intel".into())
                    // The extractor recurses per tree level; deep generated code needs room.
                    .stack_size(16 * 1024 * 1024)
                    .spawn_scoped(scope, || {
                        let mut parser = Parser::new();
                        let mut out = Vec::new();
                        loop {
                            let i = next.fetch_add(1, Ordering::Relaxed);
                            let Some(&job) = jobs.get(i) else { break };
                            let (rel, lang, stamp, buffer) = &found[job];
                            let text: Cow<str> = match buffer {
                                Some(text) => Cow::Borrowed(text),
                                // Gone or unreadable right now: left out, retried on its next change.
                                None => match std::fs::read_to_string(abs(root, rel)) {
                                    Ok(text) => Cow::Owned(text),
                                    Err(_) => continue,
                                },
                            };
                            let hash = content_hash(text.as_bytes());
                            let facts = old
                                .get(rel.as_str())
                                .filter(|e| e.hash == hash && e.lang == *lang)
                                .map(|e| Arc::clone(&e.facts))
                                .or_else(|| by_hash.get(&(hash, *lang)).map(|f| Arc::clone(f)))
                                .or_else(|| parse_source(&mut parser, *lang, &text).map(Arc::new));
                            out.push((
                                job,
                                match facts {
                                    Some(facts) => Parsed::Entry(FileEntry {
                                        rel: (*rel).clone(),
                                        lang: *lang,
                                        stamp: *stamp,
                                        hash,
                                        buffer: buffer.is_some(),
                                        facts,
                                    }),
                                    None => Parsed::Rejected,
                                },
                            ));
                        }
                        out
                    })
                    .ok()
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    for (i, outcome) in parsed {
        match outcome {
            Parsed::Entry(entry) => slots[i] = Some(Arc::new(entry)),
            Parsed::Rejected if found[i].3.is_none() => {
                rejected.insert(found[i].0.clone(), found[i].2);
            }
            Parsed::Rejected => {}
        }
    }
    drop(found);

    let files: Vec<Arc<FileEntry>> = slots.into_iter().flatten().collect();
    let by_rel: HashMap<String, u32> = files.iter().enumerate().map(|(i, f)| (f.rel.clone(), i as u32)).collect();
    let mut dirs: HashMap<String, Vec<u32>> = HashMap::new();
    for (i, f) in files.iter().enumerate() {
        dirs.entry(dir_of(&f.rel).to_string()).or_default().push(i as u32);
    }
    let configs: Vec<(String, PathBuf)> = walk.configs.keys().map(|rel| (rel.clone(), abs(root, rel))).collect();
    let mut index = Index {
        root: root.to_path_buf(),
        files,
        by_rel,
        resolved: Vec::new(),
        dirs,
        cfg: read_configs(&configs),
        truncated: walk.truncated,
        report: OnceLock::new(),
        walk,
        rejected,
    };
    // Resolution depends on the set of source files and the configs. When
    // neither moved, a file whose facts are unchanged keeps its resolved imports.
    // shortcut: an import of a non-source file (a stylesheet) that appears or
    // vanishes is re-resolved only with the next change to that set.
    let reuse = prev.filter(|p| {
        p.resolved.len() == p.files.len()
            && p.walk.configs == index.walk.configs
            && p.files.len() == index.files.len()
            && p.files.iter().zip(&index.files).all(|(a, b)| a.rel == b.rel)
    });
    index.resolved = (0..index.files.len() as u32)
        .map(|f| match reuse {
            Some(p) if Arc::ptr_eq(&p.files[f as usize].facts, &index.files[f as usize].facts) => {
                p.resolved[f as usize].clone()
            }
            _ => index.files[f as usize].facts.imports.iter().map(|imp| index.resolve_import(f, imp)).collect(),
        })
        .collect();
    index
}

pub fn parse_source(parser: &mut Parser, lang: Lang, src: &str) -> Option<Facts> {
    // Minified or generated bundles: huge and useless for navigation.
    if src.len() > 100_000 && src.lines().count() < src.len() / 400 {
        return None;
    }
    parse::extract(parser, lang, src)
}

impl Index {
    /// An index read back from disk: only its files, for `build` to reuse.
    pub fn restored(root: PathBuf, files: Vec<Arc<FileEntry>>, rejected: HashMap<String, Stamp>) -> Index {
        Index {
            root,
            files,
            by_rel: HashMap::new(),
            resolved: Vec::new(),
            dirs: HashMap::new(),
            cfg: Config::default(),
            truncated: false,
            report: OnceLock::new(),
            walk: Walk::default(),
            rejected,
        }
    }

    /// Identifies the configs import resolution reads (crate names, path aliases).
    pub fn config_key(&self) -> u64 {
        content_hash(format!("{:?}", self.walk.configs).as_bytes())
    }

    /// Same files with the same stamps and content: nothing worth saving moved.
    pub fn same_files(&self, other: &Index) -> bool {
        self.files.len() == other.files.len()
            && self.rejected == other.rejected
            && self
                .files
                .iter()
                .zip(&other.files)
                .all(|(a, b)| a.rel == b.rel && a.stamp == b.stamp && a.hash == b.hash)
    }
}


fn read_configs(configs: &[(String, PathBuf)]) -> Config {
    let mut cfg = Config::default();
    for (rel, path) in configs {
        let Ok(text) = std::fs::read_to_string(path) else { continue };
        let dir = dir_of(rel).to_string();
        match rel.rsplit('/').next().unwrap_or("") {
            "Cargo.toml" => {
                let Ok(value) = text.parse::<toml::Table>() else { continue };
                let name = value
                    .get("lib")
                    .and_then(|l| l.get("name"))
                    .or_else(|| value.get("package").and_then(|p| p.get("name")))
                    .and_then(|n| n.as_str());
                if let Some(name) = name {
                    cfg.rust_crates.push((name.replace('-', "_"), dir));
                }
            }
            "go.mod" => {
                if let Some(module) = text.lines().find_map(|l| l.trim().strip_prefix("module ")) {
                    cfg.go_mods.push((module.trim().trim_matches('"').to_string(), dir));
                }
            }
            _ => {
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&strip_jsonc(&text)) else { continue };
                let options = &value["compilerOptions"];
                let base = options["baseUrl"].as_str().and_then(|b| join(&dir, b));
                let paths = options["paths"]
                    .as_object()
                    .map(|paths| {
                        paths
                            .iter()
                            .map(|(k, v)| {
                                let targets = v.as_array().map_or(Vec::new(), |a| {
                                    a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect()
                                });
                                (k.clone(), targets)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                cfg.ts.push(TsConfig { dir, base, paths });
            }
        }
    }
    // Longest directory first, so the nearest config wins.
    cfg.rust_crates.sort_by_key(|(_, dir)| std::cmp::Reverse(dir.len()));
    cfg.ts.sort_by_key(|c| std::cmp::Reverse(c.dir.len()));
    cfg
}

/// Strips `//` and `/* */` comments and trailing commas outside strings.
pub fn strip_jsonc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    while let Some(c) = chars.next() {
        if in_string {
            out.push(c);
            if c == '\\' {
                if let Some(n) = chars.next() {
                    out.push(n);
                }
            } else if c == '"' {
                in_string = false;
            }
            continue;
        }
        match (c, chars.peek()) {
            ('"', _) => {
                in_string = true;
                out.push(c);
            }
            ('/', Some('/')) => {
                for n in chars.by_ref() {
                    if n == '\n' {
                        out.push('\n');
                        break;
                    }
                }
            }
            ('/', Some('*')) => {
                chars.next();
                let mut prev = ' ';
                for n in chars.by_ref() {
                    if prev == '*' && n == '/' {
                        break;
                    }
                    prev = n;
                }
            }
            (',', _) => {
                let rest: String = chars.clone().take_while(|n| n.is_whitespace()).collect();
                let after = chars.clone().nth(rest.chars().count());
                if !matches!(after, Some('}') | Some(']')) {
                    out.push(',');
                }
            }
            _ => out.push(c),
        }
    }
    out
}

pub fn under(rel: &str, dir: &str) -> bool {
    dir.is_empty() || rel == dir || rel.starts_with(&format!("{dir}/"))
}

impl Index {
    pub fn file(&self, f: u32) -> &FileEntry {
        &self.files[f as usize]
    }

    fn id(&self, rel: &str) -> Option<u32> {
        self.by_rel.get(rel).copied()
    }

    fn first(&self, candidates: impl IntoIterator<Item = String>) -> Option<u32> {
        candidates.into_iter().find_map(|c| self.id(&c))
    }

    pub fn resolve_import(&self, f: u32, imp: &Import) -> Target {
        let rel = &self.file(f).rel;
        match self.file(f).lang.family() {
            Lang::Rust => self.rust_import(f, imp),
            Lang::Python => self.py_import(rel, &imp.module),
            Lang::Go => self.go_import(&imp.module),
            _ => self.ts_import(rel, &imp.module),
        }
    }

    // ---------- Rust ----------

    /// Directory holding the children of the module defined by `rel`.
    pub fn rust_mod_dir(rel: &str) -> String {
        let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        // Crate roots: integration tests, examples, benches, extra binaries, build scripts.
        let mut parts = dir.rsplit('/');
        let root_dir = match (parts.next(), parts.next()) {
            (Some("bin"), Some("src")) => true,
            (Some("tests" | "examples" | "benches"), _) => !dir.split('/').any(|p| p == "src"),
            _ => false,
        };
        match name {
            "lib.rs" | "main.rs" | "mod.rs" | "build.rs" => dir.to_string(),
            _ if root_dir => dir.to_string(),
            _ => join(dir, name.trim_end_matches(".rs")).unwrap_or_default(),
        }
    }

    fn rust_child(&self, mod_dir: &str, name: &str) -> Option<u32> {
        let base = join(mod_dir, name)?;
        self.first([format!("{base}.rs"), format!("{base}/mod.rs")])
    }

    fn rust_module_file(&self, dir: &str) -> Option<u32> {
        let parent = dir_of(dir);
        let name = dir.rsplit('/').next().unwrap_or(dir);
        self.first([
            format!("{dir}/mod.rs"),
            join(parent, &format!("{name}.rs")).unwrap_or_default(),
            format!("{dir}/lib.rs"),
            format!("{dir}/main.rs"),
        ])
    }

    fn rust_crate_root(&self, rel: &str) -> Option<u32> {
        let dir = self.cfg.rust_crates.iter().find(|(_, d)| under(rel, d)).map(|(_, d)| d.as_str());
        let src = join(dir.unwrap_or(""), "src")?;
        self.first([format!("{src}/lib.rs"), format!("{src}/main.rs")])
    }

    /// Walks a `::` path to the deepest module file it names; the leftover
    /// segments are items inside that file. None for paths outside the project.
    pub fn rust_path(&self, f: u32, path: &str) -> Option<(u32, usize)> {
        let rel = &self.file(f).rel;
        let segs: Vec<&str> = path.split("::").filter(|s| !s.is_empty()).collect();
        let first = *segs.first()?;
        let (mut file, mut rest) = match first {
            "crate" => (self.rust_crate_root(rel)?, 1),
            "self" => (f, 1),
            "super" => {
                let mut dir = Self::rust_mod_dir(rel);
                let supers = segs.iter().take_while(|s| **s == "super").count();
                for _ in 0..supers {
                    dir = dir_of(&dir).to_string();
                }
                (self.rust_module_file(&dir)?, supers)
            }
            name => match self.rust_child(&Self::rust_mod_dir(rel), name) {
                Some(child) => (child, 1),
                None => {
                    let (_, dir) = self.cfg.rust_crates.iter().find(|(n, _)| n == name)?;
                    let src = join(dir, "src")?;
                    (self.first([format!("{src}/lib.rs")])?, 1)
                }
            },
        };
        while let Some(seg) = segs.get(rest) {
            match self.rust_child(&Self::rust_mod_dir(&self.file(file).rel), seg) {
                Some(child) => {
                    file = child;
                    rest += 1;
                }
                None => break,
            }
        }
        Some((file, segs.len() - rest))
    }

    fn rust_import(&self, f: u32, imp: &Import) -> Target {
        if imp.decl {
            let dir = Self::rust_mod_dir(&self.file(f).rel);
            return match self.rust_child(&dir, &imp.module) {
                Some(child) => Target::Files(vec![child]),
                // Present but not indexed (read policy, size): not a broken declaration.
                None if [format!("{dir}/{}.rs", imp.module), format!("{dir}/{}/mod.rs", imp.module)]
                    .iter()
                    .any(|p| self.root.join(p).is_file()) =>
                {
                    Target::External
                }
                None => Target::Unresolved,
            };
        }
        let local_root = matches!(imp.module.split("::").next(), Some("crate" | "self" | "super"));
        match self.rust_path(f, &imp.module) {
            Some((file, 0)) => Target::Files(vec![file]),
            Some((file, _)) => Target::Inside(file),
            None if local_root => Target::Unresolved,
            None => Target::External,
        }
    }

    // ---------- TypeScript / JavaScript ----------

    fn ts_candidates(&self, base: &str) -> Option<u32> {
        const EXTS: [&str; 9] = ["ts", "tsx", "d.ts", "js", "jsx", "mjs", "cjs", "mts", "cts"];
        if let Some(id) = self.id(base) {
            return Some(id);
        }
        let stem = ["js", "jsx", "mjs", "cjs"]
            .iter()
            .find_map(|e| base.strip_suffix(&format!(".{e}")))
            .unwrap_or(base);
        EXTS.iter()
            .find_map(|e| self.id(&format!("{stem}.{e}")))
            .or_else(|| EXTS.iter().find_map(|e| self.id(&format!("{base}/index.{e}"))))
    }

    fn ts_import(&self, rel: &str, spec: &str) -> Target {
        // Bundler suffixes: `./logo.webp?no-inline`, `./x#frag`.
        let spec = spec.split(['?', '#']).next().unwrap_or(spec);
        let relative = spec == "." || spec == ".." || spec.starts_with("./") || spec.starts_with("../");
        let mut bases = Vec::new();
        let mut aliased = relative;
        if relative {
            bases.extend(join(dir_of(rel), spec));
        } else if let Some(cfg) = self.cfg.ts.iter().find(|c| under(rel, &c.dir)) {
            let anchor = cfg.base.clone().unwrap_or_else(|| cfg.dir.clone());
            for (pattern, targets) in &cfg.paths {
                let matched = match pattern.split_once('*') {
                    Some((pre, post)) => spec
                        .strip_prefix(pre)
                        .and_then(|r| r.strip_suffix(post))
                        .map(Some),
                    None => (spec == pattern).then_some(None),
                };
                let Some(star) = matched else { continue };
                aliased = true;
                for target in targets {
                    let target = star.map_or(target.clone(), |s| target.replacen('*', s, 1));
                    bases.extend(join(&anchor, &target));
                }
            }
            if let Some(base) = &cfg.base {
                bases.extend(join(base, spec));
            }
        }
        if let Some(id) = bases.iter().find_map(|b| self.ts_candidates(b)) {
            return Target::Files(vec![id]);
        }
        if !aliased {
            return Target::External;
        }
        // Stylesheets, images, JSON and other non-source files that exist.
        let exists = bases.iter().any(|b| self.root.join(b).exists());
        if exists {
            Target::External
        } else {
            Target::Unresolved
        }
    }

    // ---------- Python ----------

    fn py_candidates(&self, dir: &str, dotted: &str) -> Option<u32> {
        let base = join(dir, &dotted.replace('.', "/"))?;
        if dotted.is_empty() {
            return self.id(&format!("{base}/__init__.py"));
        }
        self.first([format!("{base}.py"), format!("{base}/__init__.py"), format!("{base}.pyi")])
    }

    fn py_package_root(&self, rel: &str) -> String {
        let mut dir = dir_of(rel).to_string();
        while !dir.is_empty() && self.id(&format!("{dir}/__init__.py")).is_some() {
            dir = dir_of(&dir).to_string();
        }
        dir
    }

    fn py_import(&self, rel: &str, module: &str) -> Target {
        let dots = module.chars().take_while(|c| *c == '.').count();
        if dots > 0 {
            let mut dir = dir_of(rel).to_string();
            for _ in 1..dots {
                if dir.is_empty() {
                    return Target::Unresolved;
                }
                dir = dir_of(&dir).to_string();
            }
            return match self.py_candidates(&dir, &module[dots..]) {
                Some(id) => Target::Files(vec![id]),
                // `from . import x` in a namespace package without __init__.py.
                None if module[dots..].is_empty() => Target::Files(self.dirs.get(&dir).cloned().unwrap_or_default()),
                None => Target::Unresolved,
            };
        }
        let roots = [String::new(), "src".to_string(), self.py_package_root(rel)];
        if let Some(id) = roots.iter().find_map(|r| self.py_candidates(r, module)) {
            return Target::Files(vec![id]);
        }
        let first = module.split('.').next().unwrap_or(module);
        let local = roots.iter().any(|r| {
            join(r, first).is_some_and(|p| self.dirs.contains_key(&p) || self.id(&format!("{p}.py")).is_some())
        });
        if local {
            Target::Unresolved
        } else {
            Target::External
        }
    }

    // ---------- Go ----------

    fn go_import(&self, path: &str) -> Target {
        for (module, dir) in &self.cfg.go_mods {
            let Some(rest) = path.strip_prefix(module.as_str()) else { continue };
            if !(rest.is_empty() || rest.starts_with('/')) {
                continue;
            }
            let Some(target) = join(dir, rest.trim_start_matches('/')) else { continue };
            let files: Vec<u32> = self
                .dirs
                .get(&target)
                .map(|ids| ids.iter().copied().filter(|&i| self.file(i).lang == Lang::Go).collect())
                .unwrap_or_default();
            return if files.is_empty() { Target::Unresolved } else { Target::Files(files) };
        }
        Target::External
    }

    /// Files in the same Go package (directory) as `f`.
    pub fn go_package(&self, f: u32) -> &[u32] {
        self.dirs.get(dir_of(&self.file(f).rel)).map_or(&[], |v| v.as_slice())
    }
}
