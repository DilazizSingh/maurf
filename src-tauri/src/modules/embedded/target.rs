//! What the firmware toolbar's Verify and Upload act on, and the hidden sketch
//! that builds one C or C++ file for a board. arduino-cli only builds folders
//! whose main file is a .ino, so a lone source file is copied, with the local
//! files it includes, into Maurf's app data folder next to a generated .ino.
//! The user's files are only read; copies and build output never land in
//! their folders. File contents are never logged.

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use super::detect::{self, EmbeddedProject};
use crate::modules::fs::to_canon;
use crate::modules::shell::diagnose::Problem;

/// Sources and headers bigger than this are not followed.
const MAX_FILE: u64 = 4 << 20;
/// A one-file sketch pulls in at most this many local files.
const MAX_FILES: usize = 256;
/// How many folders up from a file a platformio.ini is looked for.
const PIO_DEPTH: usize = 12;
const SOURCES: [&str; 4] = ["cpp", "c", "cc", "cxx"];
const HEADERS: [&str; 4] = ["h", "hpp", "hh", "hxx"];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    /// The project Verify builds; None when one file is built as a hidden sketch.
    pub project: Option<EmbeddedProject>,
    /// The C, C++ or loose .ino file built as a hidden sketch.
    pub file: Option<String>,
    /// The sketch, file or project folder name, for the toolbar.
    pub name: String,
    /// Where its board, port and serial settings are remembered: the project root or the file.
    pub key: String,
    /// "desktop": main() without setup() and loop(); "espidf": app_main() without Arduino.
    pub hint: Option<&'static str>,
}

fn project_target(project: EmbeddedProject) -> Target {
    let root = match &project {
        EmbeddedProject::Arduino { root, .. } | EmbeddedProject::Platformio { root, .. } | EmbeddedProject::Rust { root, .. } => root.clone(),
    };
    let name = Path::new(&root).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| root.clone());
    Target { project: Some(project), file: None, name, key: root, hint: None }
}

fn ext_of(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase()
}

fn read_small(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    (meta.is_file() && meta.len() <= MAX_FILE).then(|| std::fs::read(path).ok()).flatten().map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// The nearest folder above `file` with a platformio.ini.
fn pio_root(file: &Path) -> Option<PathBuf> {
    file.ancestors().skip(1).take(PIO_DEPTH).find(|d| d.join("platformio.ini").is_file()).map(Path::to_path_buf)
}

/// In order: the open firmware project; the sketch an .ino (or a source next
/// to it) belongs to; the PlatformIO project a file sits in; a lone .ino, .c
/// or .cpp built as a hidden sketch. Anything else has no target.
pub fn resolve(open: Option<&EmbeddedProject>, file: Option<&Path>) -> Option<Target> {
    if let Some(project) = open {
        return Some(project_target(project.clone()));
    }
    let file = file?;
    let ext = ext_of(file);
    let ino = matches!(ext.as_str(), "ino" | "pde");
    if !ino && !SOURCES.contains(&ext.as_str()) {
        return None;
    }
    if let Some(sketch @ EmbeddedProject::Arduino { .. }) = file.parent().and_then(detect::detect) {
        return Some(project_target(sketch));
    }
    if let Some(pio) = pio_root(file).and_then(|r| detect::detect(&r)) {
        return Some(project_target(pio));
    }
    let path = to_canon(file);
    let hint = if ino { None } else { read_small(file).and_then(|t| hint(&t)) };
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Some(Target { project: None, file: Some(path.clone()), name, key: path, hint })
}

static COMMENTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)/\*.*?\*/|//[^\n]*").expect("comment pattern"));
static MAIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(?:int|void)\s+main\s*\(").expect("main pattern"));
static SETUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bvoid\s+setup\s*\(\s*(?:void\s*)?\)").expect("setup pattern"));
static LOOP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bvoid\s+loop\s*\(\s*(?:void\s*)?\)").expect("loop pattern"));
static APP_MAIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bvoid\s+app_main\s*\(").expect("app_main pattern"));
static ARDUINO_H: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)^\s*#\s*include\s*[<"]Arduino\.h[>"]"#).expect("Arduino.h pattern"));
static INCLUDE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)^\s*#\s*include\s*"([^"\n]+)""#).expect("include pattern"));

/// Why a source may not be meant for an Arduino board.
// shortcut: code inside #if 0 still counts; parse the preprocessor if hints misfire.
pub fn hint(text: &str) -> Option<&'static str> {
    let code = COMMENTS.replace_all(text, "");
    if SETUP.is_match(&code) && LOOP.is_match(&code) {
        None
    } else if APP_MAIN.is_match(&code) && !ARDUINO_H.is_match(&code) {
        Some("espidf")
    } else if MAIN.is_match(&code) {
        Some("desktop")
    } else {
        None
    }
}

