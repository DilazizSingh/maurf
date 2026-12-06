//! Symbol resolution and the queries built on it. Resolution is static and
//! name-based: a link found through a local definition, an import or a known
//! qualifier is exact; one that only matches by name is approximate.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::index::{dir_of, Index, Target};
use super::parse::{Binding, Def, Facts, Kind, Lang, RefKind, RelKind, NONE};

const MAX_DEPTH: usize = 4;
const MAX_CANDIDATES: usize = 64;
const MAX_ISSUES: usize = 3_000;
const MAX_CYCLES: usize = 200;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Sym {
    pub file: u32,
    pub def: u32,
}

#[derive(Clone, Debug, Default)]
pub struct Resolution {
    pub syms: Vec<Sym>,
    pub exact: bool,
}

impl Resolution {
    fn exact(syms: Vec<Sym>) -> Self {
        Resolution { syms, exact: true }
    }
}

enum Bound {
    Items(Vec<Sym>),
    Namespace(Vec<u32>),
    External,
    Missing,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Definition,
    References,
    Callers,
    Callees,
    Implementations,
    Members,
    Impact,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SymbolInfo {
    pub name: String,
    pub kind: Kind,
    pub container: Option<String>,
    pub rel: String,
    pub line: u32,
    pub exported: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    /// 1-based.
    pub line: u32,
    pub col: u32,
    pub preview: String,
    pub kind: &'static str,
    pub approximate: bool,
    pub context: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileGroup {
    pub path: String,
    pub rel: String,
    pub hits: Vec<Hit>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub mode: Mode,
    pub symbol: String,
    pub targets: Vec<SymbolInfo>,
    /// The target was found only by name, not through scope or imports.
    pub ambiguous: bool,
    pub groups: Vec<FileGroup>,
    pub total: usize,
    pub approximate: usize,
    pub truncated: bool,
    /// Answered from the previous index while an update was still running.
    pub stale: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub kind: &'static str,
    pub rel: String,
    pub line: u32,
    pub message: String,
    pub approximate: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Cycle {
    /// Files in import order; the last imports the first.
    pub rels: Vec<String>,
    pub line: u32,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub issues: Vec<Issue>,
    pub cycles: Vec<Cycle>,
    pub truncated: bool,
}

/// One query's resolver: memoizes the project-wide name scans.
pub struct Resolver<'a> {
    pub ix: &'a Index,
    names: Option<&'a Names<'a>>,
    fallback: RefCell<HashMap<(String, bool), Vec<Sym>>>,
    owned: RefCell<HashMap<(String, String, Lang), Vec<Sym>>>,
}

/// Every definition by name, built once for work that resolves whole files:
/// a single query scans the files instead.
pub struct Names<'a> {
    top: HashMap<&'a str, Vec<Sym>>,
    members: HashMap<&'a str, Vec<Sym>>,
    /// By (owning type, name).
    owned: HashMap<(&'a str, &'a str), Vec<Sym>>,
}

impl<'a> Names<'a> {
    pub fn new(ix: &'a Index) -> Self {
        let mut names = Names { top: HashMap::new(), members: HashMap::new(), owned: HashMap::new() };
        for (f, file) in ix.files.iter().enumerate() {
            let facts = &file.facts;
            for (i, d) in facts.defs.iter().enumerate() {
                let (sym, name) = (Sym { file: f as u32, def: i as u32 }, facts.name(d.name));
                let same_name = if d.container == NONE {
                    names.top.entry(name).or_default()
                } else {
                    names.owned.entry((facts.name(d.container), name)).or_default().push(sym);
                    names.members.entry(name).or_default()
                };
                if same_name.len() < MAX_CANDIDATES {
                    same_name.push(sym);
                }
            }
        }
        names
    }
}

fn container_of<'f>(facts: &'f Facts, def: &Def) -> Option<&'f str> {
    facts.opt(def.container)
}

fn same_family(a: Lang, b: Lang) -> bool {
    a.family() == b.family()
}

pub fn is_test_file(rel: &str) -> bool {
    let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    dir.split('/').any(|d| matches!(d, "tests" | "test" | "__tests__" | "e2e" | "spec"))
        || name.contains(".test.")
        || name.contains(".spec.")
        || name.contains(".cy.")
        || name.ends_with("_test.go")
        || name.ends_with("_test.py")
        || name.starts_with("test_")
        || name.ends_with("_tests.rs")
        || matches!(name, "tests.rs" | "conftest.py")
}

