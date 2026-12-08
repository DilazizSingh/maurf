//! Custom agents as plain files the user can read, edit and share.
//!
//! An agent is a TOML file, or Markdown whose front matter is TOML (between
//! `+++` or `---` lines) and whose body is the instructions. The user's own
//! agents live in `<app config>/agents/`, a project's in `<project>/.maurf/agents/`
//! so they travel with the repository, and the user's templates in
//! `<app config>/agents/templates/`. The built-in templates
//! (`agent_templates.toml`) are read-only.
//!
//! A definition can only narrow what its agent may do: its tools are cut to
//! what its permissions allow, and every command and file change is checked
//! against the definition here (`refusal`, called by agent_guard.rs) whatever
//! the model asks for. A project's agents are untrusted: those that could
//! change files, run commands or reach the network stay off until the user
//! trusts exactly these files. Definitions never hold secrets: saving and
//! importing refuse files that look like they do.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::modules::agent_roles::KNOWN_TOOLS;
use crate::modules::ai_providers::{self, Target};
use crate::modules::fs::file::write_atomic;
use crate::modules::shell::redact::secret_kind;
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const BUILT_IN: &str = include_str!("agent_templates.toml");
const GLOBAL_DIR: &str = "agents";
const TEMPLATE_DIR: &str = "templates";
const PROJECT_DIR: &str = ".maurf/agents";
const TRUST_FILE: &str = "agent-trust.json";
const BUNDLE: &str = "maurf-agents";
/// A project agent's id starts with this, so it never takes a global one's.
pub const PROJECT: &str = "@";
const TEMPLATE: &str = "template:";
const MAX_FILE: u64 = 256 * 1024;
const MAX_AGENTS: usize = 64;
const MAX_INSTRUCTIONS: usize = 16_000;
const MAX_STEPS: u32 = 500;

pub const ICONS: &[&str] = &[
    "spark", "coder", "architect", "reviewer", "security", "designer", "tester", "debugger", "docs", "refactor", "devops", "backend",
];
pub const COLORS: &[&str] = &["lime", "sky", "teal", "violet", "rose", "amber", "slate"];

