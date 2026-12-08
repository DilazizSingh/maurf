//! Isolated working copies for delegated agents, so parallel agents never
//! write into the user's project (or each other's copy) while they work.
//!
//! A workspace lives in `<app data>/agent-workspaces/<id>/`, with its record in
//! `<id>.json`. It is either a Git worktree on a new branch `maurf/agent-<id>`
//! (only when the app passes `git`, which it does after the user agreed once)
//! or a plain copy. Either way it is then synced to the project's working copy
//! (uncommitted changes included), skipping ignored and heavy folders
//! (`target`, `node_modules`, build output), and every file's size, mtime and
//! hash are recorded as the base.
//!
//! The review compares the workspace with that base; a file the project also
//! changed since is a conflict and is shown merged with conflict markers, never
//! written over. Applying a file checks the project file is still what the
//! review showed.
//!
//! A workspace can start from other agents' finished work. Where two of them
//! changed the same file their edits are merged line by line, and only edits
//! that overlap leave conflict markers. `merge` brings a whole run together
//! this way.
//!
//! Removing one only ever deletes `<id>` and `<id>.json` in the store, Git's
//! entry for that worktree, and the branch `maurf/agent-<id>`. The record is
//! saved before anything else exists, so what a crash leaves behind is found
//! again (`leftovers`).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

use crate::modules::agent_board::{self, Board};
use crate::modules::agent_checkpoints::original_before;
use crate::modules::agent_confine;
use crate::modules::agent_packages;
use crate::modules::fs::file::write_atomic;
use crate::modules::fs::read_policy::readable;
use crate::modules::fs::to_canon;
use crate::modules::git::process::{ensure_success, run_git};
use crate::modules::line_diff::{merge3, unified};
use crate::modules::shell::ShellState;
use crate::modules::workspace::{WorkspaceEnv, WorkspaceRegistry};

const DIR: &str = "agent-workspaces";
/// Packages shared between copies (agent_packages.rs), beside them in the store.
pub const PACKAGES: &str = "_packages";
const MAX_DIFF_LINES: usize = 400;
const MAX_FILES: usize = 50_000;
const MAX_BYTES: u64 = 1 << 30;
const MAX_TEXT_BYTES: u64 = 4 * 1024 * 1024;
const GIT_TIMEOUT: u64 = 120;
/// Heavy or generated folders never copied, even without a .gitignore.
const SKIP_DIRS: &[&str] = &[
    ".git", "node_modules", "target", "dist", "build", "out", ".next", ".nuxt", ".svelte-kit",
    ".turbo", ".cache", "coverage", ".venv", "venv", "__pycache__", ".gradle", ".idea", ".vs",
];
/// Of those, the big ones a build or install makes again.
const BUILD_DIRS: &[&str] = &["node_modules", "target", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".venv", "venv", "__pycache__", ".gradle"];

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Workspace {
    pub id: String,
    /// The project it was made from.
    pub root: String,
    /// The working copy the agent works in.
    pub path: String,
    /// "git" (worktree) or "copy".
    pub mode: String,
    pub branch: Option<String>,
    pub created_ms: u64,
    pub files: usize,
    /// The chat that works here, for its checkpoints (merge bases).
    #[serde(default)]
    pub session: Option<String>,
    /// The workspaces whose work it started from.
    #[serde(default)]
    pub overlays: Vec<String>,
    /// Files in which those overlap: left with conflict markers.
    #[serde(default)]
    pub conflicts: Vec<String>,
    /// Those the integrator proposed a resolution for.
    #[serde(default)]
    pub resolved: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
struct Stamp {
    size: u64,
    mtime: u128,
    hash: u64,
}

#[derive(Serialize, Deserialize)]
struct Record {
    ws: Workspace,
    base: BTreeMap<String, Stamp>,
    /// Not complete yet, or never was: the app died while it was made.
    #[serde(default)]
    making: bool,
    /// The user wants to keep it although nothing uses it any more.
    #[serde(default)]
    keep: bool,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Change {
    pub rel: String,
    /// "added", "modified" or "deleted".
    pub kind: &'static str,
    /// The project changed this file too since the workspace was made.
    pub conflict: bool,
}

#[derive(Serialize, Debug)]
pub struct FileReview {
    pub rel: String,
    /// The project file.
    pub path: String,
    pub kind: &'static str,
    pub conflict: bool,
    pub binary: bool,
    /// The project file now ("" when missing or binary).
    pub original: String,
    /// What Accept writes: the agent's version, or a merge with conflict markers.
    pub proposed: String,
    /// Unresolved `<<<<<<<` blocks in `proposed`.
    pub conflicts: usize,
    /// The integrator resolved agents' overlapping changes: never applied
    /// without the user's own look at it.
    pub resolved: bool,
    /// `original` to `proposed`, as unified hunks.
    pub diff: String,
    pub added: usize,
    pub removed: usize,
    /// The project file's hash as shown (hex: JS numbers lose 64-bit
    /// precision), checked again on apply.
    pub expect: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && !id.starts_with('_') && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

/// FNV-1a: stable across builds, unlike the std hasher, so saved bases stay valid.
fn hash_file(path: &Path) -> Option<u64> {
    let mut f = fs::File::open(path).ok()?;
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            return Some(h);
        }
        for b in &buf[..n] {
            h = (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3);
        }
    }
}

fn hex(h: u64) -> String {
    format!("{h:016x}")
}

fn mtime(meta: &fs::Metadata) -> u128 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0)
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = fs::metadata(path).ok().filter(|m| m.is_file())?;
    Some(Stamp { size: meta.len(), mtime: mtime(&meta), hash: hash_file(path)? })
}

/// Project files that belong in a working copy, by `/`-separated relative path.
pub fn walk(root: &Path) -> Result<BTreeMap<String, PathBuf>, String> {
    let mut out = BTreeMap::new();
    let mut bytes = 0u64;
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            // `.git` is a file in a worktree: never copied, compared or deleted.
            e.depth() == 0 || (name != ".git" && !(e.file_type().is_some_and(|t| t.is_dir()) && SKIP_DIRS.contains(&name.as_ref())))
        })
        .build();
    for entry in walker.flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else { continue };
        let rel = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
        bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
        if out.len() >= MAX_FILES || bytes > MAX_BYTES {
            return Err(format!("the project is too large for an isolated copy (over {MAX_FILES} files or 1 GiB after ignores)"));
        }
        out.insert(rel, entry.path().to_path_buf());
    }
    Ok(out)
}

/// A safe relative path inside a root: no `..`, no absolute parts.
fn join_rel(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let p = Path::new(rel);
    if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("invalid path {rel:?}"));
    }
    Ok(root.join(p))
}

fn copy_into(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(src, dst).map(|_| ()).map_err(|e| format!("copy {}: {e}", src.display()))
}

