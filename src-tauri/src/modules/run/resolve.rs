//! What Run File runs for a file: the user's command for its extension, the
//! file's `#!` line (macOS, Linux), or the built-in command. The result is one
//! shell line for `cmd.exe /d /s /c` (Windows) or `/bin/sh -c`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Commands and tool paths that replace the built-in ones.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Overrides {
    /// Extension (lowercase, no dot) -> command template.
    pub commands: BTreeMap<String, String>,
    /// Tool id -> program path.
    pub tools: BTreeMap<String, String>,
}

impl Overrides {
    /// `self` (a project's) wins over `global`, key by key.
    pub fn over(&self, global: &Overrides) -> Overrides {
        let mut out = global.clone();
        out.commands.extend(self.commands.clone());
        out.tools.extend(self.tools.clone());
        out
    }
}

#[derive(Debug, PartialEq)]
pub struct Tool {
    pub id: &'static str,
    pub label: &'static str,
    /// The official download page.
    pub url: &'static str,
}

const RUST_URL: &str = "https://www.rust-lang.org/tools/install";
#[cfg(windows)]
const CC_URL: &str = "https://www.msys2.org/";
#[cfg(target_os = "macos")]
const CC_URL: &str = "https://developer.apple.com/xcode/resources/";
#[cfg(all(unix, not(target_os = "macos")))]
const CC_URL: &str = "https://gcc.gnu.org/install/";
#[cfg(windows)]
const BASH_URL: &str = "https://git-scm.com/downloads";
#[cfg(not(windows))]
const BASH_URL: &str = "https://www.gnu.org/software/bash/";

pub const TOOLS: &[Tool] = &[
    Tool { id: "python", label: "Python", url: "https://www.python.org/downloads/" },
    Tool { id: "node", label: "Node.js", url: "https://nodejs.org/en/download" },
    Tool { id: "typescript", label: "A TypeScript runner (Bun, Deno or tsx)", url: "https://bun.sh/" },
    Tool { id: "cargo", label: "Cargo", url: RUST_URL },
    Tool { id: "rustc", label: "Rust", url: RUST_URL },
    Tool { id: "cc", label: "A C compiler (gcc, clang or MSVC cl)", url: CC_URL },
    Tool { id: "cxx", label: "A C++ compiler (g++, clang++ or MSVC cl)", url: CC_URL },
    Tool { id: "go", label: "Go", url: "https://go.dev/dl/" },
    Tool { id: "java", label: "Java", url: "https://www.oracle.com/java/technologies/downloads/" },
    Tool { id: "dotnet", label: ".NET", url: "https://dotnet.microsoft.com/download" },
    Tool { id: "php", label: "PHP", url: "https://www.php.net/downloads.php" },
    Tool { id: "ruby", label: "Ruby", url: "https://www.ruby-lang.org/en/downloads/" },
    Tool { id: "lua", label: "Lua", url: "https://www.lua.org/download.html" },
    Tool { id: "bash", label: "Bash", url: BASH_URL },
    Tool { id: "powershell", label: "PowerShell", url: "https://learn.microsoft.com/powershell/scripting/install/installing-powershell" },
];

pub fn tool(id: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.id == id)
}

/// Shown after a failing PowerShell run: its error alone does not say what to do.
pub const PS_POLICY_HINT: &str = "If PowerShell said running scripts is disabled, its execution policy blocked this script. Maurf never changes that policy; run Get-ExecutionPolicy -List to see it, and see https://go.microsoft.com/fwlink/?LinkID=135170";

