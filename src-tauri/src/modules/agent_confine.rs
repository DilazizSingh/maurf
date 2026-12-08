//! Keeps an agent inside its isolated copy. Every path its tools use, and every
//! command and process it starts, is checked here against where the path really
//! leads (links and `..` included); what leaves the copy is refused, not asked.
//!
//! shortcut: a command is judged by its words, so a program that builds a path
//! itself is not stopped, run the processes in an OS sandbox when that bites.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, MutexGuard};

use crate::modules::agent_guard::leaves_copy;
use crate::modules::agent_workspace::{Workspace, PACKAGES};
use crate::modules::fs::to_canon;
use crate::modules::workspace::canonical_or_resolved;

/// Where an isolated agent works.
#[derive(Clone, Debug)]
pub struct Copy {
    /// Canonical.
    dir: PathBuf,
    /// The user's project, which it must never touch.
    project: String,
    chat: Option<String>,
}

/// By workspace id. A removed copy stays: its chat may go nowhere else.
static COPIES: Mutex<BTreeMap<String, Copy>> = Mutex::new(BTreeMap::new());

fn copies() -> MutexGuard<'static, BTreeMap<String, Copy>> {
    COPIES.lock().unwrap_or_else(|e| e.into_inner())
}

/// Confines the chat of `ws`, and whatever runs inside its folder, from now on.
pub fn confine(ws: &Workspace) {
    if let Some(copy) = Copy::new(Path::new(&ws.path), &ws.root, ws.session.clone()) {
        copies().insert(ws.id.clone(), copy);
    }
}

fn of_chat(chat: &str) -> Option<Copy> {
    copies().values().find(|c| c.chat.as_deref() == Some(chat)).cloned()
}

/// The copy `dir` lies in.
pub fn around(dir: &str) -> Option<Copy> {
    if copies().is_empty() {
        return None;
    }
    let dir = canonical_or_resolved(Path::new(dir));
    copies().values().find(|c| dir.starts_with(&c.dir)).cloned()
}

/// `..` taken away by name only, as Windows does before it looks at links.
fn folded(path: &Path) -> PathBuf {
    path.components().fold(PathBuf::new(), |mut out, part| {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            part => out.push(part),
        }
        out
    })
}

impl Copy {
    pub fn new(dir: &Path, project: &str, chat: Option<String>) -> Option<Self> {
        Some(Self { dir: dir.canonicalize().ok()?, project: project.into(), chat })
    }

    /// Whether an absolute `path` stays inside. Shared packages may be read.
    pub fn holds(&self, path: &Path, write: bool) -> bool {
        let packages = self.dir.parent().map(|store| store.join(PACKAGES));
        [path.to_path_buf(), folded(path)].iter().map(|p| canonical_or_resolved(p)).all(|p| {
            if write {
                // A worktree's `.git` says which repository it belongs to.
                return p.starts_with(&self.dir) && !p.starts_with(self.dir.join(".git"));
            }
            p.starts_with(&self.dir) || packages.as_ref().is_some_and(|dir| p.starts_with(dir))
        })
    }