/// Makes `dir` match the project's working copy: copies what differs and
/// drops files the project no longer has.
fn sync(root: &Path, dir: &Path) -> Result<(), String> {
    let project = walk(root)?;
    for (rel, src) in &project {
        let dst = dir.join(rel);
        let same = match (fs::metadata(src), fs::metadata(&dst)) {
            (Ok(a), Ok(b)) if a.len() == b.len() => hash_file(src) == hash_file(&dst),
            _ => false,
        };
        if !same {
            copy_into(src, &dst)?;
        }
    }
    for (rel, path) in walk(dir)? {
        if !project.contains_key(&rel) {
            let _ = fs::remove_file(path);
        }
    }
    Ok(())
}

pub fn store(data: &Path) -> PathBuf {
    data.join(DIR)
}

fn record_path(data: &Path, id: &str) -> PathBuf {
    store(data).join(format!("{id}.json"))
}

fn branch_of(id: &str) -> String {
    format!("maurf/agent-{id}")
}

fn load(data: &Path, id: &str) -> Result<Record, String> {
    if !valid_id(id) {
        return Err("invalid workspace id".into());
    }
    let bytes = fs::read(record_path(data, id)).map_err(|_| "workspace not found".to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

fn save(data: &Path, r: &Record) -> Result<(), String> {
    let bytes = serde_json::to_vec(r).map_err(|e| e.to_string())?;
    write_atomic(&record_path(data, &r.ws.id), &bytes).map_err(|e| e.to_string())
}

pub fn is_git(root: &Path) -> bool {
    root.join(".git").exists()
}

fn git(cwd: &Path, args: &[&str], what: &'static str) -> Result<(), String> {
    let out = run_git(&WorkspaceEnv::default(), Some(&to_canon(cwd)), args, GIT_TIMEOUT).map_err(|e| e.to_string())?;
    ensure_success(&out, what).map_err(|e| e.to_string())
}

/// Workspace changes against its base.
fn changes_of(r: &Record) -> Result<Vec<(String, &'static str)>, String> {
    let dir = PathBuf::from(&r.ws.path);
    let now = walk(&dir)?;
    let mut out = Vec::new();
    for (rel, path) in &now {
        match r.base.get(rel) {
            None => out.push((rel.clone(), "added")),
            Some(b) => {
                let Ok(meta) = fs::metadata(path) else { continue };
                // Same size and mtime: untouched, no need to read it.
                if meta.len() == b.size && mtime(&meta) == b.mtime {
                    continue;
                }
                if meta.len() != b.size || hash_file(path) != Some(b.hash) {
                    out.push((rel.clone(), "modified"));
                }
            }
        }
    }
    for rel in r.base.keys() {
        if !now.contains_key(rel) {
            out.push((rel.clone(), "deleted"));
        }
    }
    out.sort();
    Ok(out)
}

/// `rel` as it was when the workspace was made: what its agent started from.
/// Looked up where that version still is; `None` when it is gone.
fn base_text(data: &Path, r: &Record, rel: &str) -> Option<String> {
    let Some(stamp) = r.base.get(rel) else { return Some(String::new()) };
    let overlays = r.ws.overlays.iter().filter_map(|id| Some(PathBuf::from(load(data, id).ok()?.ws.path)));
    let path = std::iter::once(PathBuf::from(&r.ws.root)).chain(overlays).map(|dir| dir.join(rel)).find(|p| hash_file(p) == Some(stamp.hash));
    if let Some(path) = path {
        return text_of(&fs::read(path).ok()?);
    }
    let agent = to_canon(Path::new(&r.ws.path).join(rel));
    let bytes = original_before(data, r.ws.session.as_deref()?, None, &agent)?;
    text_of(&bytes.unwrap_or_default())
}

/// Both versions whole, when there is no base to merge from.
fn both(ours: &str, theirs: &str, label: &str) -> String {
    let nl = |s: &str| if s.is_empty() || s.ends_with('\n') { "" } else { "\n" };
    format!("<<<<<<< {label}\n{ours}{}=======\n{theirs}{}>>>>>>> agent\n", nl(ours), nl(theirs))
}

/// Conflict blocks `overlay` left in a file.
fn markers(path: &Path) -> usize {
    let text = fs::read(path).ok().and_then(|b| text_of(&b)).unwrap_or_default();
    text.lines().filter(|l| *l == "<<<<<<< other agents").count()
}

/// Brings the changes of finished workspaces into `dir`, in order. Returns the
/// files where they overlap; those hold conflict markers, or the version that
/// still has the file.
fn overlay(data: &Path, dir: &Path, sources: &[String]) -> Result<Vec<String>, String> {
    let mut conflicts = Vec::new();
    for id in sources {
        // Cleaned up since: applied to the project already, or not wanted.
        let Ok(r) = load(data, id) else { continue };
        let from = PathBuf::from(&r.ws.path);
        for (rel, kind) in changes_of(&r)? {
            let (src, dst) = (join_rel(&from, &rel)?, join_rel(dir, &rel)?);
            let gone = kind == "deleted";
            let now = hash_file(&dst);
            let theirs = if gone { None } else { hash_file(&src) };
            if now == theirs {
                continue;
            }
            if now == r.base.get(&rel).map(|b| b.hash) {
                if gone {
                    fs::remove_file(&dst).map_err(|e| format!("{rel}: {e}"))?;
                } else {
                    copy_into(&src, &dst)?;
                }
                // An agent given the overlap to resolve did so.
                if gone || markers(&src) == 0 {
                    conflicts.retain(|c| c != &rel);
                }
                continue;
            }
            let texts = || Some((text_of(&fs::read(&dst).ok()?)?, text_of(&fs::read(&src).ok()?)?));
            let clashes = match (gone, now, texts()) {
                (true, ..) => true,
                (_, None, _) => {
                    copy_into(&src, &dst)?;
                    true
                }
                (_, _, Some((ours, theirs))) => {
                    let (text, clashes) = match base_text(data, &r, &rel) {
                        Some(base) => {
                            let m = merge3(&base, &ours, &theirs, "other agents", "agent");
                            (m.text, m.conflicts > 0)
                        }
                        None => (both(&ours, &theirs, "other agents"), true),
                    };
                    write_atomic(&dst, text.as_bytes()).map_err(|e| e.to_string())?;
                    clashes
                }
                _ => true, // binary: the first one stays
            };
            if clashes && !conflicts.contains(&rel) {
                conflicts.push(rel);
            }
        }
    }
    Ok(conflicts)
}

/// Where a workspace's base is taken: what its own changes are told from.
#[derive(Clone, Copy, PartialEq)]
enum Base {
    /// With the overlays: the work of other agents is not its own.
    Overlaid,
    /// The project: the overlays are the changes.
    Project,
}

fn create(
    data: &Path,
    root: &Path,
    id: &str,
    use_git: bool,
    session: Option<String>,
    overlays: &[String],
) -> Result<Workspace, String> {
    create_from(data, root, id, use_git, session, overlays, Base::Overlaid)
}

/// One workspace with the work of all `sources` (oldest first) as its changes.
/// Replaces an earlier one with the same id.
pub fn merge(data: &Path, root: &Path, id: &str, sources: &[String]) -> Result<(Workspace, Vec<String>), String> {
    if load(data, id).is_ok() {
        remove(data, id, false)?;
    }
    let ws = create_from(data, root, id, false, None, sources, Base::Project)?;
    let files = changes_of(&load(data, id)?)?.into_iter().map(|(rel, _)| rel).collect();
    Ok((ws, files))
}

/// A file in which the agents' changes overlap, with its conflict markers.
/// `None` when there is nothing in it to resolve line by line.
pub fn overlap(data: &Path, id: &str, rel: &str) -> Option<String> {
    let r = load(data, id).ok().filter(|r| r.ws.conflicts.iter().any(|c| c == rel))?;
    let path = join_rel(Path::new(&r.ws.path), rel).ok()?;
    readable(&path).ok()?;
    text_of(&fs::read(&path).ok()?).filter(|_| markers(&path) > 0)
}

pub fn path_of(data: &Path, id: &str) -> Result<String, String> {
    Ok(load(data, id)?.ws.path)
}

/// Puts the integrator's version of such a file into the merged copy. The user
/// still has to accept it.
pub fn resolve_overlap(data: &Path, id: &str, rel: &str, text: &str) -> Result<(), String> {
    let mut r = load(data, id)?;
    write_atomic(&join_rel(Path::new(&r.ws.path), rel)?, text.as_bytes()).map_err(|e| e.to_string())?;
    r.ws.resolved.push(rel.into());
    save(data, &r)
}

/// Why this project can't have isolated copies, if so.
fn unsupported(root: &Path, env: &WorkspaceEnv) -> Option<String> {
    if env.is_wsl() {
        return Some("isolated agent workspaces are not supported in WSL workspaces yet".into());
    }
    walk(root).err()
}

fn create_from(
    data: &Path,
    root: &Path,
    id: &str,
    use_git: bool,
    session: Option<String>,
    overlays: &[String],
    base_is: Base,
) -> Result<Workspace, String> {
    if !valid_id(id) {
        return Err("invalid workspace id".into());
    }
    let dir = store(data).join(id);
    if dir.symlink_metadata().is_ok() || record_path(data, id).exists() {
        return Err("workspace already exists".into());
    }
    fs::create_dir_all(store(data)).map_err(|e| e.to_string())?;
    let git_mode = use_git && is_git(root);
    let branch = git_mode.then(|| branch_of(id));
    let ws = Workspace {
        id: id.into(),
        root: to_canon(root),
        path: to_canon(&dir),
        mode: if git_mode { "git" } else { "copy" }.into(),
        branch,
        created_ms: now_ms(),
        files: 0,
        session,
        overlays: overlays.to_vec(),
        conflicts: Vec::new(),
        resolved: Vec::new(),
    };
    let mut rec = Record { ws, base: BTreeMap::new(), making: true, keep: false };
    save(data, &rec)?;
    let built = (|| {
        if let Some(b) = &rec.ws.branch {
            git(root, &["worktree", "add", "-b", b, &to_canon(&dir), "HEAD"], "git worktree add")?;
        } else {
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        }
        sync(root, &dir)?;
        let stamps = || {
            let files = walk(&dir)?.into_iter();
            Ok::<BTreeMap<String, Stamp>, String>(files.filter_map(|(rel, path)| Some((rel, stamp(&path)?))).collect())
        };
        let project = if base_is == Base::Project { Some(stamps()?) } else { None };
        let conflicts = overlay(data, &dir, overlays)?;
        Ok::<_, String>((project.map_or_else(stamps, Ok)?, conflicts))
    })();
    match built {
        Ok((base, conflicts)) => {
            (rec.ws.files, rec.ws.conflicts, rec.base, rec.making) = (base.len(), conflicts, base, false);
            save(data, &rec)?;
            Ok(rec.ws)
        }
        Err(e) => {
            let _ = remove(data, id, false);
            Err(e)
        }
    }
}

/// Removes a workspace. Everything it deletes is named by `id`, never by a path
/// from a file. What fails stays on record, to be tried again.
fn remove(data: &Path, id: &str, keep_branch: bool) -> Result<(), String> {
    if !valid_id(id) {
        return Err("invalid workspace id".into());
    }
    let dir = store(data).join(id);
    let project = load(data, id).ok().filter(|r| r.ws.mode == "git").map(|r| PathBuf::from(r.ws.root)).or_else(|| repository_of(&dir));
    delete_tree(&dir)?;
    if let Some(root) = project.filter(|root| is_git(root)) {
        // Fails when Git has no such worktree (any more). If it still has, the
        // branch can't be deleted, and that is reported.
        let _ = git(&root, &["worktree", "remove", "--force", &to_canon(&dir)], "git worktree remove");
        let branch = branch_of(id);
        let there = git(&root, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")], "git show-ref").is_ok();
        if there && !keep_branch {
            git(&root, &["branch", "-D", &branch], "git branch -D")?;
        }
    }
    match fs::remove_file(record_path(data, id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// The project of a worktree whose record is lost, from its `.git` file:
/// `gitdir: <project>/.git/worktrees/<name>`.
fn repository_of(dir: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(dir.join(".git")).ok()?;
    let entry = Path::new(text.strip_prefix("gitdir:")?.trim());
    entry.ancestors().find(|p| p.file_name().is_some_and(|n| n == ".git"))?.parent().map(Path::to_path_buf)
}

/// Deletes a folder without ever following a link in it. A process that just
/// ended can hold files for a moment on Windows.
pub fn delete_tree(dir: &Path) -> Result<(), String> {
    let mut tries = 0;
    loop {
        match fs::remove_dir_all(dir) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && dir.symlink_metadata().is_err() => return Ok(()),
            Err(e) if tries == 4 => return Err(format!("remove {}: {e}", dir.display())),
            Err(_) => {
                unlock(dir);
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
        tries += 1;
    }
}

/// Lets go of read-only folders (a Go module cache, for one), which block deleting.
fn unlock(dir: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    for e in fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
        unlock(&e.path());
    }
}

fn text_of(bytes: &[u8]) -> Option<String> {
    (!bytes.contains(&0) && bytes.len() as u64 <= MAX_TEXT_BYTES).then(|| String::from_utf8_lossy(bytes).into_owned())
}

fn review(data: &Path, r: &Record) -> Result<Vec<FileReview>, String> {
    let root = PathBuf::from(&r.ws.root);
    let dir = PathBuf::from(&r.ws.path);
    let mut out = Vec::new();
    for (rel, kind) in changes_of(r)? {
        let main = join_rel(&root, &rel)?;
        let agent = join_rel(&dir, &rel)?;
        if readable(&main).is_err() || readable(&agent).is_err() {
            continue; // protected files (keys, .env) are never reviewed or applied
        }
        let main_bytes = fs::read(&main).ok();
        let agent_bytes = if kind == "deleted" { None } else { fs::read(&agent).ok() };
        if main_bytes == agent_bytes {
            continue; // already in the project
        }
        let agent_bytes = Some(agent_bytes.unwrap_or_default());
        let main_hash = main_bytes.as_ref().and_then(|_| hash_file(&main));
        let expect = main_hash.map(hex);
        let base = r.base.get(&rel);
        // The project changed it too: it differs from what the workspace started from.
        let conflict = match (base, &main_bytes) {
            (Some(b), Some(_)) => main_hash != Some(b.hash),
            (Some(_), None) => kind != "deleted",
            (None, Some(_)) => true,
            (None, None) => false,
        };
        // Agents' changes that overlap are the user's to decide as well.
        let open = if r.ws.conflicts.contains(&rel) { markers(&agent) } else { 0 };
        let (original, theirs) = (main_bytes.as_deref().map(text_of), agent_bytes.as_deref().map(text_of));
        let binary = matches!(original, Some(None)) || matches!(theirs, Some(None));
        let original = original.flatten().unwrap_or_default();
        let theirs = theirs.flatten().unwrap_or_default();
        let (proposed, conflicts) = if !conflict || binary {
            (theirs, open)
        } else {
            match base_text(data, r, &rel) {
                Some(base) => {
                    let m = merge3(&base, &original, &theirs, "project", "agent");
                    (m.text, m.conflicts + open)
                }
                None => (both(&original, &theirs, "project"), 1 + open),
            }
        };
        let conflict = conflict || r.ws.conflicts.contains(&rel);
        let resolved = r.ws.resolved.contains(&rel);
        let d = if binary { unified("", "", 0) } else { unified(&original, &proposed, MAX_DIFF_LINES) };
        out.push(FileReview { rel, path: to_canon(&main), kind, conflict, binary, original, proposed, conflicts, expect, resolved, diff: d.text, added: d.added, removed: d.removed });
    }
    Ok(out)
}

/// One file of an agent's own work, against what it started from.
#[derive(Serialize, Debug)]
pub struct FileDiff {
    pub rel: String,
    pub kind: &'static str,
    pub binary: bool,
    pub diff: String,
    pub added: usize,
    pub removed: usize,
}

fn diffs(data: &Path, r: &Record) -> Result<Vec<FileDiff>, String> {
    let mut out = Vec::new();
    for (rel, kind) in changes_of(r)? {
        let agent = join_rel(Path::new(&r.ws.path), &rel)?;
        if readable(&agent).is_err() {
            continue;
        }
        let now = if kind == "deleted" { Some(String::new()) } else { fs::read(&agent).ok().and_then(|b| text_of(&b)) };
        let texts = base_text(data, r, &rel).zip(now);
        let d = texts.as_ref().map_or_else(|| unified("", "", 0), |(base, now)| unified(base, now, MAX_DIFF_LINES));
        out.push(FileDiff { rel, kind, binary: texts.is_none(), diff: d.text, added: d.added, removed: d.removed });
    }
    Ok(out)
}

/// Writes one reviewed file into the project. `merged` is the text the user
/// accepted for a conflict; otherwise the workspace's bytes are copied (or the
/// file deleted). Refuses when the project file changed since the review.
fn apply(r: &Record, rel: &str, merged: Option<String>, expect: Option<String>) -> Result<String, String> {
    let main = join_rel(Path::new(&r.ws.root), rel)?;
    let agent = join_rel(Path::new(&r.ws.path), rel)?;
    readable(&main)?;
    let now = fs::metadata(&main).ok().filter(|m| m.is_file()).and_then(|_| hash_file(&main)).map(hex);
    if now != expect {
        return Err(format!("{rel} changed in the project since the review opened; review it again"));
    }
    if let Some(text) = merged {
        write_atomic(&main, text.as_bytes()).map_err(|e| e.to_string())?;
    } else if agent.is_file() {
        let bytes = fs::read(&agent).map_err(|e| e.to_string())?;
        if let Some(parent) = main.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        write_atomic(&main, &bytes).map_err(|e| e.to_string())?;
    } else if main.exists() {
        fs::remove_file(&main).map_err(|e| e.to_string())?;
    }
    Ok(to_canon(&main))
}

fn list(data: &Path) -> Vec<Workspace> {
    let mut out: Vec<Workspace> = fs::read_dir(store(data))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| fs::read(e.path()).ok())
        .filter_map(|b| serde_json::from_slice::<Record>(&b).ok())
        .filter(|r| !r.making)
        .map(|r| r.ws)
        .collect();
    out.sort_by_key(|w| std::cmp::Reverse(w.created_ms));
    out
}

/// Every workspace there is a trace of: a folder, a record, or both.
fn ids(data: &Path) -> BTreeSet<String> {
    let names = fs::read_dir(store(data)).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned());
    names.map(|n| n.strip_suffix(".json").map(str::to_string).unwrap_or(n)).filter(|id| valid_id(id)).collect()
}

/// The copies of a plan: its agents', also of earlier attempts, and the merged one.
fn belongs(b: &Board, r: &Record) -> bool {
    let chats = b.subtasks.iter().flat_map(|s| s.child.iter().chain(&s.past));
    let copies = b.subtasks.iter().filter_map(|s| s.workspace.as_ref()).chain(b.merge.as_ref().and_then(|m| m.workspace.as_ref()));
    chats.into_iter().any(|c| r.ws.session.as_ref() == Some(c)) || copies.into_iter().any(|id| id == &r.ws.id)
}

/// A workspace nothing uses any more.
#[derive(Serialize, Debug, PartialEq)]
pub struct Leftover {
    pub id: String,
    /// The project, when its record is readable.
    pub root: Option<String>,
    pub created_ms: u64,
    pub bytes: u64,
    /// Why it was left: "crash" while its plan ran, or "unused".
    pub why: &'static str,
}

/// Workspaces without a plan, or whose plan died with the app. A plan that
/// ended waits for the user's review, so its copies are not among them.
fn leftovers(data: &Path, boards: &HashMap<String, Board>) -> Vec<Leftover> {
    let one = |id: String| {
        let r = load(data, &id).ok();
        let board = r.as_ref().and_then(|r| boards.values().find(|b| belongs(b, r)));
        let why = match (&r, board) {
            (Some(r), _) if r.keep => return None,
            (Some(r), Some(b)) if !r.making && !b.interrupted => return None,
            (Some(r), None) if !r.making => "unused",
            _ => "crash",
        };
        let bytes = size_of(&store(data).join(&id));
        Some(Leftover { root: r.as_ref().map(|r| r.ws.root.clone()), created_ms: r.map_or(0, |r| r.ws.created_ms), id, bytes, why })
    };
    ids(data).into_iter().filter_map(one).collect()
}

/// Bytes below `dir`, links not followed.
pub fn size_of(dir: &Path) -> u64 {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => size_of(&e.path()),
            Ok(m) if m.is_file() => m.len(),
            _ => 0,
        })
        .sum()
}

/// Frees what can be built again (`target`, `node_modules`, …) in the copies
/// whose agents are through.
fn trim(data: &Path, busy: &BTreeSet<String>) {
    // One that is being made, or was just now, gets its agent in a moment.
    let new = |id: &String| load(data, id).is_ok_and(|r| r.making || now_ms().saturating_sub(r.ws.created_ms) < 60_000);
    let busy: BTreeSet<String> = ids(data).into_iter().filter(|id| busy.contains(id) || new(id)).collect();
    for id in ids(data).into_iter().filter(|id| !busy.contains(id)) {
        let mut dirs = vec![store(data).join(id)];
        while let Some(dir) = dirs.pop() {
            for e in fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
                let name = e.file_name();
                if BUILD_DIRS.iter().any(|b| name == *b) {
                    let _ = delete_tree(&e.path());
                } else if name != ".git" {
                    dirs.push(e.path());
                }
            }
        }
    }
    agent_packages::drop_unused(data, &busy.iter().filter_map(|id| load(data, id).ok().map(|r| r.ws.root)).collect::<Vec<_>>());
}

/// What all copies take, after freeing what can be freed when that is over
/// `max` bytes. `busy` are the copies agents work in now.
pub fn usage(data: &Path, max: u64, busy: &BTreeSet<String>) -> u64 {
    let used = size_of(&store(data));
    if used < max {
        return used;
    }
    trim(data, busy);
    size_of(&store(data))
}

// ---- commands ----------------------------------------------------------------

fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Lets the agent's file tools work in the workspace: derived from the
/// project, so it stops counting when the project is closed.
pub fn grant(app: &tauri::AppHandle, ws: &Workspace) -> Result<(), String> {
    agent_confine::confine(ws);
    app.state::<WorkspaceRegistry>()
        .authorize_derived(Path::new(&ws.path), Path::new(&ws.root))
        .map(|_| ())
        .map_err(|e| format!("workspace access: {e}"))
}

pub fn authorized_root(app: &tauri::AppHandle, root: &str) -> Result<PathBuf, String> {
    let canonical = fs::canonicalize(root).map_err(|e| format!("{root}: {e}"))?;
    if !app.state::<WorkspaceRegistry>().is_authorized(&canonical) {
        return Err("the project folder is not open".into());
    }
    Ok(PathBuf::from(to_canon(&canonical)))
}

/// Why agents can't get isolated copies of `root`: they share it then.
#[tauri::command]
pub async fn agent_workspace_unsupported(app: tauri::AppHandle, root: String, workspace: Option<WorkspaceEnv>) -> Result<Option<String>, String> {
    let env = WorkspaceEnv::from_option(workspace);
    crate::modules::fs::blocking(move || {
        if env.is_wsl() {
            return Ok(unsupported(Path::new(&root), &env));
        }
        Ok(unsupported(&authorized_root(&app, &root)?, &env))
    })
    .await
}

/// Whether `root` is a Git repository (a file check; runs no Git command).
#[tauri::command]
pub async fn agent_workspace_is_git(root: String) -> bool {
    is_git(Path::new(&root))
}

#[tauri::command]
pub async fn agent_workspace_create(
    app: tauri::AppHandle,
    root: String,
    id: String,
    git: bool,
    session: Option<String>,
    overlays: Vec<String>,
    share_packages: bool,
    workspace: Option<WorkspaceEnv>,
) -> Result<Workspace, String> {
    if let Some(why) = workspace.filter(WorkspaceEnv::is_wsl).and_then(|env| unsupported(Path::new(&root), &env)) {
        return Err(why);
    }
    let data = data_root(&app)?;
    let root = authorized_root(&app, &root)?;
    let ws = crate::modules::fs::blocking(move || {
        let ws = create(&data, &root, &id, git, session, &overlays)?;
        if share_packages {
            if let Err(e) = agent_packages::share(&data, &root, Path::new(&ws.path)) {
                log::warn!("agent workspace: packages not shared: {e}");
            }
        }
        Ok(ws)
    })
    .await?;
    grant(&app, &ws)?;
    agent_board::watch_disk(&app);
    Ok(ws)
}

#[tauri::command]
pub async fn agent_workspace_changes(app: tauri::AppHandle, id: String) -> Result<Vec<Change>, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        let r = load(&data, &id)?;
        Ok(review(&data, &r)?.into_iter().map(|f| Change { rel: f.rel, kind: f.kind, conflict: f.conflict }).collect())
    })
    .await
}