#[derive(Debug, PartialEq)]
pub enum Plan {
    Line { line: String, hint: Option<&'static str> },
    /// HTML: the default browser opens it.
    Browser,
}

#[derive(Debug, PartialEq)]
pub enum Error {
    NoCommand(String),
    Missing(&'static Tool),
    /// A path set in Settings > Run that does not exist.
    BadPath(&'static Tool, String),
    /// The program of a `#!` line was not found.
    Shebang(String),
}

impl Error {
    pub fn message(&self) -> String {
        match self {
            Error::NoCommand(ext) if ext.is_empty() => "This file has no run command. Add one in Settings > Run.".into(),
            Error::NoCommand(ext) => format!("There is no run command for .{ext} files. Add one in Settings > Run."),
            Error::Missing(t) => format!("{} was not found. Install it or set its path in Settings > Run.", t.label),
            Error::BadPath(t, p) => format!("The {} path set in Settings > Run was not found: {p}", t.label),
            Error::Shebang(p) => format!("{p} (from the file's #! line) was not found."),
        }
    }
}

/// What the resolver may ask of the machine.
pub struct Env<'a> {
    pub windows: bool,
    /// Started from a Visual Studio developer prompt, so `cl` works.
    pub msvc_dev: bool,
    /// Finds a command on PATH.
    pub find: &'a dyn Fn(&str) -> Option<PathBuf>,
}

pub struct Request<'a> {
    pub file: &'a Path,
    pub root: Option<&'a Path>,
    pub out_dir: &'a Path,
    /// As typed: shell syntax of the platform shell.
    pub args: &'a str,
    pub overrides: &'a Overrides,
    /// The file's first line, when it starts with `#!` (macOS, Linux only).
    pub shebang: Option<&'a str>,
}

/// Extensions with a built-in command on this platform.
pub fn builtin_exts(windows: bool) -> Vec<&'static str> {
    let mut exts = vec![
        "py", "js", "mjs", "cjs", "ts", "mts", "cts", "rs", "c", "cpp", "cc", "cxx", "go", "java", "cs",
        "php", "rb", "lua", "sh", "bash", "ps1", "html", "htm",
    ];
    if windows {
        exts.extend(["bat", "cmd"]);
    }
    exts
}

pub fn ext_of(file: &Path) -> String {
    file.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase()
}

/// Has a run command, and whether it opens a browser. Looks nothing up.
pub fn kind(file: &Path, overrides: &Overrides, windows: bool, shebang: Option<&str>) -> Option<bool> {
    let ext = ext_of(file);
    if overrides.commands.get(&ext).is_some_and(|c| !c.trim().is_empty()) {
        return Some(false);
    }
    if shebang.and_then(parse_shebang).is_some() {
        return Some(false);
    }
    builtin_exts(windows).contains(&ext.as_str()).then(|| ext == "html" || ext == "htm")
}

pub fn plan(req: &Request, env: &Env) -> Result<Plan, Error> {
    let ext = ext_of(req.file);
    let r = Resolver { req, env };
    if let Some(template) = req.overrides.commands.get(&ext).filter(|c| !c.trim().is_empty()) {
        let line = r.expand(template.trim())?;
        return Ok(Plan::Line { line: with_args(line, req.args, false), hint: None });
    }
    if let Some(words) = req.shebang.and_then(parse_shebang) {
        return r.shebang(words).map(|line| Plan::Line { line, hint: None });
    }
    r.builtin(&ext)
}

fn with_args(line: String, args: &str, separator: bool) -> String {
    let args = args.trim();
    match (args.is_empty(), separator) {
        (true, _) => line,
        (false, true) => format!("{line} -- {args}"),
        (false, false) => format!("{line} {args}"),
    }
}

pub fn quote(s: &str, windows: bool) -> String {
    if windows { quote_windows(s) } else { quote_unix(s) }
}

/// For `cmd.exe /s /c` and the program's own (C runtime) argument parsing:
/// `%` outside quotes and escaped with `^` (cmd expands it even inside
/// quotes), backslashes before a closing quote doubled.
fn quote_windows(s: &str) -> String {
    const PLAIN: &str = "_-.:\\/+@#$~[]{}";
    if !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || PLAIN.contains(c)) {
        return s.to_string();
    }
    let mut out = String::from("\"");
    let mut slashes = 0;
    for c in s.chars() {
        match c {
            '\\' => {
                slashes += 1;
                out.push(c);
            }
            '%' => {
                out.push_str(&"\\".repeat(slashes));
                out.push_str("\"^%\"");
                slashes = 0;
            }
            // Not legal in a Windows path; never let one end the quoting.
            '"' => slashes = 0,
            _ => {
                slashes = 0;
                out.push(c);
            }
        }
    }
    out.push_str(&"\\".repeat(slashes));
    out.push('"');
    out
}

fn quote_unix(s: &str) -> String {
    const PLAIN: &str = "_-.,:/@%+=";
    if !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || PLAIN.contains(c)) {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The words of a `#!` line, `env` and its options dropped.
pub fn parse_shebang(first_line: &str) -> Option<Vec<String>> {
    let line = first_line.strip_prefix("#!")?.lines().next()?.trim();
    let mut words: Vec<String> = line.split_whitespace().map(String::from).collect();
    if words.first().is_some_and(|w| Path::new(w).file_name().is_some_and(|n| n == "env")) {
        words.remove(0);
        while words.first().is_some_and(|w| w.starts_with('-') || w.contains('=')) {
            words.remove(0);
        }
    }
    (!words.is_empty()).then_some(words)
}

/// A program and the words that always follow it (`deno run`).
struct Program {
    path: String,
    args: &'static [&'static str],
    msvc: bool,
}

