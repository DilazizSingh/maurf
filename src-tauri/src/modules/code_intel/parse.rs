//! Syntax-tree extraction: one pass over a file's tree records its
//! definitions, references, imports and type relations. Names are interned
//! per file; nothing from the tree outlives the call.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use tree_sitter::{Node, Parser};

use super::chunk::{self, Chunk, Posting};

pub const NONE: u32 = u32::MAX;
const MAX_DEPTH: usize = 256;
const MAX_REFS: usize = 40_000;
const MAX_DEFS: usize = 10_000;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Python,
    Go,
}

impl Lang {
    pub fn from_path(path: &Path) -> Option<Lang> {
        let name = path.file_name()?.to_str()?;
        if name.ends_with(".min.js") {
            return None;
        }
        Some(match path.extension()?.to_str()? {
            "rs" => Lang::Rust,
            "ts" | "mts" | "cts" => Lang::TypeScript,
            "tsx" => Lang::Tsx,
            "js" | "jsx" | "mjs" | "cjs" => Lang::JavaScript,
            "py" | "pyi" => Lang::Python,
            "go" => Lang::Go,
            _ => return None,
        })
    }

    /// TS, TSX and JS share module semantics.
    pub fn family(self) -> Lang {
        match self {
            Lang::Tsx | Lang::JavaScript => Lang::TypeScript,
            other => other,
        }
    }

