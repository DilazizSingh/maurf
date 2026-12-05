use std::path::Path;
use std::sync::Arc;

use super::index::{build, strip_jsonc, update, Buffers, Index, Update};
use super::query::{report, run, Mode, RawHit, Resolver};

fn write(root: &Path, rel: &str, text: &str) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn fixture() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let r = dir.path();
    write(r, "Cargo.toml", "[package]\nname = \"demo-crate\"\nversion = \"0.1.0\"\n");
    write(
        r,
        "src/lib.rs",
        "pub mod shapes;\nmod util;\npub use shapes::Circle;\nuse crate::util::helper;\nuse std::io::Read;\n\npub fn area_sum() -> f64 {\n    helper();\n    Circle::new(1.0).area()\n}\n",
    );
    write(
        r,
        "src/shapes.rs",
        "pub trait Shape {\n    fn area(&self) -> f64;\n}\npub struct Point;\npub struct Circle {\n    r: f64,\n    origin: Point,\n}\nimpl Circle {\n    pub fn new(r: f64) -> Self {\n        Circle { r, origin: Point }\n    }\n}\nimpl Shape for Circle {\n    fn area(&self) -> f64 {\n        3.14 * self.r\n    }\n}\npub fn unused_pub() {}\n",
    );
    write(
        r,
        "src/util.rs",
        "use super::shapes::Missing;\n\npub fn helper() {\n    crate::shapes::Circle::new(2.0);\n}\n",
    );
    write(r, "web/tsconfig.json", "{\n  // comment\n  \"compilerOptions\": { \"paths\": { \"@/*\": [\"./*\"], }, },\n}\n");
    write(
        r,
        "web/a.ts",
        "import { b } from './b';\nimport { gone } from './nope';\nimport { unusedThing } from './b';\nexport function a() {\n  b();\n}\n",
    );
    write(
        r,
        "web/b.ts",
        "import { a } from './a';\nexport function b() {\n  a();\n}\nexport const unusedThing = 1;\nexport function lonely() {}\nexport class Animal {}\nexport interface Named { name(): string }\nexport class Dog extends Animal implements Named {\n  name() { return this.bark(); }\n  bark() { return 'w'; }\n}\nconst inner = 1;\nexport { inner as outer };\n",
    );
    write(
        r,
        "web/c.tsx",
        "import { a } from '@/a';\nimport Comp from './d';\nexport default function C() {\n  return <D />;\n}\nfunction D() {\n  a();\n  return <Comp />;\n}\nimport { outer } from './b';\nexport const useOuter = outer;\n",
    );
    write(r, "web/d.tsx", "export default function Thing() {\n  return null;\n}\n");
    write(r, "py/pkg/__init__.py", "");
    write(
        r,
        "py/pkg/mod.py",
        "from .other import thing\nimport os\n\nclass Base:\n    pass\n\nclass Child(Base):\n    def go(self):\n        self.run()\n\n    def run(self):\n        thing()\n",
    );
    write(r, "py/pkg/other.py", "def thing():\n    pass\n");
    write(r, "go/go.mod", "module example.com/m\n\ngo 1.22\n");
    write(
        r,
        "go/main.go",
        "package main\n\nimport (\n\t\"fmt\"\n\t\"example.com/m/lib\"\n)\n\nfunc main() {\n\tfmt.Println(lib.Hello())\n}\n",
    );
    write(
        r,
        "go/lib/lib.go",
        "package lib\n\ntype Speaker interface {\n\tSpeak() string\n}\n\ntype Dog struct{}\n\nfunc (d Dog) Speak() string { return \"w\" }\n\nfunc Hello() string { return Dog{}.Speak() }\n",
    );
    write(r, "src/.env", "API_KEY=SYNTHETIC_SECRET\n");
    write(r, "src/key.pem", "SYNTHETIC_SECRET\n");
    write(r, "node_modules/x/index.js", "export const x = 1;\n");
    dir
}

fn index(dir: &tempfile::TempDir) -> Index {
    build(&std::fs::canonicalize(dir.path()).unwrap(), None, &Buffers::default())
}

fn query(ix: &Index, mode: Mode, symbol: &str, at: Option<(&str, u32)>) -> Vec<(String, u32, &'static str, bool)> {
    let r = Resolver::new(ix);
    let at = at.map(|(rel, line)| (ix.by_rel[rel], line - 1));
    let targets = r.targets(symbol, at);
    assert!(!targets.syms.is_empty(), "no target for {symbol}");
    let hits: Vec<RawHit> = run(&r, mode, &targets.syms);
    hits.into_iter()
        .map(|h| (ix.file(h.file).rel.clone(), h.line + 1, h.kind, h.approximate))
        .collect()
}

