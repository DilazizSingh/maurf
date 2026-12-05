//! Agent checkpoints without Git: before the agent changes a file, its
//! original bytes (or the fact that it did not exist) are copied into the
//! app's data directory, so any point of a task can be restored later.
//!
//! Layout: `<app data>/agent-checkpoints/<session>/<checkpoint>/manifest.json`
//! plus one `<n>.blob` per recorded file. Only files the agent touches are
//! stored, at most once per checkpoint. Protected files (keys, `.env`, ...)
//! are never copied, and retention keeps the store small.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

use crate::modules::fs::file::write_atomic;
use crate::modules::fs::read_policy::readable;
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const DIR: &str = "agent-checkpoints";
const MANIFEST: &str = "manifest.json";
/// Larger files are noted but not copied; restoring cannot bring them back.
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// A recorded directory (`rm -r dir`) copies at most this much.
const MAX_DIR_FILES: usize = 300;
const MAX_DIR_BYTES: u64 = 32 * 1024 * 1024;
const KEEP_PER_SESSION: usize = 40;
const KEEP_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const KEEP_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Line diffs larger than this report the trimmed span instead of the exact count.
const MAX_DIFF_EDITS: usize = 4000;

#[derive(Default)]
pub struct CheckpointState {
    lock: Mutex<()>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Kept {
    /// The bytes are in `blob`.
    File,
    /// The path did not exist: restoring deletes it.
    Absent,
    /// Too large or protected: noted, not restorable.
    Skipped,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Entry {
    path: String,
    kept: Kept,
    #[serde(default)]
    blob: Option<String>,
    #[serde(default)]
    size: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Manifest {
    id: String,
    task_id: String,
    label: String,
    created_ms: u64,
    files: Vec<Entry>,
}

#[derive(Serialize, Debug)]
pub struct CheckpointSummary {
    pub id: String,
    pub task_id: String,
    pub label: String,
    pub created_ms: u64,
    pub paths: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// Content goes back to the recorded bytes.
    Revert,
    /// The file is gone now and comes back.
    Recreate,
    /// The agent created it: restoring deletes it.
    Delete,
    Unchanged,
    /// Recorded without its bytes (too large or protected).
    Unavailable,
}

#[derive(Serialize, Debug)]
pub struct Change {
    pub path: String,
    pub action: Action,
    pub added: usize,
    pub removed: usize,
}

#[derive(Serialize, Debug, Default)]
pub struct RestoreReport {
    pub written: Vec<String>,
    pub deleted: Vec<String>,
    pub failed: Vec<(String, String)>,
    /// Holds the files as they were just before the restore.
    pub safety_checkpoint: Option<String>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn session_dir(root: &Path, session: &str) -> Result<PathBuf, String> {
    if !valid_id(session) {
        return Err("invalid session id".into());
    }
    Ok(root.join(DIR).join(session))
}

fn read_manifest(dir: &Path) -> Option<Manifest> {
    serde_json::from_slice(&fs::read(dir.join(MANIFEST)).ok()?).ok()
}

fn write_manifest(dir: &Path, m: &Manifest) -> Result<(), String> {
    let bytes = serde_json::to_vec(m).map_err(|e| e.to_string())?;
    write_atomic(&dir.join(MANIFEST), &bytes).map_err(|e| e.to_string())
}

/// A session's checkpoints, oldest first.
fn manifests(session_dir: &Path) -> Vec<(PathBuf, Manifest)> {
    let mut out: Vec<_> = fs::read_dir(session_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let dir = e.path();
            read_manifest(&dir).map(|m| (dir, m))
        })
        .collect();
    out.sort_by(|a, b| (a.1.created_ms, &a.1.id).cmp(&(b.1.created_ms, &b.1.id)));
    out
}

/// Copies the current state of `paths` into checkpoint `id` (created on first
/// use). A path already in the checkpoint keeps its first copy: that is the
/// state before this step changed it.
fn record(
    session_dir: &Path,
    id: &str,
    task_id: &str,
    label: &str,
    paths: &[String],
    resolve: &dyn Fn(&str) -> PathBuf,
) -> Result<bool, String> {
    if !valid_id(id) || !valid_id(task_id) {
        return Err("invalid checkpoint id".into());
    }
    let dir = session_dir.join(id);
    let created = !dir.join(MANIFEST).exists();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut m = read_manifest(&dir).unwrap_or_else(|| Manifest {
        id: id.into(),
        task_id: task_id.into(),
        label: label.chars().take(200).collect(),
        created_ms: now_ms(),
        files: Vec::new(),
    });
    let mut budget = (MAX_DIR_FILES, MAX_DIR_BYTES);
    for p in paths {
        let host = resolve(p);
        if host.is_dir() {
            let mut files = Vec::new();
            walk(&host, Path::new(p), &mut files, &mut budget);
            for (shown, real) in files {
                keep(&dir, &mut m, &shown, &real)?;
            }
        } else {
            keep(&dir, &mut m, p, &host)?;
        }
    }
    write_manifest(&dir, &m)?;
    Ok(created)
}

fn keep(dir: &Path, m: &mut Manifest, shown: &str, real: &Path) -> Result<(), String> {
    if m.files.iter().any(|e| e.path == shown) {
        return Ok(());
    }
    let meta = fs::symlink_metadata(real).ok();
    let entry = match meta {
        None => Entry { path: shown.into(), kept: Kept::Absent, blob: None, size: 0 },
        Some(meta) if !meta.is_file() => return Ok(()),
        Some(meta) if meta.len() > MAX_FILE_BYTES || readable(real).is_err() => {
            Entry { path: shown.into(), kept: Kept::Skipped, blob: None, size: meta.len() }
        }
        Some(meta) => {
            let blob = format!("{}.blob", m.files.len());
            let bytes = fs::read(real).map_err(|e| format!("checkpoint read {shown}: {e}"))?;
            fs::write(dir.join(&blob), &bytes).map_err(|e| format!("checkpoint save {shown}: {e}"))?;
            Entry { path: shown.into(), kept: Kept::File, blob: Some(blob), size: meta.len() }
        }
    };
    m.files.push(entry);
    Ok(())
}

fn walk(dir: &Path, shown: &Path, out: &mut Vec<(String, PathBuf)>, budget: &mut (usize, u64)) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        if budget.0 == 0 {
            return;
        }
        let Ok(ft) = e.file_type() else { continue };
        let name = e.file_name();
        let shown_child = shown.join(&name);
        if ft.is_dir() {
            walk(&e.path(), &shown_child, out, budget);
        } else if ft.is_file() {
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            if size > budget.1 {
                continue;
            }
            budget.0 -= 1;
            budget.1 -= size;
            out.push((crate::modules::fs::to_canon(&shown_child), e.path()));
        }
    }
}

/// `path` as it was before the first of `checkpoints` (all of the session's
/// when `None`) that recorded it: `Some(None)` when it did not exist, `None`
/// when not recorded or not kept.
pub(crate) fn original_before(root: &Path, session: &str, checkpoints: Option<&[String]>, path: &str) -> Option<Option<Vec<u8>>> {
    let dir = session_dir(root, session).ok()?;
    let norm = |p: &str| {
        let p = p.replace('\\', "/");
        if cfg!(windows) { p.to_lowercase() } else { p }
    };
    let want = norm(path);
    manifests(&dir).into_iter().filter(|(_, m)| checkpoints.is_none_or(|c| c.contains(&m.id))).find_map(|(d, m)| {
        let e = m.files.into_iter().find(|e| norm(&e.path) == want)?;
        Some(match e.kept {
            Kept::File => Some(Some(fs::read(d.join(e.blob?)).ok()?)),
            Kept::Absent => Some(None),
            Kept::Skipped => None,
        })
    })?
}

/// What restoring to `id` puts back: every path a checkpoint from `id` on
/// recorded, at its earliest recorded state.
fn targets(session_dir: &Path, id: &str) -> Result<Vec<(PathBuf, Entry)>, String> {
    let all = manifests(session_dir);
    let at = all.iter().position(|(_, m)| m.id == id).ok_or("checkpoint not found")?;
    let mut seen: HashMap<String, ()> = HashMap::new();
    let mut out = Vec::new();
    for (dir, m) in &all[at..] {
        for e in &m.files {
            if seen.insert(e.path.clone(), ()).is_none() {
                out.push((dir.clone(), e.clone()));
            }
        }
    }
    Ok(out)
}

fn plan(dir: &Path, e: &Entry, current: &Path) -> Result<(Action, Option<Vec<u8>>), String> {
    let now = fs::read(current).ok().filter(|_| current.is_file());
    Ok(match (e.kept, now) {
        (Kept::Skipped, _) => (Action::Unavailable, None),
        (Kept::Absent, Some(_)) => (Action::Delete, None),
        (Kept::Absent, None) => (Action::Unchanged, None),
        (Kept::File, now) => {
            let blob = e.blob.as_deref().ok_or("checkpoint entry has no data")?;
            let want = fs::read(dir.join(blob)).map_err(|err| format!("checkpoint data for {}: {err}", e.path))?;
            match now {
                Some(cur) if cur == want => (Action::Unchanged, None),
                Some(_) => (Action::Revert, Some(want)),
                None => (Action::Recreate, Some(want)),
            }
        }
    })
}

fn preview(session_dir: &Path, id: &str, resolve: &dyn Fn(&str) -> PathBuf) -> Result<Vec<Change>, String> {
    let mut out = Vec::new();
    for (dir, e) in targets(session_dir, id)? {
        let host = resolve(&e.path);
        let (action, want) = plan(&dir, &e, &host)?;
        let cur = fs::read(&host).unwrap_or_default();
        let (added, removed) = match (&action, want) {
            (Action::Revert | Action::Recreate, Some(want)) => line_changes(&cur, &want),
            (Action::Delete, _) => (0, count_lines(&cur)),
            _ => (0, 0),
        };
        out.push(Change { path: e.path, action, added, removed });
    }
    Ok(out)
}

fn restore(
    session_dir: &Path,
    id: &str,
    resolve: &dyn Fn(&str) -> PathBuf,
    on_written: &dyn Fn(&str),
) -> Result<RestoreReport, String> {
    let targets = targets(session_dir, id)?;
    let label = manifests(session_dir)
        .into_iter()
        .find(|(_, m)| m.id == id)
        .map(|(_, m)| m.label)
        .unwrap_or_default();
    let mut planned = Vec::new();
    for (dir, e) in targets {
        let host = resolve(&e.path);
        let (action, want) = plan(&dir, &e, &host)?;
        if matches!(action, Action::Revert | Action::Recreate | Action::Delete) {
            planned.push((e.path, host, action, want));
        }
    }
    let mut report = RestoreReport::default();
    if planned.is_empty() {
        return Ok(report);
    }
    // Keep what is about to be replaced, so a restore can itself be undone.
    let safety = format!("restore-{}", now_ms());
    let paths: Vec<String> = planned.iter().map(|p| p.0.clone()).collect();
    record(session_dir, &safety, "restore", &format!("Before restoring “{label}”"), &paths, resolve)?;
    report.safety_checkpoint = Some(safety);
    for (path, host, action, want) in planned {
        let result = match action {
            Action::Delete => fs::remove_file(&host).map(|_| report.deleted.push(path.clone())),
            _ => host
                .parent()
                .map_or(Ok(()), fs::create_dir_all)
                .and_then(|_| write_atomic(&host, &want.unwrap_or_default()))
                .map(|_| {
                    on_written(&path);
                    report.written.push(path.clone());
                }),
        };
        if let Err(e) = result {
            report.failed.push((path, e.to_string()));
        }
    }
    Ok(report)
}

/// Retention: per session the newest `KEEP_PER_SESSION`; overall nothing
/// older than `KEEP_AGE` and at most `KEEP_TOTAL_BYTES`, oldest dropped first.
fn prune(root: &Path, now: SystemTime) {
    let base = root.join(DIR);
    let cutoff = now
        .checked_sub(KEEP_AGE)
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64);
    let mut all: Vec<(u64, PathBuf, u64)> = Vec::new();
    for session in fs::read_dir(&base).into_iter().flatten().flatten() {
        let list = manifests(&session.path());
        let extra = list.len().saturating_sub(KEEP_PER_SESSION);
        for (i, (dir, m)) in list.into_iter().enumerate() {
            if i < extra || m.created_ms < cutoff {
                let _ = fs::remove_dir_all(&dir);
            } else {
                all.push((m.created_ms, dir.clone(), dir_size(&dir)));
            }
        }
        // Drop the session folder once it is empty.
        let _ = fs::remove_dir(session.path());
    }
    let mut total: u64 = all.iter().map(|a| a.2).sum();
    all.sort_by_key(|a| a.0);
    for (_, dir, size) in all {
        if total <= KEEP_TOTAL_BYTES {
            break;
        }
        let _ = fs::remove_dir_all(&dir);
        total = total.saturating_sub(size);
    }
}