impl<'a> Resolver<'a> {
    pub fn new(ix: &'a Index) -> Self {
        Resolver { ix, names: None, fallback: RefCell::new(HashMap::new()), owned: RefCell::new(HashMap::new()) }
    }

    pub fn with_names(ix: &'a Index, names: &'a Names<'a>) -> Self {
        Resolver { names: Some(names), ..Resolver::new(ix) }
    }

    fn facts(&self, f: u32) -> &'a Facts {
        &self.ix.file(f).facts
    }

    pub fn def(&self, s: Sym) -> &'a Def {
        &self.facts(s.file).defs[s.def as usize]
    }

    /// Every definition named `name`: top-level ones, or members when `members`.
    pub fn by_name(&self, name: &str, members: bool) -> Vec<Sym> {
        if let Some(names) = self.names {
            return if members { &names.members } else { &names.top }.get(name).cloned().unwrap_or_default();
        }
        let key = (name.to_string(), members);
        if let Some(hit) = self.fallback.borrow().get(&key) {
            return hit.clone();
        }
        let mut out = Vec::new();
        for (f, file) in self.ix.files.iter().enumerate() {
            let Some(id) = file.facts.id(name) else { continue };
            for (i, d) in file.facts.defs.iter().enumerate() {
                if d.name == id && (d.container != NONE) == members {
                    out.push(Sym { file: f as u32, def: i as u32 });
                }
            }
            if out.len() >= MAX_CANDIDATES {
                break;
            }
        }
        self.fallback.borrow_mut().insert(key, out.clone());
        out
    }

    /// Members named `name` of types named `ty`, in files of `lang`'s family.
    fn members(&self, ty: &str, name: &str, lang: Lang) -> Vec<Sym> {
        if let Some(names) = self.names {
            let mut own = names.owned.get(&(ty, name)).cloned().unwrap_or_default();
            own.retain(|s| same_family(self.ix.file(s.file).lang, lang));
            return own;
        }
        let key = (ty.to_string(), name.to_string(), lang.family());
        if let Some(hit) = self.owned.borrow().get(&key) {
            return hit.clone();
        }
        let mut out = Vec::new();
        for (f, file) in self.ix.files.iter().enumerate() {
            if !same_family(file.lang, lang) {
                continue;
            }
            let (Some(t), Some(n)) = (file.facts.id(ty), file.facts.id(name)) else { continue };
            for (i, d) in file.facts.defs.iter().enumerate() {
                if d.name == n && d.container == t {
                    out.push(Sym { file: f as u32, def: i as u32 });
                }
            }
        }
        self.owned.borrow_mut().insert(key, out.clone());
        out
    }

    /// Top-level definitions named `name` in `files`, following bindings,
    /// re-exports and globs; a module name yields its files as a namespace.
    fn lookup(&self, files: &[u32], name: &str, depth: usize) -> Bound {
        let mut items = Vec::new();
        let mut namespace = Vec::new();
        for &t in files {
            let facts = self.facts(t);
            let name = if name == "default" && facts.default_export != NONE {
                facts.name(facts.default_export)
            } else {
                name
            };
            let Some(id) = facts.id(name) else { continue };
            let before = items.len();
            for (i, d) in facts.defs.iter().enumerate() {
                if d.name != id || d.container != NONE {
                    continue;
                }
                if d.kind == Kind::Module {
                    let decl = facts.imports.iter().position(|imp| imp.decl && &*imp.module == name);
                    if let Some(k) = decl {
                        namespace.extend_from_slice(self.ix.resolved[t as usize][k].files());
                        continue;
                    }
                }
                items.push(Sym { file: t, def: i as u32 });
            }
            if items.len() == before && depth < MAX_DEPTH {
                for (k, imp) in facts.imports.iter().enumerate() {
                    for b in imp.bindings.iter().filter(|b| b.local == id) {
                        match self.bound(t, k, b, depth + 1) {
                            Bound::Items(v) => items.extend(v),
                            Bound::Namespace(v) => namespace.extend(v),
                            _ => {}
                        }
                    }
                }
                for &(_, original) in facts.aliases.iter().filter(|(alias, _)| *alias == id) {
                    match self.lookup(&[t], facts.name(original), depth + 1) {
                        Bound::Items(v) => items.extend(v),
                        Bound::Namespace(v) => namespace.extend(v),
                        _ => {}
                    }
                }
            }
        }
        if items.is_empty() && namespace.is_empty() && depth < MAX_DEPTH {
            for &t in files {
                for (k, imp) in self.facts(t).imports.iter().enumerate() {
                    if imp.glob {
                        if let Bound::Items(v) = self.lookup(self.ix.resolved[t as usize][k].files(), name, depth + 1) {
                            items.extend(v);
                        }
                    }
                }
            }
        }
        if items.is_empty() && namespace.is_empty() {
            for &t in files {
                if let Some(sub) = self.submodule(t, name) {
                    namespace.push(sub);
                }
            }
        }
        if !items.is_empty() {
            Bound::Items(items)
        } else if !namespace.is_empty() {
            Bound::Namespace(namespace)
        } else {
            Bound::Missing
        }
    }

    /// A child module file: Python `pkg/__init__.py` -> `pkg/name.py`.
    fn submodule(&self, t: u32, name: &str) -> Option<u32> {
        let file = self.ix.file(t);
        let rel = &file.rel;
        let candidates = match file.lang {
            Lang::Python if rel.ends_with("__init__.py") => {
                let dir = dir_of(rel);
                vec![format!("{dir}/{name}.py"), format!("{dir}/{name}/__init__.py")]
            }
            _ => return None,
        };
        candidates.iter().find_map(|c| self.ix.by_rel.get(c.trim_start_matches('/')).copied())
    }

    fn bound(&self, f: u32, k: usize, b: &Binding, depth: usize) -> Bound {
        let target = &self.ix.resolved[f as usize][k];
        match target {
            Target::External => Bound::External,
            Target::Unresolved => Bound::Missing,
            _ if b.name == NONE => Bound::Namespace(target.files().to_vec()),
            _ => {
                let name = self.facts(f).name(b.name);
                match (self.lookup(target.files(), name, depth), target) {
                    (Bound::Missing, Target::Inside(file)) => {
                        let facts = self.facts(*file);
                        let syms: Vec<Sym> = facts
                            .id(name)
                            .map(|id| {
                                facts
                                    .defs
                                    .iter()
                                    .enumerate()
                                    .filter(|(_, d)| d.name == id)
                                    .map(|(i, _)| Sym { file: *file, def: i as u32 })
                                    .collect()
                            })
                            .unwrap_or_default();
                        if syms.is_empty() {
                            Bound::Missing
                        } else {
                            Bound::Items(syms)
                        }
                    }
                    (bound, _) => bound,
                }
            }
        }
    }

    fn binding_named(&self, f: u32, local: &str) -> Option<Bound> {
        let facts = self.facts(f);
        let id = facts.id(local)?;
        for (k, imp) in facts.imports.iter().enumerate() {
            if let Some(b) = imp.bindings.iter().find(|b| b.local == id) {
                return Some(self.bound(f, k, b, 0));
            }
        }
        None
    }

    /// Resolves `name` as written in file `f`, inside definition `scope`.
    pub fn resolve(&self, f: u32, name: &str, qual: Option<&str>, scope: u32) -> Resolution {
        match qual {
            None => self.resolve_bare(f, name),
            Some(q) => self.resolve_qualified(f, name, q, scope),
        }
    }

    fn approx(&self, name: &str, members: bool) -> Resolution {
        Resolution { syms: self.by_name(name, members), exact: false }
    }

    fn resolve_bare(&self, f: u32, name: &str) -> Resolution {
        let facts = self.facts(f);
        let Some(id) = facts.id(name) else { return self.approx(name, false) };
        let local: Vec<Sym> = facts
            .defs
            .iter()
            .enumerate()
            .filter(|(_, d)| d.name == id && d.container == NONE)
            .map(|(i, _)| Sym { file: f, def: i as u32 })
            .collect();
        if !local.is_empty() {
            return Resolution::exact(local);
        }
        if let Some(bound) = self.binding_named(f, name) {
            return match bound {
                Bound::Items(v) => Resolution::exact(v),
                Bound::Namespace(_) | Bound::External => Resolution::exact(Vec::new()),
                Bound::Missing => Resolution::default(),
            };
        }
        for (k, imp) in facts.imports.iter().enumerate() {
            if imp.glob {
                if let Bound::Items(v) = self.lookup(self.ix.resolved[f as usize][k].files(), name, 1) {
                    return Resolution::exact(v);
                }
            }
        }
        let lang = self.ix.file(f).lang;
        if lang == Lang::Go {
            let siblings: Vec<Sym> = self
                .ix
                .go_package(f)
                .iter()
                .filter(|&&s| s != f && self.ix.file(s).lang == Lang::Go)
                .flat_map(|&s| {
                    let facts = self.facts(s);
                    facts.id(name).into_iter().flat_map(move |id| {
                        facts
                            .defs
                            .iter()
                            .enumerate()
                            .filter(move |(_, d)| d.name == id && d.container == NONE)
                            .map(move |(i, _)| Sym { file: s, def: i as u32 })
                    })
                })
                .collect();
            if !siblings.is_empty() {
                return Resolution::exact(siblings);
            }
        }
        let mut res = self.approx(name, false);
        res.syms.retain(|s| same_family(self.ix.file(s.file).lang, lang));
        res
    }

    fn scope_type(&self, f: u32, scope: u32) -> Option<&'a str> {
        let facts = self.facts(f);
        let def = facts.defs.get(scope as usize)?;
        container_of(facts, def)
    }

    fn resolve_qualified(&self, f: u32, name: &str, q: &str, scope: u32) -> Resolution {
        let lang = self.ix.file(f).lang;
        let methods = |r: &Self| {
            let mut res = r.approx(name, true);
            res.syms.retain(|s| same_family(r.ix.file(s.file).lang, lang));
            res
        };
        match q {
            "" => return methods(self),
            "super" if lang != Lang::Rust => return methods(self),
            "self" | "Self" | "this" | "cls" => {
                let Some(ty) = self.scope_type(f, scope) else { return methods(self) };
                let mut own = self.members(ty, name, lang);
                if own.is_empty() {
                    return methods(self);
                }
                // Prefer the type's own file; impls can live elsewhere.
                if own.iter().any(|s| s.file == f) {
                    own.retain(|s| s.file == f);
                }
                return Resolution::exact(own);
            }
            _ => {}
        }
        if lang == Lang::Rust {
            if let Some((file, left)) = self.ix.rust_path(f, q) {
                if left == 0 {
                    if let Bound::Items(v) = self.lookup(&[file], name, 0) {
                        return Resolution::exact(v);
                    }
                } else {
                    let ty = q.rsplit("::").next().unwrap_or(q);
                    let own = self.members(ty, name, lang);
                    if !own.is_empty() {
                        return Resolution::exact(own);
                    }
                }
            }
        }
        let first = q.split(['.', ':']).next().unwrap_or(q);
        let last = q.rsplit(['.', ':']).next().unwrap_or(q);
        match self.binding_named(f, first) {
            Some(Bound::Namespace(files)) => {
                if let Bound::Items(v) = self.lookup(&files, name, 0) {
                    return Resolution::exact(v);
                }
            }
            Some(Bound::Items(types)) => {
                let mut own = Vec::new();
                for t in types {
                    let facts = self.facts(t.file);
                    own.extend(self.members(facts.name(self.def(t).name), name, lang));
                }
                if !own.is_empty() {
                    return Resolution::exact(own);
                }
            }
            Some(Bound::External) => return Resolution::exact(Vec::new()),
            _ => {}
        }
        let own = self.members(last, name, lang);
        if !own.is_empty() {
            let local_type = self.facts(f).id(last).is_some_and(|id| {
                self.facts(f).defs.iter().any(|d| d.name == id && d.kind.is_type())
            });
            return Resolution { syms: own, exact: local_type };
        }
        methods(self)
    }

    /// The symbols a query names: the one at `at` (file, 0-based line) when
    /// given, otherwise every definition with that name.
    pub fn targets(&self, symbol: &str, at: Option<(u32, u32)>) -> Resolution {
        let (container, base) = match symbol.rsplit_once("::").or_else(|| symbol.rsplit_once('.')) {
            Some((c, b)) => (Some(c), b),
            None => (None, symbol),
        };
        if let Some((f, line)) = at {
            let facts = self.facts(f);
            if let Some(id) = facts.id(base) {
                if let Some(i) = facts.defs.iter().position(|d| d.name == id && d.line == line) {
                    return Resolution::exact(vec![Sym { file: f, def: i as u32 }]);
                }
                if let Some(r) = facts.refs.iter().find(|r| r.name == id && r.line == line) {
                    return self.resolve(f, base, facts.opt(r.qual), r.scope);
                }
                for (k, imp) in facts.imports.iter().enumerate() {
                    for b in imp.bindings.iter().filter(|b| b.line == line && (b.local == id || b.name == id)) {
                        if let Bound::Items(v) = self.bound(f, k, b, 0) {
                            return Resolution::exact(v);
                        }
                    }
                }
            }
            return self.resolve(f, base, container, facts.def_at(line));
        }
        let mut all = self.by_name(base, false);
        all.extend(self.by_name(base, true));
        if let Some(c) = container {
            let c = c.rsplit(['.', ':']).next().unwrap_or(c);
            all.retain(|s| container_of(self.facts(s.file), self.def(*s)) == Some(c));
        }
        let exact = all.len() == 1;
        Resolution { syms: all, exact }
    }

    pub fn info(&self, s: Sym) -> SymbolInfo {
        let facts = self.facts(s.file);
        let def = self.def(s);
        SymbolInfo {
            name: facts.name(def.name).to_string(),
            kind: def.kind,
            container: container_of(facts, def).map(str::to_string),
            rel: self.ix.file(s.file).rel.clone(),
            line: def.line + 1,
            exported: def.exported,
        }
    }

    fn caller_name(&self, f: u32, scope: u32) -> Option<String> {
        let facts = self.facts(f);
        let def = facts.defs.get(scope as usize)?;
        let name = facts.name(def.name);
        Some(match container_of(facts, def) {
            Some(ty) => format!("{ty}::{name}"),
            None => name.to_string(),
        })
    }
}

