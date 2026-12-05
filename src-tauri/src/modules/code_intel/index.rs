//! The project index: parsed facts for every source file under a root, plus
//! each import resolved to the files it names. A rebuild re-parses only the
//! files whose size or mtime changed and reuses the rest.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::SystemTime;

use ignore::WalkBuilder;
use tree_sitter::Parser;

use super::parse::{self, Facts, Import, Lang};
use super::query::Report;
use crate::modules::fs::index::PRUNE_DIRS;
use crate::modules::fs::read_policy::readable;
use crate::modules::fs::to_canon;

/// Bounds memory on huge trees; the index notes when it stopped short.
pub const MAX_FILES: usize = 20_000;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_WORKERS: usize = 4;

pub struct FileEntry {
    pub rel: String,
    pub lang: Lang,
    stamp: (Option<SystemTime>, u64),
    pub facts: Facts,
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

fn workers() -> usize {
    let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
    (cores / 2).clamp(1, MAX_WORKERS)
}

struct Found {
    rel: String,
    abs: PathBuf,
    lang: Lang,
    stamp: (Option<SystemTime>, u64),
}

/// Walks `root` and parses what changed since `prev`. Runs on the calling
/// thread plus at most `MAX_WORKERS` scoped parser threads.
pub fn build(root: &Path, prev: Option<&Index>) -> Index {
    let mut found = Vec::new();
    let mut configs = Vec::new();
    let mut truncated = false;
    let walker = WalkBuilder::new(root)
        .hidden(true)
        .follow_links(false)
        .max_filesize(Some(MAX_FILE_BYTES))
        .filter_entry(|entry| {
            let name = entry.file_name().to_str().unwrap_or("");
            !(entry.file_type().is_some_and(|t| t.is_dir()) && PRUNE_DIRS.contains(&name))
                && readable(entry.path()).is_ok()
        })
        .build();
    for entry in walker.flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else { continue };
        let rel = to_canon(rel);
        let name = rel.rsplit('/').next().unwrap_or("");
        if matches!(name, "Cargo.toml" | "tsconfig.json" | "jsconfig.json" | "go.mod") {
            configs.push((rel.clone(), entry.path().to_path_buf()));
        }
        let Some(lang) = Lang::from_path(entry.path()) else { continue };
        if found.len() >= MAX_FILES {
            truncated = true;
            continue;
        }
        let meta = entry.metadata().ok();
        found.push(Found {
            rel,
            abs: entry.path().to_path_buf(),
            lang,
            stamp: (meta.as_ref().and_then(|m| m.modified().ok()), meta.map_or(0, |m| m.len())),
        });
    }

    let reuse: HashMap<&str, &Arc<FileEntry>> = prev
        .map(|p| p.files.iter().map(|f| (f.rel.as_str(), f)).collect())
        .unwrap_or_default();
    let mut slots: Vec<Option<Arc<FileEntry>>> = found
        .iter()
        .map(|f| reuse.get(f.rel.as_str()).filter(|e| e.stamp == f.stamp && e.lang == f.lang).map(|e| Arc::clone(e)))
        .collect();
    let jobs: Vec<usize> = (0..found.len()).filter(|&i| slots[i].is_none()).collect();
    let next = AtomicUsize::new(0);
    let parsed: Vec<(usize, FileEntry)> = std::thread::scope(|scope| {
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
                            let f = &found[job];
                            if let Some(facts) = parse_file(&mut parser, &f.abs, f.lang) {
                                out.push((
                                    job,
                                    FileEntry {
                                        rel: f.rel.clone(),
                                        lang: f.lang,
                                        stamp: f.stamp,
                                        facts,
                                    },
                                ));
                            }
                        }
                        out
                    })
                    .ok()
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    for (i, entry) in parsed {
        slots[i] = Some(Arc::new(entry));
    }
    let files: Vec<Arc<FileEntry>> = slots.into_iter().flatten().collect();
    let by_rel: HashMap<String, u32> = files.iter().enumerate().map(|(i, f)| (f.rel.clone(), i as u32)).collect();
    let mut dirs: HashMap<String, Vec<u32>> = HashMap::new();
    for (i, f) in files.iter().enumerate() {
        dirs.entry(dir_of(&f.rel).to_string()).or_default().push(i as u32);
    }
    let mut index = Index {
        root: root.to_path_buf(),
        files,
        by_rel,
        resolved: Vec::new(),
        dirs,
        cfg: read_configs(&configs),
        truncated,
        report: OnceLock::new(),
    };
    index.resolved = (0..index.files.len() as u32)
        .map(|f| index.files[f as usize].facts.imports.iter().map(|imp| index.resolve_import(f, imp)).collect())
        .collect();
    index
}

fn parse_file(parser: &mut Parser, path: &Path, lang: Lang) -> Option<Facts> {
    let src = std::fs::read_to_string(path).ok()?;
    // Minified or generated bundles: huge and useless for navigation.
    if src.len() > 100_000 && src.lines().count() < src.len() / 400 {
        return None;
    }
    parse::extract(parser, lang, &src)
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

fn under(rel: &str, dir: &str) -> bool {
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