// ---------------------------------------------------------------- the hidden sketch

/// The generated sketch of one file.
pub struct Sketch {
    /// The folder arduino-cli builds.
    pub root: PathBuf,
    /// Each copy and the file it came from.
    copies: Vec<(PathBuf, PathBuf)>,
}

/// arduino-cli wants a sketch folder named like its .ino: letters, digits and `_`.
fn sketch_name(file: &Path) -> String {
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut name: String = stem.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' }).take(40).collect();
    if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
        name.insert_str(0, "sketch_");
    }
    name
}

/// One folder per file under `dir`, so each keeps its own copies and build cache.
pub fn sketch_root(dir: &Path, file: &str) -> PathBuf {
    use sha2::Digest;
    let hash = sha2::Sha256::digest(file.as_bytes());
    let id: String = hash[..8].iter().map(|b| format!("{b:02x}")).collect();
    dir.join(id).join(sketch_name(Path::new(file)))
}

fn canonical(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path).ok().map(|p| PathBuf::from(to_canon(p)))
}

/// The file, the local files it includes with quotes (followed recursively),
/// and the .c or .cpp next to each header, all inside `bound`.
fn collect(main: &Path, bound: &Path, allowed: &dyn Fn(&Path) -> bool) -> Vec<PathBuf> {
    let mut seen = vec![main.to_path_buf()];
    let mut queue = VecDeque::from([main.to_path_buf()]);
    while let Some(file) = queue.pop_front() {
        let Some(dir) = file.parent() else { continue };
        let mut next: Vec<PathBuf> = match read_small(&file) {
            Some(text) => INCLUDE.captures_iter(&COMMENTS.replace_all(&text, "")).filter_map(|c| canonical(&dir.join(&c[1]))).collect(),
            None => Vec::new(),
        };
        if HEADERS.contains(&ext_of(&file).as_str()) {
            next.extend(SOURCES.iter().filter_map(|ext| canonical(&file.with_extension(ext))));
        }
        for found in next {
            if seen.len() < MAX_FILES && found.is_file() && found.starts_with(bound) && !seen.contains(&found) && allowed(&found) {
                seen.push(found.clone());
                queue.push_back(found);
            }
        }
    }
    seen
}

fn common_dir(files: &[PathBuf]) -> PathBuf {
    let mut base = files[0].parent().map(Path::to_path_buf).unwrap_or_default();
    for f in &files[1..] {
        while !f.starts_with(&base) && base.pop() {}
    }
    base
}

/// A C string literal of the path, as `#line` wants it.
fn line_path(path: &Path) -> String {
    to_canon(path).replace('\\', "\\\\").replace('"', "\\\"")
}

/// Writes what changed (unchanged files keep their times, so builds stay
/// incremental) and removes what is no longer part of the sketch.
fn sync(root: &Path, wanted: &BTreeMap<PathBuf, Vec<u8>>) -> Result<(), String> {
    for (rel, bytes) in wanted {
        let path = root.join(rel);
        if std::fs::read(&path).ok().as_deref() == Some(bytes.as_slice()) {
            continue;
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Could not prepare the build folder: {e}"))?;
        }
        std::fs::write(&path, bytes).map_err(|e| format!("Could not prepare the build folder: {e}"))?;
    }
    for entry in walkdir(root) {
        let rel = entry.strip_prefix(root).unwrap_or(&entry).to_path_buf();
        if !wanted.contains_key(&rel) {
            let _ = std::fs::remove_file(&entry);
        }
    }
    Ok(())
}

fn walkdir(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else { return out };
    for e in entries.flatten() {
        let path = e.path();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            out.extend(walkdir(&path));
        } else {
            out.push(path);
        }
    }
    out
}