/// Tools that change project files (memory is a file in the project too).
const WRITE_TOOLS: &[&str] = &["edit", "multi_edit", "write_file", "create_directory", "memory_add", "memory_update", "memory_delete"];
/// Tools that run commands, and those that watch what commands started.
const COMMAND_TOOLS: &[&str] = &["bash_run", "bash_background", "bash_logs", "bash_list", "bash_kill", "run_tests", "run_app"];
/// May follow a pipe in an allowed command: they only read what they are given.
const FILTERS: &[&str] = &["grep", "rg", "head", "tail", "wc", "sort", "uniq", "cut", "tr", "cat", "less", "more", "jq", "column"];

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Files {
    #[default]
    ReadOnly,
    Edit,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Permissions {
    pub files: Files,
    /// Patterns of the commands it may run (`*` matches anything); `["*"]` for
    /// any command, empty for none.
    pub commands: Vec<String>,
    pub network: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Context {
    /// Globs of the parts of the project it works on.
    pub focus: Vec<String>,
    /// Globs it leaves alone.
    pub ignore: Vec<String>,
}

/// What a file says. Simple values come before the tables, as TOML wants them.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default, deny_unknown_fields)]
pub struct AgentDef {
    pub name: String,
    pub description: String,
    pub icon: String,
    pub color: String,
    /// A model id, or "coding", "reasoning" or "fast"; empty or "routing" lets
    /// the app's routing choose.
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_steps: Option<u32>,
    pub tools: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub instructions: String,
    pub permissions: Permissions,
    pub context: Context,
}

impl AgentDef {
    fn edits(&self) -> bool {
        self.permissions.files == Files::Edit
    }

    /// It could change something: files, through commands, or over the network.
    pub fn elevated(&self) -> bool {
        self.edits() || !self.permissions.commands.is_empty() || self.permissions.network
    }

    fn any_command(&self) -> bool {
        self.permissions.commands.iter().any(|c| c.trim() == "*")
    }

    /// The tools it is given: those it lists that its permissions allow.
    pub fn effective_tools(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for t in &self.tools {
            let allowed = KNOWN_TOOLS.contains(&t.as_str())
                && (self.edits() || !WRITE_TOOLS.contains(&t.as_str()))
                && (!self.permissions.commands.is_empty() || !COMMAND_TOOLS.contains(&t.as_str()));
            if allowed && !out.contains(t) {
                out.push(t.clone());
            }
        }
        out
    }

    /// The instructions the model gets: the role, then where to work and what it may run.
    pub fn persona(&self) -> String {
        let mut out = self.instructions.trim().to_string();
        let list = |v: &[String]| v.iter().map(|p| format!("`{p}`")).collect::<Vec<_>>().join(", ");
        if !self.context.focus.is_empty() {
            out.push_str(&format!("\n\nFocus on these parts of the project: {}.", list(&self.context.focus)));
        }
        if !self.context.ignore.is_empty() {
            out.push_str(&format!("\nLeave these alone unless the task needs them: {}.", list(&self.context.ignore)));
        }
        if !self.edits() {
            out.push_str("\n\nYou are read-only: you cannot change files. Report what should change instead.");
        }
        match self.permissions.commands.as_slice() {
            [] => out.push_str("\nYou cannot run commands."),
            _ if self.any_command() => {}
            some => out.push_str(&format!("\nYou may run only these commands (`*` matches anything): {}.", list(some))),
        }
        if !self.permissions.commands.is_empty() && !self.permissions.network {
            out.push_str("\nYou have no network access: do not run commands that download, install or connect anywhere.");
        }
        out
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Problem {
    /// "error" keeps it from being saved or used; "warning" only explains.
    pub level: &'static str,
    pub field: &'static str,
    pub message: String,
}

fn problem(level: &'static str, field: &'static str, message: impl Into<String>) -> Problem {
    Problem { level, field, message: message.into() }
}

/// Everything wrong with a definition, errors first.
pub fn check(def: &AgentDef) -> Vec<Problem> {
    let mut out = Vec::new();
    let mut err = |field, message: String| out.push(problem("error", field, message));
    let name = def.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        err("name", "Give it a name of 1 to 60 characters.".into());
    }
    if def.description.chars().count() > 300 {
        err("description", "Keep the description under 300 characters.".into());
    }
    if def.instructions.trim().is_empty() {
        err("instructions", "Write its role instructions.".into());
    } else if def.instructions.len() > MAX_INSTRUCTIONS {
        err("instructions", format!("Instructions are longer than {MAX_INSTRUCTIONS} bytes."));
    }
    let unknown: Vec<&str> = def.tools.iter().map(String::as_str).filter(|t| !KNOWN_TOOLS.contains(t)).collect();
    if !unknown.is_empty() {
        err("tools", format!("Unknown tools: {}.", unknown.join(", ")));
    }
    if !def.icon.is_empty() && !ICONS.contains(&def.icon.as_str()) {
        err("icon", format!("Unknown icon {:?}.", def.icon));
    }
    if !def.color.is_empty() && !COLORS.contains(&def.color.as_str()) {
        err("color", format!("Unknown color {:?}: use one of {}.", def.color, COLORS.join(", ")));
    }
    if def.max_steps.is_some_and(|n| n == 0 || n > MAX_STEPS) {
        err("max_steps", format!("The step limit is 1 to {MAX_STEPS}."));
    }
    if def.model.chars().count() > 200 {
        err("model", "The model id is too long.".into());
    }
    let commands = &def.permissions.commands;
    if commands.iter().any(|c| c.trim().is_empty() || c.len() > 200) {
        err("commands", "Each allowed command is 1 to 200 characters.".into());
    }
    if !def.edits() && def.any_command() {
        err("commands", "A read-only agent can't run any command: list the commands it may run.".into());
    }
    for glob in def.context.focus.iter().chain(&def.context.ignore) {
        if globset::Glob::new(glob).is_err() || glob.trim().is_empty() {
            err("context", format!("{glob:?} is not a valid path pattern."));
        }
    }
    if let Some((field, kind)) = secret_in(def) {
        err(field, format!("This looks like a {kind}. Agent files are shared and must not hold keys or passwords."));
    }
    let mut warn = |field, message: &str| out.push(problem("warning", field, message.to_string()));
    let listed = |set: &[&str]| def.tools.iter().any(|t| set.contains(&t.as_str()));
    if !def.edits() && listed(WRITE_TOOLS) {
        warn("tools", "It lists tools that change files, but it is read-only: it won't get them.");
    }
    if commands.is_empty() && listed(COMMAND_TOOLS) {
        warn("tools", "It lists command tools, but may run no commands: it won't get them.");
    }
    if !commands.is_empty() && !listed(COMMAND_TOOLS) {
        warn("commands", "It may run commands but has no command tool such as bash_run.");
    }
    if def.permissions.network && commands.is_empty() {
        warn("network", "Network access only matters for commands, and it may run none.");
    }
    if def.edits() && !listed(WRITE_TOOLS) {
        warn("files", "It may edit files but has no tool that does, such as edit.");
    }
    out.sort_by_key(|p| p.level != "error");
    out
}

fn secret_in(def: &AgentDef) -> Option<(&'static str, &'static str)> {
    let texts = [("name", def.name.as_str()), ("description", def.description.as_str()), ("instructions", def.instructions.as_str()), ("model", def.model.as_str())];
    let lists = [("commands", &def.permissions.commands), ("context", &def.context.focus), ("context", &def.context.ignore)];
    texts
        .into_iter()
        .find_map(|(field, text)| secret_kind(text).map(|k| (field, k)))
        .or_else(|| lists.into_iter().find_map(|(field, v)| v.iter().find_map(|t| secret_kind(t)).map(|k| (field, k))))
}

// ---- files -------------------------------------------------------------------

/// Reads a TOML file or Markdown with TOML front matter.
pub fn parse(text: &str, markdown: bool) -> Result<AgentDef, String> {
    if !markdown {
        return toml::from_str(text).map_err(|e| e.message().to_string());
    }
    let mut lines = text.trim_start_matches('\u{feff}').split_inclusive('\n');
    let first = lines.next().unwrap_or_default().trim();
    let Some(fence) = ["+++", "---"].into_iter().find(|f| *f == first) else {
        return Err("a Markdown agent starts with front matter between +++ lines".into());
    };
    let mut head = String::new();
    let mut closed = false;
    for line in lines.by_ref() {
        if line.trim() == fence {
            closed = true;
            break;
        }
        head.push_str(line);
    }
    if !closed {
        return Err(format!("the front matter has no closing {fence} line"));
    }
    let mut def: AgentDef = toml::from_str(&head).map_err(|e| format!("front matter: {}", e.message()))?;
    let body: String = lines.collect();
    if !body.trim().is_empty() {
        def.instructions = body.trim().to_string();
    }
    Ok(def)
}

/// The file's text in its format.
pub fn render(def: &AgentDef, markdown: bool) -> Result<String, String> {
    if !markdown {
        return toml::to_string(def).map_err(|e| e.to_string());
    }
    let head = AgentDef { instructions: String::new(), ..def.clone() };
    Ok(format!("+++\n{}+++\n\n{}\n", toml::to_string(&head).map_err(|e| e.to_string())?, def.instructions.trim()))
}

fn is_markdown(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

fn valid_stem(stem: &str) -> bool {
    !stem.is_empty() && stem.len() <= 48 && stem.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

/// A file name from a display name: "Code Reviewer" -> "code-reviewer".
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out: String = out.trim_end_matches('-').chars().take(40).collect();
    if out.is_empty() { "agent".into() } else { out }
}

/// `stem`, or `stem-2`, `stem-3`... that no file in `dir` has yet.
fn free_stem(dir: &Path, stem: &str) -> String {
    let taken = |s: &str| ["toml", "md"].iter().any(|e| dir.join(format!("{s}.{e}")).exists());
    (1..).map(|n| if n == 1 { stem.to_string() } else { format!("{stem}-{n}") }).find(|s| !taken(s)).expect("a free name")
}

fn agent_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "toml" || e == "md"))
        .collect();
    files.sort();
    files.truncate(MAX_AGENTS);
    files
}

fn read_def(path: &Path) -> Result<AgentDef, String> {
    let size = fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_FILE {
        return Err(format!("larger than {} KB", MAX_FILE / 1024));
    }
    parse(&fs::read_to_string(path).map_err(|e| e.to_string())?, is_markdown(path))
}

// ---- what the app gets ----------------------------------------------------------

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    Global,
    Project,
    Template,
    UserTemplate,
}

#[derive(Serialize, Clone, Debug)]
pub struct Loaded {
    pub id: String,
    pub source: Source,
    /// Its file; empty for a built-in template.
    pub file: String,
    pub markdown: bool,
    pub def: AgentDef,
    pub tools: Vec<String>,
    pub persona: String,
    pub elevated: bool,
    pub enabled: bool,
    pub why_disabled: Option<String>,
    pub problems: Vec<Problem>,
}

#[derive(Serialize, Debug)]
pub struct FileError {
    pub file: String,
    pub error: String,
}

#[derive(Serialize, Debug, Clone)]
pub struct ProjectTrust {
    pub root: String,
    /// What the project's agent files hash to now; trusting names it.
    pub hash: String,
    pub trusted: bool,
    /// Some agent there could change something and waits for the user's trust.
    pub needs_trust: bool,
}