struct Resolver<'a> {
    req: &'a Request<'a>,
    env: &'a Env<'a>,
}

impl Resolver<'_> {
    fn q(&self, s: &str) -> String {
        quote(s, self.env.windows)
    }

    fn qp(&self, p: &Path) -> String {
        self.q(&p.to_string_lossy())
    }

    fn file(&self) -> String {
        self.qp(self.req.file)
    }

    fn stem(&self) -> String {
        self.req.file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "main".into())
    }

    /// The compiled program, always in the temp output folder.
    fn exe(&self) -> PathBuf {
        let name = if self.env.windows { format!("{}.exe", self.stem()) } else { self.stem() };
        self.req.out_dir.join(name)
    }

    fn file_dir(&self) -> &Path {
        self.req.file.parent().unwrap_or(Path::new("."))
    }

    /// Directories from the file's folder up to the project root (or the
    /// file's folder alone without one).
    fn up_to_root(&self) -> Vec<&Path> {
        let mut out = Vec::new();
        for dir in self.file_dir().ancestors() {
            out.push(dir);
            match self.req.root {
                Some(root) if dir == root => break,
                Some(root) if !dir.starts_with(root) => return vec![self.file_dir()],
                None => break,
                _ => {}
            }
        }
        out
    }

    fn venv_python(&self) -> Option<PathBuf> {
        let rel: &[&str] = if self.env.windows { &["Scripts", "python.exe"] } else { &["bin", "python"] };
        self.up_to_root().into_iter().find_map(|dir| {
            [".venv", "venv"].iter().find_map(|v| {
                let p = rel.iter().fold(dir.join(v), |p, s| p.join(s));
                p.is_file().then_some(p)
            })
        })
    }

    fn found(&self, name: &str) -> Option<String> {
        (self.env.find)(name).map(|p| p.to_string_lossy().into_owned())
    }

    fn program(&self, id: &str) -> Result<Program, Error> {
        let t = tool(id).expect("known tool id");
        let plain = |path: String| Program { path, args: &[], msvc: false };
        if let Some(set) = self.req.overrides.tools.get(id).map(|s| s.trim()).filter(|s| !s.is_empty()) {
            let path = if Path::new(set).is_file() { Some(set.to_string()) } else { self.found(set) };
            let path = path.ok_or_else(|| Error::BadPath(t, set.to_string()))?;
            let name = Path::new(&path).file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase());
            let args: &'static [&'static str] = if id == "typescript" && name.as_deref() == Some("deno") { &["run"] } else { &[] };
            return Ok(Program { path, args, msvc: name.as_deref() == Some("cl") });
        }
        let first = |names: &[&str]| names.iter().find_map(|n| self.found(n)).map(plain);
        let found = match id {
            "python" => self.venv_python().map(|p| plain(p.to_string_lossy().into_owned())).or_else(|| {
                if self.env.windows {
                    self.found("py").map(plain).or_else(|| {
                        ["python", "python3"].iter().find_map(|n| self.found(n).filter(|p| !store_stub(Path::new(p)))).map(plain)
                    })
                } else {
                    first(&["python3", "python"])
                }
            }),
            "typescript" => self
                .found("bun")
                .map(plain)
                .or_else(|| self.found("deno").map(|path| Program { path, args: &["run"], msvc: false }))
                .or_else(|| self.local_bin("tsx").map(plain))
                .or_else(|| first(&["tsx"])),
            "cc" | "cxx" => {
                let names: &[&str] = if id == "cc" { &["gcc", "clang"] } else { &["g++", "clang++"] };
                first(names).or_else(|| {
                    self.env.msvc_dev.then(|| self.found("cl")).flatten().map(|path| Program { path, args: &[], msvc: true })
                })
            }
            "lua" => first(&["lua", "lua5.4"]),
            "bash" if self.env.windows => self.windows_bash().map(plain),
            "powershell" => first(if self.env.windows { &["pwsh", "powershell"] } else { &["pwsh"] }),
            other => first(&[other]),
        };
        found.ok_or(Error::Missing(t))
    }

    /// `node_modules/.bin/<name>` from the file's folder up to the root.
    fn local_bin(&self, name: &str) -> Option<String> {
        let names: Vec<String> = if self.env.windows { vec![format!("{name}.cmd"), format!("{name}.exe")] } else { vec![name.into()] };
        self.up_to_root().into_iter().find_map(|dir| {
            let bin = dir.join("node_modules").join(".bin");
            names.iter().map(|n| bin.join(n)).find(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned())
        })
    }

    /// Git Bash, never System32's bash.exe (WSL, which cannot read the Windows path).
    fn windows_bash(&self) -> Option<String> {
        self.found("bash")
            .filter(|p| !p.to_ascii_lowercase().contains("\\system32\\"))
            .or_else(|| {
                let pf = std::env::var("ProgramFiles").ok()?;
                let p = Path::new(&pf).join("Git").join("bin").join("bash.exe");
                p.is_file().then(|| p.to_string_lossy().into_owned())
            })
    }

    /// The program, quoted, with the words that always follow it.
    fn tool_text(&self, id: &str) -> Result<(String, bool), Error> {
        let p = self.program(id)?;
        let mut text = self.q(&p.path);
        for a in p.args {
            text.push(' ');
            text.push_str(a);
        }
        Ok((text, p.msvc))
    }

    fn tool_line(&self, id: &str, rest: &str) -> Result<String, Error> {
        Ok(format!("{} {rest}", self.tool_text(id)?.0))
    }

    fn line(&self, line: String) -> Result<Plan, Error> {
        Ok(Plan::Line { line: with_args(line, self.req.args, false), hint: None })
    }

    fn builtin(&self, ext: &str) -> Result<Plan, Error> {
        let file = self.file();
        let windows = self.env.windows;
        match ext {
            "html" | "htm" => Ok(Plan::Browser),
            "py" => self.line(self.tool_line("python", &file)?),
            "js" | "mjs" | "cjs" => self.line(self.tool_line("node", &file)?),
            "ts" | "mts" | "cts" => self.line(self.tool_line("typescript", &file)?),
            "go" => self.line(self.tool_line("go", &format!("run {file}"))?),
            "java" => self.line(self.tool_line("java", &file)?),
            "php" => self.line(self.tool_line("php", &file)?),
            "rb" => self.line(self.tool_line("ruby", &file)?),
            "lua" => self.line(self.tool_line("lua", &file)?),
            "bash" => self.line(self.tool_line("bash", &file)?),
            "sh" if windows => self.line(self.tool_line("bash", &file)?),
            "sh" => self.line(format!("sh {file}")),
            "bat" | "cmd" if windows => self.line(file),
            "ps1" => {
                // Never -ExecutionPolicy: the user's policy decides.
                let line = self.tool_line("powershell", &format!("-NoProfile -File {file}"))?;
                Ok(Plan::Line { line: with_args(line, self.req.args, false), hint: Some(PS_POLICY_HINT) })
            }
            "rs" => self.rust(),
            "c" | "cpp" | "cc" | "cxx" => self.c_family(ext == "c"),
            "cs" => {
                let run = match self.csproj() {
                    Some(p) => format!("run --project {}", self.qp(&p)),
                    // File-based apps (.NET 10).
                    None => format!("run {file}"),
                };
                let line = self.tool_line("dotnet", &run)?;
                Ok(Plan::Line { line: with_args(line, self.req.args, true), hint: None })
            }
            _ => Err(Error::NoCommand(ext.to_string())),
        }
    }

    fn rust(&self) -> Result<Plan, Error> {
        if let Some((manifest, target)) = cargo_target(self.req.file) {
            let mut run = format!("run --manifest-path {}", self.qp(&manifest));
            if let Some((flag, name)) = target {
                run.push_str(&format!(" --{flag} {}", self.q(&name)));
            }
            let line = self.tool_line("cargo", &run)?;
            return Ok(Plan::Line { line: with_args(line, self.req.args, true), hint: None });
        }
        let exe = self.qp(&self.exe());
        let build = self.tool_line("rustc", &format!("--edition 2021 {} -o {exe}", self.file()))?;
        self.line(format!("{build} && {exe}"))
    }

    fn c_family(&self, c: bool) -> Result<Plan, Error> {
        let (compiler, msvc) = self.tool_text(if c { "cc" } else { "cxx" })?;
        let exe = self.qp(&self.exe());
        let build = if msvc {
            let obj = self.qp(&self.req.out_dir.join(format!("{}.obj", self.stem())));
            let eh = if c { "" } else { " /EHsc" };
            format!("{compiler} /nologo{eh} {} /Fe{exe} /Fo{obj}", self.file())
        } else {
            format!("{compiler} {} -o {exe}", self.file())
        };
        self.line(format!("{build} && {exe}"))
    }

    fn csproj(&self) -> Option<PathBuf> {
        self.up_to_root().into_iter().find_map(|dir| {
            let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
                .ok()?
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("csproj")) && p.is_file())
                .collect();
            found.sort();
            found.into_iter().next()
        })
    }

    fn shebang(&self, words: Vec<String>) -> Result<String, Error> {
        let program = &words[0];
        let path = if program.contains('/') {
            program.clone()
        } else if program.starts_with("python") {
            match self.venv_python() {
                Some(p) => p.to_string_lossy().into_owned(),
                None => self.found(program).ok_or_else(|| Error::Shebang(program.clone()))?,
            }
        } else {
            self.found(program).ok_or_else(|| Error::Shebang(program.clone()))?
        };
        let mut line = self.q(&path);
        for w in &words[1..] {
            line.push(' ');
            line.push_str(&self.q(w));
        }
        Ok(with_args(format!("{line} {}", self.file()), self.req.args, false))
    }

    /// `${name}` replaced; a path variable written inside quotes is inserted
    /// as is, otherwise quoted. Unknown names stay as written.
    fn expand(&self, template: &str) -> Result<String, Error> {
        let mut out = String::new();
        let mut rest = template;
        while let Some(start) = rest.find("${") {
            let Some(len) = rest[start + 2..].find('}') else { break };
            let name = &rest[start + 2..start + 2 + len];
            let before = &rest[..start];
            let after = &rest[start + 3 + len..];
            out.push_str(before);
            let path = match name {
                "file" => Some(self.req.file.to_path_buf()),
                "fileDir" => Some(self.file_dir().to_path_buf()),
                "fileName" => self.req.file.file_name().map(PathBuf::from),
                "fileBasenameNoExt" => Some(PathBuf::from(self.stem())),
                "workspaceFolder" => Some(self.req.root.unwrap_or(self.file_dir()).to_path_buf()),
                "outDir" => Some(self.req.out_dir.to_path_buf()),
                _ => None,
            };
            let mut after = after;
            match path {
                Some(p) => {
                    let text = p.to_string_lossy();
                    let open = before.chars().last();
                    let quoted = matches!(open, Some('"' | '\'')) && after.starts_with(open.unwrap());
                    out.push_str(&if quoted { text.into_owned() } else { self.q(&text) });
                    // `${outDir}/x` on Windows: cmd reads `/` after a command as a switch.
                    if self.env.windows && name != "fileName" && name != "fileBasenameNoExt" {
                        if let Some(stripped) = after.strip_prefix('/') {
                            out.push('\\');
                            after = stripped;
                        }
                    }
                }
                None if tool(name).is_some() => out.push_str(&self.tool_text(name)?.0),
                None => out.push_str(&rest[start..start + 3 + len]),
            }
            rest = after;
        }
        out.push_str(rest);
        Ok(out)
    }
}