fn has(hits: &[(String, u32, &'static str, bool)], rel: &str, line: u32, approximate: bool) -> bool {
    hits.iter().any(|h| h.0 == rel && h.1 == line && h.3 == approximate)
}

#[test]
fn indexes_sources_but_never_secrets_or_pruned_dirs() {
    let dir = fixture();
    let ix = index(&dir);
    assert!(ix.by_rel.contains_key("src/lib.rs"));
    assert!(ix.by_rel.contains_key("web/c.tsx"));
    assert!(ix.by_rel.contains_key("go/lib/lib.go"));
    assert!(!ix.files.iter().any(|f| f.rel.contains("node_modules") || f.rel.ends_with(".env") || f.rel.ends_with(".pem")));
}

#[test]
fn rust_references_follow_reexports_and_paths() {
    let dir = fixture();
    let ix = index(&dir);
    let hits = query(&ix, Mode::References, "Circle", Some(("src/shapes.rs", 5)));
    assert!(has(&hits, "src/shapes.rs", 5, false), "{hits:?}");
    // `pub use shapes::Circle` and `Circle::new` in lib.rs, the full path in util.rs.
    assert!(has(&hits, "src/lib.rs", 3, false), "{hits:?}");
    assert!(has(&hits, "src/lib.rs", 9, false), "{hits:?}");
    assert!(has(&hits, "src/util.rs", 4, false), "{hits:?}");
}

#[test]
fn rust_callers_callees_impls_and_members() {
    let dir = fixture();
    let ix = index(&dir);
    let callers = query(&ix, Mode::Callers, "Circle::new", None);
    assert!(has(&callers, "src/lib.rs", 9, false), "{callers:?}");
    assert!(has(&callers, "src/util.rs", 4, false), "{callers:?}");

    let callees = query(&ix, Mode::Callees, "area_sum", None);
    assert!(has(&callees, "src/lib.rs", 8, false), "{callees:?}");
    // `.area()` on an expression: the receiver type is unknown.
    assert!(callees.iter().any(|h| h.1 == 9 && h.3), "{callees:?}");

    let impls = query(&ix, Mode::Implementations, "Shape", None);
    assert!(has(&impls, "src/shapes.rs", 14, false), "{impls:?}");

    let members = query(&ix, Mode::Members, "Circle", Some(("src/shapes.rs", 5)));
    let kinds: Vec<&str> = members.iter().map(|h| h.2).collect();
    for kind in ["field", "method", "implements", "has"] {
        assert!(kinds.contains(&kind), "{kind} missing in {members:?}");
    }
}

#[test]
fn typescript_aliases_defaults_and_classes() {
    let dir = fixture();
    let ix = index(&dir);
    let refs = query(&ix, Mode::References, "a", Some(("web/a.ts", 4)));
    assert!(has(&refs, "web/b.ts", 1, false), "{refs:?}");
    assert!(has(&refs, "web/b.ts", 3, false), "{refs:?}");
    // Through the `@/*` tsconfig path alias.
    assert!(has(&refs, "web/c.tsx", 1, false), "{refs:?}");
    assert!(has(&refs, "web/c.tsx", 7, false), "{refs:?}");

    let comp = query(&ix, Mode::References, "Comp", Some(("web/c.tsx", 8)));
    assert!(has(&comp, "web/d.tsx", 1, false), "default export: {comp:?}");

    let impls = query(&ix, Mode::Implementations, "Animal", None);
    assert!(has(&impls, "web/b.ts", 9, false), "{impls:?}");
    let callees = query(&ix, Mode::Callees, "Dog.name", None);
    assert!(has(&callees, "web/b.ts", 10, false), "this.bark(): {callees:?}");
}

#[test]
fn python_and_go_resolution() {
    let dir = fixture();
    let ix = index(&dir);
    let refs = query(&ix, Mode::Callers, "thing", None);
    assert!(has(&refs, "py/pkg/mod.py", 12, false), "{refs:?}");
    let run_callers = query(&ix, Mode::Callers, "Child.run", None);
    assert!(has(&run_callers, "py/pkg/mod.py", 9, false), "{run_callers:?}");
    let sub = query(&ix, Mode::Implementations, "Base", None);
    assert!(has(&sub, "py/pkg/mod.py", 7, false), "{sub:?}");

    let hello = query(&ix, Mode::Callers, "Hello", None);
    assert!(has(&hello, "go/main.go", 9, false), "{hello:?}");
    let speakers = query(&ix, Mode::Implementations, "Speaker", None);
    assert!(speakers.iter().any(|h| h.0 == "go/lib/lib.go" && h.3), "{speakers:?}");
}

#[test]
fn import_report_finds_each_problem_kind() {
    let dir = fixture();
    let ix = index(&dir);
    let rep = report(&ix);
    let find = |kind: &str, rel: &str, needle: &str| {
        rep.issues.iter().find(|i| i.kind == kind && i.rel == rel && i.message.contains(needle))
    };
    assert!(find("unresolved", "web/a.ts", "./nope").is_some(), "{:?}", rep.issues);
    assert!(find("unresolved", "src/util.rs", "Missing").is_some(), "{:?}", rep.issues);
    assert!(find("unused_import", "web/a.ts", "unusedThing").is_some_and(|i| !i.approximate));
    // External Rust imports may be traits used only through their methods.
    assert!(find("unused_import", "src/lib.rs", "Read").is_none());
    assert!(find("unresolved", "web/c.tsx", "outer").is_none(), "{:?}", rep.issues);
    assert!(find("unused_import", "web/c.tsx", "outer").is_none(), "{:?}", rep.issues);
    let outer = query(&ix, Mode::Definition, "outer", Some(("web/c.tsx", 12)));
    assert!(has(&outer, "web/b.ts", 13, false), "alias export: {outer:?}");
    assert!(find("unused_import", "py/pkg/mod.py", "os").is_some());
    assert!(find("unused_import", "src/lib.rs", "helper").is_none());
    assert!(find("unused_export", "web/b.ts", "lonely").is_some());
    assert!(find("unused_export", "src/shapes.rs", "unused_pub").is_some());
    assert!(find("unused_export", "web/a.ts", "'a'").is_none());
    assert!(find("unused_export", "src/util.rs", "helper").is_none());
    let cycle = rep.cycles.iter().find(|c| c.rels.contains(&"web/a.ts".to_string())).expect("a.ts <-> b.ts");
    assert_eq!(cycle.rels, vec!["web/a.ts", "web/b.ts"]);
    // Rust `mod` declarations are containment, not imports.
    assert!(!rep.cycles.iter().any(|c| c.rels.iter().any(|r| r.ends_with(".rs"))), "{:?}", rep.cycles);
}

#[test]
fn rebuild_reparses_only_changed_files() {
    let dir = fixture();
    let first = index(&dir);
    std::thread::sleep(std::time::Duration::from_millis(20));
    write(dir.path(), "web/b.ts", "export function b() {}\nexport function fresh() {}\n");
    let second = build(&first.root, Some(&first), &Buffers::default());
    let same = |rel: &str| Arc::ptr_eq(&first.files[first.by_rel[rel] as usize], &second.files[second.by_rel[rel] as usize]);
    assert!(same("src/lib.rs"));
    assert!(!same("web/b.ts"));
    let r = Resolver::new(&second);
    assert!(!r.targets("fresh", None).syms.is_empty());
}

fn dirs(list: &[&str]) -> std::collections::BTreeSet<String> {
    list.iter().map(|d| d.to_string()).collect()
}

fn changed(prev: &Index, touched: &[&str], buffers: &Buffers) -> Index {
    match update(prev, &dirs(touched), buffers) {
        Update::Changed(next) => next,
        Update::Unchanged => panic!("expected a change for {touched:?}"),
        Update::Rebuild => panic!("expected an incremental update for {touched:?}"),
    }
}

/// An update must land exactly where a fresh build of the same tree does.
fn assert_matches_fresh_build(ix: &Index, buffers: &Buffers) {
    let fresh = build(&ix.root, None, buffers);
    let shape = |i: &Index| i.files.iter().map(|f| (f.rel.clone(), f.hash, f.buffer)).collect::<Vec<_>>();
    assert_eq!(shape(ix), shape(&fresh));
    assert_eq!(ix.resolved, fresh.resolved);
    assert_eq!(ix.walk.dirs, fresh.walk.dirs);
}

#[test]
fn updates_follow_edits_creates_renames_and_deletes() {
    let dir = fixture();
    let none = Buffers::default();
    let first = index(&dir);
    let same = |a: &Index, b: &Index, rel: &str| {
        Arc::ptr_eq(&a.files[a.by_rel[rel] as usize].facts, &b.files[b.by_rel[rel] as usize].facts)
    };

    // Edit in place: only that file is re-parsed.
    std::thread::sleep(std::time::Duration::from_millis(20));
    write(dir.path(), "src/util.rs", "pub fn helper() {}\npub fn added_later() {}\n");
    let edited = changed(&first, &["src"], &none);
    assert!(same(&first, &edited, "src/shapes.rs"));
    assert!(!same(&first, &edited, "src/util.rs"));
    assert!(!Resolver::new(&edited).targets("added_later", None).syms.is_empty());
    assert_matches_fresh_build(&edited, &none);

    // A touch that changes nothing the index records.
    write(dir.path(), "src/notes.txt", "not source");
    assert!(matches!(update(&edited, &dirs(&["src"]), &none), Update::Unchanged));

    // Same content, new stamp: the hash keeps the facts.
    std::thread::sleep(std::time::Duration::from_millis(20));
    let shapes = std::fs::read_to_string(dir.path().join("src/shapes.rs")).unwrap();
    write(dir.path(), "src/shapes.rs", &shapes);
    let touched = match update(&edited, &dirs(&["src"]), &none) {
        Update::Changed(next) => next,
        Update::Unchanged => edited,
        Update::Rebuild => panic!("no ignore file moved"),
    };

    // A new directory, and a file moved into it, keeps its facts.
    std::fs::create_dir_all(dir.path().join("web/moved/deeper")).unwrap();
    std::fs::rename(dir.path().join("web/d.tsx"), dir.path().join("web/moved/deeper/d.tsx")).unwrap();
    let moved = changed(&touched, &["web"], &none);
    assert!(moved.by_rel.contains_key("web/moved/deeper/d.tsx") && !moved.by_rel.contains_key("web/d.tsx"));
    assert!(Arc::ptr_eq(
        &touched.files[touched.by_rel["web/d.tsx"] as usize].facts,
        &moved.files[moved.by_rel["web/moved/deeper/d.tsx"] as usize].facts
    ));
    assert!(moved.walk.dirs.contains("web/moved/deeper"));
    assert_matches_fresh_build(&moved, &none);

    // A deleted directory drops its files and subdirectories.
    std::fs::remove_dir_all(dir.path().join("py")).unwrap();
    let deleted = changed(&moved, &["", "py", "py/pkg"], &none);
    assert!(!deleted.by_rel.keys().any(|rel| rel.starts_with("py/")));
    assert!(!deleted.walk.dirs.contains("py/pkg"));
    assert_matches_fresh_build(&deleted, &none);

    // Directories the index never walked are ignored.
    assert!(matches!(update(&deleted, &dirs(&["node_modules", "elsewhere"]), &none), Update::Unchanged));

    // A new ignore file can hide a whole subtree: a full build is asked for.
    write(dir.path(), "web/.gitignore", "moved/\n");
    assert!(matches!(update(&deleted, &dirs(&["web"]), &none), Update::Rebuild));
}

#[test]
fn unsaved_buffers_are_indexed_in_place_of_the_disk_copy() {
    let dir = fixture();
    let first = index(&dir);
    let key = crate::modules::fs::to_canon(first.root.join("web/b.ts"));
    let mut buffers = Buffers::default();
    buffers.insert(key, Arc::from("export function onScreenOnly() {}\n"));
    let open = changed(&first, &["web"], &buffers);
    let entry = &open.files[open.by_rel["web/b.ts"] as usize];
    assert!(entry.buffer);
    assert!(!Resolver::new(&open).targets("onScreenOnly", None).syms.is_empty());
    assert_matches_fresh_build(&open, &buffers);

    // Closing the buffer goes back to the disk copy.
    let none = Buffers::default();
    let closed = changed(&open, &["web"], &none);
    assert!(!closed.files[closed.by_rel["web/b.ts"] as usize].buffer);
    assert!(Resolver::new(&closed).targets("onScreenOnly", None).syms.is_empty());
    assert!(!Resolver::new(&closed).targets("lonely", None).syms.is_empty());
}

#[test]
fn jsonc_stripping_keeps_strings() {
    let text = "{ \"a\": \"@/*\", // x\n \"b\": [1, 2,], /* c */ \"u\": \"http://x\" }";
    let v: serde_json::Value = serde_json::from_str(&strip_jsonc(text)).unwrap();
    assert_eq!(v["a"], "@/*");
    assert_eq!(v["u"], "http://x");
    assert_eq!(v["b"].as_array().unwrap().len(), 2);
}

#[test]
fn deep_nesting_is_bounded() {
    // Same stack as the index workers.
    let facts = std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(|| {
            let mut parser = tree_sitter::Parser::new();
            let src = format!("const x = {}1{};", "[".repeat(5_000), "]".repeat(5_000));
            super::parse::extract(&mut parser, super::parse::Lang::JavaScript, &src).unwrap()
        })
        .unwrap()
        .join()
        .unwrap();
    assert_eq!(facts.defs.len(), 1);
}