#[tauri::command]
pub async fn agent_workspace_review(app: tauri::AppHandle, id: String) -> Result<Vec<FileReview>, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || review(&data, &load(&data, &id)?)).await
}

/// What one agent changed, against what it started from.
#[tauri::command]
pub async fn agent_workspace_diffs(app: tauri::AppHandle, id: String) -> Result<Vec<FileDiff>, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || diffs(&data, &load(&data, &id)?)).await
}

#[tauri::command]
pub async fn agent_workspace_apply(
    app: tauri::AppHandle,
    id: String,
    rel: String,
    merged: Option<String>,
    expect: Option<String>,
) -> Result<String, String> {
    let data = data_root(&app)?;
    let r = load(&data, &id)?;
    authorized_root(&app, &r.ws.root)?;
    let path = crate::modules::fs::blocking(move || apply(&r, &rel, merged, expect)).await?;
    // Open editor tabs reload from this event, as for any accepted AI edit.
    let _ = app.emit("fs:file-written", serde_json::json!({ "path": path, "source": "agent-workspace" }));
    Ok(path)
}

#[tauri::command]
pub async fn agent_workspace_discard(app: tauri::AppHandle, id: String, keep_branch: bool) -> Result<(), String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || discard(&app, &data, &id, keep_branch)).await
}

