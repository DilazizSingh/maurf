//! Specialist agent roles (Frontend, Backend, Testing, ...) as configuration.
//!
//! The roles live in `<app config>/agent-roles.toml`, written from the
//! defaults in `agent_roles.toml` the first time they are read, so the user can
//! edit instructions, tools and models without touching code. Every role's
//! tools are checked against `KNOWN_TOOLS`: a role can only narrow what an
//! agent may call, and the app gives a task only its role's tools. A broken
//! file never leaves the user without roles: the defaults load and the error
//! is reported.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::modules::fs::file::write_atomic;

const FILE: &str = "agent-roles.toml";
const DEFAULTS: &str = include_str!("agent_roles.toml");
const MAX_ROLES: usize = 32;
const MAX_INSTRUCTIONS: usize = 16_000;

/// Tools a role may list. Coordination tools are not here: only the main
/// agent delegates, so a specialist can never spawn further agents.
pub const KNOWN_TOOLS: &[&str] = &[
    "read_file",
    "list_directory",
    "grep",
    "glob",
    "edit",
    "multi_edit",
    "write_file",
    "create_directory",
    "bash_run",
    "bash_background",
    "bash_logs",
    "bash_list",
    "bash_kill",
    "run_tests",
    "run_app",
    "todo_write",
    "get_terminal_output",
    "suggest_command",
    "open_preview",
    "run_subagent",
    "find_definition",
    "find_references",
    "get_callers",
    "project_architecture",
    "project_graph",
    "memory_read",
    "memory_add",
    "memory_update",
    "memory_delete",
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Role {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub instructions: String,
    pub tools: Vec<String>,
    /// Preferred model id; `None` uses the model selected in the panel.
    #[serde(default, deserialize_with = "empty_is_none")]
    pub model: Option<String>,
}

fn empty_is_none<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let s: Option<String> = Option::deserialize(d)?;
    Ok(s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
}

#[derive(Deserialize)]
struct RolesFile {
    #[serde(default)]
    role: Vec<Role>,
}

#[derive(Serialize, Debug)]
pub struct RolesLoad {
    pub roles: Vec<Role>,
    /// The file to edit.
    pub path: String,
    /// Why the file was not used (the defaults are loaded instead).
    pub error: Option<String>,
}

pub fn parse(text: &str) -> Result<Vec<Role>, String> {
    let file: RolesFile = toml::from_str(text).map_err(|e| e.to_string())?;
    if file.role.is_empty() {
        return Err("no [[role]] entries".into());
    }
    if file.role.len() > MAX_ROLES {
        return Err(format!("at most {MAX_ROLES} roles"));
    }
    let mut ids = HashSet::new();
    let mut out = Vec::with_capacity(file.role.len());
    for mut r in file.role {
        let id_ok = !r.id.is_empty()
            && r.id.len() <= 32
            && r.id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-');
        if !id_ok {
            return Err(format!("role id {:?}: use lowercase letters, digits and dashes", r.id));
        }
        if !ids.insert(r.id.clone()) {
            return Err(format!("role id {:?} is used twice", r.id));
        }
        r.name = r.name.trim().to_string();
        if r.name.is_empty() {
            return Err(format!("role {:?} has no name", r.id));
        }
        if r.instructions.len() > MAX_INSTRUCTIONS {
            return Err(format!("role {:?}: instructions are longer than {MAX_INSTRUCTIONS} bytes", r.id));
        }
        r.instructions = r.instructions.trim().to_string();
        let unknown: Vec<&str> = r.tools.iter().map(String::as_str).filter(|t| !KNOWN_TOOLS.contains(t)).collect();
        if !unknown.is_empty() {
            return Err(format!("role {:?}: unknown tools {}", r.id, unknown.join(", ")));
        }
        r.tools.dedup();
        out.push(r);
    }
    Ok(out)
}

fn load(dir: &Path) -> RolesLoad {
    let path = dir.join(FILE);
    let shown = path.to_string_lossy().into_owned();
    let defaults = || parse(DEFAULTS).expect("built-in roles parse");
    if !path.exists() {
        // First run: give the user a file to edit. Failing to write it is not fatal.
        let _ = fs::create_dir_all(dir).and_then(|_| write_atomic(&path, DEFAULTS.as_bytes()));
    }
    match fs::read_to_string(&path).map_err(|e| e.to_string()).and_then(|t| parse(&t)) {
        Ok(roles) => RolesLoad { roles, path: shown, error: None },
        Err(e) if !path.exists() => RolesLoad { roles: defaults(), path: shown, error: Some(format!("could not create the roles file: {e}")) },
        Err(e) => RolesLoad { roles: defaults(), path: shown, error: Some(format!("{FILE}: {e}. Using the built-in roles.")) },
    }
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

/// The roles, read fresh from the file. The app calls this at start and when
/// the user presses Reload; a running task keeps the role it started with.
#[tauri::command]
pub async fn agent_roles_load(app: tauri::AppHandle) -> Result<RolesLoad, String> {
    let dir = config_dir(&app)?;
    crate::modules::fs::blocking(move || Ok(load(&dir))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_parse_with_the_three_specialists() {
        let roles = parse(DEFAULTS).unwrap();
        let ids: Vec<&str> = roles.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["frontend", "backend", "testing"]);
        assert!(roles.iter().all(|r| r.model.is_none() && !r.instructions.is_empty()));
        assert!(roles[2].tools.contains(&"run_tests".to_string()));
    }

    #[test]
    fn rejects_unknown_tools_bad_ids_and_duplicates() {
        let role = |id: &str, tools: &str| {
            format!("[[role]]\nid = \"{id}\"\nname = \"N\"\ninstructions = \"x\"\ntools = [{tools}]\n")
        };
        assert!(parse(&role("ok", "\"read_file\"")).is_ok());
        assert!(parse(&role("ok", "\"delegate_tasks\"")).unwrap_err().contains("unknown tools"));
        assert!(parse(&role("Bad Id", "")).unwrap_err().contains("lowercase"));
        assert!(parse(&format!("{}{}", role("a", ""), role("a", ""))).unwrap_err().contains("twice"));
        assert!(parse("").is_err());
        let with_model = format!("{}model = \"gpt-x\"\n", role("m", ""));
        assert_eq!(parse(&with_model).unwrap()[0].model.as_deref(), Some("gpt-x"));
    }

    #[test]
    fn writes_the_file_once_and_falls_back_on_errors() {
        let tmp = tempfile::tempdir().unwrap();
        let first = load(tmp.path());
        assert!(first.error.is_none());
        assert_eq!(first.roles.len(), 3);
        let file = tmp.path().join(FILE);
        fs::write(&file, "[[role]]\nid = \"solo\"\nname = \"Solo\"\ninstructions = \"x\"\ntools = []\n").unwrap();
        assert_eq!(load(tmp.path()).roles[0].id, "solo");
        fs::write(&file, "not toml [[").unwrap();
        let broken = load(tmp.path());
        assert!(broken.error.is_some());
        assert_eq!(broken.roles.len(), 3);
        // The user's broken file is left alone for them to fix.
        assert_eq!(fs::read_to_string(&file).unwrap(), "not toml [[");
    }
}