pub struct RawHit {
    pub file: u32,
    pub line: u32,
    pub col: u32,
    pub kind: &'static str,
    pub approximate: bool,
    pub context: Option<String>,
}

fn ref_kind(kind: RefKind) -> &'static str {
    match kind {
        RefKind::Call => "call",
        RefKind::Type => "type",
        RefKind::Ident => "reference",
    }
}

/// Runs `mode` for the symbols in `targets` and returns raw hits.
pub fn run(r: &Resolver, mode: Mode, targets: &[Sym]) -> Vec<RawHit> {
    let set: HashSet<Sym> = targets.iter().copied().collect();
    let mut hits = Vec::new();
    let names: HashSet<&str> = targets.iter().map(|&t| r.facts(t.file).name(r.def(t).name)).collect();
    match mode {
        Mode::Definition => {
            for &t in targets {
                let def = r.def(t);
                hits.push(RawHit {
                    file: t.file,
                    line: def.line,
                    col: def.col,
                    kind: "definition",
                    approximate: false,
                    context: Some(describe(r, t)),
                });
            }
        }
        Mode::References | Mode::Impact | Mode::Callers => {
            let calls_only = mode == Mode::Callers;
            if !calls_only {
                for &t in targets {
                    let def = r.def(t);
                    hits.push(RawHit {
                        file: t.file,
                        line: def.line,
                        col: def.col,
                        kind: "definition",
                        approximate: false,
                        context: Some(describe(r, t)),
                    });
                }
            }
            for name in &names {
                for (f, file) in r.ix.files.iter().enumerate() {
                    let f = f as u32;
                    let facts = &file.facts;
                    let Some(id) = facts.id(name) else { continue };
                    let mut memo: HashMap<(u32, u32), Resolution> = HashMap::new();
                    for rf in facts.refs.iter().filter(|rf| rf.name == id) {
                        if calls_only && rf.kind != RefKind::Call {
                            continue;
                        }
                        let ty = facts.defs.get(rf.scope as usize).map_or(NONE, |d| d.container);
                        let res = memo
                            .entry((rf.qual, ty))
                            .or_insert_with(|| r.resolve(f, name, facts.opt(rf.qual), rf.scope));
                        if !res.syms.iter().any(|s| set.contains(s)) {
                            continue;
                        }
                        hits.push(RawHit {
                            file: f,
                            line: rf.line,
                            col: rf.col,
                            kind: ref_kind(rf.kind),
                            approximate: !res.exact || res.syms.len() > 1,
                            context: r.caller_name(f, rf.scope),
                        });
                    }
                    if calls_only {
                        continue;
                    }
                    for (k, imp) in facts.imports.iter().enumerate() {
                        for b in imp.bindings.iter().filter(|b| b.local == id || b.name == id) {
                            if let Bound::Items(v) = r.bound(f, k, b, 0) {
                                if v.iter().any(|s| set.contains(s)) {
                                    hits.push(RawHit {
                                        file: f,
                                        line: b.line,
                                        col: b.col,
                                        kind: if imp.reexport { "re-export" } else { "import" },
                                        approximate: false,
                                        context: None,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        Mode::Callees => {
            for &t in targets {
                let facts = r.facts(t.file);
                for rf in facts.refs.iter().filter(|rf| rf.scope == t.def && rf.kind == RefKind::Call) {
                    let name = facts.name(rf.name);
                    let res = r.resolve(t.file, name, facts.opt(rf.qual), rf.scope);
                    let context = match res.syms.first() {
                        Some(&s) if res.syms.len() == 1 => Some(format!("→ {}", describe(r, s))),
                        Some(_) => Some(format!("→ {name} ({} candidates)", res.syms.len())),
                        None if res.exact => Some(format!("→ {name} (external)")),
                        None => Some(format!("→ {name} (unresolved)")),
                    };
                    hits.push(RawHit {
                        file: t.file,
                        line: rf.line,
                        col: rf.col,
                        kind: "call",
                        approximate: !res.exact || res.syms.len() > 1,
                        context,
                    });
                }
            }
        }
        Mode::Implementations => {
            for (f, file) in r.ix.files.iter().enumerate() {
                let f = f as u32;
                let facts = &file.facts;
                for rel in &facts.rels {
                    if rel.kind == RelKind::Has || !names.contains(facts.name(rel.to)) {
                        continue;
                    }
                    let res = r.resolve(f, facts.name(rel.to), None, NONE);
                    let linked = res.syms.iter().any(|s| set.contains(s));
                    if !linked && res.exact {
                        continue;
                    }
                    hits.push(RawHit {
                        file: f,
                        line: rel.line,
                        col: rel.col,
                        kind: if rel.kind == RelKind::Implements { "implements" } else { "extends" },
                        approximate: !linked || !res.exact,
                        context: Some(facts.name(rel.from).to_string()),
                    });
                }
            }
            for &t in targets {
                go_structural(r, t, &mut hits);
            }
        }
        Mode::Members => {
            for &t in targets {
                let lang = r.ix.file(t.file).lang;
                let ty = r.facts(t.file).name(r.def(t).name);
                for (f, file) in r.ix.files.iter().enumerate() {
                    let f = f as u32;
                    if !same_family(file.lang, lang) {
                        continue;
                    }
                    let facts = &file.facts;
                    let Some(id) = facts.id(ty) else { continue };
                    let linked = f == t.file || {
                        let res = r.resolve(f, ty, None, NONE);
                        res.exact && res.syms.contains(&t)
                    };
                    for d in facts.defs.iter().filter(|d| d.container == id) {
                        hits.push(RawHit {
                            file: f,
                            line: d.line,
                            col: d.col,
                            kind: match d.kind {
                                Kind::Field => "field",
                                Kind::Variant => "variant",
                                _ => "method",
                            },
                            approximate: !linked,
                            context: Some(format!("{:?}", d.kind).to_lowercase()),
                        });
                    }
                    // Composition only with project types; `Vec`, `Mutex` and friends are noise.
                    let project_type = |to: &str| r.by_name(to, false).iter().any(|s| r.def(*s).kind.is_type());
                    for rel in facts.rels.iter().filter(|rel| rel.from == id) {
                        if rel.kind == RelKind::Has && !project_type(facts.name(rel.to)) {
                            continue;
                        }
                        hits.push(RawHit {
                            file: f,
                            line: rel.line,
                            col: rel.col,
                            kind: match rel.kind {
                                RelKind::Implements => "implements",
                                RelKind::Extends => "extends",
                                RelKind::Has => "has",
                            },
                            approximate: !linked,
                            context: Some(facts.name(rel.to).to_string()),
                        });
                    }
                }
            }
        }
    }
    hits.sort_by_key(|h| (h.file, h.line, h.col));
    hits.dedup_by(|a, b| a.file == b.file && a.line == b.line && a.col == b.col);
    hits
}

/// Go interfaces are satisfied implicitly: any type whose method names cover
/// the interface's is listed, always as approximate.
fn go_structural(r: &Resolver, t: Sym, hits: &mut Vec<RawHit>) {
    let def = r.def(t);
    if def.kind != Kind::Interface || r.ix.file(t.file).lang != Lang::Go {
        return;
    }
    let facts = r.facts(t.file);
    let wanted: HashSet<&str> = facts
        .defs
        .iter()
        .filter(|d| d.container == def.name && d.kind == Kind::Method)
        .map(|d| facts.name(d.name))
        .collect();
    if wanted.is_empty() {
        return;
    }
    let mut methods: HashMap<(u32, &str), (HashSet<&str>, u32, u32)> = HashMap::new();
    for (f, file) in r.ix.files.iter().enumerate() {
        if file.lang != Lang::Go {
            continue;
        }
        let facts = &file.facts;
        for d in facts.defs.iter().filter(|d| d.kind == Kind::Method && d.container != NONE) {
            let ty = facts.name(d.container);
            let is_iface = facts.defs.iter().any(|x| x.kind == Kind::Interface && facts.name(x.name) == ty);
            if is_iface {
                continue;
            }
            let dir = dir_of(&file.rel);
            let key = (r.ix.dirs.get(dir).and_then(|v| v.first().copied()).unwrap_or(f as u32), ty);
            let entry = methods.entry(key).or_insert((HashSet::new(), f as u32, d.line));
            entry.0.insert(facts.name(d.name));
        }
    }
    for ((_, ty), (names, file, line)) in methods {
        if wanted.iter().all(|w| names.contains(w)) {
            hits.push(RawHit {
                file,
                line,
                col: 0,
                kind: "implements",
                approximate: true,
                context: Some(ty.to_string()),
            });
        }
    }
}

fn describe(r: &Resolver, s: Sym) -> String {
    let info = r.info(s);
    let kind = format!("{:?}", info.kind).to_lowercase();
    let name = match &info.container {
        Some(c) => format!("{c}::{}", info.name),
        None => info.name.clone(),
    };
    format!("{kind} {name} ({}:{})", info.rel, info.line)
}

/// Unresolved and unused imports, import cycles and unused exports.
pub fn report(ix: &Index) -> Report {
    let r = Resolver::new(ix);
    let mut issues = Vec::new();
    // Files that use each name (as a reference or an import binding).
    let mut users: HashMap<&str, u32> = HashMap::new();
    let mut used_here: Vec<HashSet<u32>> = Vec::with_capacity(ix.files.len());
    let mut seen_here: Vec<HashSet<u32>> = Vec::with_capacity(ix.files.len());
    // Files some other file imports; the rest are entry points (scripts, crate roots,
    // app mains) whose exports nothing in the project is expected to use.
    let mut imported = vec![false; ix.files.len()];
    for (f, targets) in ix.resolved.iter().enumerate() {
        for t in targets.iter().flat_map(|t| t.files()) {
            if *t as usize != f {
                imported[*t as usize] = true;
            }
        }
    }
    for file in &ix.files {
        let facts = &file.facts;
        let mut used: HashSet<u32> = facts.refs.iter().map(|rf| rf.name).collect();
        let mut seen = used.clone();
        for imp in &facts.imports {
            for b in &imp.bindings {
                seen.insert(b.name);
                seen.insert(b.local);
                if imp.reexport {
                    used.insert(b.local);
                }
            }
        }
        for &id in &seen {
            if id != NONE {
                *users.entry(facts.name(id)).or_default() += 1;
            }
        }
        used_here.push(used);
        seen_here.push(seen);
    }

    for (f, file) in ix.files.iter().enumerate() {
        let facts = &file.facts;
        let rel = &file.rel;
        let lenient = matches!(file.lang, Lang::Rust | Lang::Python);
        for (k, imp) in facts.imports.iter().enumerate() {
            let target = &ix.resolved[f][k];
            if *target == Target::Unresolved {
                let message = if imp.decl {
                    format!("No file for `mod {}`", imp.module)
                } else {
                    format!("Cannot resolve '{}'", imp.module)
                };
                issues.push(Issue { kind: "unresolved", rel: rel.clone(), line: imp.line + 1, message, approximate: false });
                continue;
            }
            if let Target::Files(_) = target {
                for b in imp.bindings.iter().filter(|b| b.name != NONE) {
                    if let Bound::Missing = r.bound(f as u32, k, b, 0) {
                        issues.push(Issue {
                            kind: "unresolved",
                            rel: rel.clone(),
                            line: b.line + 1,
                            message: format!("'{}' not found in '{}'", facts.name(b.name), imp.module),
                            approximate: lenient,
                        });
                    }
                }
            }
            let skip_unused = imp.reexport
                || imp.decl
                || imp.glob
                || rel.ends_with("__init__.py")
                || rel.ends_with(".d.ts");
            if skip_unused {
                continue;
            }
            for b in imp.bindings.iter().filter(|b| b.local != NONE && !used_here[f].contains(&b.local)) {
                let local = facts.name(b.local);
                // A Rust trait import is used by its methods, which name it nowhere;
                // an external one cannot be told apart from a trait, and rustc reports the rest.
                let maybe_trait = file.lang == Lang::Rust
                    && match r.bound(f as u32, k, b, 0) {
                        Bound::Items(v) => v.iter().any(|s| r.def(*s).kind == Kind::Trait),
                        Bound::External | Bound::Missing => true,
                        Bound::Namespace(_) => false,
                    };
                if maybe_trait {
                    continue;
                }
                issues.push(Issue {
                    kind: "unused_import",
                    rel: rel.clone(),
                    line: b.line + 1,
                    message: format!("'{local}' is imported but never used"),
                    approximate: local == "React",
                });
            }
        }
        if !imported[f] || is_test_file(rel) || rel.ends_with(".d.ts") {
            continue;
        }
        for d in facts.defs.iter().filter(|d| d.exported && d.container == NONE) {
            let name = facts.name(d.name);
            if matches!(d.kind, Kind::Module | Kind::Macro)
                || matches!(name, "main" | "init" | "default")
                || d.name == facts.default_export
            {
                continue;
            }
            let others = users.get(name).copied().unwrap_or(0) - u32::from(seen_here[f].contains(&d.name));
            if others == 0 {
                issues.push(Issue {
                    kind: "unused_export",
                    rel: rel.clone(),
                    line: d.line + 1,
                    message: format!("'{name}' is exported but no other file uses it"),
                    approximate: false,
                });
            }
        }
    }
    let truncated = issues.len() > MAX_ISSUES;
    issues.sort_by(|a, b| (a.kind, &a.rel, a.line).cmp(&(b.kind, &b.rel, b.line)));
    issues.truncate(MAX_ISSUES);
    Report { issues, cycles: cycles(ix), truncated }
}

/// Import cycles: strongly connected components of the file import graph
/// (Tarjan, iterative), each reported with one concrete loop through it.
fn cycles(ix: &Index) -> Vec<Cycle> {
    let n = ix.files.len();
    let edges: Vec<Vec<(u32, u32)>> = (0..n)
        .map(|f| {
            let mut out: Vec<(u32, u32)> = Vec::new();
            for (k, imp) in ix.file(f as u32).facts.imports.iter().enumerate() {
                if imp.decl {
                    continue;
                }
                for &t in ix.resolved[f][k].files() {
                    if t as usize != f && !out.iter().any(|(x, _)| *x == t) {
                        out.push((t, imp.line));
                    }
                }
            }
            out
        })
        .collect();
    const UNSEEN: u32 = u32::MAX;
    let (mut index, mut low, mut on_stack) = (vec![UNSEEN; n], vec![0u32; n], vec![false; n]);
    let mut stack = Vec::new();
    let mut counter = 0u32;
    let mut comps: Vec<Vec<u32>> = Vec::new();
    for start in 0..n {
        if index[start] != UNSEEN {
            continue;
        }
        let mut work: Vec<(usize, usize)> = vec![(start, 0)];
        while let Some(&mut (v, ref mut next)) = work.last_mut() {
            if *next == 0 && index[v] == UNSEEN {
                index[v] = counter;
                low[v] = counter;
                counter += 1;
                stack.push(v);
                on_stack[v] = true;
            }
            if let Some(&(w, _)) = edges[v].get(*next) {
                *next += 1;
                let w = w as usize;
                if index[w] == UNSEEN {
                    work.push((w, 0));
                } else if on_stack[w] {
                    low[v] = low[v].min(index[w]);
                }
                continue;
            }
            work.pop();
            if let Some(&(parent, _)) = work.last() {
                low[parent] = low[parent].min(low[v]);
            }
            if low[v] == index[v] {
                let mut comp = Vec::new();
                while let Some(w) = stack.pop() {
                    on_stack[w] = false;
                    comp.push(w as u32);
                    if w == v {
                        break;
                    }
                }
                if comp.len() > 1 {
                    comps.push(comp);
                }
            }
        }
    }
    comps
        .into_iter()
        .take(MAX_CYCLES)
        .filter_map(|comp| {
            let members: HashSet<u32> = comp.iter().copied().collect();
            let start = *comp.iter().min_by_key(|&&f| &ix.file(f).rel)?;
            // Shortest loop from `start` back to itself inside the component.
            let mut prev: HashMap<u32, u32> = HashMap::new();
            let mut queue = std::collections::VecDeque::from([start]);
            let mut closing = None;
            while let Some(v) = queue.pop_front() {
                for &(w, _) in &edges[v as usize] {
                    if !members.contains(&w) {
                        continue;
                    }
                    if w == start {
                        closing = Some(v);
                        queue.clear();
                        break;
                    }
                    if let std::collections::hash_map::Entry::Vacant(e) = prev.entry(w) {
                        e.insert(v);
                        queue.push_back(w);
                    }
                }
            }
            let mut path = vec![closing?];
            while let Some(&p) = prev.get(path.last()?) {
                path.push(p);
            }
            if *path.last()? != start {
                path.push(start);
            }
            path.reverse();
            let line = edges[start as usize]
                .iter()
                .find(|(t, _)| Some(t) == path.get(1))
                .map_or(0, |(_, l)| l + 1);
            Some(Cycle { rels: path.iter().map(|&f| ix.file(f).rel.clone()).collect(), line })
        })
        .collect()
}
