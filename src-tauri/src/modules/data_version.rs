//! Versioned user data: settings, chats, agent and task state, history and
//! memory. Each launch compares the data's format and the app version that
//! last opened it with this build. On any change the data is backed up first,
//! then the migrations between the two formats run; if one fails, the backup
//! is put back. Caches and the code index are not migrated: they carry their
//! own format version and are rebuilt when it differs.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Bump, and add a step to `MIGRATIONS`, whenever stored user data changes shape.
const FORMAT: u32 = 1;
const MARKER: &str = "data-version.json";
const BACKUPS: &str = "backups";
const KEEP_BACKUPS: usize = 5;
/// Not backed up: earlier backups, logs, webview caches, and agents' working
/// copies (checkouts of the user's own projects, which no migration touches).
const SKIP: &[&str] = &[
    BACKUPS,
    MARKER,
    "logs",
    "agent-workspaces",
    "WebKitCache",
    "CacheStorage",
    "EBWebView",
    "hsts-storage.sqlite",
    "mediakeys",
    "deviceidhashsalts",
    "storage",
];

/// `MIGRATIONS[n]` turns format n+1 into n+2, in place.
type Migration = fn(&Dirs) -> Result<(), String>;
const MIGRATIONS: &[Migration] = &[];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Marker {
    format: u32,
    app_version: String,
}

pub struct Dirs {
    data: PathBuf,
    /// The same as `data` on macOS and Windows.
    config: PathBuf,
}

impl Dirs {
    fn roots(&self) -> Vec<(&'static str, &Path)> {
        let mut roots = vec![("data", self.data.as_path())];
        if self.config != self.data {
            roots.push(("config", self.config.as_path()));
        }
        roots
    }
}

/// Runs before anything reads user data. Never fails startup: on error the
/// data stays as it was and the reason is logged.
pub fn run(app: &AppHandle) {
    let (Ok(data), Ok(config)) = (app.path().app_data_dir(), app.path().app_config_dir()) else { return };
    let version = app.package_info().version.to_string();
    if let Err(e) = migrate(&Dirs { data, config }, &version, FORMAT, MIGRATIONS) {
        log::error!("user data was not migrated and is unchanged: {e}");
    }
}

fn migrate(dirs: &Dirs, version: &str, format: u32, steps: &[Migration]) -> Result<(), String> {
    let marker = dirs.data.join(MARKER);
    let found: Option<Marker> = fs::read(&marker).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let from = match &found {
        Some(m) if m.format == format && m.app_version == version => return Ok(()),
        Some(m) if m.format > format => {
            log::warn!("user data is in format {} from Maurf {}; this build reads format {format} and leaves it untouched", m.format, m.app_version);
            return Ok(());
        }
        Some(m) => m.format.max(1),
        None if !has_data(dirs) => return write_marker(&marker, format, version),
        // Data from before formats were recorded is format 1.
        None => 1,
    };
    let label = found.as_ref().map_or("unversioned", |m| m.app_version.as_str());
    let backup = backup(dirs, label, version)?;
    log::info!("backed up user data to {} before moving from {label} to {version}", backup.display());
    for (n, step) in steps.iter().enumerate().skip(from as usize - 1).take(format.saturating_sub(from) as usize) {
        if let Err(e) = step(dirs) {
            restore(dirs, &backup)?;
            return Err(format!("migration to format {} failed, backup restored: {e}", n + 2));
        }
    }
    write_marker(&marker, format, version)
}

fn write_marker(path: &Path, format: u32, version: &str) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("no data directory")?).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec(&Marker { format, app_version: version.into() }).map_err(|e| e.to_string())?;
    crate::modules::fs::file::write_atomic(path, &json).map_err(|e| e.to_string())
}

fn kept(name: &std::ffi::OsStr) -> bool {
    !SKIP.iter().any(|s| name == *s)
}

fn has_data(dirs: &Dirs) -> bool {
    dirs.roots().iter().any(|(_, root)| fs::read_dir(root).is_ok_and(|mut d| d.any(|e| e.is_ok_and(|e| kept(&e.file_name())))))
}

fn backup(dirs: &Dirs, from: &str, to: &str) -> Result<PathBuf, String> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let safe = |v: &str| v.replace(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-', "_");
    let base = dirs.data.join(BACKUPS);
    let dest = base.join(format!("{stamp}-{}-to-{}", safe(from), safe(to)));
    for (name, root) in dirs.roots() {
        copy_tree(root, &dest.join(name), true).map_err(|e| format!("backup failed: {e}"))?;
    }
    prune(&base);
    Ok(dest)
}

fn restore(dirs: &Dirs, backup: &Path) -> Result<(), String> {
    for (name, root) in dirs.roots() {
        copy_tree(&backup.join(name), root, false).map_err(|e| format!("restoring the backup failed: {e}"))?;
    }
    Ok(())
}