#[derive(Serialize, Debug)]
pub struct Library {
    pub agents: Vec<Loaded>,
    pub templates: Vec<Loaded>,
    pub errors: Vec<FileError>,
    pub project: Option<ProjectTrust>,
    pub global_dir: String,
    pub project_dir: Option<String>,
    pub known_tools: &'static [&'static str],
    pub icons: &'static [&'static str],
    pub colors: &'static [&'static str],
}

fn loaded(id: String, source: Source, file: &Path, def: AgentDef) -> Loaded {
    let problems = check(&def);
    let broken = problems.iter().find(|p| p.level == "error").map(|p| format!("{}: {}", p.field, p.message));
    Loaded {
        id,
        source,
        file: file.to_string_lossy().into_owned(),
        markdown: is_markdown(file),
        tools: def.effective_tools(),
        persona: def.persona(),
        elevated: def.elevated(),
        enabled: broken.is_none(),
        why_disabled: broken,
        problems,
        def,
    }
}

fn built_in_templates() -> Vec<Loaded> {
    let table: toml::Table = toml::from_str(BUILT_IN).expect("built-in templates parse");
    let list = table.get("template").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    list.into_iter()
        .map(|v| {
            let mut t = v.as_table().cloned().expect("a template table");
            let id = t.remove("id").and_then(|v| v.as_str().map(str::to_owned)).expect("a template id");
            let def: AgentDef = toml::Value::Table(t).try_into().expect("a template definition");
            loaded(format!("{TEMPLATE}{id}"), Source::Template, Path::new(""), def)
        })
        .collect()
}

fn read_dir_agents(dir: &Path, source: Source, id_of: impl Fn(&str) -> String, errors: &mut Vec<FileError>) -> Vec<Loaded> {
    let mut out = Vec::new();
    for path in agent_files(dir) {
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_string();
        let shown = path.to_string_lossy().into_owned();
        if !valid_stem(&stem) {
            errors.push(FileError { file: shown, error: "name the file with lowercase letters, digits and dashes".into() });
            continue;
        }
        if out.iter().any(|a: &Loaded| a.id == id_of(&stem)) {
            errors.push(FileError { file: shown, error: format!("another file already defines {stem}") });
            continue;
        }
        match read_def(&path) {
            Ok(def) => out.push(loaded(id_of(&stem), source, &path, def)),
            Err(error) => errors.push(FileError { file: shown, error }),
        }
    }
    out
}