/// Stops what still runs in a workspace and removes it.
fn discard(app: &tauri::AppHandle, data: &Path, id: &str, keep_branch: bool) -> Result<(), String> {
    if !valid_id(id) {
        return Err("invalid workspace id".into());
    }
    let dir = store(data).join(id);
    app.state::<ShellState>().stop_under(&to_canon(&dir));
    app.state::<WorkspaceRegistry>().revoke_derived(&dir);
    remove(data, id, keep_branch)
}

/// Removes every copy of a plan that has ended, and their branches. Returns the
/// ids of those that are gone.
#[tauri::command]
pub async fn agent_workspace_discard_plan(app: tauri::AppHandle, session: String) -> Result<Vec<String>, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        let board = agent_board::read(&app, |all| all.get(&session).cloned())?.ok_or("no plan for this chat")?;
        if !agent_board::ended(&board) {
            return Err("the plan still runs".into());
        }
        let mine = |id: &String| load(&data, id).is_ok_and(|r| belongs(&board, &r));
        let (gone, failed): (Vec<_>, Vec<_>) = ids(&data).into_iter().filter(mine).map(|id| (discard(&app, &data, &id, false), id)).partition(|(done, _)| done.is_ok());
        match failed.into_iter().next() {
            Some((Err(e), _)) => Err(e),
            _ => Ok(gone.into_iter().map(|(_, id)| id).collect()),
        }
    })
    .await
}

