//! The project intelligence graph: directories (project, packages, modules),
//! files, tests, configs, symbols and third-party dependencies, joined by typed
//! edges, with the queries the UI and the agent ask of it.
//!
//! Building has two steps. Linking resolves a file's imports and references to
//! what they name; it is the slow part, so each file's links are kept, saved
//! between runs (`store`) and redone only when the file changed or a name it
//! mentions did. Assembly then numbers the nodes and lays the edges out flat.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::{Deserialize, Serialize};

use super::arch::{self, Arch, Layer, Manifests};
use super::index::{dir_of, under, workers, Index, Target};
use super::parse::{Facts, Kind, RefKind, RelKind, NONE};
use super::query::{is_test_file, Names, Resolver, Sym};
use super::store::{self, Sealed};
use crate::modules::fs::to_canon;

/// Bounds memory on huge trees (about 24 bytes an edge); the graph notes when it stopped short.
const MAX_EDGES: usize = 4_000_000;
/// A call on an unknown receiver is linked only when this few methods could be meant.
const MAX_APPROXIMATE: usize = 3;
const MAX_REEXPORTS: usize = 4;
const PARALLEL_FROM: usize = 48;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 500;
const DEFAULT_IMPACT_DEPTH: u32 = 3;
const MAX_IMPACT_DEPTH: u32 = 10;
/// Tests further away than this exercise a file only by accident.
const TEST_DEPTH: u32 = 3;

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeKind {
    Contains,
    Imports,
    Calls,
    Uses,
    Implements,
    Extends,
    Has,
    /// From a test to what it exercises.
    Tests,
    /// From a package to what its manifest lists.
    DependsOn,
}

impl EdgeKind {
    /// Reads `from <label> to`, and the other way round when `incoming`.
    fn label(self, incoming: bool) -> &'static str {
        match (self, incoming) {
            (EdgeKind::Contains, false) => "contains",
            (EdgeKind::Contains, true) => "contained in",
            (EdgeKind::Imports, false) => "imports",
            (EdgeKind::Imports, true) => "imported by",
            (EdgeKind::Calls, false) => "calls",
            (EdgeKind::Calls, true) => "called by",
            (EdgeKind::Uses, false) => "uses",
            (EdgeKind::Uses, true) => "used by",
            (EdgeKind::Implements, false) => "implements",
            (EdgeKind::Implements, true) => "implemented by",
            (EdgeKind::Extends, false) => "extends",
            (EdgeKind::Extends, true) => "extended by",
            (EdgeKind::Has, false) => "has",
            (EdgeKind::Has, true) => "held by",
            (EdgeKind::Tests, false) => "tests",
            (EdgeKind::Tests, true) => "tested by",
            (EdgeKind::DependsOn, false) => "depends on",
            (EdgeKind::DependsOn, true) => "depended on by",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Project,
    Package,
    Module,
    Folder,
    Config,
    Dependency,
    File,
    Test,
    Symbol,
}

// ---------- Linking ----------

/// The whole file rather than one of its symbols.
const WHOLE: u64 = 0;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link {
    /// Position in `FileLinks::nodes`, or NONE for the file itself.
    from: u32,
    /// Position in `FileLinks::targets`.
    file: u32,
    /// Key of the symbol there, or WHOLE. Keys outlive edits that move definitions.
    key: u64,
    /// 1-based line of the import or reference.
    line: u32,
    kind: EdgeKind,
    approximate: bool,
}

/// What one file contributes, valid while its content, the files its imports
/// name and every name it mentions stay as they were.
#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct FileLinks {
    hash: u64,
    /// Which files its imports resolved to.
    imports: u64,
    /// (key, definition), by key: the symbols that are nodes.
    nodes: Vec<(u64, u32)>,
    /// What other files can see of it: (name, shape) hashes, sorted.
    surface: Vec<(u32, u32)>,
    targets: Vec<Box<str>>,
    links: Vec<Link>,
    /// Third-party packages it imports, with the line of the first import.
    pub external: Vec<(Box<str>, u32)>,
}