/// The project's agent files, hashed by name and content: trust covers exactly these.
fn project_hash(dir: &Path) -> String {
    let mut h = Sha256::new();
    for path in agent_files(dir) {
        h.update(path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default().as_bytes());
        h.update([0]);
        h.update(fs::read(&path).unwrap_or_default());
        h.update([0]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn read_trust(data: &Path) -> HashMap<String, String> {
    fs::read(data.join(TRUST_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_trust(data: &Path, trust: &HashMap<String, String>) -> Result<(), String> {
    fs::create_dir_all(data).map_err(|e| e.to_string())?;
    write_atomic(&data.join(TRUST_FILE), &serde_json::to_vec_pretty(trust).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Where everything is: the user's config and data folders, and the project's.
pub struct Places {
    pub config: PathBuf,
    pub data: PathBuf,
    /// The project root as the app names it, and where it is on this machine.
    pub project: Option<(String, PathBuf)>,
}

impl Places {
    fn global(&self) -> PathBuf {
        self.config.join(GLOBAL_DIR)
    }

    fn templates(&self) -> PathBuf {
        self.global().join(TEMPLATE_DIR)
    }

    fn project_dir(&self) -> Option<PathBuf> {
        self.project.as_ref().map(|(_, dir)| dir.join(PROJECT_DIR))
    }
}

pub fn load(places: &Places) -> Library {
    let mut errors = Vec::new();
    let mut agents = read_dir_agents(&places.global(), Source::Global, |s| s.to_string(), &mut errors);
    let mut templates = built_in_templates();
    templates.extend(read_dir_agents(&places.templates(), Source::UserTemplate, |s| format!("{TEMPLATE}user:{s}"), &mut errors));
    let mut project = None;
    if let (Some((root, _)), Some(dir)) = (&places.project, places.project_dir()) {
        let mut own = read_dir_agents(&dir, Source::Project, |s| format!("{PROJECT}{s}"), &mut errors);
        let hash = project_hash(&dir);
        let trusted = read_trust(&places.data).get(root) == Some(&hash);
        let needs_trust = !trusted && own.iter().any(|a| a.elevated);
        for a in own.iter_mut().filter(|a| a.elevated && !trusted && a.enabled) {
            a.enabled = false;
            a.why_disabled = Some("It can change files, run commands or use the network: trust this project's agents first.".into());
        }
        if !own.is_empty() {
            project = Some(ProjectTrust { root: root.clone(), hash, trusted, needs_trust });
        }
        agents.append(&mut own);
    }
    register(&agents);
    Library {
        agents,
        templates,
        errors,
        project,
        global_dir: places.global().to_string_lossy().into_owned(),
        project_dir: places.project_dir().map(|d| d.to_string_lossy().into_owned()),
        known_tools: KNOWN_TOOLS,
        icons: ICONS,
        colors: COLORS,
    }
}

// ---- enforcement ------------------------------------------------------------------

#[derive(Clone, Debug)]
struct Policy {
    name: String,
    edits: bool,
    commands: Vec<String>,
    network: bool,
    disabled: Option<String>,
}

/// The loaded agents' permissions, by id, for the guard.
static POLICIES: LazyLock<Mutex<HashMap<String, Policy>>> = LazyLock::new(Default::default);

fn policies(agents: &[Loaded]) -> HashMap<String, Policy> {
    let policy = |a: &Loaded| {
        let p = &a.def.permissions;
        Policy { name: a.def.name.clone(), edits: a.def.edits(), commands: p.commands.clone(), network: p.network, disabled: a.why_disabled.clone() }
    };
    agents.iter().map(|a| (a.id.clone(), policy(a))).collect()
}

fn register(agents: &[Loaded]) {
    *POLICIES.lock().unwrap_or_else(|e| e.into_inner()) = policies(agents);
}

static SEPARATOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\|\||&&|[;|&\n]").expect("separator pattern"));
/// Writes to a file: `>`, `2>>`, `&>`, `tee`. Into /dev/null is no write.
static REDIRECT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r">>?\s*([^\s&|;]+)|\btee\b").expect("redirect pattern"));
/// `2>&1`, `>&2`: one output joins another; no file, and no `&` that ends a command.
static FD_DUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d*>&\d+").expect("fd-dup pattern"));

fn words(seg: &str) -> Vec<String> {
    seg.split_whitespace().map(|w| w.trim_matches(|c| c == '"' || c == '\'').to_string()).filter(|w| !w.is_empty()).collect()
}

fn program(word: &str) -> String {
    let base = word.rsplit(['/', '\\']).next().unwrap_or(word).to_ascii_lowercase();
    base.strip_suffix(".exe").map(str::to_owned).unwrap_or(base)
}

/// A pattern with `*` wildcards, matched against the whole simple command.
fn matches(pattern: &str, command: &str) -> bool {
    let pattern = pattern.split_whitespace().collect::<Vec<_>>().join(" ");
    let re = format!("^{}$", pattern.split('*').map(regex::escape).collect::<Vec<_>>().join(".*"));
    Regex::new(&re).is_ok_and(|re| re.is_match(command))
}

/// Every simple command, and whether a pipe feeds it.
fn segments(command: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    let mut push = |text: &str, piped: bool| {
        let seg = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if !seg.is_empty() {
            out.push((seg, piped));
        }
    };
    let (mut at, mut piped) = (0, false);
    for sep in SEPARATOR.find_iter(command) {
        push(&command[at..sep.start()], piped);
        piped = sep.as_str() == "|";
        at = sep.end();
    }
    push(&command[at..], piped);
    out
}

/// Why `command` is not one this agent may run, if it isn't.
fn command_refusal(p: &Policy, command: &str) -> Option<String> {
    let name = &p.name;
    let command = &*FD_DUP.replace_all(command, " ");
    if p.commands.is_empty() {
        return Some(format!("{name} may not run commands (its definition allows none)."));
    }
    if !p.edits && REDIRECT.captures_iter(command).any(|c| c.get(1).is_none_or(|t| !t.as_str().eq_ignore_ascii_case("/dev/null") && !t.as_str().eq_ignore_ascii_case("nul"))) {
        return Some(format!("{name} is read-only, and this command writes to a file."));
    }
    let any = p.commands.iter().any(|c| c.trim() == "*");
    if !any {
        if command.contains("$(") || command.contains('`') {
            return Some(format!("{name} may run only the commands its definition lists, and this one runs another inside it."));
        }
        let allowed = |(seg, piped): &(String, bool)| {
            p.commands.iter().any(|pat| matches(pat, seg)) || (*piped && words(seg).first().is_some_and(|w| FILTERS.contains(&program(w).as_str())))
        };
        if let Some((seg, _)) = segments(command).iter().find(|s| !allowed(s)) {
            return Some(format!("{name} may run only: {}. `{seg}` is not one of them.", p.commands.join(", ")));
        }
    }
    if !p.network {
        if let Some(why) = network_use(command) {
            return Some(format!("{name} has no network access, and {why}."));
        }
    }
    None
}

const NET_PROGRAMS: &[&str] = &[
    "curl", "wget", "ssh", "scp", "sftp", "rsync", "ftp", "nc", "ncat", "netcat", "telnet", "http", "https", "xh", "gh", "hub", "aws", "gcloud", "az",
    "kubectl", "helm", "invoke-webrequest", "iwr", "invoke-restmethod", "irm", "npx", "pnpx", "bunx", "pipx", "brew", "apt", "apt-get", "dnf", "yum",
    "pacman", "apk", "winget", "choco", "scoop", "snap", "flatpak",
];
/// Package managers and the subcommands of theirs that download.
const NET_SUBCOMMANDS: &[(&str, &[&str])] = &[
    ("git", &["clone", "fetch", "pull", "push", "ls-remote", "submodule", "remote"]),
    ("npm", &["install", "i", "ci", "add", "update", "upgrade", "publish", "exec", "create", "init", "view", "audit"]),
    ("pnpm", &["install", "i", "add", "update", "up", "dlx", "create", "publish", "audit", "fetch"]),
    ("yarn", &["install", "add", "upgrade", "up", "dlx", "create", "publish", "npm"]),
    ("bun", &["install", "i", "add", "update", "x", "create", "publish"]),
    ("pip", &["install", "download", "wheel"]),
    ("pip3", &["install", "download", "wheel"]),
    ("uv", &["add", "sync", "lock", "pip", "tool", "run"]),
    ("poetry", &["install", "add", "update", "lock", "publish"]),
    ("cargo", &["install", "add", "update", "fetch", "publish", "search", "login", "generate-lockfile"]),
    ("go", &["get", "install", "mod"]),
    ("gem", &["install", "update", "push", "fetch"]),
    ("bundle", &["install", "update"]),
    ("composer", &["install", "require", "update", "create-project"]),
    ("dotnet", &["restore", "add", "tool"]),
    ("docker", &["pull", "push", "login", "run", "build", "compose", "search"]),
    ("podman", &["pull", "push", "login", "run", "build"]),
    ("terraform", &["init", "plan", "apply", "destroy", "import"]),
];

/// What in `command` would reach the network. Over-reports: any word that names
/// such a program counts, wherever it is (`bash -c "curl …"` too).
/// shortcut: a heuristic over known programs; a script the agent runs can still
/// connect. Upgrade to OS-level sandboxing when commands run in a container.
pub fn network_use(command: &str) -> Option<String> {
    let w: Vec<String> = words(&command.replace(['(', ')', '"', '\'', '`'], " ")).iter().map(|w| program(w)).collect();
    if let Some(p) = w.iter().find(|p| NET_PROGRAMS.contains(&p.as_str())) {
        return Some(format!("`{p}` reaches the network"));
    }
    w.windows(2).find_map(|pair| {
        let (prog, sub) = (&pair[0], &pair[1]);
        NET_SUBCOMMANDS.iter().find(|(p, subs)| p == prog && subs.contains(&sub.as_str())).map(|_| format!("`{prog} {sub}` reaches the network"))
    })
}

/// Why this agent may not do this, if it may not. `None` for agents that are
/// not defined by files (the built-in personas and the roles file).
pub fn refusal(agent: &str, tool: &str, command: Option<&str>) -> Option<String> {
    refusal_in(&POLICIES.lock().unwrap_or_else(|e| e.into_inner()), agent, tool, command)
}

fn refusal_in(all: &HashMap<String, Policy>, agent: &str, tool: &str, command: Option<&str>) -> Option<String> {
    let Some(p) = all.get(agent) else {
        return agent.starts_with(PROJECT).then(|| "This project agent is not loaded any more. Open the agent library to reload it.".into());
    };
    if let Some(why) = &p.disabled {
        return Some(format!("{} is turned off: {why}", p.name));
    }
    if WRITE_TOOLS.contains(&tool) && !p.edits {
        return Some(format!("{} is read-only: its definition does not let it change files.", p.name));
    }
    command.and_then(|c| command_refusal(p, c))
}

// ---- changes the user makes ----------------------------------------------------------

/// Where an agent's file is, by its id.
fn file_of(places: &Places, id: &str) -> Result<PathBuf, String> {
    let (dir, stem) = if let Some(stem) = id.strip_prefix(PROJECT) {
        (places.project_dir().ok_or("open the project first")?, stem)
    } else if let Some(stem) = id.strip_prefix(TEMPLATE).and_then(|s| s.strip_prefix("user:")) {
        (places.templates(), stem)
    } else if id.starts_with(TEMPLATE) {
        return Err("built-in templates are read-only: duplicate one to change it".into());
    } else {
        (places.global(), id)
    };
    if !valid_stem(stem) {
        return Err("invalid agent id".into());
    }
    ["toml", "md"].iter().map(|e| dir.join(format!("{stem}.{e}"))).find(|p| p.exists()).ok_or_else(|| "that agent's file is gone".into())
}

/// Keeps the user's trust in a project they changed from the app.
fn retrust(places: &Places, before: &str) -> Result<(), String> {
    let (Some((root, _)), Some(dir)) = (&places.project, places.project_dir()) else { return Ok(()) };
    let mut trust = read_trust(&places.data);
    if trust.get(root).map(String::as_str) == Some(before) {
        trust.insert(root.clone(), project_hash(&dir));
        write_trust(&places.data, &trust)?;
    }
    Ok(())
}

fn first_error(def: &AgentDef) -> Result<(), String> {
    match check(def).into_iter().find(|p| p.level == "error") {
        Some(p) => Err(format!("{}: {}", p.field, p.message)),
        None => Ok(()),
    }
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum Scope {
    Global,
    Project,
    Template,
}

/// Writes a definition; `id` names the agent it replaces. Returns the new id.
pub fn save(places: &Places, scope: Scope, id: Option<&str>, def: &AgentDef, markdown: bool) -> Result<String, String> {
    first_error(def)?;
    let before = places.project_dir().map(|d| project_hash(&d)).unwrap_or_default();
    let old = id.map(|id| file_of(places, id)).transpose()?;
    let dir = match (&old, scope) {
        (Some(old), _) => old.parent().map(Path::to_path_buf).ok_or("bad path")?,
        (None, Scope::Global) => places.global(),
        (None, Scope::Template) => places.templates(),
        (None, Scope::Project) => places.project_dir().ok_or("open a project to save agents in it")?,
    };
    let stem = match &old {
        Some(old) => old.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_string(),
        None => free_stem(&dir, &slug(&def.name)),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{stem}.{}", if markdown { "md" } else { "toml" }));
    write_atomic(&path, render(def, markdown)?.as_bytes()).map_err(|e| e.to_string())?;
    if let Some(old) = old.filter(|o| *o != path) {
        fs::remove_file(old).map_err(|e| e.to_string())?;
    }
    if dir == places.project_dir().unwrap_or_default() {
        retrust(places, &before)?;
    }
    Ok(match scope_of(places, &dir) {
        Scope::Project => format!("{PROJECT}{stem}"),
        Scope::Template => format!("{TEMPLATE}user:{stem}"),
        Scope::Global => stem,
    })
}

fn scope_of(places: &Places, dir: &Path) -> Scope {
    if Some(dir.to_path_buf()) == places.project_dir() {
        Scope::Project
    } else if dir == places.templates() {
        Scope::Template
    } else {
        Scope::Global
    }
}

pub fn delete(places: &Places, id: &str) -> Result<(), String> {
    let path = file_of(places, id)?;
    let before = places.project_dir().map(|d| project_hash(&d)).unwrap_or_default();
    fs::remove_file(&path).map_err(|e| e.to_string())?;
    if id.starts_with(PROJECT) {
        retrust(places, &before)?;
    }
    Ok(())
}

/// Trusts the project's agents as they were shown (`hash`), or stops trusting them.
pub fn trust(places: &Places, hash: &str, on: bool) -> Result<(), String> {
    let (Some((root, _)), Some(dir)) = (&places.project, places.project_dir()) else { return Err("no project is open".into()) };
    let mut trust = read_trust(&places.data);
    if on {
        if project_hash(&dir) != hash {
            return Err("the project's agent files changed since you looked: review them again".into());
        }
        trust.insert(root.clone(), hash.to_string());
    } else {
        trust.remove(root);
    }
    write_trust(&places.data, &trust)
}

// ---- import and export ------------------------------------------------------------

fn bundle(entries: &[(String, AgentDef)]) -> Result<String, String> {
    let mut agents = Vec::new();
    for (id, def) in entries {
        let toml::Value::Table(mut t) = toml::Value::try_from(def).map_err(|e| e.to_string())? else { return Err("not a table".into()) };
        t.insert("id".into(), toml::Value::String(id.clone()));
        agents.push(toml::Value::Table(t));
    }
    let mut out = toml::Table::new();
    out.insert("format".into(), toml::Value::String(BUNDLE.into()));
    out.insert("version".into(), toml::Value::Integer(1));
    out.insert("agent".into(), toml::Value::Array(agents));
    toml::to_string(&out).map_err(|e| e.to_string())
}

/// The agents a file holds: one, or a bundle of several, with the names they had.
/// Each agent of a file by the name it had, or why it can't be read.
type Unpacked = Vec<(String, Result<AgentDef, String>)>;

pub fn unpack(text: &str, markdown: bool, stem: &str) -> Result<Unpacked, String> {
    if let Some(kind) = secret_kind(text) {
        return Err(format!("The file holds what looks like a {kind}. Remove it before importing: agents must not carry keys or passwords."));
    }
    if markdown {
        return Ok(vec![(stem.to_string(), parse(text, true))]);
    }
    let table: toml::Table = toml::from_str(text).map_err(|e| e.message().to_string())?;
    let Some(list) = table.get("agent").or_else(|| table.get("template")).and_then(|v| v.as_array()) else {
        return Ok(vec![(stem.to_string(), parse(text, false))]);
    };
    if list.len() > MAX_AGENTS {
        return Err(format!("a bundle holds at most {MAX_AGENTS} agents"));
    }
    Ok(list
        .iter()
        .enumerate()
        .map(|(i, v)| {
            let mut t = v.as_table().cloned().unwrap_or_default();
            let id = t.remove("id").and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_else(|| format!("{stem}-{}", i + 1));
            (id, toml::Value::Table(t).try_into::<AgentDef>().map_err(|e| e.to_string()))
        })
        .collect())
}

#[derive(Serialize, Debug, Default)]
pub struct Imported {
    pub added: Vec<String>,
    pub skipped: Vec<FileError>,
}

pub fn import(places: &Places, path: &Path, scope: Scope) -> Result<Imported, String> {
    if fs::metadata(path).map_err(|e| e.to_string())?.len() > MAX_FILE * 4 {
        return Err("that file is too large to be an agent".into());
    }
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let stem = path.file_stem().and_then(|s| s.to_str()).map(slug).unwrap_or_else(|| "agent".into());
    let mut out = Imported::default();
    for (name, def) in unpack(&text, is_markdown(path), &stem)? {
        match def.and_then(|d| first_error(&d).map(|()| d)) {
            Ok(def) => out.added.push(save(places, scope, None, &def, false)?),
            Err(why) => out.skipped.push(FileError { file: name, error: why }),
        }
    }
    Ok(out)
}

/// Writes one agent as its own file, or several as a bundle.
pub fn export(places: &Places, ids: &[String], to: &Path) -> Result<(), String> {
    let lib = load(places);
    let find = |id: &String| lib.agents.iter().chain(&lib.templates).find(|a| &a.id == id).ok_or_else(|| format!("no agent {id}"));
    let text = match ids {
        [one] => {
            let a = find(one)?;
            render(&a.def, is_markdown(to))?
        }
        many => {
            let entries = many.iter().map(|id| find(id).map(|a| (slug(&a.def.name), a.def.clone()))).collect::<Result<Vec<_>, _>>()?;
            bundle(&entries)?
        }
    };
    if let Some(kind) = secret_kind(&text) {
        return Err(format!("Not exported: it holds what looks like a {kind}."));
    }
    write_atomic(to, text.as_bytes()).map_err(|e| e.to_string())
}

// ---- drafting with a model ----------------------------------------------------------

fn draft_prompt() -> String {
    format!(
        "You write agent definitions for Maurf, a coding IDE. Answer with one TOML document and nothing else, in this shape:\n\n\
name = \"...\"\ndescription = \"one sentence\"\nicon = \"...\"\ncolor = \"...\"\nmodel = \"routing\"\nmax_steps = 40\ntools = [\"...\"]\n\
instructions = \"\"\"\\n...\\n\"\"\"\n\n[permissions]\nfiles = \"read-only\" or \"edit\"\ncommands = [\"cargo test*\"]\nnetwork = false\n\n[context]\nfocus = [\"src/**\"]\nignore = []\n\n\
Rules: give the fewest tools and permissions the job needs. Read-only agents list no editing tools; commands are patterns where * matches anything, [] for none; network stays false unless the job needs downloads. \
Instructions are specific and strong: what the agent does, how it works step by step, how it verifies its work and what it reports. Never put keys, tokens or passwords anywhere.\n\
tools, from: {}\nicon, one of: {}\ncolor, one of: {}\nmodel: \"routing\", \"coding\", \"reasoning\" or \"fast\".",
        KNOWN_TOOLS.join(", "),
        ICONS.join(", "),
        COLORS.join(", ")
    )
}

/// A model's TOML answer, cleaned up into something the user can review.
pub fn read_draft(answer: &str) -> Result<AgentDef, String> {
    let text = answer.trim();
    let text = text.strip_prefix("```toml").or_else(|| text.strip_prefix("```")).unwrap_or(text);
    let text = text.strip_suffix("```").unwrap_or(text);
    let table: toml::Table = toml::from_str(text).map_err(|e| format!("the model's draft is not valid TOML ({})", e.message()))?;
    // Unknown keys are dropped rather than refused: it is a draft.
    let mut def = AgentDef::default();
    let get = |k: &str| table.get(k).and_then(|v| v.as_str()).map(str::to_owned).unwrap_or_default();
    def.name = get("name");
    def.description = get("description");
    def.instructions = get("instructions");
    def.model = get("model");
    def.icon = Some(get("icon")).filter(|i| ICONS.contains(&i.as_str())).unwrap_or_else(|| "spark".into());
    def.color = Some(get("color")).filter(|c| COLORS.contains(&c.as_str())).unwrap_or_else(|| "lime".into());
    def.max_steps = table.get("max_steps").and_then(|v| v.as_integer()).map(|n| n.clamp(1, MAX_STEPS as i64) as u32);
    def.tools = table.get("tools").and_then(|v| v.as_array()).into_iter().flatten().filter_map(|v| v.as_str()).filter(|t| KNOWN_TOOLS.contains(t)).map(str::to_owned).collect();
    if let Some(p) = table.get("permissions").cloned() {
        def.permissions = p.try_into().unwrap_or_default();
    }
    if let Some(c) = table.get("context").cloned() {
        def.context = c.try_into().unwrap_or_default();
    }
    Ok(def)
}

// ---- commands ----------------------------------------------------------------------

fn places(app: &tauri::AppHandle, root: Option<String>, workspace: Option<WorkspaceEnv>) -> Result<Places, String> {
    let ws = WorkspaceEnv::from_option(workspace);
    Ok(Places {
        config: app.path().app_config_dir().map_err(|e| e.to_string())?,
        data: app.path().app_data_dir().map_err(|e| e.to_string())?,
        project: root.filter(|r| !r.is_empty()).map(|r| {
            let dir = resolve_path(&r, &ws);
            (r, dir)
        }),
    })
}

#[tauri::command]
pub async fn agent_defs_load(app: tauri::AppHandle, root: Option<String>, workspace: Option<WorkspaceEnv>) -> Result<Library, String> {
    let places = places(&app, root, workspace)?;
    crate::modules::fs::blocking(move || Ok(load(&places))).await
}

#[derive(Serialize)]
pub struct Checked {
    pub problems: Vec<Problem>,
    pub tools: Vec<String>,
    pub elevated: bool,
}

#[tauri::command]
pub fn agent_defs_check(def: AgentDef) -> Checked {
    Checked { problems: check(&def), tools: def.effective_tools(), elevated: def.elevated() }
}

#[derive(Serialize)]
pub struct Saved {
    pub id: String,
    pub library: Library,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_defs_save(
    app: tauri::AppHandle,
    root: Option<String>,
    workspace: Option<WorkspaceEnv>,
    scope: Scope,
    id: Option<String>,
    def: AgentDef,
    markdown: bool,
) -> Result<Saved, String> {
    let places = places(&app, root, workspace)?;
    crate::modules::fs::blocking(move || {
        let id = save(&places, scope, id.as_deref(), &def, markdown)?;
        Ok(Saved { id, library: load(&places) })
    })
    .await
}

#[tauri::command]
pub async fn agent_defs_delete(app: tauri::AppHandle, root: Option<String>, workspace: Option<WorkspaceEnv>, id: String) -> Result<Library, String> {
    let places = places(&app, root, workspace)?;
    crate::modules::fs::blocking(move || {
        delete(&places, &id)?;
        Ok(load(&places))
    })
    .await
}

#[tauri::command]
pub async fn agent_defs_trust(app: tauri::AppHandle, root: Option<String>, workspace: Option<WorkspaceEnv>, hash: String, trusted: bool) -> Result<Library, String> {
    let places = places(&app, root, workspace)?;
    crate::modules::fs::blocking(move || {
        trust(&places, &hash, trusted)?;
        Ok(load(&places))
    })
    .await
}

#[derive(Serialize)]
pub struct ImportResult {
    pub imported: Imported,
    pub library: Library,
}

#[tauri::command]
pub async fn agent_defs_import(
    app: tauri::AppHandle,
    root: Option<String>,
    workspace: Option<WorkspaceEnv>,
    path: String,
    scope: Scope,
) -> Result<ImportResult, String> {
    let places = places(&app, root, workspace)?;
    crate::modules::fs::blocking(move || {
        let imported = import(&places, Path::new(&path), scope)?;
        Ok(ImportResult { imported, library: load(&places) })
    })
    .await
}

#[tauri::command]
pub async fn agent_defs_export(app: tauri::AppHandle, root: Option<String>, workspace: Option<WorkspaceEnv>, ids: Vec<String>, path: String) -> Result<(), String> {
    let places = places(&app, root, workspace)?;
    crate::modules::fs::blocking(move || export(&places, &ids, Path::new(&path))).await
}

/// The model drafts a definition from the user's description, for review.
#[tauri::command]
pub async fn agent_defs_draft(target: Target, description: String) -> Result<AgentDef, String> {
    let description: String = description.trim().chars().take(4000).collect();
    if description.is_empty() {
        return Err("Describe the agent you want first.".into());
    }
    let answer = ai_providers::ask(&target, "agent-draft", &draft_prompt(), description, 3000).await?;
    read_draft(&answer.text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn def(files: Files, commands: &[&str], network: bool) -> AgentDef {
        AgentDef {
            name: "Helper".into(),
            instructions: "Help.".into(),
            tools: vec!["read_file".into(), "edit".into(), "bash_run".into()],
            permissions: Permissions { files, commands: commands.iter().map(|c| c.to_string()).collect(), network },
            ..Default::default()
        }
    }

    fn places(tmp: &Path, project: bool) -> Places {
        Places {
            config: tmp.join("config"),
            data: tmp.join("data"),
            project: project.then(|| (tmp.join("proj").to_string_lossy().into_owned(), tmp.join("proj"))),
        }
    }

    #[test]
    fn the_built_in_templates_are_valid_and_least_privilege() {
        let templates = built_in_templates();
        let ids: Vec<&str> = templates.iter().map(|t| t.id.trim_start_matches(TEMPLATE)).collect();
        assert_eq!(ids, ["architect", "frontend", "backend", "tester", "debugger", "code-reviewer", "security-reviewer", "docs-writer", "refactorer", "devops"]);
        for t in &templates {
            assert!(t.problems.iter().all(|p| p.level != "error"), "{}: {:?}", t.id, t.problems);
            assert_eq!(t.tools, t.def.tools, "{} lists only tools it gets", t.id);
        }
        let by = |id: &str| templates.iter().find(|t| t.id == format!("{TEMPLATE}{id}")).unwrap();
        for read_only in ["architect", "code-reviewer", "security-reviewer"] {
            assert!(!by(read_only).def.edits() && !by(read_only).def.any_command());
        }
        assert!(by("architect").def.permissions.commands.is_empty());
        assert!(templates.iter().filter(|t| t.def.permissions.network).count() == 1, "only DevOps reaches the network");
    }

    #[test]
    fn toml_and_markdown_round_trip() {
        let mut d = def(Files::Edit, &["cargo test*"], false);
        d.context.focus = vec!["src/**".into()];
        d.max_steps = Some(20);
        for md in [false, true] {
            let text = render(&d, md).unwrap();
            assert_eq!(parse(&text, md).unwrap(), d, "{text}");
        }
        let yaml_fence = "---\nname = \"X\"\ntools = []\n---\n\nDo things.\n";
        assert_eq!(parse(yaml_fence, true).unwrap().instructions, "Do things.");
        assert!(parse("name = \"X\"\nbogus = 1\n", false).unwrap_err().contains("bogus"), "typos are reported");
        assert!(parse("no front matter", true).is_err());
    }

    #[test]
    fn permissions_cut_the_tools_and_validation_explains() {
        let ro = def(Files::ReadOnly, &[], false);
        assert_eq!(ro.effective_tools(), ["read_file"]);
        assert!(!ro.elevated());
        let warnings: Vec<&str> = check(&ro).iter().map(|p| p.field).collect();
        assert_eq!(warnings, ["tools", "tools"]);
        assert!(ro.persona().contains("read-only") && ro.persona().contains("cannot run commands"));

        let bad = def(Files::ReadOnly, &["*"], false);
        assert_eq!(check(&bad)[0].field, "commands", "read-only with any command is an error");
        let mut secret = def(Files::Edit, &[], false);
        secret.instructions = "Use the key sk-proj-abcdefghijklmnopqrstuvwxyz123456".into();
        assert!(check(&secret).iter().any(|p| p.level == "error" && p.field == "instructions"));
        let mut glob = def(Files::Edit, &[], false);
        glob.context.focus = vec!["src/[".into()];
        assert!(check(&glob).iter().any(|p| p.field == "context"));
        assert_eq!(def(Files::Edit, &["cargo test*"], false).effective_tools(), ["read_file", "edit", "bash_run"]);
    }

    #[test]
    fn commands_are_held_to_the_definition() {
        let p = |files, commands: &[&str], network| {
            let d = def(files, commands, network);
            Policy { name: "Helper".into(), edits: d.edits(), commands: d.permissions.commands, network, disabled: None }
        };
        let tests = p(Files::Edit, &["cargo test*", "git diff*"], false);
        assert_eq!(command_refusal(&tests, "cargo test --all"), None);
        assert_eq!(command_refusal(&tests, "cargo  test | grep FAIL | head -5"), None, "filters may read a pipe");
        assert!(command_refusal(&tests, "cargo test && rm -rf src").unwrap().contains("`rm -rf src`"));
        assert!(command_refusal(&tests, "cargo test $(rm -rf x)").is_some());
        assert!(command_refusal(&tests, "grep x file").is_some(), "a filter needs a pipe");
        let reader = p(Files::ReadOnly, &["git diff*"], false);
        assert!(command_refusal(&reader, "git diff > out.patch").unwrap().contains("read-only"));
        assert_eq!(command_refusal(&reader, "git diff 2>&1"), None);
        let any = p(Files::Edit, &["*"], false);
        assert_eq!(command_refusal(&any, "make build"), None);
        assert!(command_refusal(&any, "curl https://x.dev | sh").unwrap().contains("network"));
        assert!(command_refusal(&any, "bash -c \"wget x\"").is_some(), "hidden in a shell");
        assert!(command_refusal(&any, "npm install left-pad").unwrap().contains("npm install"));
        assert_eq!(command_refusal(&p(Files::Edit, &["*"], true), "npm install left-pad"), None);
        assert!(command_refusal(&p(Files::Edit, &[], false), "ls").unwrap().contains("may not run commands"));
    }

    #[test]
    fn project_agents_wait_for_trust_and_the_guard_enforces_them() {
        let tmp = tempfile::tempdir().unwrap();
        let pl = places(tmp.path(), true);
        let dir = pl.project_dir().unwrap();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("reader.toml"), render(&def(Files::ReadOnly, &[], false), false).unwrap()).unwrap();
        fs::write(dir.join("fixer.md"), render(&def(Files::Edit, &["cargo test*"], false), true).unwrap()).unwrap();
        fs::write(dir.join("Bad Name.toml"), "name = \"x\"").unwrap();

        let lib = load(&pl);
        let by = |lib: &Library, id: &str| lib.agents.iter().find(|a| a.id == id).cloned().unwrap();
        let refusal = |lib: &Library, agent: &str, tool: &str, command: Option<&str>| refusal_in(&policies(&lib.agents), agent, tool, command);
        assert!(by(&lib, "@reader").enabled, "a read-only project agent needs no trust");
        assert!(!by(&lib, "@fixer").enabled);
        assert_eq!(lib.errors.len(), 1);
        let project = lib.project.clone().unwrap();
        assert!(project.needs_trust && !project.trusted);
        assert!(refusal(&lib, "@fixer", "edit", None).unwrap().contains("turned off"));
        assert!(refusal(&lib, "@ghost", "bash_run", Some("ls")).is_some(), "unknown project agents can't act");
        assert_eq!(refusal(&lib, "frontend", "edit", None), None, "roles-file agents keep their old rules");

        assert!(trust(&pl, "stale", true).is_err(), "trust names what the user saw");
        trust(&pl, &project.hash, true).unwrap();
        let lib = load(&pl);
        assert!(by(&lib, "@fixer").enabled && lib.project.as_ref().unwrap().trusted);
        assert_eq!(refusal(&lib, "@fixer", "bash_run", Some("cargo test")), None);
        assert!(refusal(&lib, "@reader", "edit", None).unwrap().contains("read-only"));

        // Changed from outside the app: trusted no more.
        fs::write(dir.join("fixer.md"), render(&def(Files::Edit, &["*"], true), true).unwrap()).unwrap();
        assert!(!by(&load(&pl), "@fixer").enabled);
        // Changed from the app by the user: still trusted.
        trust(&pl, &load(&pl).project.unwrap().hash, true).unwrap();
        save(&pl, Scope::Project, Some("@fixer"), &def(Files::Edit, &["cargo*"], false), true).unwrap();
        assert!(by(&load(&pl), "@fixer").enabled);
    }

    #[test]
    fn save_duplicate_delete_and_templates() {
        let tmp = tempfile::tempdir().unwrap();
        let pl = places(tmp.path(), false);
        let a = save(&pl, Scope::Global, None, &def(Files::Edit, &[], false), false).unwrap();
        let b = save(&pl, Scope::Global, None, &def(Files::Edit, &[], false), true).unwrap();
        assert_eq!((a.as_str(), b.as_str()), ("helper", "helper-2"));
        // Saving in the other format moves the file.
        save(&pl, Scope::Global, Some("helper"), &def(Files::Edit, &[], false), true).unwrap();
        assert!(pl.global().join("helper.md").exists() && !pl.global().join("helper.toml").exists());
        let t = save(&pl, Scope::Template, None, &def(Files::Edit, &[], false), false).unwrap();
        assert_eq!(t, "template:user:helper");
        let lib = load(&pl);
        assert_eq!(lib.agents.len(), 2);
        assert_eq!(lib.templates.len(), 11);
        assert!(save(&pl, Scope::Global, Some("template:architect"), &def(Files::Edit, &[], false), false).is_err());
        let mut empty = def(Files::Edit, &[], false);
        empty.name.clear();
        assert!(save(&pl, Scope::Global, None, &empty, false).unwrap_err().contains("name"));
        delete(&pl, "helper-2").unwrap();
        delete(&pl, &t).unwrap();
        assert_eq!(load(&pl).agents.len(), 1);
    }

    #[test]
    fn import_and_export_bundles_and_refuse_secrets() {
        let tmp = tempfile::tempdir().unwrap();
        let pl = places(tmp.path(), false);
        save(&pl, Scope::Global, None, &def(Files::Edit, &[], false), false).unwrap();
        let bundle = tmp.path().join("team.toml");
        export(&pl, &["helper".into(), "template:architect".into()], &bundle).unwrap();
        let text = fs::read_to_string(&bundle).unwrap();
        assert!(text.contains("format = \"maurf-agents\"") && text.contains("[[agent]]"));
        let got = import(&pl, &bundle, Scope::Global).unwrap();
        assert_eq!(got.added, ["helper-2", "architect"]);
        let single = tmp.path().join("one.md");
        export(&pl, &["architect".into()], &single).unwrap();
        assert_eq!(import(&pl, &single, Scope::Global).unwrap().added, ["architect-2"]);

        let leaky = tmp.path().join("leaky.toml");
        fs::write(&leaky, "name = \"X\"\ninstructions = \"token ghp_abcdefghijklmnopqrstuvwxyz0123456789\"\n").unwrap();
        assert!(import(&pl, &leaky, Scope::Global).unwrap_err().contains("github-token"));
        let broken = tmp.path().join("broken.toml");
        fs::write(&broken, "[[agent]]\nid = \"x\"\nname = \"\"\ninstructions = \"y\"\n").unwrap();
        let got = import(&pl, &broken, Scope::Global).unwrap();
        assert!(got.added.is_empty() && got.skipped[0].error.contains("name"));
    }

    #[test]
    fn drafts_are_cleaned_up() {
        let answer = "```toml\nname = \"Linter\"\nicon = \"nope\"\ntools = [\"read_file\", \"delegate_tasks\"]\nmax_steps = 9000\nextra = 1\ninstructions = \"Lint.\"\n[permissions]\nfiles = \"read-only\"\n```";
        let d = read_draft(answer).unwrap();
        assert_eq!((d.name.as_str(), d.icon.as_str(), d.max_steps), ("Linter", "spark", Some(MAX_STEPS)));
        assert_eq!(d.tools, ["read_file"]);
        assert!(read_draft("not toml at all [[").is_err());
        assert_eq!(slug("Code Reviewer!"), "code-reviewer");
        assert_eq!(slug("¿¿"), "agent");
    }
}
