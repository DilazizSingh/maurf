//! `git clone` for the welcome screen: runs the system git with progress,
//! never prompts (auth failures return instead of hanging), and classifies
//! failures so the UI can say what went wrong in plain words.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::modules::git::process::ensure_git_available;
use crate::modules::workspace::WorkspaceEnv;

pub const PROGRESS_EVENT: &str = "git-clone-progress";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum CloneErrorKind {
    InvalidUrl,
    NotFound,
    AuthRequired,
    Network,
    DestinationExists,
    GitMissing,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloneError {
    pub kind: CloneErrorKind,
    pub message: String,
}

impl CloneError {
    fn new(kind: CloneErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }
}

#[derive(Clone, Serialize)]
struct Progress {
    line: String,
}

/// Folder name git would pick for a URL: last path segment without `.git`.
pub fn repo_name_from_url(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/');
    let last = trimmed.rsplit(['/', ':', '\\']).next()?;
    let name = last.strip_suffix(".git").unwrap_or(last);
    let ok = !name.is_empty() && name != "." && name != ".." && !name.starts_with('-');
    ok.then(|| name.to_string())
}

fn validate_url(url: &str) -> Result<(), CloneError> {
    let url = url.trim();
    let looks_remote = url.contains("://") || (url.contains('@') && url.contains(':'));
    if url.is_empty() || url.starts_with('-') || url.chars().any(char::is_whitespace) || !looks_remote {
        return Err(CloneError::new(
            CloneErrorKind::InvalidUrl,
            "That doesn't look like a Git URL. Use an https:// or git@ address.",
        ));
    }
    Ok(())
}

/// Maps git's stderr to a failure the user can act on.
pub fn classify(stderr: &str) -> CloneError {
    let s = stderr.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| s.contains(n));
    let last = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .last()
        .unwrap_or("git clone failed")
        .to_string();
    if has(&["already exists and is not an empty directory"]) {
        CloneError::new(CloneErrorKind::DestinationExists, "A folder with that name already exists there. Pick another destination or name.")
    } else if has(&["could not resolve host", "network is unreachable", "failed to connect", "connection timed out", "connection refused", "could not resolve hostname", "temporary failure in name resolution"]) {
        CloneError::new(CloneErrorKind::Network, "Couldn't reach the server. Check your internet connection and try again.")
    } else if has(&["authentication failed", "could not read username", "terminal prompts disabled", "permission denied (publickey)", "host key verification failed", "403"]) {
        CloneError::new(CloneErrorKind::AuthRequired, "This repository needs you to sign in. Set up a Git credential helper or SSH key, then try again.")
    } else if has(&["repository not found", "not found", "does not appear to be a git repository", "404"]) {
        CloneError::new(CloneErrorKind::NotFound, "No repository was found at that URL. Check the address, or whether it is private.")
    } else {
        CloneError::new(CloneErrorKind::Failed, last)
    }
}

/// Clones `url` into `parent/name` (name defaults to the repo's name) and
/// returns the new folder's path. Progress lines go out as `git-clone-progress`.
#[tauri::command]
pub async fn git_clone(
    app: AppHandle,
    url: String,
    parent: String,
    name: Option<String>,
) -> Result<String, CloneError> {
    validate_url(&url)?;
    let name = match name.filter(|n| !n.trim().is_empty()) {
        Some(n) => repo_name_from_url(&n).filter(|v| v == n.trim()).ok_or_else(|| {
            CloneError::new(CloneErrorKind::InvalidUrl, "Folder names can't contain slashes or start with a dash.")
        })?,
        None => repo_name_from_url(&url).ok_or_else(|| {
            CloneError::new(CloneErrorKind::InvalidUrl, "Couldn't work out a folder name from that URL.")
        })?,
    };
    let parent = PathBuf::from(parent);
    if !parent.is_dir() {
        return Err(CloneError::new(CloneErrorKind::Failed, "The destination folder doesn't exist."));
    }
    let dest = parent.join(&name);

    tauri::async_runtime::spawn_blocking(move || run_clone(&app, url.trim(), &dest))
        .await
        .map_err(|e| CloneError::new(CloneErrorKind::Failed, e.to_string()))?
}

fn run_clone(app: &AppHandle, url: &str, dest: &Path) -> Result<String, CloneError> {
    ensure_git_available(&WorkspaceEnv::Local).map_err(|e| {
        CloneError::new(CloneErrorKind::GitMissing, format!("Git is needed to clone: {e}"))
    })?;
    let mut cmd = Command::new("git");
    cmd.args(["clone", "--progress", "--"])
        .arg(url)
        .arg(dest)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| CloneError::new(CloneErrorKind::GitMissing, format!("Couldn't start git: {e}")))?;

    // git rewrites progress lines with \r; forward each update as it lands.
    let mut stderr = child.stderr.take().expect("stderr piped");
    let mut all = String::new();
    let mut buf = [0u8; 4096];
    let mut pending = String::new();
    while let Ok(n) = stderr.read(&mut buf) {
        if n == 0 {
            break;
        }
        let chunk = String::from_utf8_lossy(&buf[..n]);
        all.push_str(&chunk);
        pending.push_str(&chunk);
        while let Some(i) = pending.find(['\r', '\n']) {
            let line = pending[..i].trim().to_string();
            pending.drain(..=i);
            if !line.is_empty() {
                let _ = app.emit(PROGRESS_EVENT, Progress { line });
            }
        }
    }
    let status = child
        .wait()
        .map_err(|e| CloneError::new(CloneErrorKind::Failed, e.to_string()))?;
    if status.success() {
        Ok(dest.to_string_lossy().into_owned())
    } else {
        Err(classify(&all))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_repos_like_git_does() {
        assert_eq!(repo_name_from_url("https://github.com/a/maurf.git").as_deref(), Some("maurf"));
        assert_eq!(repo_name_from_url("git@github.com:a/maurf.git").as_deref(), Some("maurf"));
        assert_eq!(repo_name_from_url("https://host/a/b/").as_deref(), Some("b"));
        assert_eq!(repo_name_from_url("https://host/-evil").as_deref(), None);
    }

    #[test]
    fn rejects_non_urls_and_option_injection() {
        assert!(validate_url("https://github.com/a/b").is_ok());
        assert!(validate_url("git@github.com:a/b.git").is_ok());
        assert!(validate_url("--upload-pack=x").is_err());
        assert!(validate_url("not a url").is_err());
        assert!(validate_url("").is_err());
    }

    #[test]
    fn classifies_common_failures() {
        let k = |s: &str| classify(s).kind;
        assert_eq!(k("fatal: unable to access 'https://x/': Could not resolve host: x"), CloneErrorKind::Network);
        assert_eq!(k("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), CloneErrorKind::AuthRequired);
        assert_eq!(k("remote: Repository not found.\nfatal: repository 'https://github.com/a/b/' not found"), CloneErrorKind::NotFound);
        assert_eq!(k("fatal: destination path 'b' already exists and is not an empty directory."), CloneErrorKind::DestinationExists);
        assert_eq!(k("fatal: something odd"), CloneErrorKind::Failed);
    }
}