fn dir_size(dir: &Path) -> u64 {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

fn count_lines(b: &[u8]) -> usize {
    if b.is_empty() {
        0
    } else {
        b.split(|&c| c == b'\n').count() - usize::from(b.ends_with(b"\n"))
    }
}

/// Lines added and removed going from `from` to `to` (Myers edit distance).
fn line_changes(from: &[u8], to: &[u8]) -> (usize, usize) {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let lines = |b: &[u8]| -> Vec<u64> {
        if b.is_empty() {
            return Vec::new();
        }
        let body = b.strip_suffix(b"\n").unwrap_or(b);
        body.split(|&c| c == b'\n')
            .map(|l| {
                let mut h = DefaultHasher::new();
                l.strip_suffix(b"\r").unwrap_or(l).hash(&mut h);
                h.finish()
            })
            .collect()
    };
    let (a, b) = (lines(from), lines(to));
    let pre = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[pre..], &b[pre..]);
    let suf = a.iter().rev().zip(b.iter().rev()).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[..a.len() - suf], &b[..b.len() - suf]);
    match edit_distance(a, b, MAX_DIFF_EDITS) {
        Some(d) => ((d + b.len() - a.len()) / 2, (d + a.len() - b.len()) / 2),
        None => (b.len(), a.len()),
    }
}