    fn grammar(self) -> tree_sitter::Language {
        match self {
            Lang::Rust => tree_sitter_rust::LANGUAGE.into(),
            Lang::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            Lang::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            Lang::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
            Lang::Python => tree_sitter_python::LANGUAGE.into(),
            Lang::Go => tree_sitter_go::LANGUAGE.into(),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Function,
    Method,
    Struct,
    Enum,
    Union,
    Trait,
    Interface,
    Class,
    Type,
    Const,
    Static,
    Variable,
    Module,
    Macro,
    Field,
    Variant,
}

impl Kind {
    pub fn is_type(self) -> bool {
        matches!(
            self,
            Kind::Struct | Kind::Enum | Kind::Union | Kind::Trait | Kind::Interface | Kind::Class | Kind::Type
        )
    }

    /// Items that stand on their own as context; fields, variants and modules do not.
    pub fn is_chunk(self) -> bool {
        !matches!(self, Kind::Field | Kind::Variant | Kind::Module)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Def {
    pub name: u32,
    pub kind: Kind,
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    /// First row of the whole item: its doc comments, attributes and `export` included.
    pub start: u32,
    /// Last row of the signature (where the body opens).
    pub sig: u32,
    /// Owning type (impl/class/interface/receiver), or NONE.
    pub container: u32,
    pub exported: bool,
    /// A Rust test: `#[test]` and friends, or anything in a `#[cfg(test)]` module.
    pub test: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum RefKind {
    Call,
    Type,
    Ident,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ref {
    pub name: u32,
    pub line: u32,
    pub col: u32,
    pub kind: RefKind,
    /// Index of the enclosing definition (the caller), or NONE.
    pub scope: u32,
    /// Qualifier text: NONE = bare name, "" = method on an unknown receiver,
    /// otherwise the path or receiver (`crate::a`, `Self`, `pkg`, `this`).
    pub qual: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Binding {
    /// Imported item; NONE when the module itself is bound (namespace import).
    pub name: u32,
    /// Local name; NONE when nothing is bound (glob or side-effect import).
    pub local: u32,
    pub line: u32,
    pub col: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Import {
    pub module: Box<str>,
    pub line: u32,
    pub bindings: Vec<Binding>,
    /// `pub use`, `export ... from`.
    pub reexport: bool,
    pub glob: bool,
    /// Rust `mod foo;`: a module declaration, not a use.
    pub decl: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RelKind {
    Implements,
    Extends,
    Has,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Rel {
    pub from: u32,
    pub to: u32,
    pub kind: RelKind,
    pub line: u32,
    pub col: u32,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Facts {
    pub names: Vec<Box<str>>,
    sorted: Vec<u32>,
    pub defs: Vec<Def>,
    pub refs: Vec<Ref>,
    pub imports: Vec<Import>,
    pub rels: Vec<Rel>,
    /// Name bound by `export default` (TS/JS), or NONE.
    pub default_export: u32,
    /// Local `export { original as alias }` pairs (alias, original).
    pub aliases: Vec<(u32, u32)>,
    /// The file cut at item boundaries, and its words per chunk (`chunk`).
    pub chunks: Vec<Chunk>,
    pub postings: Vec<Posting>,
}

impl Default for Facts {
    fn default() -> Self {
        Facts {
            names: Vec::new(),
            sorted: Vec::new(),
            defs: Vec::new(),
            refs: Vec::new(),
            imports: Vec::new(),
            rels: Vec::new(),
            default_export: NONE,
            aliases: Vec::new(),
            chunks: Vec::new(),
            postings: Vec::new(),
        }
    }
}

impl Facts {
    pub fn id(&self, name: &str) -> Option<u32> {
        self.sorted
            .binary_search_by(|&i| (*self.names[i as usize]).cmp(name))
            .ok()
            .map(|i| self.sorted[i])
    }

    pub fn name(&self, id: u32) -> &str {
        if id == NONE {
            ""
        } else {
            &self.names[id as usize]
        }
    }

    pub fn opt(&self, id: u32) -> Option<&str> {
        (id != NONE).then(|| self.name(id))
    }

    /// The innermost definition whose span holds `line` (for scoping a cursor).
    pub fn def_at(&self, line: u32) -> u32 {
        let mut best = NONE;
        for (i, def) in self.defs.iter().enumerate() {
            if def.line <= line
                && line <= def.end_line
                && matches!(def.kind, Kind::Function | Kind::Method)
                && (best == NONE || self.defs[best as usize].line <= def.line)
            {
                best = i as u32;
            }
        }
        best
    }
}

/// Parses `src` and extracts its facts. One parser per thread is reused.
pub fn extract(parser: &mut Parser, lang: Lang, src: &str) -> Option<Facts> {
    parser.set_language(&lang.grammar()).ok()?;
    let tree = parser.parse(src, None)?;
    let mut cx = Cx {
        src: src.as_bytes(),
        lang,
        ids: HashMap::new(),
        f: Facts::default(),
        local_exports: Vec::new(),
        inline_mods: 0,
        test_mods: 0,
    };
    cx.children(tree.root_node(), Scope::TOP, 0);
    let mut facts = cx.finish();
    chunk::index_text(&mut facts, src);
    Some(facts)
}

#[derive(Clone, Copy)]
struct Scope {
    /// Enclosing function/method definition.
    func: u32,
    /// Enclosing type name id.
    ty: u32,
    exported: bool,
}

impl Scope {
    const TOP: Scope = Scope {
        func: NONE,
        ty: NONE,
        exported: false,
    };

    fn top(self) -> bool {
        self.func == NONE && self.ty == NONE
    }
}

struct Cx<'a> {
    src: &'a [u8],
    lang: Lang,
    ids: HashMap<Box<str>, u32>,
    f: Facts,
    /// TS `export { a, b }` without a source: marks local definitions exported.
    local_exports: Vec<u32>,
    /// Depth of inline `mod x { }` blocks around the current node (Rust).
    inline_mods: usize,
    /// Depth of inline `#[cfg(test)]` modules around the current node (Rust).
    test_mods: usize,
}

fn pos(n: Node) -> (u32, u32) {
    let p = n.start_position();
    (p.row as u32, p.column as u32)
}

impl<'a> Cx<'a> {
    fn finish(mut self) -> Facts {
        for name in std::mem::take(&mut self.local_exports) {
            for def in &mut self.f.defs {
                if def.name == name && def.container == NONE {
                    def.exported = true;
                }
            }
        }
        let mut sorted: Vec<u32> = (0..self.f.names.len() as u32).collect();
        sorted.sort_by(|&a, &b| self.f.names[a as usize].cmp(&self.f.names[b as usize]));
        self.f.sorted = sorted;
        self.f
    }

    fn text(&self, n: Node) -> &'a str {
        std::str::from_utf8(&self.src[n.byte_range()]).unwrap_or("")
    }

    fn intern(&mut self, s: &str) -> u32 {
        if let Some(&id) = self.ids.get(s) {
            return id;
        }
        let id = self.f.names.len() as u32;
        self.f.names.push(s.into());
        self.ids.insert(s.into(), id);
        id
    }

    fn def(&mut self, name_node: Node, whole: Node, kind: Kind, s: Scope, exported: bool) -> u32 {
        let name = self.text(name_node);
        if name.is_empty() || self.f.defs.len() >= MAX_DEFS {
            return NONE;
        }
        let name = self.intern(name);
        let (line, col) = pos(name_node);
        let (start, sig) = if kind.is_chunk() { self.extent(whole, line) } else { (line, line) };
        self.f.defs.push(Def {
            name,
            kind,
            line,
            col,
            end_line: whole.end_position().row as u32,
            start,
            sig,
            container: s.ty,
            exported,
            test: self.test_mods > 0 || (kind == Kind::Function && self.test_attribute(whole)),
        });
        (self.f.defs.len() - 1) as u32
    }

    /// `Def::start` and `Def::sig` of the item `whole`, named on row `line`.
    fn extent(&self, whole: Node, line: u32) -> (u32, u32) {
        let mut outer = whole;
        while let Some(p) = outer.parent() {
            let wraps = match p.kind() {
                "export_statement" | "decorated_definition" => true,
                "lexical_declaration" | "variable_declaration" | "type_declaration" | "const_declaration"
                | "var_declaration" | "expression_statement" => p.named_child_count() == 1,
                _ => false,
            };
            if !wraps {
                break;
            }
            outer = p;
        }
        let mut start = outer.start_position().row;
        let mut above = outer.prev_sibling();
        while let Some(n) = above {
            let attached = n.kind().contains("comment") || matches!(n.kind(), "attribute_item" | "decorator");
            if !attached || n.end_position().row + 1 < start {
                break;
            }
            start = n.start_position().row;
            above = n.prev_sibling();
        }
        let value = whole.child_by_field_name("value");
        let body = whole
            .child_by_field_name("body")
            .or_else(|| value?.child_by_field_name("body"))
            // `memo(function X() { })`, `useCallback(() => { })`.
            .or_else(|| value?.child_by_field_name("arguments")?.named_child(0)?.child_by_field_name("body"));
        let sig = body.map_or(line, |b| {
            let row = b.start_position().row as u32;
            // A Python body starts on its own line; a brace opens on the signature's last one.
            if self.lang == Lang::Python { row.saturating_sub(1) } else { row }
        });
        (start as u32, sig.max(line))
    }

    /// `#[test]`, `#[tokio::test(..)]`, `#[rstest]` or `#[cfg(test)]` right above a Rust item.
    fn test_attribute(&self, item: Node) -> bool {
        if self.lang != Lang::Rust {
            return false;
        }
        let mut above = item.prev_named_sibling();
        while let Some(n) = above {
            match n.kind() {
                "attribute_item" => {
                    let text = self.text(n).trim_start_matches("#[").trim_end_matches(']');
                    let path = text.split('(').next().unwrap_or(text).trim();
                    if matches!(path.rsplit("::").next(), Some("test" | "rstest" | "test_case"))
                        || text.replace(' ', "").starts_with("cfg(test)")
                    {
                        return true;
                    }
                }
                "line_comment" | "block_comment" => {}
                _ => return false,
            }
            above = n.prev_named_sibling();
        }
        false
    }

    fn reference(&mut self, n: Node, kind: RefKind, s: Scope, qual: Option<&str>) {
        let name = self.text(n);
        if name.is_empty() || self.f.refs.len() >= MAX_REFS {
            return;
        }
        let name = self.intern(name);
        let qual = qual.map(|q| self.unnest(q));
        let qual = qual.map_or(NONE, |q| self.intern(&q));
        let (line, col) = pos(n);
        self.f.refs.push(Ref {
            name,
            line,
            col,
            kind,
            scope: s.func,
            qual,
        });
    }

    fn rel(&mut self, from: u32, to_node: Node, kind: RelKind) {
        if from == NONE {
            return;
        }
        let to = self.text(to_node);
        if to.is_empty() {
            return;
        }
        let to = self.intern(to);
        let (line, col) = pos(to_node);
        self.f.rels.push(Rel {
            from,
            to,
            kind,
            line,
            col,
        });
    }

    /// Inside an inline Rust module, leading `super`s that only climb out of
    /// inline blocks name this file: `super::x` in `mod tests { }` is `self::x`.
    fn unnest(&self, path: &str) -> String {
        if self.lang != Lang::Rust || self.inline_mods == 0 {
            return path.to_string();
        }
        let segs: Vec<&str> = path.split("::").collect();
        let supers = segs.iter().take_while(|s| **s == "super").count().min(self.inline_mods);
        if supers == 0 {
            return path.to_string();
        }
        std::iter::once("self").chain(segs[supers..].iter().copied()).collect::<Vec<_>>().join("::")
    }

    fn import(&mut self, module: &str, n: Node, bindings: Vec<Binding>, reexport: bool, glob: bool) {
        let module = self.unnest(module);
        self.f.imports.push(Import {
            module: module.into(),
            line: pos(n).0,
            bindings,
            reexport,
            glob,
            decl: false,
        });
    }

    fn binding(&mut self, name: Option<&str>, local: Option<&str>, at: Node) -> Binding {
        let (line, col) = pos(at);
        Binding {
            name: name.map_or(NONE, |n| self.intern(n)),
            local: local.map_or(NONE, |n| self.intern(n)),
            line,
            col,
        }
    }

    fn children(&mut self, n: Node, s: Scope, depth: usize) {
        self.children_except(n, s, depth, None);
    }

    fn children_except(&mut self, n: Node, s: Scope, depth: usize, skip: Option<Node>) {
        if depth > MAX_DEPTH {
            return;
        }
        let mut cursor = n.walk();
        for child in n.named_children(&mut cursor) {
            if Some(child) != skip {
                self.visit(child, s, depth + 1);
            }
        }
    }

    fn visit(&mut self, n: Node, s: Scope, depth: usize) {
        match n.kind() {
            "comment" | "line_comment" | "block_comment" | "string" | "string_literal"
            | "raw_string_literal" | "interpreted_string_literal" | "string_content"
            | "char_literal" => {}
            _ => match self.lang {
                Lang::Rust => self.rust(n, s, depth),
                Lang::TypeScript | Lang::Tsx | Lang::JavaScript => self.ts(n, s, depth),
                Lang::Python => self.python(n, s, depth),
                Lang::Go => self.go(n, s, depth),
            },
        }
    }

    fn has_child(&self, n: Node, kind: &str) -> bool {
        let mut cursor = n.walk();
        let found = n.children(&mut cursor).any(|c| c.kind() == kind);
        found
    }

    /// Adds `Has` relations from `owner` to every named type under `ty`.
    fn has_types(&mut self, owner: u32, ty: Node, type_kind: &str, depth: usize) {
        if depth > 32 {
            return;
        }
        if ty.kind() == type_kind {
            self.rel(owner, ty, RelKind::Has);
            return;
        }
        let mut cursor = ty.walk();
        let kids: Vec<Node> = ty.named_children(&mut cursor).collect();
        for child in kids {
            self.has_types(owner, child, type_kind, depth + 1);
        }
    }

    // ---------- Rust ----------

    fn rust(&mut self, n: Node, s: Scope, depth: usize) {
        match n.kind() {
            "function_item" | "function_signature_item" => {
                let Some(name) = n.child_by_field_name("name") else {
                    return self.children(n, s, depth);
                };
                let kind = if s.ty != NONE { Kind::Method } else { Kind::Function };
                let exported = is_pub(n) || (s.exported && s.func == NONE);
                let id = self.def(name, n, kind, s, exported);
                let inner = Scope { func: id, ..s };
                self.children_except(n, inner, depth, Some(name));
            }
            "struct_item" | "enum_item" | "union_item" | "trait_item" | "type_item" => {
                let Some(name) = n.child_by_field_name("name") else {
                    return self.children(n, s, depth);
                };
                let kind = match n.kind() {
                    "struct_item" => Kind::Struct,
                    "enum_item" => Kind::Enum,
                    "union_item" => Kind::Union,
                    "trait_item" => Kind::Trait,
                    _ => Kind::Type,
                };
                let exported = is_pub(n);
                self.def(name, n, kind, s, exported);
                let ty = self.intern(self.text(name));
                let inner = Scope { ty, exported, ..s };
                if let Some(bounds) = n.child_by_field_name("bounds") {
                    let mut cursor = bounds.walk();
                    let kids: Vec<Node> = bounds.named_children(&mut cursor).collect();
                    for b in kids {
                        if let Some(t) = last_type_ident(b) {
                            self.rel(ty, t, RelKind::Extends);
                        }
                    }
                }
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.named_children(&mut cursor).collect();
                for child in kids {
                    if child == name {
                        continue;
                    }
                    if child.kind() == "field_declaration_list" || child.kind() == "enum_variant_list" {
                        self.rust_fields(child, ty, inner, depth + 1);
                    } else {
                        self.visit(child, inner, depth + 1);
                    }
                }
            }
            "impl_item" => {
                let ty_node = n.child_by_field_name("type");
                let ty_name = ty_node.and_then(last_type_ident);
                let ty = ty_name.map_or(NONE, |t| self.intern(self.text(t)));
                if let (Some(tr), true) = (n.child_by_field_name("trait").and_then(last_type_ident), ty != NONE) {
                    self.rel(ty, tr, RelKind::Implements);
                }
                self.children(n, Scope { ty, func: NONE, exported: false }, depth);
            }
            "mod_item" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                let exported = is_pub(n);
                self.def(name, n, Kind::Module, s, exported);
                match n.child_by_field_name("body") {
                    Some(body) => {
                        let test = usize::from(self.test_attribute(n));
                        self.inline_mods += 1;
                        self.test_mods += test;
                        self.children(body, Scope::TOP, depth);
                        self.test_mods -= test;
                        self.inline_mods -= 1;
                    }
                    None if s.top() => {
                        let module = self.text(name);
                        let (line, _) = pos(n);
                        self.f.imports.push(Import {
                            module: module.into(),
                            line,
                            bindings: Vec::new(),
                            reexport: exported,
                            glob: false,
                            decl: true,
                        });
                    }
                    None => {}
                }
            }
            "const_item" | "static_item" => {
                if let Some(name) = n.child_by_field_name("name") {
                    let kind = if n.kind() == "const_item" { Kind::Const } else { Kind::Static };
                    if s.func == NONE {
                        let exported = is_pub(n);
                        self.def(name, n, kind, s, exported);
                    }
                    self.children_except(n, s, depth, Some(name));
                }
            }
            "macro_definition" => {
                if let Some(name) = n.child_by_field_name("name") {
                    self.def(name, n, Kind::Macro, s, true);
                }
            }
            "use_declaration" => {
                let reexport = is_pub(n);
                if let Some(arg) = n.child_by_field_name("argument") {
                    self.rust_use(arg, "", reexport);
                }
            }
            "call_expression" => {
                if let Some(func) = n.child_by_field_name("function") {
                    self.rust_callee(func, s, depth);
                }
                if let Some(args) = n.child_by_field_name("arguments") {
                    self.children(args, s, depth);
                }
            }
            "macro_invocation" => {
                if let Some(mac) = n.child_by_field_name("macro") {
                    match mac.kind() {
                        "identifier" => self.reference(mac, RefKind::Call, s, None),
                        "scoped_identifier" => self.rust_scoped(mac, RefKind::Call, s, depth),
                        _ => {}
                    }
                }
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.named_children(&mut cursor).filter(|c| c.kind() == "token_tree").collect();
                for tt in kids {
                    self.children(tt, s, depth);
                }
            }
            "identifier" => self.reference(n, RefKind::Ident, s, None),
            "type_identifier" => self.reference(n, RefKind::Type, s, None),
            "scoped_identifier" => self.rust_scoped(n, RefKind::Ident, s, depth),
            "scoped_type_identifier" => self.rust_scoped(n, RefKind::Type, s, depth),
            "field_identifier" | "shorthand_field_identifier" | "lifetime" | "primitive_type" => {}
            "field_expression" => {
                if let Some(value) = n.child_by_field_name("value") {
                    self.visit(value, s, depth + 1);
                }
            }
            _ => self.children(n, s, depth),
        }
    }

    fn rust_fields(&mut self, list: Node, owner: u32, s: Scope, depth: usize) {
        let mut cursor = list.walk();
        let kids: Vec<Node> = list.named_children(&mut cursor).collect();
        for field in kids {
            match field.kind() {
                "field_declaration" => {
                    if let Some(name) = field.child_by_field_name("name") {
                        let exported = self.has_child(field, "visibility_modifier");
                        self.def(name, field, Kind::Field, s, exported);
                    }
                    if let Some(ty) = field.child_by_field_name("type") {
                        self.has_types(owner, ty, "type_identifier", 0);
                        self.visit(ty, s, depth + 1);
                    }
                }
                "enum_variant" => {
                    if let Some(name) = field.child_by_field_name("name") {
                        self.def(name, field, Kind::Variant, s, s.exported);
                        self.children_except(field, s, depth, Some(name));
                    }
                }
                _ => self.visit(field, s, depth + 1),
            }
        }
    }

    fn rust_scoped(&mut self, n: Node, kind: RefKind, s: Scope, depth: usize) {
        let (Some(name), path) = (n.child_by_field_name("name"), n.child_by_field_name("path")) else {
            return self.children(n, s, depth);
        };
        let qual = path.map(|p| self.text(p));
        self.reference(name, kind, s, Some(qual.unwrap_or("")));
        if let Some(path) = path {
            self.visit(path, s, depth + 1);
        }
    }

    fn rust_callee(&mut self, func: Node, s: Scope, depth: usize) {
        match func.kind() {
            "identifier" => self.reference(func, RefKind::Call, s, None),
            "scoped_identifier" => self.rust_scoped(func, RefKind::Call, s, depth),
            "field_expression" => {
                if let (Some(field), Some(value)) = (func.child_by_field_name("field"), func.child_by_field_name("value")) {
                    let qual = match value.kind() {
                        "identifier" | "self" => self.text(value),
                        _ => "",
                    };
                    self.reference(field, RefKind::Call, s, Some(qual));
                    self.visit(value, s, depth + 1);
                }
            }
            "generic_function" => match func.child_by_field_name("function") {
                Some(inner) => {
                    self.rust_callee(inner, s, depth);
                    if let Some(args) = func.child_by_field_name("type_arguments") {
                        self.visit(args, s, depth + 1);
                    }
                }
                None => self.children(func, s, depth),
            },
            _ => self.visit(func, s, depth + 1),
        }
    }

    /// Flattens a use tree into one import per leaf: `module` is the path
    /// without its last segment, which becomes the binding.
    fn rust_use(&mut self, n: Node, prefix: &str, reexport: bool) {
        let join = |a: &str, b: &str| {
            if a.is_empty() {
                b.to_string()
            } else {
                format!("{a}::{b}")
            }
        };
        match n.kind() {
            "scoped_identifier" | "identifier" | "crate" | "super" | "self" => {
                let full = join(prefix, self.text(n));
                self.rust_use_leaf(&full, None, n, reexport);
            }
            "use_as_clause" => {
                if let Some(path) = n.child_by_field_name("path") {
                    let full = join(prefix, self.text(path));
                    let alias = n.child_by_field_name("alias").map(|a| self.text(a));
                    self.rust_use_leaf(&full, alias, n, reexport);
                }
            }
            "use_wildcard" => {
                let path = n.named_child(0).map(|p| self.text(p)).unwrap_or("");
                let module = join(prefix, path);
                self.import(&module, n, Vec::new(), reexport, true);
            }
            "scoped_use_list" => {
                let path = n.child_by_field_name("path").map(|p| self.text(p)).unwrap_or("");
                let next = join(prefix, path);
                if let Some(list) = n.child_by_field_name("list") {
                    self.rust_use(list, &next, reexport);
                }
            }
            "use_list" => {
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.named_children(&mut cursor).collect();
                for child in kids {
                    self.rust_use(child, prefix, reexport);
                }
            }
            _ => {}
        }
    }

    fn rust_use_leaf(&mut self, full: &str, alias: Option<&str>, at: Node, reexport: bool) {
        let (module, last) = full.rsplit_once("::").unwrap_or(("", full));
        if last == "self" {
            // `use a::b::{self}` binds the module `b`.
            let (_, local) = module.rsplit_once("::").unwrap_or(("", module));
            let local = alias.unwrap_or(local);
            let b = self.binding(None, Some(local), at);
            self.import(module, at, vec![b], reexport, false);
        } else if module.is_empty() {
            // `use serde;` binds a crate or top-level module.
            let b = self.binding(None, Some(alias.unwrap_or(last)), at);
            self.import(last, at, vec![b], reexport, false);
        } else {
            let local = alias.unwrap_or(last);
            let local = (local != "_").then_some(local);
            let b = self.binding(Some(last), local, at);
            self.import(module, at, vec![b], reexport, false);
        }
    }

    // ---------- TypeScript / JavaScript ----------

    fn ts(&mut self, n: Node, s: Scope, depth: usize) {
        match n.kind() {
            "import_statement" => self.ts_import(n),
            "export_statement" => self.ts_export(n, s, depth),
            "function_declaration" | "generator_function_declaration" | "function_signature" => {
                let Some(name) = n.child_by_field_name("name") else {
                    return self.children(n, s, depth);
                };
                let id = if s.func == NONE {
                    self.def(name, n, Kind::Function, s, s.exported)
                } else {
                    // Nested helpers (React callbacks) are definitions too, never members.
                    self.def(name, n, Kind::Function, Scope { ty: NONE, ..s }, false)
                };
                let func = if id == NONE { s.func } else { id };
                self.children_except(n, Scope { func, exported: false, ..s }, depth, Some(name));
            }
            "class_declaration" | "abstract_class_declaration" | "class" => {
                let name = n.child_by_field_name("name");
                let ty = match name {
                    Some(name) if s.func == NONE || n.kind() != "class" => {
                        self.def(name, n, Kind::Class, s, s.exported);
                        self.intern(self.text(name))
                    }
                    _ => NONE,
                };
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.named_children(&mut cursor).collect();
                for child in kids {
                    if Some(child) == name {
                        continue;
                    }
                    if child.kind() == "class_heritage" {
                        self.ts_heritage(child, ty);
                        self.children(child, s, depth + 1);
                    } else {
                        self.visit(child, Scope { ty, func: NONE, exported: false }, depth + 1);
                    }
                }
            }
            "interface_declaration" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                self.def(name, n, Kind::Interface, s, s.exported);
                let ty = self.intern(self.text(name));
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.named_children(&mut cursor).collect();
                for child in kids {
                    if child == name {
                        continue;
                    }
                    if child.kind() == "extends_type_clause" {
                        let mut c2 = child.walk();
                        let bases: Vec<Node> = child.named_children(&mut c2).collect();
                        for base in bases {
                            if let Some(t) = last_type_ident(base) {
                                self.rel(ty, t, RelKind::Extends);
                            }
                        }
                    }
                    self.visit(child, Scope { ty, func: NONE, exported: false }, depth + 1);
                }
            }
            "type_alias_declaration" | "enum_declaration" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                let kind = if n.kind() == "enum_declaration" { Kind::Enum } else { Kind::Type };
                if s.func == NONE {
                    self.def(name, n, kind, s, s.exported);
                }
                self.children_except(n, Scope { exported: false, ..s }, depth, Some(name));
            }
            "method_definition" | "method_signature" | "abstract_method_signature" => {
                let Some(name) = n.child_by_field_name("name") else {
                    return self.children(n, s, depth);
                };
                let id = if s.ty != NONE && s.func == NONE {
                    self.def(name, n, Kind::Method, s, false)
                } else {
                    s.func
                };
                self.children_except(n, Scope { func: id, ..s }, depth, Some(name));
            }
            "public_field_definition" | "field_definition" | "property_signature" => {
                let name = n.child_by_field_name("name").or_else(|| n.child_by_field_name("property"));
                let Some(name) = name else { return self.children(n, s, depth) };
                let value = n.child_by_field_name("value");
                let is_fn = value.is_some_and(|v| matches!(v.kind(), "arrow_function" | "function_expression" | "function"));
                let id = if s.ty != NONE && s.func == NONE {
                    let kind = if is_fn { Kind::Method } else { Kind::Field };
                    self.def(name, n, kind, s, false)
                } else {
                    NONE
                };
                if let Some(ty) = n.child_by_field_name("type") {
                    self.has_types(s.ty, ty, "type_identifier", 0);
                }
                let inner = if is_fn && id != NONE { Scope { func: id, ..s } } else { s };
                self.children_except(n, inner, depth, Some(name));
            }
            "lexical_declaration" | "variable_declaration" => {
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.named_children(&mut cursor).collect();
                for decl in kids {
                    if decl.kind() == "variable_declarator" {
                        self.ts_declarator(decl, s, depth + 1);
                    } else {
                        self.visit(decl, s, depth + 1);
                    }
                }
            }
            "call_expression" => {
                let func = n.child_by_field_name("function");
                let args = n.child_by_field_name("arguments");
                if let (Some(func), Some(args)) = (func, args) {
                    let callee = self.text(func);
                    if callee == "require" || func.kind() == "import" {
                        if let Some(module) = first_string(args, self.src) {
                            self.import(&module, n, Vec::new(), false, false);
                            return;
                        }
                    }
                    self.ts_callee(func, s, depth);
                    // Arguments and type arguments (`useRef<Handle>(null)`).
                    self.children_except(n, s, depth, Some(func));
                } else {
                    self.children(n, s, depth);
                }
            }
            "new_expression" => {
                let ctor = n.child_by_field_name("constructor");
                if let Some(ctor) = ctor {
                    self.ts_callee(ctor, s, depth);
                }
                self.children_except(n, s, depth, ctor);
            }
            "jsx_opening_element" | "jsx_self_closing_element" => {
                if let Some(name) = n.child_by_field_name("name") {
                    if self.text(name).starts_with(|c: char| c.is_ascii_uppercase()) || name.kind() != "identifier" {
                        self.ts_callee(name, s, depth);
                    }
                }
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.children_by_field_name("attribute", &mut cursor).collect();
                for attr in kids {
                    self.visit(attr, s, depth + 1);
                }
            }
            "identifier" | "shorthand_property_identifier" | "shorthand_property_identifier_pattern" => {
                self.reference(n, RefKind::Ident, s, None)
            }
            "type_identifier" => self.reference(n, RefKind::Type, s, None),
            "nested_type_identifier" => {
                let module = n.child_by_field_name("module");
                if let (Some(name), Some(module)) = (n.child_by_field_name("name"), module) {
                    let q = self.text(module);
                    self.reference(name, RefKind::Type, s, Some(q));
                    self.visit(module, s, depth + 1);
                }
            }
            "member_expression" => {
                if let Some(object) = n.child_by_field_name("object") {
                    self.visit(object, s, depth + 1);
                }
            }
            "property_identifier" | "private_property_identifier" | "jsx_closing_element" => {}
            _ => self.children(n, s, depth),
        }
    }

    fn ts_declarator(&mut self, decl: Node, s: Scope, depth: usize) {
        let name = decl.child_by_field_name("name");
        let value = decl.child_by_field_name("value");
        // `const x = require('./x')` binds the module.
        if let (Some(name), Some(value)) = (name, value) {
            if value.kind() == "call_expression"
                && value.child_by_field_name("function").is_some_and(|f| self.text(f) == "require")
            {
                if let Some(module) = value.child_by_field_name("arguments").and_then(|a| first_string(a, self.src)) {
                    let local = (name.kind() == "identifier").then(|| self.text(name));
                    let b = self.binding(None, local, name);
                    let bindings = if local.is_some() { vec![b] } else { Vec::new() };
                    self.import(&module, decl, bindings, false, false);
                    return self.visit(name, s, depth + 1);
                }
            }
        }
        let Some(name) = name.filter(|n| n.kind() == "identifier") else {
            return self.children(decl, s, depth);
        };
        let wrapped = value
            .filter(|v| v.kind() == "call_expression")
            .and_then(|v| v.child_by_field_name("function"))
            .is_some_and(|f| {
                let callee = self.text(f);
                matches!(callee.strip_prefix("React.").unwrap_or(callee), "useCallback" | "memo" | "forwardRef" | "lazy")
            });
        let kind = match value.map(|v| v.kind()) {
            Some("arrow_function" | "function_expression" | "function" | "generator_function") => Kind::Function,
            Some("class") => Kind::Class,
            _ if wrapped => Kind::Function,
            _ => Kind::Variable,
        };
        let id = if s.top() {
            self.def(name, decl, kind, s, s.exported)
        } else if kind == Kind::Function {
            self.def(name, decl, kind, Scope { ty: NONE, ..s }, false)
        } else {
            NONE
        };
        let inner = if kind == Kind::Function && id != NONE { Scope { func: id, exported: false, ..s } } else { Scope { exported: false, ..s } };
        self.children_except(decl, inner, depth, Some(name));
    }

    fn ts_callee(&mut self, func: Node, s: Scope, depth: usize) {
        match func.kind() {
            "identifier" => self.reference(func, RefKind::Call, s, None),
            "member_expression" => {
                let (Some(prop), Some(obj)) = (func.child_by_field_name("property"), func.child_by_field_name("object")) else {
                    return self.children(func, s, depth);
                };
                let qual = match obj.kind() {
                    "identifier" | "this" | "super" => self.text(obj),
                    _ => "",
                };
                self.reference(prop, RefKind::Call, s, Some(qual));
                self.visit(obj, s, depth + 1);
            }
            "nested_identifier" => {
                let text = self.text(func);
                if let Some((q, _)) = text.rsplit_once('.') {
                    if let Some(last) = func.named_child(func.named_child_count().saturating_sub(1) as u32) {
                        self.reference(last, RefKind::Call, s, Some(q));
                    }
                }
            }
            _ => self.visit(func, s, depth + 1),
        }
    }

    fn ts_heritage(&mut self, heritage: Node, ty: u32) {
        let mut cursor = heritage.walk();
        let kids: Vec<Node> = heritage.named_children(&mut cursor).collect();
        for clause in kids {
            match clause.kind() {
                "extends_clause" => {
                    let mut c2 = clause.walk();
                    let vals: Vec<Node> = clause.children_by_field_name("value", &mut c2).collect();
                    for v in vals {
                        if let Some(t) = last_name(v) {
                            self.rel(ty, t, RelKind::Extends);
                        }
                    }
                }
                "implements_clause" => {
                    let mut c2 = clause.walk();
                    let types: Vec<Node> = clause.named_children(&mut c2).collect();
                    for t in types {
                        if let Some(t) = last_type_ident(t) {
                            self.rel(ty, t, RelKind::Implements);
                        }
                    }
                }
                // JavaScript: `class A extends B` puts the expression directly here.
                _ => {
                    if let Some(t) = last_name(clause) {
                        self.rel(ty, t, RelKind::Extends);
                    }
                }
            }
        }
    }

    fn ts_import(&mut self, n: Node) {
        let Some(module) = n.child_by_field_name("source").and_then(|s| string_value(s, self.src)) else { return };
        let mut bindings = Vec::new();
        let mut cursor = n.walk();
        let clauses: Vec<Node> = n.named_children(&mut cursor).filter(|c| c.kind() == "import_clause").collect();
        for clause in clauses {
            let mut c2 = clause.walk();
            let parts: Vec<Node> = clause.named_children(&mut c2).collect();
            for part in parts {
                match part.kind() {
                    "identifier" => {
                        let local = self.text(part);
                        bindings.push(self.binding(Some("default"), Some(local), part));
                    }
                    "namespace_import" => {
                        if let Some(id) = part.named_child(0) {
                            let local = self.text(id);
                            bindings.push(self.binding(None, Some(local), id));
                        }
                    }
                    "named_imports" => {
                        let mut c3 = part.walk();
                        let specs: Vec<Node> = part.named_children(&mut c3).filter(|c| c.kind() == "import_specifier").collect();
                        for spec in specs {
                            if let Some(name) = spec.child_by_field_name("name") {
                                let alias = spec.child_by_field_name("alias");
                                let (name_t, local_t) = (self.text(name), alias.map(|a| self.text(a)));
                                bindings.push(self.binding(Some(name_t), Some(local_t.unwrap_or(name_t)), alias.unwrap_or(name)));
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        self.import(&module, n, bindings, false, false);
    }

    fn ts_export(&mut self, n: Node, s: Scope, depth: usize) {
        let source = n.child_by_field_name("source").and_then(|s| string_value(s, self.src));
        let mut cursor = n.walk();
        let kids: Vec<Node> = n.children(&mut cursor).collect();
        let mut bindings = Vec::new();
        let mut glob = false;
        let is_default = kids.iter().any(|c| c.kind() == "default");
        for child in kids {
            match child.kind() {
                "export_clause" => {
                    let mut c2 = child.walk();
                    let specs: Vec<Node> = child.named_children(&mut c2).filter(|c| c.kind() == "export_specifier").collect();
                    for spec in specs {
                        let Some(name) = spec.child_by_field_name("name") else { continue };
                        let alias = spec.child_by_field_name("alias");
                        if source.is_some() {
                            let (name_t, local_t) = (self.text(name), alias.map(|a| self.text(a)));
                            bindings.push(self.binding(Some(name_t), Some(local_t.unwrap_or(name_t)), spec));
                        } else {
                            let id = self.intern(self.text(name));
                            self.local_exports.push(id);
                            if let Some(alias) = alias {
                                let alias = self.intern(self.text(alias));
                                self.f.aliases.push((alias, id));
                            }
                            self.reference(name, RefKind::Ident, s, None);
                        }
                    }
                }
                "namespace_export" => {
                    if let Some(id) = child.named_child(0) {
                        let local = self.text(id);
                        bindings.push(self.binding(None, Some(local), id));
                    }
                }
                "*" => glob = true,
                "string" | "comment" => {}
                _ if child.is_named() => {
                    let named = if child.kind() == "identifier" { Some(child) } else { child.child_by_field_name("name") };
                    if let (true, Some(named)) = (is_default, named) {
                        self.f.default_export = self.intern(self.text(named));
                    }
                    if child.kind() == "identifier" {
                        // `export default foo`
                        self.reference(child, RefKind::Ident, s, None);
                    } else {
                        self.visit(child, Scope { exported: true, ..s }, depth + 1);
                    }
                }
                _ => {}
            }
        }
        if let Some(module) = source {
            self.import(&module, n, bindings, true, glob);
        }
    }

    // ---------- Python ----------

    fn python(&mut self, n: Node, s: Scope, depth: usize) {
        match n.kind() {
            "import_statement" => {
                let mut cursor = n.walk();
                let names: Vec<Node> = n.children_by_field_name("name", &mut cursor).collect();
                for name in names {
                    let (module, local) = match name.kind() {
                        "aliased_import" => (
                            name.child_by_field_name("name").map(|m| self.text(m)).unwrap_or(""),
                            name.child_by_field_name("alias").map(|a| self.text(a)),
                        ),
                        _ => (self.text(name), None),
                    };
                    // `import a.b` binds `a`; `import a.b as c` binds the module itself.
                    let (module_bound, local) = match local {
                        Some(alias) => (module, alias),
                        None => (module.split('.').next().unwrap_or(module), module.split('.').next().unwrap_or(module)),
                    };
                    let b = self.binding(None, Some(local), name);
                    self.import(module_bound, n, vec![b], false, false);
                }
            }
            "import_from_statement" => {
                let Some(module) = n.child_by_field_name("module_name").map(|m| self.text(m)) else { return };
                let mut bindings = Vec::new();
                let mut glob = false;
                let mut cursor = n.walk();
                let kids: Vec<Node> = n.named_children(&mut cursor).collect();
                for child in kids.into_iter().skip(1) {
                    match child.kind() {
                        "dotted_name" => {
                            let t = self.text(child);
                            bindings.push(self.binding(Some(t), Some(t), child));
                        }
                        "aliased_import" => {
                            let name = child.child_by_field_name("name").map(|m| self.text(m)).unwrap_or("");
                            let alias = child.child_by_field_name("alias").map(|a| self.text(a)).unwrap_or(name);
                            bindings.push(self.binding(Some(name), Some(alias), child));
                        }
                        "wildcard_import" => glob = true,
                        _ => {}
                    }
                }
                self.import(module, n, bindings, false, glob);
            }
            "class_definition" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                let exported = s.top() && !self.text(name).starts_with('_');
                let id = if s.func == NONE { self.def(name, n, Kind::Class, s, exported) } else { NONE };
                let ty = if id != NONE { self.intern(self.text(name)) } else { NONE };
                if let Some(supers) = n.child_by_field_name("superclasses") {
                    let mut cursor = supers.walk();
                    let bases: Vec<Node> = supers.named_children(&mut cursor).collect();
                    for base in bases {
                        if let Some(t) = last_name(base) {
                            self.rel(ty, t, RelKind::Extends);
                        }
                    }
                    self.children(supers, s, depth);
                }
                if let Some(body) = n.child_by_field_name("body") {
                    let inner = if ty != NONE { Scope { ty, func: NONE, exported: false } } else { s };
                    self.children(body, inner, depth);
                }
            }
            "function_definition" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                let id = if s.func == NONE {
                    let kind = if s.ty != NONE { Kind::Method } else { Kind::Function };
                    let exported = s.top() && !self.text(name).starts_with('_');
                    self.def(name, n, kind, s, exported)
                } else {
                    s.func
                };
                self.children_except(n, Scope { func: id, ..s }, depth, Some(name));
            }
            "assignment" if s.func == NONE => {
                let left = n.child_by_field_name("left").filter(|l| l.kind() == "identifier");
                if let Some(left) = left {
                    let kind = if s.ty != NONE { Kind::Field } else { Kind::Variable };
                    let exported = s.top() && !self.text(left).starts_with('_');
                    self.def(left, n, kind, s, exported);
                    if let (Some(ty), true) = (n.child_by_field_name("type"), s.ty != NONE) {
                        self.has_types(s.ty, ty, "identifier", 0);
                    }
                    self.children_except(n, s, depth, Some(left));
                } else {
                    self.children(n, s, depth);
                }
            }
            "call" => {
                if let Some(func) = n.child_by_field_name("function") {
                    match func.kind() {
                        "identifier" => self.reference(func, RefKind::Call, s, None),
                        "attribute" => {
                            if let (Some(attr), Some(obj)) = (func.child_by_field_name("attribute"), func.child_by_field_name("object")) {
                                let qual = if obj.kind() == "identifier" { self.text(obj) } else { "" };
                                self.reference(attr, RefKind::Call, s, Some(qual));
                                self.visit(obj, s, depth + 1);
                            }
                        }
                        _ => self.visit(func, s, depth + 1),
                    }
                }
                if let Some(args) = n.child_by_field_name("arguments") {
                    self.children(args, s, depth);
                }
            }
            "attribute" => {
                if let Some(obj) = n.child_by_field_name("object") {
                    self.visit(obj, s, depth + 1);
                }
            }
            "keyword_argument" => {
                if let Some(value) = n.child_by_field_name("value") {
                    self.visit(value, s, depth + 1);
                }
            }
            "identifier" => self.reference(n, RefKind::Ident, s, None),
            _ => self.children(n, s, depth),
        }
    }

    // ---------- Go ----------

    fn go(&mut self, n: Node, s: Scope, depth: usize) {
        let exported = |name: &str| name.starts_with(|c: char| c.is_uppercase());
        match n.kind() {
            "package_clause" => {}
            "import_spec" => {
                let Some(path) = n.child_by_field_name("path").and_then(|p| string_value(p, self.src)) else { return };
                let alias = n.child_by_field_name("name");
                match alias.map(|a| (a.kind(), self.text(a))) {
                    Some(("blank_identifier", _)) => self.import(&path, n, Vec::new(), false, false),
                    Some(("dot", _)) => self.import(&path, n, Vec::new(), false, true),
                    Some((_, local)) => {
                        let b = self.binding(None, Some(local), n);
                        self.import(&path, n, vec![b], false, false);
                    }
                    None => {
                        let local = go_package_name(&path);
                        let b = self.binding(None, Some(&local), n);
                        self.import(&path, n, vec![b], false, false);
                    }
                }
            }
            "function_declaration" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                let e = exported(self.text(name));
                let id = self.def(name, n, Kind::Function, s, e);
                self.children_except(n, Scope { func: id, ..s }, depth, Some(name));
            }
            "method_declaration" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                let recv = n.child_by_field_name("receiver").and_then(last_type_ident);
                let ty = recv.map_or(NONE, |r| self.intern(self.text(r)));
                let e = exported(self.text(name));
                let id = self.def(name, n, Kind::Method, Scope { ty, ..s }, e);
                self.children_except(n, Scope { func: id, ty, exported: false }, depth, Some(name));
            }
            "type_spec" | "type_alias" => {
                let Some(name) = n.child_by_field_name("name") else { return };
                let ty_node = n.child_by_field_name("type");
                let kind = match ty_node.map(|t| t.kind()) {
                    Some("struct_type") => Kind::Struct,
                    Some("interface_type") => Kind::Interface,
                    _ => Kind::Type,
                };
                let e = exported(self.text(name));
                if s.func == NONE {
                    self.def(name, n, kind, s, e);
                }
                let ty = self.intern(self.text(name));
                let inner = Scope { ty, func: s.func, exported: false };
                match (kind, ty_node) {
                    (Kind::Struct, Some(st)) => {
                        let mut cursor = st.walk();
                        let lists: Vec<Node> = st.named_children(&mut cursor).collect();
                        for list in lists {
                            let mut c2 = list.walk();
                            let fields: Vec<Node> = list.named_children(&mut c2).filter(|f| f.kind() == "field_declaration").collect();
                            for field in fields {
                                let mut c3 = field.walk();
                                let names: Vec<Node> = field.children_by_field_name("name", &mut c3).collect();
                                let fty = field.child_by_field_name("type");
                                if names.is_empty() {
                                    if let Some(t) = fty.and_then(last_type_ident) {
                                        self.rel(ty, t, RelKind::Extends);
                                    }
                                }
                                for fname in &names {
                                    let e = exported(self.text(*fname));
                                    self.def(*fname, field, Kind::Field, inner, e);
                                }
                                if let Some(fty) = fty {
                                    if !names.is_empty() {
                                        self.has_types(ty, fty, "type_identifier", 0);
                                    }
                                    self.visit(fty, s, depth + 1);
                                }
                            }
                        }
                    }
                    (Kind::Interface, Some(it)) => {
                        let mut cursor = it.walk();
                        let elems: Vec<Node> = it.named_children(&mut cursor).collect();
                        for elem in elems {
                            match elem.kind() {
                                "method_elem" | "method_spec" => {
                                    if let Some(m) = elem.child_by_field_name("name") {
                                        let e = exported(self.text(m));
                                        self.def(m, elem, Kind::Method, inner, e);
                                        self.children_except(elem, s, depth + 1, Some(m));
                                    }
                                }
                                "type_elem" => {
                                    if let Some(t) = last_type_ident(elem) {
                                        self.rel(ty, t, RelKind::Extends);
                                    }
                                    self.visit(elem, s, depth + 1);
                                }
                                _ => self.visit(elem, s, depth + 1),
                            }
                        }
                    }
                    _ => {
                        if let Some(t) = ty_node {
                            self.visit(t, s, depth + 1);
                        }
                    }
                }
            }
            "const_spec" | "var_spec" if s.func == NONE => {
                let mut cursor = n.walk();
                let names: Vec<Node> = n.children_by_field_name("name", &mut cursor).collect();
                let kind = if n.kind() == "const_spec" { Kind::Const } else { Kind::Variable };
                for name in &names {
                    let e = exported(self.text(*name));
                    self.def(*name, n, kind, s, e);
                }
                let mut cursor = n.walk();
                let rest: Vec<Node> = n.named_children(&mut cursor).filter(|c| !names.contains(c)).collect();
                for child in rest {
                    self.visit(child, s, depth + 1);
                }
            }
            "call_expression" => {
                if let Some(func) = n.child_by_field_name("function") {
                    match func.kind() {
                        "identifier" => self.reference(func, RefKind::Call, s, None),
                        "selector_expression" => {
                            if let (Some(field), Some(op)) = (func.child_by_field_name("field"), func.child_by_field_name("operand")) {
                                let qual = if op.kind() == "identifier" { self.text(op) } else { "" };
                                self.reference(field, RefKind::Call, s, Some(qual));
                                self.visit(op, s, depth + 1);
                            }
                        }
                        _ => self.visit(func, s, depth + 1),
                    }
                }
                if let Some(args) = n.child_by_field_name("arguments") {
                    self.children(args, s, depth);
                }
            }
            "selector_expression" => {
                if let (Some(field), Some(op)) = (n.child_by_field_name("field"), n.child_by_field_name("operand")) {
                    if op.kind() == "identifier" {
                        let qual = self.text(op);
                        self.reference(field, RefKind::Ident, s, Some(qual));
                    }
                    self.visit(op, s, depth + 1);
                }
            }
            "qualified_type" => {
                if let (Some(pkg), Some(name)) = (n.child_by_field_name("package"), n.child_by_field_name("name")) {
                    self.reference(pkg, RefKind::Ident, s, None);
                    let qual = self.text(pkg);
                    self.reference(name, RefKind::Type, s, Some(qual));
                }
            }
            "identifier" | "package_identifier" => self.reference(n, RefKind::Ident, s, None),
            "type_identifier" => self.reference(n, RefKind::Type, s, None),
            "field_identifier" => {}
            _ => self.children(n, s, depth),
        }
    }
}

fn is_pub(n: Node) -> bool {
    let mut cursor = n.walk();
    let found = n.children(&mut cursor).any(|c| c.kind() == "visibility_modifier");
    found
}

/// The last type name in a type expression (`a::B<T>` -> `B`, `*S` -> `S`).
fn last_type_ident(n: Node) -> Option<Node> {
    match n.kind() {
        "type_identifier" => Some(n),
        "generic_type" | "scoped_type_identifier" | "pointer_type" | "reference_type" | "nested_type_identifier"
        | "qualified_type" | "parameter_declaration" | "parameter_list" | "type_elem" | "constrained_type_parameter" => {
            if let Some(t) = n.child_by_field_name("type").or_else(|| n.child_by_field_name("name")) {
                if let Some(found) = last_type_ident(t) {
                    return Some(found);
                }
            }
            let mut cursor = n.walk();
            let kids: Vec<Node> = n.named_children(&mut cursor).collect();
            kids.into_iter().rev().find_map(last_type_ident)
        }
        _ => None,
    }
}

/// The last identifier of a (possibly dotted) expression: `m.C` -> `C`.
fn last_name(n: Node) -> Option<Node> {
    match n.kind() {
        "identifier" | "type_identifier" | "property_identifier" => Some(n),
        "member_expression" => n.child_by_field_name("property"),
        "attribute" => n.child_by_field_name("attribute"),
        "generic_type" | "call_expression" => n
            .child_by_field_name("name")
            .or_else(|| n.child_by_field_name("function"))
            .and_then(last_name),
        _ => None,
    }
}

/// Text of a string literal node without its quotes.
fn string_value(n: Node, src: &[u8]) -> Option<String> {
    let raw = std::str::from_utf8(&src[n.byte_range()]).ok()?;
    let trimmed = raw.trim_matches(|c| c == '"' || c == '\'' || c == '`');
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn first_string(args: Node, src: &[u8]) -> Option<String> {
    let first = args.named_child(0)?;
    matches!(first.kind(), "string" | "template_string")
        .then(|| string_value(first, src))
        .flatten()
}

/// Default binding of a Go import path: its last segment, minus a `/vN` suffix.
pub fn go_package_name(path: &str) -> String {
    let mut parts = path.rsplit('/');
    let mut last = parts.next().unwrap_or(path);
    if last.len() > 1 && last.starts_with('v') && last[1..].chars().all(|c| c.is_ascii_digit()) {
        last = parts.next().unwrap_or(last);
    }
    last.trim_start_matches("go-").replace(['-', '.'], "_")
}