/// FNV-1a. Saved with the graph, so it must not change between runs.
fn fnv(parts: &[&str]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for part in parts {
        for b in part.bytes().chain([0xff]) {
            h = (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    h
}

fn short(parts: &[&str]) -> u32 {
    let h = fnv(parts);
    (h ^ (h >> 32)) as u32
}

/// Stands in the surface for "everything in some other file".
const GLOB: &str = "*";

/// Fields, variants and modules are part of their owner, not nodes.
fn is_node(kind: Kind) -> bool {
    !matches!(kind, Kind::Field | Kind::Variant | Kind::Module)
}

/// `Type.method`, `name`, with `~2` on a repeat.
fn symbol_name(facts: &Facts, def: u32) -> String {
    let d = &facts.defs[def as usize];
    let twin = facts.defs[..def as usize]
        .iter()
        .filter(|o| o.name == d.name && o.container == d.container && is_node(o.kind))
        .count();
    let name = match facts.opt(d.container) {
        Some(owner) => format!("{owner}.{}", facts.name(d.name)),
        None => facts.name(d.name).to_string(),
    };
    if twin == 0 {
        name
    } else {
        format!("{name}~{}", twin + 1)
    }
}

fn symbol_nodes(facts: &Facts) -> Vec<(u64, u32)> {
    let mut twins: HashMap<(u32, u32), u32> = HashMap::new();
    let mut nodes: Vec<(u64, u32)> = Vec::new();
    for (i, d) in facts.defs.iter().enumerate().filter(|(_, d)| is_node(d.kind)) {
        let twin = twins.entry((d.container, d.name)).or_default();
        *twin += 1;
        let key = fnv(&[facts.name(d.container), facts.name(d.name), &twin.to_string()]);
        nodes.push((key.max(WHOLE + 1), i as u32));
    }
    nodes.sort_unstable();
    nodes
}

fn surface(facts: &Facts) -> Vec<(u32, u32)> {
    let mut out: Vec<(u32, u32)> = Vec::with_capacity(facts.defs.len());
    for d in &facts.defs {
        out.push((short(&[facts.name(d.name)]), short(&[facts.name(d.container), &format!("{:?}", d.kind)])));
    }
    for imp in &facts.imports {
        if imp.glob {
            out.push((short(&[GLOB]), short(&[&imp.module])));
        }
        for b in imp.bindings.iter().filter(|b| b.local != NONE) {
            out.push((short(&[facts.name(b.local)]), short(&["import", &imp.module, facts.name(b.name)])));
        }
    }
    for &(alias, original) in &facts.aliases {
        out.push((short(&[facts.name(alias)]), short(&["alias", facts.name(original)])));
    }
    if facts.default_export != NONE {
        out.push((short(&["default"]), short(&["alias", facts.name(facts.default_export)])));
    }
    out.sort_unstable();
    out
}

fn imports_hash(ix: &Index, f: u32) -> u64 {
    let mut parts: Vec<&str> = Vec::new();
    for target in &ix.resolved[f as usize] {
        parts.push(match target {
            Target::Files(_) => "f",
            Target::Inside(_) => "i",
            Target::External => "e",
            Target::Unresolved => "u",
        });
        parts.extend(target.files().iter().map(|&t| ix.file(t).rel.as_str()));
    }
    fnv(&parts)
}

/// The registry name an external import belongs to, as the manifest spells it
/// (Go keeps the whole path; a module is a prefix of it).
fn external_name(eco: &str, module: &str) -> Option<String> {
    match eco {
        "cargo" => module.split("::").next().filter(|s| !matches!(*s, "std" | "core" | "alloc" | "crate" | "self" | "super")),
        "python" => module.split('.').next(),
        "go" => Some(module),
        _ if module.starts_with(['.', '/']) || module.starts_with("node:") => None,
        _ => {
            let end = if module.starts_with('@') { 2 } else { 1 };
            module.match_indices('/').nth(end - 1).map_or(Some(module), |(i, _)| Some(&module[..i]))
        }
    }
    .filter(|name| !name.is_empty())
    .map(str::to_string)
}

fn link_file(r: &Resolver, f: u32) -> FileLinks {
    let ix = r.ix;
    let file = ix.file(f);
    let facts = &file.facts;
    let nodes = symbol_nodes(facts);
    let mut node_of = vec![NONE; facts.defs.len()];
    for (i, &(_, def)) in nodes.iter().enumerate() {
        node_of[def as usize] = i as u32;
    }
    let mut targets: Vec<Box<str>> = Vec::new();
    let mut target_ids: HashMap<u32, u32> = HashMap::new();
    let mut seen: HashMap<(u32, u32, u64, EdgeKind), usize> = HashMap::new();
    let mut links: Vec<Link> = Vec::new();
    let mut add = |from: u32, to: u32, key: u64, line: u32, kind: EdgeKind, approximate: bool| {
        // Itself, or a file mentioning what it holds.
        if to == f && (from == NONE || key == WHOLE || nodes[from as usize].0 == key) {
            return;
        }
        let file = *target_ids.entry(to).or_insert_with(|| {
            targets.push(ix.file(to).rel.as_str().into());
            (targets.len() - 1) as u32
        });
        match seen.entry((from, file, key, kind)) {
            // One edge per pair; a certain link outranks a guessed one.
            std::collections::hash_map::Entry::Occupied(e) => links[*e.get()].approximate &= approximate,
            std::collections::hash_map::Entry::Vacant(e) => {
                e.insert(links.len());
                links.push(Link { from, file, key, line: line + 1, kind, approximate });
            }
        }
    };

    let mut external: Vec<(Box<str>, u32)> = Vec::new();
    for (k, imp) in facts.imports.iter().enumerate().filter(|(_, imp)| !imp.decl) {
        let target = &ix.resolved[f as usize][k];
        if *target == Target::External {
            let name = external_name(arch::ecosystem(file.lang), &imp.module);
            if let Some(name) = name.filter(|n| !external.iter().any(|(e, _)| **e == **n)) {
                external.push((name.into(), imp.line + 1));
            }
        }
        for &t in target.files() {
            add(NONE, t, WHOLE, imp.line, EdgeKind::Imports, false);
        }
    }

    let mut keys: HashMap<Sym, Option<u64>> = HashMap::new();
    let mut key_of = |s: Sym| {
        *keys.entry(s).or_insert_with(|| {
            let facts = &ix.file(s.file).facts;
            let mut def = s.def as usize;
            if !is_node(facts.defs[def].kind) {
                // A variant or field stands for its type.
                let owner = facts.defs[def].container;
                def = facts.defs.iter().position(|d| owner != NONE && d.name == owner && d.kind.is_type())?;
            }
            let d = &facts.defs[def];
            let twin = facts.defs[..=def]
                .iter()
                .filter(|o| o.name == d.name && o.container == d.container && is_node(o.kind))
                .count();
            Some(fnv(&[facts.name(d.container), facts.name(d.name), &twin.to_string()]).max(WHOLE + 1))
        })
    };

    // Types named in a relation; the file-level mention of the same name adds nothing.
    let mut related: HashSet<u32> = HashSet::new();
    for rel in &facts.rels {
        let res = r.resolve(f, facts.name(rel.to), None, NONE);
        if !res.exact {
            continue;
        }
        let from = facts.defs.iter().position(|d| d.name == rel.from && d.kind.is_type()).map_or(NONE, |d| node_of[d]);
        let kind = match rel.kind {
            RelKind::Implements => EdgeKind::Implements,
            RelKind::Extends => EdgeKind::Extends,
            RelKind::Has => EdgeKind::Has,
        };
        for s in res.syms {
            if let Some(key) = key_of(s) {
                add(from, s.file, key, rel.line, kind, false);
                related.insert(rel.to);
            }
        }
    }

    let mut memo: HashMap<(u32, u32, u32), (Vec<Sym>, bool)> = HashMap::new();
    for rf in &facts.refs {
        let from = node_of.get(rf.scope as usize).copied().unwrap_or(NONE);
        if from == NONE && rf.kind == RefKind::Type && related.contains(&rf.name) {
            continue;
        }
        let owner = facts.defs.get(rf.scope as usize).map_or(NONE, |d| d.container);
        let (syms, exact) = memo.entry((rf.name, rf.qual, owner)).or_insert_with(|| {
            let res = r.resolve(f, facts.name(rf.name), facts.opt(rf.qual), rf.scope);
            let mut syms = res.syms;
            if !res.exact {
                // A guess by name alone: believable only for a macro, or a method
                // whose type this file mentions.
                syms.retain(|s| {
                    let there = &ix.file(s.file).facts;
                    let d = &there.defs[s.def as usize];
                    d.kind == Kind::Macro
                        || (d.container != NONE && rf.kind == RefKind::Call && facts.id(there.name(d.container)).is_some())
                });
                if syms.len() > MAX_APPROXIMATE {
                    syms.clear();
                }
            }
            (syms, res.exact)
        });
        let kind = if rf.kind == RefKind::Call { EdgeKind::Calls } else { EdgeKind::Uses };
        for &s in syms.iter() {
            if let Some(key) = key_of(s) {
                add(from, s.file, key, rf.line, kind, !*exact);
            }
        }
    }
    FileLinks {
        hash: file.hash,
        imports: imports_hash(ix, f),
        surface: surface(facts),
        nodes,
        targets,
        links,
        external,
    }
}

/// Links from an earlier build or the saved copy, by file.
struct Known<'a> {
    configs: u64,
    files: HashMap<&'a str, &'a Arc<FileLinks>>,
}

/// Names whose meaning may differ from `known`; None when that cannot be told
/// and everything has to be linked again.
fn changed_names(ix: &Index, known: &Known) -> Option<HashSet<u32>> {
    let mut names: HashSet<u32> = HashSet::new();
    let glob = short(&[GLOB]);
    let mut opened: Vec<u32> = Vec::new();
    for (f, file) in ix.files.iter().enumerate() {
        match known.files.get(file.rel.as_str()) {
            Some(old) if old.hash == file.hash => {}
            old => {
                let before: &[(u32, u32)] = old.map_or(&[], |o| &o.surface);
                let after = surface(&file.facts);
                if before.iter().any(|e| e.0 == glob && after.binary_search(e).is_err()) {
                    return None;
                }
                // Counted, not only compared: an added overload repeats a shape.
                let mut balance: HashMap<(u32, u32), i32> = HashMap::new();
                before.iter().for_each(|e| *balance.entry(*e).or_default() -= 1);
                after.iter().for_each(|e| *balance.entry(*e).or_default() += 1);
                names.extend(balance.iter().filter(|(_, n)| **n != 0).map(|(e, _)| e.0));
                if names.remove(&glob) {
                    opened.push(f as u32);
                }
            }
        }
    }
    for (rel, old) in &known.files {
        if !ix.by_rel.contains_key(*rel) {
            names.extend(old.surface.iter().map(|e| e.0));
        }
    }
    names.remove(&glob);
    // A new `use x::*` shows everything in x through this file.
    let mut visited: HashSet<u32> = opened.iter().copied().collect();
    while let Some(f) = opened.pop() {
        for (_, target) in ix.file(f).facts.imports.iter().zip(&ix.resolved[f as usize]).filter(|(imp, _)| imp.glob) {
            for &t in target.files() {
                names.extend(surface(&ix.file(t).facts).iter().map(|e| e.0));
                if visited.insert(t) {
                    opened.push(t);
                }
            }
        }
    }
    names.remove(&glob);
    // The same thing under another name, through re-exports.
    for _ in 0..MAX_REEXPORTS {
        let before = names.len();
        if before == 0 {
            break;
        }
        for file in &ix.files {
            let facts = &file.facts;
            for b in facts.imports.iter().flat_map(|i| &i.bindings) {
                if b.name != b.local && b.name != NONE && b.local != NONE && names.contains(&short(&[facts.name(b.name)])) {
                    names.insert(short(&[facts.name(b.local)]));
                }
            }
            for &(alias, original) in &facts.aliases {
                if names.contains(&short(&[facts.name(original)])) {
                    names.insert(short(&[facts.name(alias)]));
                }
            }
            if facts.default_export != NONE && names.contains(&short(&[facts.name(facts.default_export)])) {
                names.insert(short(&["default"]));
            }
        }
        if names.len() == before {
            break;
        }
    }
    Some(names)
}

/// Links every file, taking from `known` what still holds. Returns how many were redone.
fn link(ix: &Index, known: Option<Known>) -> (Vec<Arc<FileLinks>>, usize) {
    let known = known.filter(|k| k.configs == ix.config_key());
    let changed = known.as_ref().and_then(|k| changed_names(ix, k));
    let mut out: Vec<Option<Arc<FileLinks>>> = vec![None; ix.files.len()];
    if let (Some(known), Some(names)) = (&known, &changed) {
        for (f, file) in ix.files.iter().enumerate() {
            let Some(old) = known.files.get(file.rel.as_str()) else { continue };
            let holds = old.hash == file.hash
                && old.imports == imports_hash(ix, f as u32)
                && (names.is_empty() || !file.facts.names.iter().any(|n| names.contains(&short(&[n]))));
            if holds {
                out[f] = Some(Arc::clone(old));
            }
        }
    }
    let jobs: Vec<u32> = (0..out.len() as u32).filter(|&f| out[f as usize].is_none()).collect();
    if !jobs.is_empty() {
        let names = Names::new(ix);
        let next = AtomicUsize::new(0);
        let work = || {
            let resolver = Resolver::with_names(ix, &names);
            let mut done = Vec::new();
            while let Some(&f) = jobs.get(next.fetch_add(1, Ordering::Relaxed)) {
                done.push((f, Arc::new(link_file(&resolver, f))));
            }
            done
        };
        let threads = if jobs.len() < PARALLEL_FROM { 1 } else { workers() };
        let linked: Vec<(u32, Arc<FileLinks>)> = std::thread::scope(|scope| {
            let helpers: Vec<_> = (1..threads)
                .filter_map(|_| std::thread::Builder::new().name("code-graph".into()).spawn_scoped(scope, work).ok())
                .collect();
            let mut all = work();
            for helper in helpers {
                // A panic there must not pass for a finished, smaller graph.
                all.extend(helper.join().unwrap_or_else(|e| std::panic::resume_unwind(e)));
            }
            all
        });
        for (f, links) in linked {
            out[f as usize] = Some(links);
        }
    }
    (out.into_iter().flatten().collect(), jobs.len())
}

// ---------- Assembly ----------

#[derive(Clone, Copy, Debug)]
struct Edge {
    to: u32,
    line: u32,
    kind: EdgeKind,
    approximate: bool,
}

/// Edges grouped by their source node.
#[derive(Default)]
struct Edges {
    start: Vec<u32>,
    edges: Vec<Edge>,
}

impl Edges {
    fn new(nodes: usize, list: &[(u32, Edge)], reversed: bool) -> Edges {
        let ends = |(from, e): &(u32, Edge)| if reversed { (e.to, *from) } else { (*from, e.to) };
        let mut start = vec![0u32; nodes + 1];
        for item in list {
            start[ends(item).0 as usize + 1] += 1;
        }
        for i in 1..start.len() {
            start[i] += start[i - 1];
        }
        let mut at = start.clone();
        let mut edges = vec![Edge { to: 0, line: 0, kind: EdgeKind::Contains, approximate: false }; list.len()];
        for item in list {
            let (from, to) = ends(item);
            edges[at[from as usize] as usize] = Edge { to, ..item.1 };
            at[from as usize] += 1;
        }
        Edges { start, edges }
    }

    fn of(&self, node: u32) -> &[Edge] {
        &self.edges[self.start[node as usize] as usize..self.start[node as usize + 1] as usize]
    }
}

pub struct Graph {
    pub index: Arc<Index>,
    pub arch: Arch,
    pub links: Vec<Arc<FileLinks>>,
    manifests: Manifests,
    /// Node numbers run dirs, configs, dependencies, files, symbols.
    dirs: Vec<String>,
    configs: Vec<String>,
    /// (ecosystem, name)
    deps: Vec<(&'static str, String)>,
    /// First symbol node of each file, and one past the last.
    symbols: Vec<u32>,
    out: Edges,
    inc: Edges,
    /// Project files each file depends on (imports and resolved references), and the reverse.
    uses: Vec<Vec<u32>>,
    used_by: Vec<Vec<u32>>,
    pub truncated: bool,
    /// Files linked again by the build that made this graph.
    pub relinked: usize,
}

#[derive(Serialize)]
struct SaveRef<'a> {
    root: String,
    configs: u64,
    files: Vec<(&'a str, &'a FileLinks)>,
}

#[derive(Deserialize)]
pub struct Saved {
    root: String,
    configs: u64,
    files: Vec<(String, Arc<FileLinks>)>,
}

pub fn load(root: &Path) -> Option<Saved> {
    load_from(&store::path_for(root, "graph")?, root)
}

fn load_from(path: &Path, root: &Path) -> Option<Saved> {
    match store::read_sealed::<Saved>(path) {
        Sealed::Value(saved) if saved.root == to_canon(root) => Some(saved),
        Sealed::Corrupt => {
            log::debug!("project graph: the saved copy was damaged and is rebuilt");
            None
        }
        _ => None,
    }
}

struct Reached {
    node: u32,
    depth: u32,
    line: u32,
    approximate: bool,
}

#[derive(Clone, Copy)]
enum Place {
    Dir(usize),
    Config(usize),
    Dep(usize),
    File(u32),
    /// (file, definition)
    Symbol(u32, u32),
}

impl Graph {
    pub fn build(index: Arc<Index>, prev: Option<&Graph>, saved: Option<&Saved>) -> Graph {
        let known = match (prev, saved) {
            (Some(p), _) => Some(Known {
                configs: p.index.config_key(),
                files: p.index.files.iter().map(|f| f.rel.as_str()).zip(&p.links).collect(),
            }),
            (None, Some(s)) => {
                Some(Known { configs: s.configs, files: s.files.iter().map(|(rel, l)| (rel.as_str(), l)).collect() })
            }
            (None, None) => None,
        };
        let (links, relinked) = link(&index, known);
        let manifests = Manifests::read(&index, prev.map(|p| &p.manifests));
        Graph::assemble(index, links, manifests, relinked)
    }

    fn assemble(index: Arc<Index>, links: Vec<Arc<FileLinks>>, manifests: Manifests, relinked: usize) -> Graph {
        let ix = &*index;
        // Every link's target file once, so the edge pass below is arithmetic.
        let targets: Vec<Vec<Option<u32>>> =
            links.iter().map(|l| l.targets.iter().map(|rel| ix.by_rel.get(&**rel).copied()).collect()).collect();
        let mut used_by: Vec<Vec<u32>> = vec![Vec::new(); ix.files.len()];
        let uses: Vec<Vec<u32>> = links
            .iter()
            .zip(&targets)
            .enumerate()
            .map(|(f, (l, targets))| {
                // A guessed call is a hint about a symbol, not a dependency between files.
                let mut to: Vec<u32> =
                    l.links.iter().filter(|l| !l.approximate).filter_map(|l| targets[l.file as usize]).filter(|&t| t != f as u32).collect();
                to.sort_unstable();
                to.dedup();
                for &t in &to {
                    used_by[t as usize].push(f as u32);
                }
                to
            })
            .collect();
        let arch = arch::detect(ix, &manifests, &links, &uses);

        let configs: Vec<String> = arch.configs.iter().map(|c| c.rel.clone()).filter(|c| !ix.by_rel.contains_key(c)).collect();
        let mut dir_set: BTreeSet<&str> = BTreeSet::from([""]);
        for rel in ix.files.iter().map(|f| f.rel.as_str()).chain(configs.iter().map(String::as_str)) {
            let mut dir = dir_of(rel);
            while dir_set.insert(dir) {
                dir = dir_of(dir);
            }
        }
        let dirs: Vec<String> = dir_set.into_iter().map(str::to_string).collect();
        let deps: Vec<(&'static str, String)> = arch
            .packages
            .iter()
            .flat_map(|p| p.dependencies.iter().map(|d| (p.ecosystem, d.clone())))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();

        let first_dep = (dirs.len() + configs.len()) as u32;
        let first_file = first_dep + deps.len() as u32;
        let mut symbols = Vec::with_capacity(links.len() + 1);
        symbols.push(first_file + links.len() as u32);
        for l in &links {
            symbols.push(symbols[symbols.len() - 1] + l.nodes.len() as u32);
        }
        let nodes = symbols[links.len()] as usize;
        let dir_id = |dir: &str| dirs.binary_search_by(|d| d.as_str().cmp(dir)).ok().map(|i| i as u32);

        let mut list: Vec<(u32, Edge)> = Vec::new();
        let edge = |to: u32, line: u32, kind: EdgeKind| Edge { to, line, kind, approximate: false };
        for (i, dir) in dirs.iter().enumerate().skip(1) {
            list.extend(dir_id(dir_of(dir)).map(|p| (p, edge(i as u32, 0, EdgeKind::Contains))));
        }
        for (i, rel) in configs.iter().enumerate() {
            list.extend(dir_id(dir_of(rel)).map(|p| (p, edge((dirs.len() + i) as u32, 0, EdgeKind::Contains))));
        }
        // Dependencies by the spelling an import uses.
        let mut dep_ids: HashMap<(&str, String), u32> = HashMap::new();
        for (i, (eco, name)) in deps.iter().enumerate() {
            dep_ids.insert((eco, spelling(eco, name)), first_dep + i as u32);
        }
        for p in &arch.packages {
            let Some(from) = dir_id(&p.dir) else { continue };
            for dep in &p.dependencies {
                list.extend(dep_ids.get(&(p.ecosystem, spelling(p.ecosystem, dep))).map(|&d| (from, edge(d, 0, EdgeKind::DependsOn))));
            }
            for dir in &p.depends_on {
                list.extend(dir_id(dir).map(|d| (from, edge(d, 0, EdgeKind::DependsOn))));
            }
        }
        let mut truncated = ix.truncated;
        for (f, (file, l)) in ix.files.iter().zip(&links).enumerate() {
            let (node, base) = (first_file + f as u32, symbols[f]);
            let test_file = is_test_file(&file.rel);
            let facts = &file.facts;
            list.extend(dir_id(dir_of(&file.rel)).map(|p| (p, edge(node, 0, EdgeKind::Contains))));
            let owners: HashMap<u32, u32> = l
                .nodes
                .iter()
                .enumerate()
                .filter(|(_, (_, d))| facts.defs[*d as usize].kind.is_type())
                .map(|(i, (_, d))| (facts.defs[*d as usize].name, base + i as u32))
                .collect();
            for (i, (_, d)) in l.nodes.iter().enumerate() {
                let def = &facts.defs[*d as usize];
                let me = base + i as u32;
                let parent = owners.get(&def.container).copied().filter(|&o| o != me).unwrap_or(node);
                list.push((parent, edge(me, def.line + 1, EdgeKind::Contains)));
            }
            let eco = arch::ecosystem(file.lang);
            for (name, line) in &l.external {
                let mut name = spelling(eco, name);
                loop {
                    if let Some(&d) = dep_ids.get(&(eco, name.clone())) {
                        list.push((node, edge(d, *line, EdgeKind::Imports)));
                        break;
                    }
                    // Go: the module is a prefix of the imported package.
                    match name.rsplit_once('/') {
                        Some((shorter, _)) if eco == "go" => name = shorter.to_string(),
                        _ => break,
                    }
                }
            }
            if list.len() + l.links.len() > MAX_EDGES {
                truncated = true;
                continue;
            }
            for link in &l.links {
                let Some(t) = targets[f][link.file as usize] else { continue };
                let to = if link.key == WHOLE {
                    first_file + t
                } else {
                    let there = &links[t as usize].nodes;
                    match there.binary_search_by_key(&link.key, |n| n.0) {
                        Ok(i) => symbols[t as usize] + i as u32,
                        Err(_) => continue,
                    }
                };
                let from_test = test_file || l.nodes.get(link.from as usize).is_some_and(|n| facts.defs[n.1 as usize].test);
                let to_test = is_test_file(&ix.file(t).rel)
                    || (link.key != WHOLE && {
                        let there = &links[t as usize].nodes[(to - symbols[t as usize]) as usize];
                        ix.file(t).facts.defs[there.1 as usize].test
                    });
                let exercised = from_test && !to_test && matches!(link.kind, EdgeKind::Calls | EdgeKind::Imports);
                let from = if link.from == NONE { node } else { base + link.from };
                list.push((
                    from,
                    Edge {
                        to,
                        line: link.line,
                        kind: if exercised { EdgeKind::Tests } else { link.kind },
                        approximate: link.approximate,
                    },
                ));
            }
        }
        let (out, inc) = (Edges::new(nodes, &list, false), Edges::new(nodes, &list, true));
        Graph { arch, links, manifests, dirs, configs, deps, symbols, out, inc, uses, used_by, truncated, relinked, index }
    }

    pub fn save(&self) -> Result<(), String> {
        self.save_to(&store::path_for(&self.index.root, "graph").ok_or("no cache directory")?)
    }

    fn save_to(&self, path: &Path) -> Result<(), String> {
        store::write_sealed(
            path,
            &SaveRef {
                root: to_canon(&self.index.root),
                configs: self.index.config_key(),
                files: self.index.files.iter().map(|f| f.rel.as_str()).zip(self.links.iter().map(|l| &**l)).collect(),
            },
        )
    }

    // ---------- Nodes ----------

    pub fn node_count(&self) -> usize {
        self.symbols.last().map_or(0, |n| *n as usize)
    }

    pub fn edge_count(&self) -> usize {
        self.out.edges.len()
    }

    fn first_file(&self) -> u32 {
        (self.dirs.len() + self.configs.len() + self.deps.len()) as u32
    }

    fn place(&self, node: u32) -> Place {
        let mut n = node as usize;
        for (len, place) in [
            (self.dirs.len(), Place::Dir as fn(usize) -> Place),
            (self.configs.len(), Place::Config),
            (self.deps.len(), Place::Dep),
            (self.links.len(), |f| Place::File(f as u32)),
        ] {
            if n < len {
                return place(n);
            }
            n -= len;
        }
        // The last file starting at or before it; files without symbols share a start.
        let f = self.symbols.partition_point(|&s| s <= node) - 1;
        Place::Symbol(f as u32, self.links[f].nodes[(node - self.symbols[f]) as usize].1)
    }

    /// The file a node lies in, for files and symbols.
    fn file_of(&self, node: u32) -> Option<u32> {
        match self.place(node) {
            Place::File(f) | Place::Symbol(f, _) => Some(f),
            _ => None,
        }
    }

    fn file_node(&self, f: u32) -> u32 {
        self.first_file() + f
    }

    fn dir_node(&self, dir: &str) -> Option<u32> {
        self.dirs.binary_search_by(|d| d.as_str().cmp(dir)).ok().map(|i| i as u32)
    }

    /// Files under `dir`, as ids. Files are sorted by path, so they are one run.
    pub fn files_under(&self, dir: &str) -> std::ops::Range<u32> {
        if dir.is_empty() {
            return 0..self.links.len() as u32;
        }
        let prefix = format!("{dir}/");
        let files = &self.index.files;
        let start = files.partition_point(|f| f.rel.as_str() < prefix.as_str());
        let len = files[start..].partition_point(|f| f.rel.starts_with(&prefix));
        start as u32..(start + len) as u32
    }

    fn is_test(&self, node: u32) -> bool {
        match self.place(node) {
            Place::File(f) => is_test_file(&self.index.file(f).rel),
            Place::Symbol(f, d) => self.index.file(f).facts.defs[d as usize].test || is_test_file(&self.index.file(f).rel),
            _ => false,
        }
    }

    pub fn info(&self, node: u32) -> NodeInfo {
        let module = |m: u32| self.arch.modules.get(m as usize);
        let file_module = |f: u32| module(self.arch.module_of[f as usize]);
        let base = |rel: &str| rel.rsplit('/').next().unwrap_or(rel).to_string();
        let mut info = NodeInfo {
            id: String::new(),
            kind: NodeKind::Folder,
            name: String::new(),
            rel: String::new(),
            line: 0,
            symbol_kind: None,
            layer: None,
            module: None,
            test: self.is_test(node),
            entry: false,
        };
        match self.place(node) {
            Place::Dir(i) => {
                let dir = &self.dirs[i];
                let own = self.arch.modules.iter().find(|m| m.dir == *dir);
                let package = self.arch.packages.iter().find(|p| p.dir == *dir);
                info.id = format!("dir:{dir}");
                info.kind = match (dir.is_empty(), package, own) {
                    (true, ..) => NodeKind::Project,
                    (_, Some(_), _) => NodeKind::Package,
                    (_, _, Some(_)) => NodeKind::Module,
                    _ => NodeKind::Folder,
                };
                info.name = match (dir.is_empty(), package) {
                    (true, _) => self.arch.name.clone(),
                    (_, Some(p)) => p.name.clone(),
                    _ => base(dir),
                };
                info.rel = dir.clone();
                info.layer = own.map(|m| m.layer);
            }
            Place::Config(i) => {
                info.id = format!("config:{}", self.configs[i]);
                info.kind = NodeKind::Config;
                info.name = base(&self.configs[i]);
                info.rel = self.configs[i].clone();
            }
            Place::Dep(i) => {
                let (eco, name) = &self.deps[i];
                info.id = format!("dep:{eco}:{name}");
                info.kind = NodeKind::Dependency;
                info.name = name.clone();
            }
            Place::File(f) => {
                let rel = &self.index.file(f).rel;
                info.id = format!("file:{rel}");
                info.kind = if info.test { NodeKind::Test } else { NodeKind::File };
                info.name = base(rel);
                info.rel = rel.clone();
                info.line = 1;
                info.layer = file_module(f).map(|m| m.layer);
                info.module = file_module(f).map(|m| m.dir.clone());
                info.entry = self.arch.entry_points.iter().any(|e| e.rel == *rel);
            }
            Place::Symbol(f, d) => {
                let file = self.index.file(f);
                let def = &file.facts.defs[d as usize];
                let name = symbol_name(&file.facts, d);
                info.id = format!("sym:{}#{name}", file.rel);
                info.kind = NodeKind::Symbol;
                info.name = name.split('~').next().unwrap_or(&name).to_string();
                info.rel = file.rel.clone();
                info.line = def.line + 1;
                info.symbol_kind = Some(def.kind);
                info.layer = file_module(f).map(|m| m.layer);
                info.module = file_module(f).map(|m| m.dir.clone());
            }
        }
        info
    }

    fn symbol_by_name(&self, f: u32, name: &str) -> Option<u32> {
        let l = &self.links[f as usize];
        let facts = &self.index.file(f).facts;
        let i = l.nodes.iter().position(|(_, d)| symbol_name(facts, *d) == name)?;
        Some(self.symbols[f as usize] + i as u32)
    }

    /// The node `text` names: an id from an earlier answer, a path, `path#symbol`,
    /// a symbol (`name`, `Type.method`) or a dependency.
    pub fn resolve(&self, text: &str) -> Result<u32, String> {
        let text = text.trim();
        let rest = ["dir:", "file:", "config:", "sym:"].iter().find_map(|p| text.strip_prefix(p)).unwrap_or(text);
        let path = rest.replace('\\', "/");
        let root = to_canon(&self.index.root);
        let path = path.strip_prefix(root.trim_end_matches('/')).unwrap_or(&path);
        let path = path.trim_start_matches("./").trim_matches('/');
        if let Some((rel, symbol)) = path.split_once('#') {
            return self
                .index
                .by_rel
                .get(rel)
                .and_then(|&f| self.symbol_by_name(f, &symbol.replace("::", ".")))
                .ok_or_else(|| format!("no symbol `{symbol}` in `{rel}`"));
        }
        if let Some(&f) = self.index.by_rel.get(path) {
            return Ok(self.file_node(f));
        }
        if text == "." || text == "dir:" || !path.is_empty() {
            if let Some(d) = self.dir_node(if path == "." { "" } else { path }) {
                return Ok(d);
            }
        }
        if let Some(i) = self.configs.iter().position(|c| c == path) {
            return Ok((self.dirs.len() + i) as u32);
        }
        let first_dep = (self.dirs.len() + self.configs.len()) as u32;
        let dep = text.strip_prefix("dep:");
        if let Some(i) = self.deps.iter().position(|(eco, name)| dep.map_or(name == text, |d| d.strip_prefix(eco).and_then(|d| d.strip_prefix(':')) == Some(name))) {
            return Ok(first_dep + i as u32);
        }
        let wanted = rest.replace("::", ".");
        let last = wanted.rsplit('.').next().unwrap_or(&wanted);
        let mut found = Vec::new();
        for (f, file) in self.index.files.iter().enumerate() {
            let Some(id) = file.facts.id(last) else { continue };
            for (i, (_, d)) in self.links[f].nodes.iter().enumerate() {
                let def = &file.facts.defs[*d as usize];
                let matches = def.name == id
                    && (wanted == last || file.facts.opt(def.container).is_some_and(|c| wanted == format!("{c}.{last}")));
                if matches {
                    found.push(self.symbols[f] + i as u32);
                }
            }
        }
        match found.as_slice() {
            [] => Err(format!("nothing in the project graph is called `{text}`; search for it first")),
            [one] => Ok(*one),
            many => {
                let ids: Vec<String> = many.iter().take(12).map(|&n| self.info(n).id).collect();
                Err(format!("`{text}` names {} symbols; pass one of these ids: {}", many.len(), ids.join(", ")))
            }
        }
    }

    // ---------- Queries ----------

    pub fn search(&self, query: &str, limit: usize) -> Vec<NodeInfo> {
        let query = query.trim().replace("::", ".");
        if query.is_empty() {
            return Vec::new();
        }
        let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
        let pattern = Pattern::parse(&query, CaseMatching::Smart, Normalization::Smart);
        let mut buf = Vec::new();
        let mut scored: Vec<(u32, usize, u32)> = Vec::new();
        let mut rank = |text: &str, name: &str, node: u32, bonus: u32| {
            if let Some(score) = pattern.score(Utf32Str::new(text, &mut buf), &mut matcher) {
                let stem = name.split('.').next().unwrap_or(name);
                let exact = match () {
                    _ if name.eq_ignore_ascii_case(&query) => 2_000,
                    _ if stem.eq_ignore_ascii_case(&query) => 1_000,
                    _ => 0,
                };
                scored.push((score + bonus + exact, text.len(), node));
            }
        };
        let last = |rel: &str| rel.rsplit('/').next().unwrap_or(rel).to_string();
        for (i, dir) in self.dirs.iter().enumerate() {
            let text = if dir.is_empty() { &self.arch.name } else { dir };
            rank(text, &last(text), i as u32, 30);
        }
        for (i, rel) in self.configs.iter().enumerate() {
            rank(rel, &last(rel), (self.dirs.len() + i) as u32, 0);
        }
        for (i, (_, name)) in self.deps.iter().enumerate() {
            rank(name, name, (self.dirs.len() + self.configs.len() + i) as u32, 10);
        }
        for (f, file) in self.index.files.iter().enumerate() {
            rank(&file.rel, &last(&file.rel), self.file_node(f as u32), 20);
        }
        let mut text = String::new();
        for (f, file) in self.index.files.iter().enumerate() {
            let facts = &file.facts;
            for (i, (_, d)) in self.links[f].nodes.iter().enumerate() {
                let def = &facts.defs[*d as usize];
                text.clear();
                if let Some(owner) = facts.opt(def.container) {
                    text.push_str(owner);
                    text.push('.');
                }
                text.push_str(facts.name(def.name));
                let bonus = if def.kind.is_type() { 15 } else { 0 } + if def.exported { 10 } else { 0 };
                rank(&text, facts.name(def.name), self.symbols[f] + i as u32, bonus);
            }
        }
        scored.sort_unstable_by(|a, b| b.0.cmp(&a.0).then((a.1, a.2).cmp(&(b.1, b.2))));
        scored.into_iter().take(limit).map(|(.., node)| self.info(node)).collect()
    }

    pub fn neighbors(&self, node: u32, limit: usize) -> Neighbors {
        let mut groups: BTreeMap<(EdgeKind, bool), Vec<Neighbor>> = BTreeMap::new();
        for (edges, incoming) in [(self.out.of(node), false), (self.inc.of(node), true)] {
            for e in edges {
                groups.entry((e.kind, incoming)).or_default().push(Neighbor {
                    node: self.info(e.to),
                    line: e.line,
                    files: 0,
                    approximate: e.approximate,
                });
            }
        }
        match self.place(node) {
            // The project holds everything, so nothing is outside it.
            Place::Dir(i) if !self.dirs[i].is_empty() => {
                self.dir_links(&self.files_under(&self.dirs[i]).collect::<Vec<_>>(), &mut groups)
            }
            Place::File(f) => {
                // Files reached only through their symbols (a full path, no import).
                for (files, edges, incoming) in
                    [(&self.uses, self.out.of(node), false), (&self.used_by, self.inc.of(node), true)]
                {
                    let shown: HashSet<u32> = edges.iter().map(|e| e.to).collect();
                    let more = files[f as usize].iter().map(|&t| self.file_node(t)).filter(|t| !shown.contains(t));
                    for t in more {
                        let kind = if self.is_test(if incoming { t } else { node }) { EdgeKind::Tests } else { EdgeKind::Uses };
                        groups.entry((kind, incoming)).or_default().push(Neighbor {
                            node: self.info(t),
                            line: 1,
                            files: 0,
                            approximate: false,
                        });
                    }
                }
            }
            _ => {}
        }
        let mut groups: Vec<NeighborGroup> = groups
            .into_iter()
            .map(|((kind, incoming), mut items)| {
                items.sort_by(|a, b| {
                    (a.approximate, b.files, &a.node.rel, a.node.line, &a.node.name)
                        .cmp(&(b.approximate, a.files, &b.node.rel, b.node.line, &b.node.name))
                });
                let total = items.len();
                items.truncate(limit);
                NeighborGroup { kind, label: kind.label(incoming), incoming, total, items }
            })
            .collect();
        // What it belongs to first, then what it relates to, then what it holds.
        groups.sort_by_key(|g| (g.kind == EdgeKind::Contains) as u8 * if g.incoming { 0 } else { 2 } + (g.kind != EdgeKind::Contains) as u8);
        Neighbors { node: self.info(node), groups }
    }

    /// What a set of files (sorted) imports from outside it and is imported by,
    /// added up and named by module.
    fn dir_links(&self, inside: &[u32], groups: &mut BTreeMap<(EdgeKind, bool), Vec<Neighbor>>) {
        let first_dep = (self.dirs.len() + self.configs.len()) as u32;
        let mut deps: BTreeMap<u32, u32> = BTreeMap::new();
        for &f in inside {
            for e in self.out.of(self.file_node(f)).iter().filter(|e| e.kind == EdgeKind::Imports) {
                if (first_dep..self.first_file()).contains(&e.to) {
                    *deps.entry(e.to).or_default() += 1;
                }
            }
        }
        for (files, incoming) in [(&self.uses, false), (&self.used_by, true)] {
            let mut count: BTreeMap<u32, u32> = BTreeMap::new();
            for &f in inside {
                let there: BTreeSet<u32> = files[f as usize]
                    .iter()
                    .filter(|t| inside.binary_search(t).is_err())
                    .filter_map(|&t| {
                        let module = self.arch.modules.get(self.arch.module_of[t as usize] as usize);
                        self.dir_node(module.map_or_else(|| dir_of(&self.index.file(t).rel), |m| &m.dir))
                    })
                    .collect();
                for node in there {
                    *count.entry(node).or_default() += 1;
                }
            }
            if !incoming {
                count.append(&mut deps);
            }
            let items = count.into_iter().map(|(n, files)| Neighbor { node: self.info(n), line: 0, files, approximate: false });
            let items: Vec<Neighbor> = items.collect();
            if !items.is_empty() {
                groups.entry((EdgeKind::Imports, incoming)).or_default().extend(items);
            }
        }
    }

    /// `node` and everything that is part of it.
    fn parts(&self, node: u32) -> Vec<u32> {
        let file = |f: u32| std::iter::once(self.file_node(f)).chain(self.symbols[f as usize]..self.symbols[f as usize + 1]);
        match self.place(node) {
            Place::Dir(i) => std::iter::once(node).chain(self.files_under(&self.dirs[i]).flat_map(file)).collect(),
            Place::File(f) => file(f).collect(),
            Place::Symbol(..) => std::iter::once(node)
                .chain(self.out.of(node).iter().filter(|e| e.kind == EdgeKind::Contains).map(|e| e.to))
                .collect(),
            _ => vec![node],
        }
    }

    /// The fewest steps from one node to another: along dependencies first,
    /// then allowing hops through a shared file, then ignoring direction.
    pub fn path(&self, from: u32, to: u32) -> PathResult {
        let (sources, goals) = (self.parts(from), self.parts(to));
        let goals: HashSet<u32> = goals.into_iter().collect();
        let overlap = sources.iter().any(|s| goals.contains(s));
        let found = if overlap {
            None
        } else {
            [(false, false), (true, false), (true, true)]
                .into_iter()
                .find_map(|(through_files, both)| Some((self.walk(&sources, &goals, through_files, both)?, both)))
        };
        let (steps, undirected) = found.unwrap_or_default();
        PathResult { from: self.info(from), to: self.info(to), overlap, found: !steps.is_empty(), undirected, steps }
    }

    fn walk(&self, sources: &[u32], goals: &HashSet<u32>, through_files: bool, both: bool) -> Option<Vec<PathStep>> {
        let mut came: HashMap<u32, (u32, Edge, bool)> = HashMap::new();
        let starts: HashSet<u32> = sources.iter().copied().collect();
        let mut queue: VecDeque<u32> = sources.iter().copied().collect();
        let first_file = self.first_file();
        let mut hit = None;
        'search: while let Some(n) = queue.pop_front() {
            for (edges, incoming) in [(self.out.of(n), false), (self.inc.of(n), true)] {
                for e in edges {
                    let allowed = match e.kind {
                        // Into a type's members always; between a file and its symbols only when asked.
                        EdgeKind::Contains => {
                            let within_file = n >= first_file && e.to >= first_file;
                            let member = within_file && self.file_of(n).map(|f| self.file_node(f)) != Some(n) && !incoming;
                            member || (within_file && through_files)
                        }
                        _ => !incoming || both,
                    };
                    if !allowed || starts.contains(&e.to) || came.contains_key(&e.to) {
                        continue;
                    }
                    came.insert(e.to, (n, *e, incoming));
                    if goals.contains(&e.to) {
                        hit = Some(e.to);
                        break 'search;
                    }
                    // Two files that both use React are not connected by it.
                    if e.to >= first_file {
                        queue.push_back(e.to);
                    }
                }
            }
        }
        let mut at = hit?;
        let mut steps = Vec::new();
        while let Some(&(prev, e, incoming)) = came.get(&at) {
            steps.push(PathStep {
                from: self.info(prev),
                to: self.info(at),
                label: e.kind.label(incoming),
                line: e.line,
                incoming,
                approximate: e.approximate,
            });
            at = prev;
        }
        steps.reverse();
        Some(steps)
    }

    /// What depends on `node`, directly or through others, nearest first.
    /// A symbol is followed through callers and users; anything larger through files.
    pub fn impact(&self, node: u32, depth: u32, limit: usize) -> Impact {
        let reached: Vec<Reached> = match self.place(node) {
            Place::Symbol(..) => self.symbol_impact(node, depth),
            Place::Config(_) => Vec::new(),
            Place::Dep(_) => {
                let direct: Vec<u32> = self.inc.of(node).iter().filter_map(|e| self.file_of(e.to)).collect();
                let importers = self.inc.of(node).iter().filter(|e| self.file_of(e.to).is_some());
                let mut out: Vec<Reached> =
                    importers.map(|e| Reached { node: e.to, depth: 1, line: e.line, approximate: false }).collect();
                let further = self.file_impact(&direct, depth.saturating_sub(1)).into_iter();
                out.extend(further.map(|r| Reached { depth: r.depth + 1, ..r }));
                out
            }
            Place::Dir(i) => self.file_impact(&self.files_under(&self.dirs[i]).collect::<Vec<_>>(), depth),
            Place::File(f) => self.file_impact(&[f], depth),
        };
        let mut files: BTreeSet<u32> = BTreeSet::new();
        let mut modules: BTreeMap<&str, u32> = BTreeMap::new();
        let mut tests: BTreeSet<u32> = BTreeSet::new();
        for r in &reached {
            let Some(f) = self.file_of(r.node) else { continue };
            if self.is_test(r.node) {
                tests.insert(f);
            }
            if files.insert(f) {
                if let Some(m) = self.arch.modules.get(self.arch.module_of[f as usize] as usize) {
                    *modules.entry(&m.dir).or_default() += 1;
                }
            }
        }
        let mut modules: Vec<ModuleCount> = modules.into_iter().map(|(dir, files)| ModuleCount { dir: dir.to_string(), files }).collect();
        modules.sort_by_key(|m| std::cmp::Reverse(m.files));
        Impact {
            node: self.info(node),
            depth,
            direct: reached.iter().filter(|r| r.depth == 1).count(),
            total: reached.len(),
            files: files.len(),
            modules,
            tests: tests.len(),
            items: reached
                .iter()
                .take(limit)
                .map(|r| ImpactItem { node: self.info(r.node), depth: r.depth, line: r.line, approximate: r.approximate })
                .collect(),
        }
    }

    fn symbol_impact(&self, node: u32, depth: u32) -> Vec<Reached> {
        let start = self.parts(node);
        let mut seen: HashSet<u32> = start.iter().copied().collect();
        let mut queue: VecDeque<(u32, u32, bool)> = start.into_iter().map(|n| (n, 0, false)).collect();
        let mut out = Vec::new();
        while let Some((n, d, guessed)) = queue.pop_front() {
            if d == depth {
                continue;
            }
            for e in self.inc.of(n).iter().filter(|e| e.kind != EdgeKind::Contains) {
                if seen.insert(e.to) {
                    let approximate = guessed || e.approximate;
                    out.push(Reached { node: e.to, depth: d + 1, line: e.line, approximate });
                    // Code outside any function marks the file, not all who import it.
                    if matches!(self.place(e.to), Place::Symbol(..)) {
                        queue.push_back((e.to, d + 1, approximate));
                    }
                }
            }
        }
        out
    }

    fn file_impact(&self, start: &[u32], depth: u32) -> Vec<Reached> {
        let mut seen: HashSet<u32> = start.iter().copied().collect();
        let mut queue: VecDeque<(u32, u32)> = start.iter().map(|&f| (f, 0)).collect();
        let mut out = Vec::new();
        while let Some((f, d)) = queue.pop_front() {
            if d == depth {
                continue;
            }
            for &by in &self.used_by[f as usize] {
                if seen.insert(by) {
                    let line = self.out.of(self.file_node(by)).iter().find(|e| e.to == self.file_node(f)).map_or(1, |e| e.line);
                    out.push(Reached { node: self.file_node(by), depth: d + 1, line, approximate: false });
                    queue.push_back((by, d + 1));
                }
            }
        }
        out
    }

    /// Tests that exercise `node`, nearest first: its own inline tests, tests
    /// that call or import it, then tests that reach it through other files.
    pub fn tests(&self, node: u32, limit: usize) -> TestsResult {
        let mut items: Vec<TestItem> = Vec::new();
        let mut seen: HashSet<u32> = HashSet::new();
        let parts = self.parts(node);
        let own: HashSet<u32> = parts.iter().filter_map(|&p| self.file_of(p)).collect();
        for &p in &parts {
            for e in self.inc.of(p).iter().filter(|e| e.kind == EdgeKind::Tests) {
                let Place::Symbol(f, _) = self.place(e.to) else { continue };
                if !is_test_file(&self.index.file(f).rel) && seen.insert(e.to) {
                    let how = if own.contains(&f) { "inline" } else { "direct" };
                    items.push(TestItem { node: self.info(e.to), how, depth: 1 });
                }
            }
        }
        // Test files by distance; a symbol starts from the tests that name it.
        let mut queue: VecDeque<(u32, u32)> = VecDeque::new();
        let mut files: HashSet<u32> = HashSet::new();
        let mut reach = |f: u32, depth: u32, items: &mut Vec<TestItem>, queue: &mut VecDeque<(u32, u32)>| {
            if !files.insert(f) {
                return;
            }
            let n = self.file_node(f);
            if self.is_test(n) {
                items.push(TestItem { node: self.info(n), how: if depth == 1 { "direct" } else { "indirect" }, depth });
            } else {
                queue.push_back((f, depth));
            }
        };
        match self.place(node) {
            Place::Symbol(..) => {
                for r in self.symbol_impact(node, TEST_DEPTH) {
                    if let Some(f) = self.file_of(r.node).filter(|&f| is_test_file(&self.index.file(f).rel)) {
                        reach(f, r.depth, &mut items, &mut queue);
                    }
                }
            }
            _ => {
                for &f in &own {
                    if !self.is_test(self.file_node(f)) {
                        reach(f, 0, &mut items, &mut queue);
                    }
                }
                while let Some((f, depth)) = queue.pop_front() {
                    if depth < TEST_DEPTH {
                        for &by in &self.used_by[f as usize] {
                            reach(by, depth + 1, &mut items, &mut queue);
                        }
                    }
                }
            }
        }
        items.sort_by(|a, b| (a.depth, a.how != "inline", &a.node.rel, a.node.line).cmp(&(b.depth, b.how != "inline", &b.node.rel, b.node.line)));
        let total = items.len();
        let direct = items.iter().filter(|i| i.depth == 1).count();
        items.truncate(limit);
        TestsResult { node: self.info(node), total, direct, items }
    }

    /// Symbols of `files` the rest of the project leans on most, types first on a tie.
    pub fn key_symbols(&self, files: &[u32], limit: usize) -> Vec<NodeInfo> {
        let mut ranked: Vec<(usize, bool, u32)> = Vec::new();
        for &f in files {
            let file = self.index.file(f);
            if is_test_file(&file.rel) {
                continue;
            }
            for (i, (_, d)) in self.links[f as usize].nodes.iter().enumerate() {
                let def = &file.facts.defs[*d as usize];
                if !def.exported || def.test || def.container != NONE {
                    continue;
                }
                let node = self.symbols[f as usize] + i as u32;
                let users: HashSet<Option<u32>> = self.inc.of(node).iter().filter(|e| !e.approximate).map(|e| self.file_of(e.to)).collect();
                ranked.push((users.len(), def.kind.is_type(), node));
            }
        }
        ranked.sort_by(|a, b| (b.0, b.1, a.2).cmp(&(a.0, a.1, b.2)));
        ranked.into_iter().take(limit).map(|(.., n)| self.info(n)).collect()
    }

    /// How many project files depend on `f`.
    pub fn users(&self, f: u32) -> usize {
        self.used_by[f as usize].len()
    }

    /// The files a module owns (nested modules own theirs), or all under a plain folder.
    pub fn members(&self, dir: &str) -> Vec<u32> {
        let module = self.arch.modules.iter().position(|m| m.dir == dir && !dir.is_empty());
        let own = |f: &u32| module.is_none_or(|m| self.arch.module_of[*f as usize] == m as u32);
        self.files_under(dir).filter(own).collect()
    }

    /// (module or folder, files) that `files` use, or that use them.
    pub fn connected(&self, files: &[u32], incoming: bool) -> Vec<(String, u32)> {
        let mut groups = BTreeMap::new();
        self.dir_links(files, &mut groups);
        let mut out: Vec<(String, u32)> = groups
            .remove(&(EdgeKind::Imports, incoming))
            .unwrap_or_default()
            .into_iter()
            .filter(|n| n.node.kind != NodeKind::Dependency)
            .map(|n| (n.node.rel, n.files))
            .collect();
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        out
    }

    pub fn is_dir(&self, dir: &str) -> bool {
        self.dir_node(dir).is_some()
    }

    pub fn child_dirs(&self, dir: &str) -> Vec<&str> {
        self.dirs.iter().map(String::as_str).filter(|d| !d.is_empty() && *d != dir && under(d, dir) && dir_of(d) == dir).collect()
    }

    pub fn run(&self, op: Op, node: &str, to: Option<&str>, depth: Option<u32>, limit: Option<usize>) -> Result<Answer, String> {
        let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        Ok(match op {
            Op::Search => Answer::Search { items: self.search(node, limit) },
            Op::Neighbors => Answer::Neighbors(self.neighbors(self.resolve(node)?, limit)),
            Op::Path => Answer::Path(self.path(self.resolve(node)?, self.resolve(to.ok_or("a path needs a second node (`to`)")?)?)),
            Op::Impact => {
                let depth = depth.unwrap_or(DEFAULT_IMPACT_DEPTH).clamp(1, MAX_IMPACT_DEPTH);
                Answer::Impact(self.impact(self.resolve(node)?, depth, limit))
            }
            Op::Tests => Answer::Tests(self.tests(self.resolve(node)?, limit)),
        })
    }
}

fn spelling(eco: &str, name: &str) -> String {
    match eco {
        "cargo" | "python" => name.to_lowercase().replace('-', "_"),
        _ => name.to_string(),
    }
}

// ---------- Answers ----------

#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    Search,
    Neighbors,
    Path,
    Impact,
    Tests,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NodeInfo {
    /// Stable across updates while the thing keeps its path and name.
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    /// Path from the root; empty for the project and third-party dependencies.
    pub rel: String,
    /// 1-based line of a symbol's definition.
    pub line: u32,
    pub symbol_kind: Option<Kind>,
    pub layer: Option<Layer>,
    pub module: Option<String>,
    pub test: bool,
    pub entry: bool,
}

#[derive(Serialize, Debug)]
pub struct Neighbor {
    pub node: NodeInfo,
    /// Line of the import or reference, in the file the edge starts from.
    pub line: u32,
    /// For directories: how many files make the link.
    pub files: u32,
    pub approximate: bool,
}

#[derive(Serialize, Debug)]
pub struct NeighborGroup {
    pub kind: EdgeKind,
    pub label: &'static str,
    pub incoming: bool,
    pub total: usize,
    pub items: Vec<Neighbor>,
}

#[derive(Serialize, Debug)]
pub struct Neighbors {
    pub node: NodeInfo,
    pub groups: Vec<NeighborGroup>,
}

#[derive(Serialize, Debug)]
pub struct PathStep {
    pub from: NodeInfo,
    pub to: NodeInfo,
    pub label: &'static str,
    pub line: u32,
    pub incoming: bool,
    pub approximate: bool,
}

#[derive(Serialize, Debug)]
pub struct PathResult {
    pub from: NodeInfo,
    pub to: NodeInfo,
    /// One is part of the other.
    pub overlap: bool,
    pub found: bool,
    /// No path follows dependencies one way; this one turns around on the way.
    pub undirected: bool,
    pub steps: Vec<PathStep>,
}

#[derive(Serialize, Debug)]
pub struct ImpactItem {
    pub node: NodeInfo,
    pub depth: u32,
    pub line: u32,
    /// Reached through at least one link matched by name only.
    pub approximate: bool,
}

#[derive(Serialize, Debug)]
pub struct ModuleCount {
    pub dir: String,
    pub files: u32,
}

#[derive(Serialize, Debug)]
pub struct Impact {
    pub node: NodeInfo,
    pub depth: u32,
    pub direct: usize,
    pub total: usize,
    pub files: usize,
    pub modules: Vec<ModuleCount>,
    /// Test files among them.
    pub tests: usize,
    pub items: Vec<ImpactItem>,
}

#[derive(Serialize, Debug)]
pub struct TestItem {
    pub node: NodeInfo,
    /// "inline" | "direct" | "indirect"
    pub how: &'static str,
    pub depth: u32,
}

#[derive(Serialize, Debug)]
pub struct TestsResult {
    pub node: NodeInfo,
    pub total: usize,
    pub direct: usize,
    pub items: Vec<TestItem>,
}

#[derive(Serialize, Debug)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Answer {
    Search { items: Vec<NodeInfo> },
    Neighbors(Neighbors),
    Path(PathResult),
    Impact(Impact),
    Tests(TestsResult),
}

fn line_of(n: &NodeInfo) -> String {
    let what = match (n.kind, n.symbol_kind) {
        (_, Some(kind)) => format!("{kind:?}").to_lowercase(),
        (kind, None) => format!("{kind:?}").to_lowercase(),
    };
    match n.kind {
        NodeKind::Symbol => format!("{what} {}  {}:{}", n.name, n.rel, n.line),
        NodeKind::Dependency | NodeKind::Project => format!("{what} {}", n.name),
        _ => format!("{what} {}{}", n.rel, if n.entry { "  (entry point)" } else { "" }),
    }
}

impl Answer {
    /// Compact lines for the agent.
    pub fn text(&self) -> String {
        let guess = |approximate: bool| if approximate { "  ~approximate" } else { "" };
        let mut out: Vec<String> = Vec::new();
        match self {
            Answer::Search { items } if items.is_empty() => out.push("No matches.".into()),
            Answer::Search { items } => out.extend(items.iter().map(|n| format!("{}  [{}]", line_of(n), n.id))),
            Answer::Neighbors(r) => {
                out.push(line_of(&r.node));
                for g in &r.groups {
                    let more = if g.total > g.items.len() { format!(", first {}", g.items.len()) } else { String::new() };
                    out.push(format!("{} ({}{more}):", g.label, g.total));
                    out.extend(g.items.iter().map(|i| {
                        let files = if i.files > 0 { format!("  ({} files)", i.files) } else { String::new() };
                        format!("  {}{files}{}", line_of(&i.node), guess(i.approximate))
                    }));
                }
            }
            Answer::Path(r) if r.overlap => out.push("One of them is part of the other.".into()),
            Answer::Path(r) if !r.found => out.push("They are not connected.".into()),
            Answer::Path(r) => {
                if r.undirected {
                    out.push("No one-way dependency path; this one changes direction:".into());
                }
                out.push(line_of(&r.steps[0].from));
                out.extend(r.steps.iter().map(|s| format!("  {} {}{}", s.label, line_of(&s.to), guess(s.approximate))));
            }
            Answer::Impact(r) => {
                out.push(format!(
                    "Changing {} can affect {} place(s), {} directly, in {} file(s) ({} test file(s)), up to {} step(s) away.",
                    line_of(&r.node), r.total, r.direct, r.files, r.tests, r.depth
                ));
                if !r.modules.is_empty() {
                    let modules: Vec<String> = r.modules.iter().take(12).map(|m| format!("{} ({})", m.dir, m.files)).collect();
                    out.push(format!("Modules: {}", modules.join(", ")));
                }
                out.extend(r.items.iter().map(|i| format!("  {}: {}{}", i.depth, line_of(&i.node), guess(i.approximate))));
                if r.total > r.items.len() {
                    out.push(format!("  … {} more", r.total - r.items.len()));
                }
            }
            Answer::Tests(r) => {
                out.push(format!("{} test(s) reach {}, {} directly.", r.total, line_of(&r.node), r.direct));
                out.extend(r.items.iter().map(|i| format!("  {}: {}", i.how, line_of(&i.node))));
            }
        }
        out.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::code_intel::index::{build, update, Buffers, Update};
    use crate::modules::code_intel::summary;

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A web app and a Rust service in one repository.
    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        write(
            r,
            "package.json",
            r#"{ "name": "shop", "description": "A small shop", "packageManager": "pnpm@9",
                 "dependencies": { "react": "^19", "axios": "git+https://user:SYNTHETIC_SECRET@example.com/axios.git", "@shop/kit": "workspace:*" },
                 "devDependencies": { "vitest": "1", "typescript": "5" } }"#,
        );
        write(r, "pnpm-workspace.yaml", "packages:\n  - \"packages/*\"\n");
        write(r, "vite.config.ts", "export default {};\n");
        write(r, "index.html", "<script type=\"module\" src=\"/src/main.tsx\"></script>\n");
        write(r, "src/main.tsx", "import { Cart } from './components/Cart';\nexport const root = <Cart />;\n");
        write(
            r,
            "src/components/Cart.tsx",
            "import { useState } from 'react';\nimport { total } from '../lib/price';\nimport { Button } from '@shop/kit';\nexport function Cart() {\n  useState(0);\n  total([]);\n  return <Button />;\n}\n",
        );
        write(r, "src/lib/price.ts", "import type { Item } from './types';\nexport function total(items: Item[]) {\n  return round(items.length);\n}\nexport function round(n: number) { return n; }\n");
        write(r, "src/lib/types.ts", "export interface Item { price: number }\n");
        write(r, "src/lib/price.test.ts", "import { total } from './price';\nimport { it } from 'vitest';\nit('adds', () => { total([]); });\n");
        write(r, "src/api/client.ts", "import axios from 'axios';\nimport type { Item } from '../lib/types';\nexport function load(): Item[] { return axios.get('/'); }\n");
        write(r, "packages/kit/package.json", r#"{ "name": "@shop/kit", "main": "index.tsx", "dependencies": { "react": "19" } }"#);
        write(r, "packages/kit/index.tsx", "import React from 'react';\nexport function Button() { return <b />; }\n");
        write(r, "server/Cargo.toml", "[package]\nname = \"shop-server\"\n[dependencies]\naxum = \"0.8\"\n[workspace]\nmembers = [\"crates/*\"]\n");
        write(r, "server/src/main.rs", "mod store;\nuse axum::Router;\nfn main() {\n    store::open();\n}\n");
        write(
            r,
            "server/src/store.rs",
            "pub struct Store;\nimpl Store {\n    pub fn save(&self) {}\n}\npub fn open() -> Store {\n    Store.save();\n    Store\n}\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn opens() {\n        open();\n    }\n}\n",
        );
        write(r, "server/crates/proto/Cargo.toml", "[package]\nname = \"shop-proto\"\n");
        write(r, "server/crates/proto/src/lib.rs", "pub struct Message;\n");
        write(r, ".env", "TOKEN=SYNTHETIC_SECRET\n");
        write(r, "src/.env.local", "TOKEN=SYNTHETIC_SECRET\n");
        write(r, "src/server.pem", "SYNTHETIC_SECRET\n");
        dir
    }

    fn graph(dir: &tempfile::TempDir) -> Graph {
        let root = std::fs::canonicalize(dir.path()).unwrap();
        Graph::build(Arc::new(build(&root, None, &Buffers::default())), None, None)
    }

    fn group<'a>(n: &'a Neighbors, kind: EdgeKind, incoming: bool) -> Vec<&'a str> {
        n.groups
            .iter()
            .filter(|g| g.kind == kind && g.incoming == incoming)
            .flat_map(|g| g.items.iter().map(|i| i.node.id.as_str()))
            .collect()
    }

    #[test]
    fn detects_the_architecture_from_manifests_folders_and_imports() {
        let dir = fixture();
        let g = graph(&dir);
        let a = &g.arch;
        assert_eq!((a.name.as_str(), a.description.as_deref()), ("shop", Some("A small shop")));
        assert_eq!(a.languages[0].name, "TypeScript");
        let names = |list: &[arch::Tech]| list.iter().map(|t| t.name.clone()).collect::<Vec<_>>();
        for f in ["React", "Axum", "Vitest"] {
            assert!(names(&a.frameworks).contains(&f.to_string()), "{f} in {:?}", a.frameworks);
        }
        for b in ["pnpm", "Vite", "Cargo"] {
            assert!(names(&a.build_systems).contains(&b.to_string()), "{b} in {:?}", a.build_systems);
        }
        let workspace = |kind: &str| a.workspaces.iter().find(|w| w.kind == kind).map(|w| w.members.clone());
        assert_eq!(workspace("pnpm workspace"), Some(vec!["".into(), "packages/kit".into()]));
        assert_eq!(workspace("Cargo workspace"), Some(vec!["server".into(), "server/crates/proto".into()]));
        let shop = a.packages.iter().find(|p| p.name == "shop").unwrap();
        assert_eq!(shop.depends_on, ["packages/kit"]);
        let entries: Vec<(&str, &str)> = a.entry_points.iter().map(|e| (e.rel.as_str(), e.kind)).collect();
        assert!(entries.contains(&("src/main.tsx", "web page script")), "{entries:?}");
        assert!(entries.contains(&("server/src/main.rs", "binary")), "{entries:?}");
        assert!(entries.contains(&("packages/kit/index.tsx", "library")), "{entries:?}");
        let layer = |dir: &str| a.modules.iter().find(|m| m.dir == dir).map(|m| m.layer);
        assert_eq!(layer("src/components"), Some(Layer::Ui), "{:?}", a.modules);
        assert_eq!(layer("src/api"), Some(Layer::Network));
        assert_eq!(layer("src/lib"), Some(Layer::Core));
        assert!(a.links.iter().any(|l| l.from == "src/components" && l.to == "src/lib" && l.files == 1), "{:?}", a.links);
        assert!(a.configs.iter().any(|c| c.rel == "vite.config.ts" && c.kind == "build"));
        let styles: Vec<&str> = a.tests.locations.iter().map(|l| l.style).collect();
        assert!(styles.contains(&"inline") && styles.contains(&"beside the code"), "{:?}", a.tests);
    }

    #[test]
    fn answers_neighbors_paths_impact_and_tests() {
        let dir = fixture();
        let g = graph(&dir);
        let n = |text: &str| g.resolve(text).unwrap();

        let cart = g.neighbors(n("src/components/Cart.tsx"), 50);
        assert_eq!(group(&cart, EdgeKind::Contains, true), ["dir:src/components"]);
        assert!(group(&cart, EdgeKind::Imports, false).contains(&"file:src/lib/price.ts"), "{cart:?}");
        assert!(group(&cart, EdgeKind::Imports, false).contains(&"dep:npm:react"), "{cart:?}");
        assert_eq!(group(&cart, EdgeKind::Imports, true), ["file:src/main.tsx"]);
        let total = g.neighbors(n("total"), 50);
        assert_eq!(group(&total, EdgeKind::Calls, true), ["sym:src/components/Cart.tsx#Cart"], "{total:?}");
        assert_eq!(group(&total, EdgeKind::Calls, false), ["sym:src/lib/price.ts#round"]);
        assert_eq!(group(&total, EdgeKind::Tests, true), ["file:src/lib/price.test.ts"]);
        // A folder's links are its files', named by module.
        let lib = g.neighbors(n("src/lib"), 50);
        assert_eq!(lib.node.kind, NodeKind::Module);
        assert_eq!(group(&lib, EdgeKind::Imports, true), ["dir:src/api", "dir:src/components"]);
        let kit = g.neighbors(n("packages/kit"), 50);
        assert_eq!(group(&kit, EdgeKind::DependsOn, true), ["dir:"]);

        let path = g.path(n("src/main.tsx"), n("round"));
        let labels: Vec<(&str, &str)> = path.steps.iter().map(|s| (s.label, s.to.name.as_str())).collect();
        assert!(path.found && !path.undirected, "{labels:?}");
        assert_eq!(labels.last().unwrap().1, "round");
        assert!(g.path(n("round"), n("src/main.tsx")).undirected);
        assert!(!g.path(n("src/main.tsx"), n("server/crates/proto")).found);
        assert!(g.path(n("src/lib"), n("round")).overlap);

        let types = g.impact(n("src/lib/types.ts"), 3, 50);
        let reached: Vec<(&str, u32)> = types.items.iter().map(|i| (i.node.rel.as_str(), i.depth)).collect();
        assert!(reached.contains(&("src/lib/price.ts", 1)) && reached.contains(&("src/main.tsx", 3)), "{reached:?}");
        assert_eq!(g.impact(n("src/lib/types.ts"), 1, 50).total, 2);
        let round = g.impact(n("round"), 3, 50);
        assert!(round.items.iter().any(|i| i.node.name == "Cart" && i.depth == 2), "{round:?}");

        let tests = g.tests(n("src/lib/price.ts"), 50);
        assert_eq!((tests.items[0].node.rel.as_str(), tests.items[0].how), ("src/lib/price.test.ts", "direct"));
        let types = g.tests(n("src/lib/types.ts"), 50);
        assert_eq!((types.items[0].node.rel.as_str(), types.items[0].how), ("src/lib/price.test.ts", "indirect"));
        let store = g.tests(n("server/src/store.rs"), 50);
        assert_eq!((store.items[0].node.name.as_str(), store.items[0].how), ("opens", "inline"), "{store:?}");

        assert_eq!(g.search("Cart", 5)[0].name, "Cart");
        assert_eq!(g.resolve("Store::save").unwrap(), n("sym:server/src/store.rs#Store.save"));
        assert!(g.resolve("nothing-here").is_err());
        let text = g.run(Op::Tests, "src/lib/price.ts", None, None, None).unwrap().text();
        assert!(text.contains("direct: test src/lib/price.test.ts"), "{text}");
    }

    #[test]
    fn secret_files_and_manifest_credentials_never_enter_the_graph() {
        let dir = fixture();
        let g = graph(&dir);
        let everything: Vec<NodeInfo> = (0..g.node_count() as u32).map(|n| g.info(n)).collect();
        let dump = format!("{}{everything:?}", serde_json::to_string(&g.arch).unwrap());
        assert!(!dump.contains("SYNTHETIC_SECRET"));
        assert!(!dump.contains(".env") && !dump.contains(".pem"));
        assert!(everything.iter().any(|n| n.id == "dep:npm:axios"));
    }

    /// Everything a query can see, in an order that does not depend on node numbers.
    fn shape(g: &Graph) -> Vec<String> {
        let mut out: Vec<String> = (0..g.node_count() as u32)
            .flat_map(|n| {
                let from = g.info(n).id;
                g.out.of(n).iter().map(move |e| format!("{from} {:?} {} {} {}", e.kind, g.info(e.to).id, e.line, e.approximate)).collect::<Vec<_>>()
            })
            .collect();
        out.sort();
        out
    }

    #[test]
    fn an_incremental_update_equals_a_fresh_build() {
        let dir = fixture();
        let none = Buffers::default();
        let mut g = graph(&dir);
        // (edits, most files that may be linked again)
        let steps: [(&[(&str, &str)], &[&str], usize); 8] = [
            // A body edit: one file.
            (&[("src/lib/price.ts", "import type { Item } from './types';\nexport function total(items: Item[]) {\n  return 1 + round(items.length);\n}\nexport function round(n: number) { return n; }\n")], &["src/lib"], 1),
            // Definitions move and one is added; callers of `total` keep pointing at it.
            (&[("src/lib/price.ts", "export const first = 1;\nexport function round(n: number) { return n; }\nexport function total(items: unknown[]) {\n  return round(items.length);\n}\n")], &["src/lib"], 4),
            // A definition disappears.
            (&[("src/lib/price.ts", "export function round(n: number) { return n; }\n")], &["src/lib"], 4),
            // It comes back from elsewhere, through a renaming re-export.
            (
                &[
                    ("src/lib/sum.ts", "export function add(n: unknown[]) { return n.length; }\n"),
                    ("src/lib/price.ts", "export { add as total } from './sum';\nexport function round(n: number) { return n; }\n"),
                ],
                &["src/lib"],
                6,
            ),
            // Only the original name changes.
            (&[("src/lib/sum.ts", "export const add = 1;\nexport function plus() { return add; }\n")], &["src/lib"], 6),
            // A glob re-export makes a new name visible.
            (
                &[
                    ("src/lib/all.ts", "export * from './sum';\n"),
                    ("src/api/client.ts", "import { plus } from '../lib/all';\nexport function load() { return plus(); }\n"),
                ],
                &["src/lib", "src/api"],
                99,
            ),
            // A Rust method is renamed.
            (&[("server/src/store.rs", "pub struct Store;\nimpl Store {\n    pub fn write(&self) {}\n}\npub fn open() -> Store {\n    Store.write();\n    Store\n}\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn opens() {\n        open();\n    }\n}\n")], &["server/src"], 3),
            // A glob import goes away: what it showed is unknown, so everything is linked again.
            (&[("server/src/store.rs", "pub struct Store;\npub fn open() -> Store {\n    Store\n}\n")], &["server/src"], 99),
        ];
        for (i, (edits, touched, most)) in steps.iter().enumerate() {
            std::thread::sleep(std::time::Duration::from_millis(20));
            edits.iter().for_each(|(rel, text)| write(dir.path(), rel, text));
            let touched = touched.iter().map(|d| d.to_string()).collect();
            let Update::Changed(next) = update(&g.index, &touched, &none) else { panic!("step {i} changes the index") };
            let next = Arc::new(next);
            let updated = Graph::build(Arc::clone(&next), Some(&g), None);
            let fresh = Graph::build(next, None, None);
            assert_eq!(shape(&updated), shape(&fresh), "step {i}");
            assert_eq!(updated.arch, fresh.arch, "step {i}");
            assert!(updated.relinked <= *most, "step {i} linked {} files again", updated.relinked);
            g = updated;
        }
    }

    #[test]
    fn the_saved_graph_is_reused_and_damage_is_ignored() {
        let dir = fixture();
        let g = graph(&dir);
        let cache = tempfile::tempdir().unwrap();
        let path = cache.path().join("x.graph");
        g.save_to(&path).unwrap();
        let saved = load_from(&path, &g.index.root).expect("loads");
        let again = Graph::build(Arc::clone(&g.index), None, Some(&saved));
        assert_eq!(again.relinked, 0);
        assert_eq!(shape(&again), shape(&g));

        // A change made while the app was closed.
        std::thread::sleep(std::time::Duration::from_millis(20));
        write(dir.path(), "src/lib/price.ts", "export function total() {}\n");
        let next = Arc::new(build(&g.index.root, Some(&g.index), &Buffers::default()));
        let caught_up = Graph::build(Arc::clone(&next), None, Some(&saved));
        assert!((1..next.files.len()).contains(&caught_up.relinked), "{}", caught_up.relinked);
        assert_eq!(shape(&caught_up), shape(&Graph::build(next, None, None)));

        assert!(load_from(&path, cache.path()).is_none(), "another project's graph");
        std::fs::write(&path, b"junk").unwrap();
        assert!(load_from(&path, &g.index.root).is_none());
    }

    /// `cargo test --release graph_on_a_real_project -- --ignored --nocapture` with MAURF_GRAPH_ROOT set.
    #[test]
    #[ignore]
    fn graph_on_a_real_project() {
        let root = std::fs::canonicalize(std::env::var("MAURF_GRAPH_ROOT").expect("MAURF_GRAPH_ROOT")).unwrap();
        let time = |label: &str, from: std::time::Instant| eprintln!("{label}: {:?}", from.elapsed());
        let t = std::time::Instant::now();
        let index = Arc::new(build(&root, None, &Buffers::default()));
        time("index", t);
        let t = std::time::Instant::now();
        let g = Graph::build(Arc::clone(&index), None, None);
        time("graph", t);
        eprintln!("{} files, {} nodes, {} edges", index.files.len(), g.node_count(), g.edge_count());
        let t = std::time::Instant::now();
        let again = Graph::build(Arc::clone(&index), Some(&g), None);
        time("unchanged rebuild", t);
        assert_eq!(again.relinked, 0);
        let path = tempfile::tempdir().unwrap().path().join("g");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let t = std::time::Instant::now();
        g.save_to(&path).unwrap();
        time("save", t);
        eprintln!("saved {} KB", std::fs::metadata(&path).unwrap().len() / 1024);
        let t = std::time::Instant::now();
        g.search("config", 50);
        time("search", t);
        let a = &g.arch;
        eprintln!("{} {:?}\n{:?}\n{:?}", a.name, a.languages, a.frameworks.iter().map(|t| &t.name).collect::<Vec<_>>(), a.build_systems);
        eprintln!("{:#?}\n{:#?}", a.workspaces, a.entry_points);
        for m in &a.modules {
            eprintln!("{:8?} {:4} {}  {:?}", m.layer, m.files, m.dir, m.why);
        }
        eprintln!("{:#?}", a.tests);
        let none = summary::Cache::default();
        let t = std::time::Instant::now();
        let view = summary::view(&g, &none, "").unwrap();
        time("project summary view", t);
        eprintln!("{}\n{:?}", view.text, view.pending);
        if let Ok(node) = std::env::var("MAURF_GRAPH_NODE") {
            let scope = dir_of(&g.info(g.resolve(&node).unwrap()).rel).to_string();
            eprintln!("--- prompt\n{}", summary::plan(&g, &none, Some(&scope)).unwrap()[0].prompt);
            for op in [Op::Neighbors, Op::Impact, Op::Tests] {
                eprintln!("--- {op:?}\n{}", g.run(op, &node, None, None, Some(25)).map_or_else(|e| e, |a| a.text()));
            }
        }
    }
}