    /// Whether `command` spells out the project's path, or another copy's.
    pub fn names_others(&self, command: &str) -> bool {
        let plain = |s: &str| s.replace('\\', "/").replace("//", "/").to_lowercase();
        let own = plain(&to_canon(&self.dir));
        let text = plain(command).replace(&own, "");
        let store = self.dir.parent().map(|p| plain(&to_canon(p))).unwrap_or_default();
        [plain(&self.project), store].iter().filter(|p| p.len() > 3).any(|place| {
            // Git Bash and WSL write `C:/x` as `/c/x` and `/mnt/c/x`.
            let unix = place.split_once(":/").map(|(drive, rest)| format!("/{drive}/{rest}"));
            [Some(place.clone()), unix].into_iter().flatten().any(|place| {
                text.match_indices(&place).any(|(at, _)| !text[at + place.len()..].starts_with(|c: char| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')))
            })
        })
    }

    fn refusal(&self, why: &str) -> String {
        format!("Refused: {why}. You work in an isolated copy of the project, {}, and nothing outside it. Use paths inside it.", to_canon(&self.dir))
    }

    /// Why `path` (relative to the copy, or absolute) is off limits.
    fn refuse_path(&self, path: &str, write: bool) -> Option<String> {
        if !self.dir.is_dir() {
            return Some("Refused: this agent's working copy was cleaned up, so it can't work on files any more.".into());
        }
        let full = Path::new(&self.dir()).join(path);
        if self.holds(&full, write) {
            return None;
        }
        let shown = to_canon(&full);
        // Paths in the index, reports and messages are often the project's.
        let rel = shown.strip_prefix(&self.project).map(|rel| rel.trim_start_matches('/')).filter(|rel| !rel.is_empty());
        let hint = rel.map(|rel| format!(" (yours is {}/{rel})", to_canon(&self.dir))).unwrap_or_default();
        Some(self.refusal(&format!("{shown} is not in your copy{hint}")))
    }

    /// Why `command` may not run from `cwd`.
    pub fn refuse_command(&self, command: &str, cwd: &str) -> Option<String> {
        if !self.holds(Path::new(cwd), false) {
            return Some(self.refusal(&format!("{cwd} is not in your copy")));
        }
        if self.names_others(command) {
            return Some(self.refusal("the command names the user's project folder or another agent's copy"));
        }
        leaves_copy(command, self, cwd).map(|why| self.refusal(&why))
    }

    pub fn dir(&self) -> String {
        to_canon(&self.dir)
    }
}

/// Why a command may not run in `cwd`, when that is an agent's copy.
pub fn refuse(command: &str, cwd: &str) -> Option<String> {
    around(cwd)?.refuse_command(command, cwd)
}

/// Why `chat` may not start a process in `cwd`.
pub fn refuse_cwd(chat: &str, cwd: Option<&str>) -> Option<String> {
    let copy = of_chat(chat)?;
    copy.refuse_path(cwd.unwrap_or("/"), false)
}

/// What a command in `cwd` gets when that is a copy: build output of its own,
/// also when the user shares one build folder between projects, and a Git that
/// finds no repository above the copy.
pub fn prepare(cmd: &mut Command, cwd: &str) {
    let Some(copy) = around(cwd) else { return };
    let dir = PathBuf::from(copy.dir());
    cmd.env("CARGO_TARGET_DIR", dir.join("target"));
    if let Some(store) = dir.parent() {
        cmd.env("GIT_CEILING_DIRECTORIES", store);
    }
}

/// Tools that change what their path names.
const WRITERS: &[&str] = &["write_file", "edit", "multi_edit", "create_directory"];

/// Asked before every tool call of an isolated agent, with the paths it was
/// given. `None` lets it go on.
#[tauri::command]
pub async fn agent_confine(chat: String, tool: String, paths: Vec<String>) -> Result<Option<String>, String> {
    crate::modules::fs::blocking(move || {
        let Some(copy) = of_chat(&chat) else { return Ok(None) };
        let write = WRITERS.contains(&tool.as_str());
        Ok(paths.iter().find_map(|p| copy.refuse_path(p, write)))
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::modules::agent_packages::link_dir;

    fn place() -> (tempfile::TempDir, Copy) {
        let tmp = tempfile::tempdir().unwrap();
        for dir in ["proj/src", "store/w1/src", "store/w2", "store/_packages/k", "home"] {
            fs::create_dir_all(tmp.path().join(dir)).unwrap();
        }
        fs::write(tmp.path().join("proj/src/a.txt"), "mine").unwrap();
        fs::write(tmp.path().join("store/w1/src/a.txt"), "copy").unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let copy = Copy::new(&root.join("store/w1"), &to_canon(root.join("proj")), Some("chat".into())).unwrap();
        (tmp, copy)
    }

    #[test]
    fn paths_stay_in_the_copy() {
        let (tmp, copy) = place();
        let root = PathBuf::from(to_canon(tmp.path().canonicalize().unwrap()));
        let ok = |p: &str, write: bool| copy.refuse_path(p, write).is_none();
        assert!(ok("src/a.txt", true) && ok("new/deep/file.txt", true) && ok("src/../src/a.txt", true) && ok(".", false));
        assert!(!ok("../w2/x", true) && !ok("src/../../w2", false) && !ok("new/../../../proj/src/a.txt", false));
        assert!(!ok(".git", true) && !ok(".git/config", true) && ok(".gitignore", true));
        let project_file = to_canon(root.join("proj/src/a.txt"));
        assert!(copy.refuse_path(&project_file, false).unwrap().contains("w1/src/a.txt"), "says where its own is");
        // Packages are shared, for reading.
        let shared = to_canon(root.join("store/_packages/k/index.js"));
        assert!(ok(&shared, false) && !ok(&shared, true));
        // A link out of the copy, for what is there and what is not yet.
        link_dir(&root.join("proj"), &root.join("store/w1/out")).unwrap();
        assert!(!ok("out", false) && !ok("out/src/a.txt", false) && !ok("out/new.txt", true) && !ok("out/no/such.txt", true));
    }

    #[test]
    fn commands_stay_in_the_copy() {
        let (tmp, copy) = place();
        let root = PathBuf::from(to_canon(tmp.path().canonicalize().unwrap()));
        link_dir(&root.join("proj"), &root.join("store/w1/out")).unwrap();
        let cwd = copy.dir();
        let proj = to_canon(root.join("proj"));
        let runs = |c: &str| copy.refuse_command(c, &cwd).is_none();
        for c in [
            "cargo test",
            "npm run build -- --mode test",
            "cat src/a.txt",
            "cd src && cat ../src/a.txt",
            "git diff HEAD..main",
            "git add -A && git commit -m 'work'",
            "git checkout -- src/a.txt",
            "git branch --show-current",
            "curl http://localhost:3000/../api",
            "grep -rn \"/api/users\" src",
            "echo hi > out.txt 2>/dev/null",
            &format!("ls {cwd}/src"),
        ] {
            assert!(runs(c), "{c}: {:?}", copy.refuse_command(c, &cwd));
        }
        for c in [
            "cat ../../proj/src/a.txt",
            "cd ..",
            "cd ../.. && ls",
            "cd $SOMEWHERE && ls",
            "echo x > ../w2/x",
            "rm -rf ../w2",
            "cat out/src/a.txt",
            "cp src/a.txt out/b.txt",
            "sh -c \"cat ../w2/x\"",
            "ls --dir=../w2",
            "ls -C../w2",
            "cat ~",
            "git push",
            "git push --force origin main",
            "git checkout main",
            "git branch -D main",
            "git branch new",
            "git stash",
            "git worktree list",
            "git config user.name x",
            "git -C ../../proj status",
            &format!("node -e \"require('fs').rmSync('{proj}/src')\""),
            &format!("ls {}", proj.to_uppercase()),
            &format!("ls {}/w2", to_canon(root.join("store"))),
        ] {
            assert!(!runs(c), "{c}");
        }
        assert!(copy.refuse_command("ls", &proj).is_some(), "started elsewhere");
    }
}