/// Copies left behind by a crash, or whose plan is gone.
#[tauri::command]
pub async fn agent_workspace_leftovers(app: tauri::AppHandle) -> Result<Vec<Leftover>, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        let boards = agent_board::read(&app, Clone::clone)?;
        // Shared packages are kept from plan to plan, not from start to start.
        let roots: Vec<String> = ids(&data).iter().filter_map(|id| load(&data, id).ok().map(|r| r.ws.root)).collect();
        agent_packages::drop_unused(&data, &roots);
        Ok(leftovers(&data, &boards))
    })
    .await
}

/// Removes leftovers, or marks them as wanted. Only ids that are leftovers now.
#[tauri::command]
pub async fn agent_workspace_settle_leftovers(app: tauri::AppHandle, ids: Vec<String>, keep: bool) -> Result<(), String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        let boards = agent_board::read(&app, Clone::clone)?;
        let mut errors = Vec::new();
        for l in leftovers(&data, &boards).into_iter().filter(|l| ids.contains(&l.id)) {
            let done = match (keep, load(&data, &l.id)) {
                (true, Ok(r)) => save(&data, &Record { keep: true, ..r }),
                (true, Err(_)) => Ok(()),
                (false, _) => discard(&app, &data, &l.id, false),
            };
            errors.extend(done.err());
        }
        if errors.is_empty() { Ok(()) } else { Err(errors.join("; ")) }
    })
    .await
}