/// Copies files and folders, never following links. `top` applies `SKIP` to
/// the first level only.
fn copy_tree(from: &Path, to: &Path, top: bool) -> std::io::Result<()> {
    if !from.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        if top && !kept(&entry.file_name()) {
            continue;
        }
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &target, false)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Oldest first by name (they start with a timestamp); keeps the newest few.
fn prune(base: &Path) {
    let Ok(dir) = fs::read_dir(base) else { return };
    let mut all: Vec<PathBuf> = dir.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.is_dir()).collect();
    all.sort();
    for old in all.iter().take(all.len().saturating_sub(KEEP_BACKUPS)) {
        let _ = fs::remove_dir_all(old);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dirs(tmp: &Path) -> Dirs {
        Dirs { data: tmp.join("data"), config: tmp.join("config") }
    }

    fn backups(d: &Dirs) -> Vec<PathBuf> {
        fs::read_dir(d.data.join(BACKUPS)).map(|r| r.map(|e| e.unwrap().path()).collect()).unwrap_or_default()
    }

    fn marker(d: &Dirs) -> Marker {
        serde_json::from_slice(&fs::read(d.data.join(MARKER)).unwrap()).unwrap()
    }

    #[test]
    fn fresh_install_only_records_the_format() {
        let tmp = tempfile::tempdir().unwrap();
        let d = dirs(tmp.path());
        migrate(&d, "1.0.0", 1, &[]).unwrap();
        assert_eq!(marker(&d).app_version, "1.0.0");
        assert!(backups(&d).is_empty());
    }

    #[test]
    fn existing_data_is_backed_up_once_per_version_without_caches() {
        let tmp = tempfile::tempdir().unwrap();
        let d = dirs(tmp.path());
        fs::create_dir_all(d.data.join("agent-history")).unwrap();
        fs::write(d.data.join("agent-history/a.json"), "{}").unwrap();
        fs::write(d.data.join("maurf-settings.json"), "{}").unwrap();
        fs::create_dir_all(d.data.join("WebKitCache")).unwrap();
        fs::write(d.data.join("WebKitCache/big"), "x").unwrap();
        fs::create_dir_all(&d.config).unwrap();
        fs::write(d.config.join("agent-roles.toml"), "").unwrap();

        migrate(&d, "0.9.0", 1, &[]).unwrap();
        let first = backups(&d);
        assert_eq!(first.len(), 1);
        assert!(first[0].join("data/agent-history/a.json").is_file());
        assert!(first[0].join("data/maurf-settings.json").is_file());
        assert!(first[0].join("config/agent-roles.toml").is_file());
        assert!(!first[0].join("data/WebKitCache").exists());

        migrate(&d, "0.9.0", 1, &[]).unwrap();
        assert_eq!(backups(&d).len(), 1, "same version: nothing to do");
        std::thread::sleep(std::time::Duration::from_millis(1100));
        migrate(&d, "1.0.0", 1, &[]).unwrap();
        assert_eq!(backups(&d).len(), 2, "new version: backed up again");
        assert_eq!(marker(&d).app_version, "1.0.0");
    }

    #[test]
    fn steps_run_in_order_and_a_failure_restores_the_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let d = dirs(tmp.path());
        fs::create_dir_all(&d.data).unwrap();
        fs::write(d.data.join("s.json"), "v1").unwrap();
        fn to_two(d: &Dirs) -> Result<(), String> {
            fs::write(d.data.join("s.json"), "v2").map_err(|e| e.to_string())
        }
        fn broken(d: &Dirs) -> Result<(), String> {
            fs::write(d.data.join("s.json"), "half").unwrap();
            Err("boom".into())
        }
        write_marker(&d.data.join(MARKER), 1, "1.0.0").unwrap();
        assert!(migrate(&d, "2.0.0", 3, &[to_two, broken]).is_err());
        assert_eq!(fs::read_to_string(d.data.join("s.json")).unwrap(), "v1");
        assert_eq!(marker(&d).format, 1);

        migrate(&d, "1.1.0", 2, &[to_two]).unwrap();
        assert_eq!(fs::read_to_string(d.data.join("s.json")).unwrap(), "v2");
        assert_eq!(marker(&d).format, 2);
    }

    #[test]
    fn data_from_a_newer_format_is_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let d = dirs(tmp.path());
        write_marker(&d.data.join(MARKER), 9, "9.0.0").unwrap();
        fs::write(d.data.join("s.json"), "x").unwrap();
        migrate(&d, "1.0.0", 1, &[]).unwrap();
        assert_eq!(marker(&d).format, 9);
        assert!(backups(&d).is_empty());
    }

    #[test]
    fn only_the_newest_backups_are_kept() {
        let tmp = tempfile::tempdir().unwrap();
        for n in 0..8 {
            fs::create_dir_all(tmp.path().join(format!("{n}-a-to-b"))).unwrap();
        }
        prune(tmp.path());
        let mut left: Vec<_> = fs::read_dir(tmp.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["3-a-to-b", "4-a-to-b", "5-a-to-b", "6-a-to-b", "7-a-to-b"]);
    }
}