/// The Microsoft Store's `python.exe` stub opens the Store instead of running.
/// A real Store install puts a versioned alias (`python3.12.exe`) beside it.
fn store_stub(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    if !lower.contains("\\microsoft\\windowsapps\\") {
        return false;
    }
    let versioned = path.parent().and_then(|d| std::fs::read_dir(d).ok()).is_some_and(|entries| {
        entries.flatten().any(|e| {
            let n = e.file_name().to_string_lossy().to_ascii_lowercase();
            n.starts_with("python3.") && n.ends_with(".exe")
        })
    });
    !versioned
}

/// The Cargo package of a `.rs` file and which of its targets the file is:
/// `src/main.rs` the package's binary, `src/bin/x.rs` (or `src/bin/x/main.rs`)
/// `--bin x`, `examples/x.rs` `--example x`. Any other file runs the package.
pub fn cargo_target(file: &Path) -> Option<(PathBuf, Option<(&'static str, String)>)> {
    let (dir, manifest) = file.parent()?.ancestors().find_map(|dir| {
        let manifest = dir.join("Cargo.toml");
        let text = std::fs::read_to_string(&manifest).ok()?;
        let parsed: toml::Table = text.parse().ok()?;
        parsed.contains_key("package").then_some((dir.to_path_buf(), (manifest, parsed)))
    })?;
    let (manifest, parsed) = manifest;
    let rel: Vec<String> = file.strip_prefix(&dir).ok()?.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    let rel: Vec<&str> = rel.iter().map(String::as_str).collect();
    let stem = |s: &str| s.strip_suffix(".rs").map(String::from);
    let target = match rel.as_slice() {
        ["src", "main.rs"] => main_bin_name(&parsed).map(|n| ("bin", n)),
        ["src", "bin", f] => stem(f).map(|n| ("bin", n)),
        ["src", "bin", d, "main.rs"] => Some(("bin", d.to_string())),
        ["examples", f] => stem(f).map(|n| ("example", n)),
        ["examples", d, "main.rs"] => Some(("example", d.to_string())),
        _ => None,
    };
    Some((manifest, target))
}

/// `src/main.rs` builds the binary named after the package, unless a
/// `[[bin]]` with that path names it otherwise.
fn main_bin_name(manifest: &toml::Table) -> Option<String> {
    let bins = manifest.get("bin").and_then(|b| b.as_array());
    let named = bins.into_iter().flatten().find_map(|b| {
        let path = b.get("path")?.as_str()?.replace('\\', "/");
        (path == "src/main.rs").then(|| b.get("name")?.as_str().map(String::from)).flatten()
    });
    named.or_else(|| manifest.get("package")?.get("name")?.as_str().map(String::from))
}

/// One row of Settings > Run: what an extension runs when not overridden.
pub fn builtin_description(ext: &str, windows: bool) -> &'static str {
    match ext {
        "py" => "${python} ${file}   (the project's .venv or venv first)",
        "js" | "mjs" | "cjs" => "${node} ${file}",
        "ts" | "mts" | "cts" => "${typescript} ${file}   (bun, deno run or tsx)",
        "rs" => "cargo run in a Cargo package, otherwise rustc ${file} into ${outDir}, then run",
        "c" => "${cc} ${file} into ${outDir}, then run",
        "cpp" | "cc" | "cxx" => "${cxx} ${file} into ${outDir}, then run",
        "go" => "${go} run ${file}",
        "java" => "${java} ${file}",
        "cs" => "${dotnet} run --project <the .csproj>, or ${dotnet} run ${file}",
        "php" => "${php} ${file}",
        "rb" => "${ruby} ${file}",
        "lua" => "${lua} ${file}",
        "sh" if windows => "${bash} ${file}",
        "sh" => "sh ${file}",
        "bash" => "${bash} ${file}",
        "ps1" => "${powershell} -NoProfile -File ${file}",
        "bat" | "cmd" => "${file}",
        "html" | "htm" => "Opens in the default browser",
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    fn touch(p: &Path) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "").unwrap();
    }

    fn run(file: &Path, root: Option<&Path>, overrides: &Overrides, windows: bool, on_path: &[&str]) -> Result<Plan, Error> {
        let names: Vec<String> = on_path.iter().map(|s| s.to_string()).collect();
        let find = move |n: &str| names.iter().any(|x| x == n).then(|| PathBuf::from(format!("/usr/bin/{n}")));
        let env = Env { windows, msvc_dev: false, find: &find };
        let out = PathBuf::from("/tmp/out dir");
        plan(&Request { file, root, out_dir: &out, args: "", overrides, shebang: None }, &env)
    }

    fn line(p: Result<Plan, Error>) -> String {
        match p {
            Ok(Plan::Line { line, .. }) => line,
            other => panic!("expected a line, got {other:?}"),
        }
    }

    #[test]
    fn windows_quoting_survives_cmd_and_the_c_runtime() {
        assert_eq!(quote_windows(r"C:\src\a.py"), r"C:\src\a.py");
        assert_eq!(quote_windows(r"C:\my files\a.py"), r#""C:\my files\a.py""#);
        assert_eq!(quote_windows(r"C:\a&b\x.py"), r#""C:\a&b\x.py""#);
        assert_eq!(quote_windows(r"C:\100%\x.py"), r#""C:\100"^%"\x.py""#);
        assert_eq!(quote_windows(r"C:\d\%x"), r#""C:\d\\"^%"x""#);
        assert_eq!(quote_windows(r"C:\my dir\"), r#""C:\my dir\\""#);
        assert_eq!(quote_windows(""), r#""""#);
    }

    #[test]
    fn unix_quoting() {
        assert_eq!(quote_unix("/src/a.py"), "/src/a.py");
        assert_eq!(quote_unix("/my files/a.py"), "'/my files/a.py'");
        assert_eq!(quote_unix("/it's/$x"), r"'/it'\''s/$x'");
    }

    #[test]
    fn shebang_lines() {
        assert_eq!(parse_shebang("#!/usr/bin/env python3\nprint()"), Some(vec!["python3".into()]));
        assert_eq!(parse_shebang("#!/usr/bin/env -S deno run -A"), Some(vec!["deno".into(), "run".into(), "-A".into()]));
        assert_eq!(parse_shebang("#!/bin/bash -e"), Some(vec!["/bin/bash".into(), "-e".into()]));
        assert_eq!(parse_shebang("#!"), None);
        assert_eq!(parse_shebang("print()"), None);
    }

    #[test]
    fn python_prefers_the_project_venv() {
        let d = tmp();
        let root = d.path();
        let file = root.join("pkg").join("app.py");
        touch(&file);
        let o = Overrides::default();
        let q = |p: &Path| quote_unix(&p.to_string_lossy());
        assert_eq!(line(run(&file, Some(root), &o, false, &["python3"])), format!("/usr/bin/python3 {}", q(&file)));
        let venv = root.join(".venv").join("bin").join("python");
        touch(&venv);
        assert_eq!(line(run(&file, Some(root), &o, false, &["python3"])), format!("{} {}", q(&venv), q(&file)));
        let bare = tmp();
        assert_eq!(run(&bare.path().join("x.py"), None, &o, false, &[]), Err(Error::Missing(tool("python").unwrap())));
    }

    #[test]
    fn windows_python_uses_the_py_launcher() {
        let o = Overrides::default();
        let file = PathBuf::from(r"C:\w\a b.py");
        assert_eq!(line(run(&file, None, &o, true, &["py", "python"])), r#"/usr/bin/py "C:\w\a b.py""#);
    }

    #[test]
    fn typescript_takes_the_first_runner_installed() {
        let o = Overrides::default();
        let f = PathBuf::from("/w/a.ts");
        assert_eq!(line(run(&f, None, &o, false, &["tsx", "deno"])), "/usr/bin/deno run /w/a.ts");
        assert_eq!(line(run(&f, None, &o, false, &["tsx", "bun"])), "/usr/bin/bun /w/a.ts");
        assert_eq!(line(run(&f, None, &o, false, &["tsx"])), "/usr/bin/tsx /w/a.ts");
    }

    #[test]
    fn compiled_output_goes_to_the_out_dir() {
        let o = Overrides::default();
        let exe = |n: &str| quote_unix(&PathBuf::from("/tmp/out dir").join(n).to_string_lossy());
        let c = line(run(Path::new("/w/hello.c"), None, &o, false, &["clang"]));
        assert_eq!(c, format!("/usr/bin/clang /w/hello.c -o {0} && {0}", exe("hello")));
        let rs = line(run(Path::new("/w/solo.rs"), None, &o, false, &["rustc"]));
        assert_eq!(rs, format!("/usr/bin/rustc --edition 2021 /w/solo.rs -o {0} && {0}", exe("solo")));
    }

    #[cfg(windows)]
    #[test]
    fn msvc_cl_inside_a_developer_prompt() {
        let find = |n: &str| (n == "cl").then(|| PathBuf::from(r"C:\VS\cl.exe"));
        let env = Env { windows: true, msvc_dev: true, find: &find };
        let out = PathBuf::from(r"C:\T\o");
        let o = Overrides::default();
        let p = plan(&Request { file: Path::new(r"C:\w\m.cpp"), root: None, out_dir: &out, args: "x", overrides: &o, shebang: None }, &env);
        assert_eq!(line(p), r"C:\VS\cl.exe /nologo /EHsc C:\w\m.cpp /FeC:\T\o\m.exe /FoC:\T\o\m.obj && C:\T\o\m.exe x");
        let none = Env { windows: true, msvc_dev: false, find: &find };
        let p = plan(&Request { file: Path::new(r"C:\w\m.c"), root: None, out_dir: &out, args: "", overrides: &o, shebang: None }, &none);
        assert_eq!(p, Err(Error::Missing(tool("cc").unwrap())));
    }

    #[test]
    fn cargo_targets() {
        let d = tmp();
        let root = d.path();
        std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"demo-app\"\n").unwrap();
        for f in ["src/main.rs", "src/bin/tool.rs", "src/bin/multi/main.rs", "examples/ex.rs", "src/lib.rs"] {
            touch(&root.join(f));
        }
        let m = root.join("Cargo.toml");
        assert_eq!(cargo_target(&root.join("src/main.rs")), Some((m.clone(), Some(("bin", "demo-app".into())))));
        assert_eq!(cargo_target(&root.join("src/bin/tool.rs")), Some((m.clone(), Some(("bin", "tool".into())))));
        assert_eq!(cargo_target(&root.join("src/bin/multi/main.rs")), Some((m.clone(), Some(("bin", "multi".into())))));
        assert_eq!(cargo_target(&root.join("examples/ex.rs")), Some((m.clone(), Some(("example", "ex".into())))));
        assert_eq!(cargo_target(&root.join("src/lib.rs")), Some((m.clone(), None)));
        let o = Overrides::default();
        let l = line(run(&root.join("examples/ex.rs"), Some(root), &o, false, &["cargo"]));
        assert!(l.starts_with("/usr/bin/cargo run --manifest-path ") && l.ends_with(" --example ex"), "{l}");
        // A workspace manifest without [package] is not the file's package.
        let solo = tmp();
        std::fs::write(solo.path().join("Cargo.toml"), "[workspace]\n").unwrap();
        touch(&solo.path().join("a.rs"));
        assert_eq!(cargo_target(&solo.path().join("a.rs")), None);
    }

    #[test]
    fn templates_expand_variables_and_tools() {
        let mut o = Overrides::default();
        o.commands.insert("py".into(), "${python} -u ${file} --dir \"${fileDir}\"".into());
        o.tools.insert("python".into(), "py3".into());
        let l = line(run(Path::new("/w x/a.py"), None, &o, false, &["py3"]));
        assert_eq!(l, "/usr/bin/py3 -u '/w x/a.py' --dir \"/w x\"");
        o.commands.insert("txt".into(), "cat ${fileName} ${unknown}".into());
        assert_eq!(line(run(Path::new("/w/n.txt"), None, &o, false, &[])), "cat n.txt ${unknown}");
        o.tools.insert("python".into(), "/nope/python".into());
        assert_eq!(run(Path::new("/w/a.py"), None, &o, false, &[]), Err(Error::BadPath(tool("python").unwrap(), "/nope/python".into())));
    }

    #[cfg(windows)]
    #[test]
    fn windows_templates_turn_slashes_after_paths_into_backslashes() {
        let mut o = Overrides::default();
        o.commands.insert("c".into(), "gcc ${file} -o ${outDir}/${fileBasenameNoExt}.exe && ${outDir}/${fileBasenameNoExt}.exe".into());
        let l = line(run(Path::new(r"C:\w\h.c"), None, &o, true, &[]));
        assert_eq!(l, r#"gcc C:\w\h.c -o "/tmp/out dir"\h.exe && "/tmp/out dir"\h.exe"#);
    }

    #[test]
    fn kinds_and_project_overrides() {
        let mut global = Overrides::default();
        global.commands.insert("txt".into(), "cat ${file}".into());
        let mut project = Overrides::default();
        project.commands.insert("txt".into(), "less ${file}".into());
        let merged = project.over(&global);
        assert_eq!(merged.commands["txt"], "less ${file}");
        assert_eq!(kind(Path::new("a.txt"), &global, false, None), Some(false));
        assert_eq!(kind(Path::new("a.html"), &global, false, None), Some(true));
        assert_eq!(kind(Path::new("a.bat"), &global, false, None), None);
        assert_eq!(kind(Path::new("a.bat"), &global, true, None), Some(false));
        assert_eq!(kind(Path::new("script"), &global, false, Some("#!/bin/sh")), Some(false));
        assert_eq!(kind(Path::new("a.xyz"), &global, false, None), None);
    }

    #[test]
    fn powershell_never_bypasses_the_policy() {
        let o = Overrides::default();
        match run(Path::new(r"C:\w\s.ps1"), None, &o, true, &["powershell"]) {
            Ok(Plan::Line { line, hint }) => {
                assert_eq!(line, r"/usr/bin/powershell -NoProfile -File C:\w\s.ps1");
                assert!(!line.to_ascii_lowercase().contains("executionpolicy"));
                assert_eq!(hint, Some(PS_POLICY_HINT));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn args_follow_the_run_step() {
        let find = |n: &str| (n == "cargo" || n == "go").then(|| PathBuf::from(n));
        let env = Env { windows: false, msvc_dev: false, find: &find };
        let out = PathBuf::from("/o");
        let o = Overrides::default();
        let d = tmp();
        std::fs::write(d.path().join("Cargo.toml"), "[package]\nname = \"a\"\n").unwrap();
        touch(&d.path().join("src/main.rs"));
        let f = d.path().join("src/main.rs");
        let p = plan(&Request { file: &f, root: None, out_dir: &out, args: " -v 2 ", overrides: &o, shebang: None }, &env);
        assert!(line(p).ends_with(" --bin a -- -v 2"));
        let p = plan(&Request { file: Path::new("/w/m.go"), root: None, out_dir: &out, args: "x", overrides: &o, shebang: None }, &env);
        assert_eq!(line(p), "go run /w/m.go x");
    }
}