/// Myers' O(ND) shortest edit script length (inserts + deletes), or None past `max_d`.
fn edit_distance(a: &[u64], b: &[u64], max_d: usize) -> Option<usize> {
    let (n, m) = (a.len() as isize, b.len() as isize);
    let max_d = max_d.min(a.len() + b.len());
    let off = max_d as isize + 1;
    let mut v = vec![0isize; 2 * max_d + 3];
    for d in 0..=max_d as isize {
        let mut k = -d;
        while k <= d {
            let i = (k + off) as usize;
            let mut x = if k == -d || (k != d && v[i - 1] < v[i + 1]) { v[i + 1] } else { v[i - 1] + 1 };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[i] = x;
            if x >= n && y >= m {
                return Some(d as usize);
            }
            k += 2;
        }
    }
    None
}

// ---- commands ----------------------------------------------------------------

fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn resolver(workspace: Option<WorkspaceEnv>) -> impl Fn(&str) -> PathBuf {
    let ws = WorkspaceEnv::from_option(workspace);
    move |p: &str| resolve_path(p, &ws)
}

#[derive(Deserialize)]
pub struct RecordRequest {
    session: String,
    checkpoint: String,
    task: String,
    label: String,
    paths: Vec<String>,
}

/// Records the current state of `paths` before the agent changes them.
#[tauri::command]
pub async fn agent_checkpoint_record(
    app: tauri::AppHandle,
    request: RecordRequest,
    workspace: Option<WorkspaceEnv>,
) -> Result<(), String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        let state = app.state::<CheckpointState>();
        let _guard = state.lock.lock().map_err(|e| e.to_string())?;
        let dir = session_dir(&root, &request.session)?;
        let created = record(&dir, &request.checkpoint, &request.task, &request.label, &request.paths, &resolver(workspace))?;
        if created {
            prune(&root, SystemTime::now());
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn agent_checkpoint_list(app: tauri::AppHandle, session: String) -> Result<Vec<CheckpointSummary>, String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        Ok(manifests(&session_dir(&root, &session)?)
            .into_iter()
            .map(|(_, m)| CheckpointSummary {
                paths: m.files.iter().filter(|e| e.kept != Kept::Skipped || e.size > 0).map(|e| e.path.clone()).collect(),
                id: m.id,
                task_id: m.task_id,
                label: m.label,
                created_ms: m.created_ms,
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn agent_checkpoint_preview(
    app: tauri::AppHandle,
    session: String,
    checkpoint: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<Change>, String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || preview(&session_dir(&root, &session)?, &checkpoint, &resolver(workspace))).await
}

#[tauri::command]
pub async fn agent_checkpoint_restore(
    app: tauri::AppHandle,
    session: String,
    checkpoint: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<RestoreReport, String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        let state = app.state::<CheckpointState>();
        let _guard = state.lock.lock().map_err(|e| e.to_string())?;
        // Open editor tabs reload from this event, exactly as for an accepted AI edit.
        let emit = |path: &str| {
            let _ = app.emit("fs:file-written", serde_json::json!({ "path": path, "source": "checkpoint" }));
        };
        restore(&session_dir(&root, &session)?, &checkpoint, &resolver(workspace), &emit)
    })
    .await
}

#[tauri::command]
pub async fn agent_checkpoint_delete_session(app: tauri::AppHandle, session: String) -> Result<(), String> {
    let root = data_root(&app)?;
    crate::modules::fs::blocking(move || {
        let dir = session_dir(&root, &session)?;
        match fs::remove_dir_all(dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let store = tmp.path().join("store").join(DIR).join("s1");
        let proj = tmp.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        (tmp, store, proj)
    }

    fn p(proj: &Path, name: &str) -> String {
        proj.join(name).to_string_lossy().into_owned()
    }

    fn id_res(p: &str) -> PathBuf {
        PathBuf::from(p)
    }

    #[test]
    fn restore_returns_files_to_the_chosen_point_and_can_be_undone() {
        let (_tmp, store, proj) = setup();
        let (a, b) = (p(&proj, "a.txt"), p(&proj, "b.txt"));
        fs::write(&a, "one\n").unwrap();

        // Step 1 edits a; step 2 edits a again and creates b.
        record(&store, "c1", "t1", "Step 1", &[a.clone()], &id_res).unwrap();
        fs::write(&a, "two\n").unwrap();
        std::thread::sleep(Duration::from_millis(5));
        record(&store, "c2", "t1", "Step 2", &[a.clone(), b.clone()], &id_res).unwrap();
        fs::write(&a, "three\n").unwrap();
        fs::write(&b, "new\n").unwrap();

        // Back to step 2: a is "two", b did not exist yet.
        let changes = preview(&store, "c2", &id_res).unwrap();
        assert_eq!(changes.len(), 2);
        assert!(changes.iter().any(|c| c.path == a && c.action == Action::Revert && c.added == 1 && c.removed == 1));
        assert!(changes.iter().any(|c| c.path == b && c.action == Action::Delete));

        // Back to step 1 even though c2 holds a later copy of a.
        let written = RefCell::new(Vec::new());
        let r = restore(&store, "c1", &id_res, &|p| written.borrow_mut().push(p.to_string())).unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "one\n");
        assert!(!Path::new(&b).exists());
        assert_eq!(r.written, vec![a.clone()]);
        assert_eq!(r.deleted, vec![b.clone()]);
        assert_eq!(*written.borrow(), vec![a.clone()], "open tabs hear about rewritten files");

        // The safety checkpoint undoes the restore.
        let safety = r.safety_checkpoint.unwrap();
        restore(&store, &safety, &id_res, &|_| {}).unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "three\n");
        assert_eq!(fs::read_to_string(&b).unwrap(), "new\n");
    }

    #[test]
    fn first_copy_wins_and_unchanged_files_are_left_alone() {
        let (_tmp, store, proj) = setup();
        let a = p(&proj, "a.txt");
        fs::write(&a, "orig").unwrap();
        record(&store, "c1", "t", "x", &[a.clone()], &id_res).unwrap();
        fs::write(&a, "edited").unwrap();
        record(&store, "c1", "t", "x", &[a.clone()], &id_res).unwrap();
        let r = restore(&store, "c1", &id_res, &|_| {}).unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "orig");
        assert_eq!(r.written.len(), 1);
        let again = restore(&store, "c1", &id_res, &|_| {}).unwrap();
        assert!(again.written.is_empty() && again.safety_checkpoint.is_none());
    }

    #[test]
    fn secrets_and_huge_files_are_never_copied() {
        let (_tmp, store, proj) = setup();
        let env = p(&proj, ".env");
        fs::write(&env, "API_KEY=sk-secret").unwrap();
        record(&store, "c1", "t", "x", &[env.clone()], &id_res).unwrap();
        let dir = store.join("c1");
        let m = read_manifest(&dir).unwrap();
        assert_eq!(m.files[0].kept, Kept::Skipped);
        for e in fs::read_dir(&dir).unwrap().flatten() {
            assert!(!fs::read_to_string(e.path()).unwrap_or_default().contains("sk-secret"));
        }
        assert_eq!(preview(&store, "c1", &id_res).unwrap()[0].action, Action::Unavailable);
    }

    #[test]
    fn directories_are_recorded_file_by_file() {
        let (_tmp, store, proj) = setup();
        let d = proj.join("build");
        fs::create_dir_all(d.join("sub")).unwrap();
        fs::write(d.join("x.js"), "x").unwrap();
        fs::write(d.join("sub").join("y.js"), "y").unwrap();
        record(&store, "c1", "t", "rm -r build", &[p(&proj, "build")], &id_res).unwrap();
        fs::remove_dir_all(&d).unwrap();
        let r = restore(&store, "c1", &id_res, &|_| {}).unwrap();
        assert_eq!(r.written.len(), 2);
        assert_eq!(fs::read_to_string(d.join("sub").join("y.js")).unwrap(), "y");
    }

    #[test]
    fn retention_keeps_the_newest_per_session() {
        let (tmp, store, proj) = setup();
        let a = p(&proj, "a.txt");
        fs::write(&a, "x").unwrap();
        for i in 0..KEEP_PER_SESSION + 3 {
            record(&store, &format!("c{i:03}"), "t", "x", &[a.clone()], &id_res).unwrap();
        }
        prune(&tmp.path().join("store"), SystemTime::now());
        let left = manifests(&store);
        assert_eq!(left.len(), KEEP_PER_SESSION);
        assert_eq!(left[0].1.id, "c003");
        // Everything is older than the age limit a year from now.
        prune(&tmp.path().join("store"), SystemTime::now() + Duration::from_secs(365 * 86400));
        assert!(!store.exists());
    }

    #[test]
    fn ids_cannot_escape_the_store() {
        let (_tmp, store, _proj) = setup();
        assert!(record(&store, "../x", "t", "x", &[], &id_res).is_err());
        assert!(session_dir(Path::new("/r"), "a/b").is_err());
    }

    #[test]
    fn line_counts_are_exact() {
        assert_eq!(line_changes(b"a\nb\nc\n", b"a\nB\nc\n"), (1, 1));
        assert_eq!(line_changes(b"a\nb\n", b"a\nb\nc\nd\n"), (2, 0));
        assert_eq!(line_changes(b"a\r\nb\r\n", b"a\nb\n"), (0, 0));
        assert_eq!(line_changes(b"x\na\ny\nb\n", b"a\nb\n"), (0, 2));
        assert_eq!(line_changes(b"", b"a\n"), (1, 0));
        assert_eq!(count_lines(b"a\nb\n"), 2);
    }
}

#[cfg(test)]
pub(crate) fn record_for_test(root: &Path, session: &str, id: &str, paths: &[String]) {
    record(&session_dir(root, session).unwrap(), id, "t1", "test", paths, &|p: &str| PathBuf::from(p)).unwrap();
}