/// Bytes all agent copies take on disk.
#[tauri::command]
pub async fn agent_workspace_usage(app: tauri::AppHandle) -> Result<u64, String> {
    let data = data_root(&app)?;
    crate::modules::fs::blocking(move || Ok(size_of(&store(&data)))).await
}

#[tauri::command]
pub async fn agent_workspace_list(app: tauri::AppHandle) -> Result<Vec<Workspace>, String> {
    let data = data_root(&app)?;
    let all = crate::modules::fs::blocking(move || Ok(list(&data))).await?;
    // Grants are in memory: give them back after a restart (project still open).
    for ws in &all {
        let _ = grant(&app, ws);
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("proj");
        let data = tmp.path().join("data");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join("ignored")).unwrap();
        fs::write(root.join("src/a.txt"), "one\ntwo\nthree\n").unwrap();
        fs::write(root.join("src/b.txt"), "b\n").unwrap();
        fs::write(root.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::write(root.join("ignored/big.bin"), "x").unwrap();
        fs::write(root.join(".gitignore"), "ignored/\n").unwrap();
        (tmp, root, data)
    }

    #[test]
    fn copy_skips_heavy_and_ignored_folders() {
        let (_t, root, data) = project();
        let ws = create(&data, &root, "w1", false, None, &[]).unwrap();
        let dir = PathBuf::from(&ws.path);
        assert_eq!(ws.mode, "copy");
        assert!(dir.join("src/a.txt").is_file());
        assert!(!dir.join("node_modules").exists());
        assert!(!dir.join("ignored").exists());
        assert_eq!(ws.files, 3); // a, b, .gitignore
        assert!(changes_of(&load(&data, "w1").unwrap()).unwrap().is_empty());
        assert!(create(&data, &root, "w1", false, None, &[]).is_err());
        assert!(create(&data, &root, "../x", false, None, &[]).is_err());
    }

    #[test]
    fn review_applies_clean_changes_and_merges_conflicts() {
        let (_t, root, data) = project();
        let ws = create(&data, &root, "w2", false, None, &[]).unwrap();
        let dir = PathBuf::from(&ws.path);
        fs::write(dir.join("src/a.txt"), "one\ntwo\nTHREE\n").unwrap();
        fs::write(dir.join("src/new.txt"), "new\n").unwrap();
        fs::remove_file(dir.join("src/b.txt")).unwrap();
        // The user edits the same file in the project meanwhile.
        fs::write(root.join("src/a.txt"), "ONE\ntwo\nthree\n").unwrap();

        let r = load(&data, "w2").unwrap();
        let files = review(&data, &r).unwrap();
        let by = |rel: &str| files.iter().find(|f| f.rel == rel).unwrap();
        assert_eq!(files.len(), 3);
        assert!(by("src/a.txt").conflict && by("src/a.txt").conflicts == 1);
        assert!(by("src/a.txt").proposed.contains("<<<<<<< project"));
        assert_eq!((by("src/new.txt").kind, by("src/new.txt").conflict), ("added", false));
        assert_eq!(by("src/b.txt").kind, "deleted");

        // Clean files apply; a stale expectation is refused.
        apply(&r, "src/new.txt", None, by("src/new.txt").expect.clone()).unwrap();
        assert_eq!(fs::read_to_string(root.join("src/new.txt")).unwrap(), "new\n");
        apply(&r, "src/b.txt", None, by("src/b.txt").expect.clone()).unwrap();
        assert!(!root.join("src/b.txt").exists());
        fs::write(root.join("src/a.txt"), "changed again\n").unwrap();
        assert!(apply(&r, "src/a.txt", Some("merged\n".into()), by("src/a.txt").expect.clone()).is_err());
        assert_eq!(fs::read_to_string(root.join("src/a.txt")).unwrap(), "changed again\n");
        assert!(apply(&r, "../escape", None, None).is_err());

        remove(&data, "w2", false).unwrap();
        assert!(!dir.exists());
        assert!(list(&data).is_empty());
    }

    #[test]
    fn merge_uses_the_agent_checkpoint_as_base() {
        let (_t, root, data) = project();
        let ws = create(&data, &root, "w3", false, Some("s1".into()), &[]).unwrap();
        let dir = PathBuf::from(&ws.path);
        let agent_file = to_canon(dir.join("src/a.txt"));
        crate::modules::agent_checkpoints::record_for_test(&data, "s1", "c1", &[agent_file.clone()]);
        fs::write(&agent_file, "one\ntwo\nTHREE\n").unwrap();
        fs::write(root.join("src/a.txt"), "ONE\ntwo\nthree\n").unwrap();
        let files = review(&data, &load(&data, "w3").unwrap()).unwrap();
        assert_eq!(files[0].conflicts, 0);
        assert_eq!(files[0].proposed, "ONE\ntwo\nTHREE\n");
    }

    #[test]
    fn git_mode_uses_a_worktree_branch_and_cleans_it_up() {
        let (_t, root, data) = project();
        let run = |args: &[&str]| {
            let ok = std::process::Command::new("git").args(args).current_dir(&root).output().unwrap().status.success();
            assert!(ok, "git {args:?}");
        };
        run(&["init", "-q"]);
        run(&["-c", "user.email=t@t", "-c", "user.name=t", "add", "."]);
        run(&["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
        // Uncommitted work in the project is in the workspace too.
        fs::write(root.join("src/b.txt"), "dirty
").unwrap();
        let ws = create(&data, &root, "g1", true, None, &[]).unwrap();
        assert_eq!((ws.mode.as_str(), ws.branch.as_deref()), ("git", Some("maurf/agent-g1")));
        assert_eq!(fs::read_to_string(PathBuf::from(&ws.path).join("src/b.txt")).unwrap(), "dirty
");
        assert!(changes_of(&load(&data, "g1").unwrap()).unwrap().is_empty());
        let branches = |root: &Path| String::from_utf8(std::process::Command::new("git").args(["branch", "--list"]).current_dir(root).output().unwrap().stdout).unwrap();
        assert!(branches(&root).contains("maurf/agent-g1"));
        remove(&data, "g1", false).unwrap();
        assert!(!PathBuf::from(&ws.path).exists());
        assert!(!branches(&root).contains("maurf/agent-g1"));
    }

    #[test]
    fn removing_touches_nothing_but_the_workspace() {
        let (_t, root, data) = project();
        let run = |args: &[&str]| {
            let out = std::process::Command::new("git").args(args).current_dir(&root).output().unwrap();
            assert!(out.status.success(), "git {args:?}");
            String::from_utf8(out.stdout).unwrap().replace('\r', "")
        };
        run(&["init", "-q"]);
        run(&["add", "."]);
        run(&["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
        run(&["branch", "maurf/agent-mine"]);
        // A worktree of the user's whose folder is not there right now.
        let usb = root.parent().unwrap().join("usb");
        run(&["worktree", "add", "-q", "-b", "away", &to_canon(&usb)]);
        fs::rename(&usb, root.parent().unwrap().join("unplugged")).unwrap();

        // A record that names other places deletes nothing there.
        let mut r = {
            create(&data, &root, "g1", true, None, &[]).unwrap();
            load(&data, "g1").unwrap()
        };
        (r.ws.path, r.ws.branch) = (to_canon(root.join("src")), Some("maurf/agent-mine".into()));
        save(&data, &r).unwrap();
        let dir = store(&data).join("g1");
        agent_packages::link_dir(&root.join("src"), &dir.join("linked")).unwrap();
        remove(&data, "g1", false).unwrap();
        assert!(!dir.exists() && root.join("src/a.txt").is_file());
        let branches = run(&["branch", "--format=%(refname:short)"]);
        assert!(branches.contains("maurf/agent-mine") && branches.contains("away") && !branches.contains("agent-g1"));
        assert!(run(&["worktree", "list"]).contains("[away]"));

        // Its record is lost: the worktree still says where it belongs.
        create(&data, &root, "g2", true, None, &[]).unwrap();
        fs::remove_file(record_path(&data, "g2")).unwrap();
        remove(&data, "g2", false).unwrap();
        assert!(!store(&data).join("g2").exists() && !run(&["branch"]).contains("agent-g2"));
        // Gone already, and no way out of the store.
        remove(&data, "g2", false).unwrap();
        for id in ["..", "../proj", "a/b", "", "_packages"] {
            assert!(remove(&data, id, false).is_err(), "{id}");
        }
    }

    #[test]
    fn leftovers_are_what_no_plan_needs() {
        let (_t, root, data) = project();
        let make = |id: &str, chat: &str| create(&data, &root, id, false, Some(chat.into()), &[]).unwrap();
        for (id, chat) in [("review", "c1"), ("retried", "c0"), ("crashed", "c2"), ("alone", "c9"), ("kept", "c8")] {
            make(id, chat);
        }
        // Died while one was made, and one whose record never came to be.
        let half = Record { ws: Workspace { id: "half".into(), ..load(&data, "alone").unwrap().ws }, base: BTreeMap::new(), making: true, keep: false };
        save(&data, &half).unwrap();
        fs::create_dir_all(store(&data).join("bare")).unwrap();
        fs::create_dir_all(store(&data).join(PACKAGES)).unwrap();
        save(&data, &Record { keep: true, ..load(&data, "kept").unwrap() }).unwrap();
        let board = |session: &str, child: &str, past: &[&str], interrupted: bool| {
            let s = agent_board::Subtask { child: Some(child.into()), past: past.iter().map(|p| p.to_string()).collect(), ..Default::default() };
            (session.to_string(), Board { session: session.into(), state: "done".into(), interrupted, subtasks: vec![s], ..Default::default() })
        };
        let boards = HashMap::from([board("one", "c1", &["c0"], false), board("two", "c2", &[], true)]);
        let found: Vec<(String, &str)> = leftovers(&data, &boards).into_iter().map(|l| (l.id, l.why)).collect();
        let want = [("alone", "unused"), ("bare", "crash"), ("crashed", "crash"), ("half", "crash")];
        assert_eq!(found, want.map(|(id, why)| (id.to_string(), why)));
        assert!(list(&data).iter().all(|w| w.id != "half"), "never offered to work in");
    }

    #[test]
    fn over_the_limit_only_build_output_of_finished_agents_goes() {
        let (_t, root, data) = project();
        for id in ["busy", "through", "new"] {
            create(&data, &root, id, false, None, &[]).unwrap();
            let dir = store(&data).join(id).join("app/target");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("big"), vec![0; 4096]).unwrap();
            let mut r = load(&data, id).unwrap();
            r.ws.created_ms = if id == "new" { now_ms() } else { 1 };
            save(&data, &r).unwrap();
        }
        let built = |id: &str| store(&data).join(id).join("app/target/big").exists();
        let busy = BTreeSet::from(["busy".to_string()]);
        let used = usage(&data, u64::MAX, &busy);
        assert!(used > 3 * 4096 && built("through"));
        assert_eq!(usage(&data, 1, &busy), used - 4096);
        assert!(built("busy") && built("new") && !built("through"));
        assert!(store(&data).join("through/src/a.txt").is_file());
    }

    #[test]
    fn an_agents_diff_is_against_what_it_started_from() {
        let (_t, root, data) = project();
        let one = create(&data, &root, "one", false, None, &[]).unwrap();
        fs::write(Path::new(&one.path).join("src/a.txt"), "one\ntwo\nTHREE\n").unwrap();
        let two = create(&data, &root, "two", false, None, &["one".into()]).unwrap();
        fs::write(Path::new(&two.path).join("src/a.txt"), "ONE\ntwo\nTHREE\n").unwrap();
        fs::write(Path::new(&two.path).join("src/bin"), [0u8, 1]).unwrap();
        let d = diffs(&data, &load(&data, "two").unwrap()).unwrap();
        assert_eq!(d.iter().map(|f| (f.rel.as_str(), f.binary, f.added, f.removed)).collect::<Vec<_>>(), [("src/a.txt", false, 1, 1), ("src/bin", true, 0, 0)]);
        assert!(d[0].diff.contains("-one\n+ONE\n") && !d[0].diff.contains("-three"));
    }

    #[test]
    fn a_proposed_resolution_still_waits_for_the_user() {
        let (_t, root, data) = project();
        for (id, text) in [("one", "1\ntwo\nthree\n"), ("two", "2\ntwo\nthree\n")] {
            let ws = create(&data, &root, id, false, None, &[]).unwrap();
            fs::write(Path::new(&ws.path).join("src/a.txt"), text).unwrap();
        }
        merge(&data, &root, "m", &["one".into(), "two".into()]).unwrap();
        assert!(overlap(&data, "m", "src/a.txt").unwrap().contains("<<<<<<< other agents"));
        assert_eq!(overlap(&data, "m", "src/b.txt"), None);
        resolve_overlap(&data, "m", "src/a.txt", "1 and 2\ntwo\nthree\n").unwrap();
        assert_eq!(overlap(&data, "m", "src/a.txt"), None);
        let f = review(&data, &load(&data, "m").unwrap()).unwrap().remove(0);
        assert!(f.conflict && f.resolved && f.conflicts == 0 && f.diff.contains("+1 and 2"));
        assert_eq!(fs::read_to_string(root.join("src/a.txt")).unwrap(), "one\ntwo\nthree\n");
    }

    #[test]
    fn a_run_is_merged_line_by_line_and_overlaps_are_marked() {
        let (_t, root, data) = project();
        let lines = |a: &str, b: &str, c: &str| format!("{a}\nkeep\nkeep\n{b}\nkeep\nkeep\n{c}\n");
        fs::write(root.join("src/a.txt"), lines("1", "2", "3")).unwrap();
        let make = |id: &str, deps: &[&str]| {
            let deps: Vec<String> = deps.iter().map(|d| d.to_string()).collect();
            create(&data, &root, id, false, None, &deps).unwrap()
        };
        let file = |ws: &Workspace, rel: &str| PathBuf::from(&ws.path).join(rel);
        let (one, two, three) = (make("one", &[]), make("two", &[]), make("three", &[]));
        fs::write(file(&one, "src/a.txt"), lines("ONE", "2", "3")).unwrap();
        fs::write(file(&two, "src/a.txt"), lines("1", "2", "TWO")).unwrap();
        fs::write(file(&two, "src/new.txt"), "new\n").unwrap();
        fs::write(file(&three, "src/a.txt"), lines("three", "2", "3")).unwrap();
        fs::remove_file(file(&three, "src/b.txt")).unwrap();

        // Built on both, as their merge.
        let next = make("next", &["one", "two"]);
        assert!(next.conflicts.is_empty());
        assert_eq!(fs::read_to_string(file(&next, "src/a.txt")).unwrap(), lines("ONE", "2", "TWO"));
        fs::write(file(&next, "src/a.txt"), lines("ONE", "NEXT", "TWO")).unwrap();

        let all = |ids: &[&str]| ids.iter().map(|i| i.to_string()).collect::<Vec<_>>();
        let (merged, files) = merge(&data, &root, "m1", &all(&["one", "two", "next"])).unwrap();
        assert!(merged.conflicts.is_empty());
        assert_eq!(files, ["src/a.txt", "src/new.txt"]);
        assert_eq!(fs::read_to_string(file(&merged, "src/a.txt")).unwrap(), lines("ONE", "NEXT", "TWO"));
        let shown = review(&data, &load(&data, "m1").unwrap()).unwrap();
        assert!(shown.len() == 2 && shown.iter().all(|f| !f.conflict));

        let (clash, files) = merge(&data, &root, "m2", &all(&["one", "three"])).unwrap();
        assert_eq!((clash.conflicts.as_slice(), files.len()), (&["src/a.txt".to_string()][..], 2));
        assert!(fs::read_to_string(file(&clash, "src/a.txt")).unwrap().contains("<<<<<<< other agents"));
        assert!(!file(&clash, "src/b.txt").exists());
        let shown = review(&data, &load(&data, "m2").unwrap()).unwrap();
        let a = shown.iter().find(|f| f.rel == "src/a.txt").unwrap();
        assert!(a.conflict && a.conflicts == 1, "markers never go into the project unseen");

        // An agent resolves the overlap; merging again uses its version.
        let fix = make("fix", &["one", "three"]);
        assert_eq!(fix.conflicts, ["src/a.txt"]);
        fs::write(file(&fix, "src/a.txt"), lines("both", "2", "3")).unwrap();
        let (solved, _) = merge(&data, &root, "m2", &all(&["one", "three", "fix", "gone"])).unwrap();
        assert!(solved.conflicts.is_empty());
        assert_eq!(fs::read_to_string(file(&solved, "src/a.txt")).unwrap(), lines("both", "2", "3"));

        // What the project already has is not shown again.
        fs::write(root.join("src/new.txt"), "new\n").unwrap();
        assert_eq!(review(&data, &load(&data, "m1").unwrap()).unwrap().len(), 1);
        assert!(unsupported(&root, &WorkspaceEnv::Local).is_none());
    }

    #[test]
    fn dependent_workspace_starts_from_its_dependency() {
        let (_t, root, data) = project();
        let a = create(&data, &root, "dep", false, None, &[]).unwrap();
        fs::write(PathBuf::from(&a.path).join("src/api.txt"), "api\n").unwrap();
        let b = create(&data, &root, "next", false, None, &["dep".into()]).unwrap();
        assert!(PathBuf::from(&b.path).join("src/api.txt").is_file());
        // The dependency's work is the base here, not a change of this subtask.
        assert!(changes_of(&load(&data, "next").unwrap()).unwrap().is_empty());
    }
}