/// Builds or refreshes the hidden sketch of `file` under `dir`. A .c or .cpp
/// goes into the sketch's `src/` (compiled recursively, layout kept so quoted
/// includes resolve) beside an empty main .ino; a loose .ino becomes the
/// main .ino itself, its neighbours placed as in a sketch folder. Every copy
/// but a .ino starts with `#line 1 "<original>"`, so compiler messages name
/// the user's file and line.
pub fn generate(dir: &Path, file: &Path, bound: &Path, allowed: &dyn Fn(&Path) -> bool) -> Result<Sketch, String> {
    let file = canonical(file).ok_or("The file is gone. Save it, then try again.")?;
    let bound = canonical(bound).unwrap_or_else(|| file.parent().map(Path::to_path_buf).unwrap_or_default());
    let ino = matches!(ext_of(&file).as_str(), "ino" | "pde");
    let files = collect(&file, &bound, allowed);
    let root = sketch_root(dir, &to_canon(&file));
    let name = sketch_name(&file);
    let main_ino = PathBuf::from(format!("{name}.ino"));
    let (base, prefix) = if ino {
        (file.parent().map(Path::to_path_buf).unwrap_or_default(), PathBuf::new())
    } else {
        (common_dir(&files), PathBuf::from("src"))
    };
    let mut wanted: BTreeMap<PathBuf, Vec<u8>> = BTreeMap::new();
    let mut copies = Vec::new();
    if !ino {
        wanted.insert(main_ino.clone(), b"// Generated by Maurf: the sketch is in src/. Edits here are overwritten.\n".to_vec());
    }
    for f in &files {
        let is_main = *f == file;
        let rel = if ino && is_main {
            main_ino.clone()
        } else {
            // A loose .ino's includes above its folder have no place in a sketch.
            let Ok(rel) = f.strip_prefix(&base) else { continue };
            prefix.join(rel)
        };
        let text = std::fs::read(f).map_err(|e| format!("Could not read {}: {e}", to_canon(f)))?;
        let bytes = if ino && is_main {
            text
        } else {
            let text = String::from_utf8_lossy(&text);
            let mut out = String::with_capacity(text.len() + 128);
            if is_main && !ARDUINO_H.is_match(&text) {
                out.push_str("#include <Arduino.h>\n");
            }
            out.push_str(&format!("#line 1 \"{}\"\n", line_path(f)));
            out.push_str(&text);
            out.into_bytes()
        };
        copies.push((root.join(&rel), f.clone()));
        wanted.insert(rel, bytes);
    }
    std::fs::create_dir_all(&root).map_err(|e| format!("Could not prepare the build folder: {e}"))?;
    sync(&root, &wanted)?;
    Ok(Sketch { root, copies })
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        let s = s.trim_start_matches(r"\\?\").replace('\\', "/");
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    norm(a) == norm(b)
}

impl Sketch {
    /// Points problems at the user's files, never at the copies.
    pub fn map_problems(&self, problems: &mut [Problem]) {
        let root = format!("{}/", to_canon(&self.root).replace('\\', "/").to_lowercase());
        for p in problems.iter_mut() {
            if let Some((_, original)) = self.copies.iter().find(|(copy, _)| same_path(&p.file, &to_canon(copy))) {
                p.file = to_canon(original);
            } else if p.file.replace('\\', "/").to_lowercase().starts_with(&root) {
                // Only the generated .ino is left, which holds none of the user's code.
                if let Some((_, main)) = self.copies.first() {
                    p.file = to_canon(main);
                    p.line = 1;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, rel: &str, text: &str) -> PathBuf {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path
    }

    #[test]
    fn hints_at_desktop_and_esp_idf_code() {
        assert_eq!(hint("#include <stdio.h>\nint main(void) { return 0; }"), Some("desktop"));
        assert_eq!(hint("void setup() {}\nvoid loop() {}\nint main() {}"), None);
        assert_eq!(hint("extern \"C\" void app_main(void) {}"), Some("espidf"));
        assert_eq!(hint("#include <Arduino.h>\nextern \"C\" void app_main() { initArduino(); }"), None);
        assert_eq!(hint("// int main() {}\nvoid helper() {}"), None);
        assert_eq!(hint("/* void setup() {} void loop() {} */ int main() {}"), Some("desktop"));
    }

    #[test]
    fn picks_the_target_in_order() {
        let tmp = tempfile::tempdir().unwrap();
        let blink = write(tmp.path(), "Blink/Blink.ino", "void setup(){}\nvoid loop(){}");
        let helper = write(tmp.path(), "Blink/helper.cpp", "int x;");
        let loose = write(tmp.path(), "loose/Thing.ino", "void setup(){}\nvoid loop(){}");
        let lone = write(tmp.path(), "code/main.cpp", "int main() { return 0; }");
        let pio_src = write(tmp.path(), "fw/src/main.cpp", "void setup(){}\nvoid loop(){}");
        write(tmp.path(), "fw/platformio.ini", "[env:esp32dev]\nboard = esp32dev\n");
        let other = write(tmp.path(), "code/notes.txt", "");

        let open = EmbeddedProject::Rust { root: "/r".into(), target: None, runner: None };
        assert_eq!(resolve(Some(&open), Some(&lone)).unwrap().project, Some(open));

        for sketch_file in [&blink, &helper] {
            let t = resolve(None, Some(sketch_file)).unwrap();
            assert!(matches!(t.project, Some(EmbeddedProject::Arduino { .. })), "{t:?}");
            assert_eq!(t.name, "Blink");
        }
        let t = resolve(None, Some(&pio_src)).unwrap();
        assert!(matches!(t.project, Some(EmbeddedProject::Platformio { .. })));
        assert_eq!(t.name, "fw");

        let t = resolve(None, Some(&lone)).unwrap();
        assert_eq!((t.project, t.name.as_str(), t.hint), (None, "main.cpp", Some("desktop")));
        assert_eq!(t.file.as_deref(), Some(to_canon(&lone).as_str()));
        let t = resolve(None, Some(&loose)).unwrap();
        assert_eq!((t.project, t.hint), (None, None));

        assert_eq!(resolve(None, Some(&other)), None);
        assert_eq!(resolve(None, None), None);
    }

    #[test]
    fn builds_a_hidden_sketch_from_the_file_and_its_local_includes() {
        let tmp = tempfile::tempdir().unwrap();
        let proj = tmp.path().join("proj");
        let main = write(&proj, "app/main.cpp", "#include \"led.h\"\n#include \"../common/util.h\"\n// #include \"commented.h\"\n#include <Wire.h>\nvoid setup() { led(); }\nvoid loop() {}\n");
        write(&proj, "app/led.h", "#pragma once\nvoid led();\n");
        write(&proj, "app/led.cpp", "#include <Arduino.h>\n#include \"led.h\"\nvoid led() {}\n");
        write(&proj, "common/util.h", "int util();\n");
        write(&proj, "app/commented.h", "#error never\n");
        write(&proj, "app/unrelated.cpp", "#error not part of the build\n");
        write(tmp.path(), "outside.h", "");
        let out = tmp.path().join("out");

        let sketch = generate(&out, &main, &proj, &|_| true).unwrap();
        let root = &sketch.root;
        let name = root.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(name, "main");
        assert!(root.join("main.ino").is_file());
        let copy = std::fs::read_to_string(root.join("src/app/main.cpp")).unwrap();
        let canon_main = to_canon(std::fs::canonicalize(&main).unwrap());
        assert!(copy.starts_with(&format!("#include <Arduino.h>\n#line 1 \"{canon_main}\"\n#include \"led.h\"")), "{copy}");
        let led = std::fs::read_to_string(root.join("src/app/led.cpp")).unwrap();
        assert!(led.starts_with("#line 1 ") && !led.starts_with("#include <Arduino.h>\n#line"), "{led}");
        assert!(root.join("src/app/led.h").is_file());
        assert!(root.join("src/common/util.h").is_file());
        assert!(!root.join("src/app/unrelated.cpp").exists());
        assert!(!root.join("src/app/commented.h").exists());
        // The user's folder gets nothing.
        assert_eq!(std::fs::read_dir(proj.join("app")).unwrap().count(), 5);

        // Unchanged copies keep their time; a dropped include is removed.
        let led_h = root.join("src/app/led.h");
        let before = std::fs::metadata(&led_h).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        generate(&out, &main, &proj, &|_| true).unwrap();
        assert_eq!(std::fs::metadata(&led_h).unwrap().modified().unwrap(), before);
        std::fs::write(&main, "#include \"led.h\"
void setup() {}
void loop() {}
").unwrap();
        let again = generate(&out, &main, &proj, &|_| true).unwrap();
        assert_eq!(&again.root, root);
        assert!(root.join("src/led.h").is_file() && root.join("src/main.cpp").is_file());
        assert!(!led_h.exists() && !root.join("src/common/util.h").exists());

        // Problems from copies point at the originals.
        let mut problems = vec![Problem {
            file: to_canon(root.join("src/led.h")),
            line: 2,
            column: None,
            severity: "error",
            message: "x".into(),
            source: "arduino-cli",
        }];
        again.map_problems(&mut problems);
        assert_eq!(problems[0].file, to_canon(std::fs::canonicalize(proj.join("app/led.h")).unwrap()));
    }

    #[test]
    fn a_loose_ino_becomes_the_main_file_and_disallowed_files_stay_out() {
        let tmp = tempfile::tempdir().unwrap();
        let ino = write(tmp.path(), "dl/My Sketch (1).ino", "#include \"cfg.h\"\n#include \"secret.h\"\nvoid setup(){}\nvoid loop(){}\n");
        write(tmp.path(), "dl/cfg.h", "#define X 1\n");
        let secret = write(tmp.path(), "dl/secret.h", "#define PASS \"x\"\n");
        let secret = std::fs::canonicalize(secret).unwrap();
        let sketch = generate(&tmp.path().join("out"), &ino, &tmp.path().join("dl"), &|p| canonical(p) != canonical(&secret)).unwrap();
        let name = sketch.root.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(name, "My_Sketch__1_");
        assert_eq!(std::fs::read_to_string(sketch.root.join(format!("{name}.ino"))).unwrap(), std::fs::read_to_string(&ino).unwrap());
        assert!(std::fs::read_to_string(sketch.root.join("cfg.h")).unwrap().starts_with("#line 1 "));
        assert!(!sketch.root.join("secret.h").exists());
        assert_eq!(sketch_name(Path::new("1st.cpp")), "sketch_1st");
    }
}
