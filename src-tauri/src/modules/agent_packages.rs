//! One read-only copy of a project's installed packages (`node_modules`) that
//! its agents' copies share, when the user turns that on. Never the project's
//! own folder: an agent's command could write through a link into it.
//!
//! A copy gets a `node_modules` folder of its own with a link for each package,
//! so tools can still keep their caches there and packages of a monorepo lead to
//! the copy's sources.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::modules::agent_workspace::{delete_tree, size_of, store, walk, PACKAGES};
use crate::modules::fs::to_canon;

const MODULES: &str = "node_modules";
const MAX_BYTES: u64 = 3 << 30;
/// Written by tools, for one working folder.
const CACHES: &[&str] = &[".cache", ".vite", ".vite-temp"];

/// FNV-1a over several parts.
fn hash(parts: &[&[u8]]) -> u64 {
    let bytes = parts.iter().flat_map(|p| p.iter().copied().chain([0xff]));
    bytes.fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

/// Names of shared folders start with this: the project they are from.
fn prefix(root: &Path) -> String {
    format!("{:016x}-", hash(&[to_canon(root).as_bytes()]))
}

/// Changes when packages are installed or removed.
fn key(root: &Path, dirs: &[String]) -> String {
    let state = dirs.iter().flat_map(|dir| {
        let modules = root.join(dir).join(MODULES);
        let lists = [".package-lock.json", ".modules.yaml", ".yarn-integrity", ".yarn-state.yml"].map(|f| fs::read(modules.join(f)).unwrap_or_default());
        let time = fs::metadata(&modules).and_then(|m| m.modified()).map(|t| format!("{t:?}")).unwrap_or_default();
        lists.into_iter().chain([dir.clone().into_bytes(), time.into_bytes()])
    });
    let state: Vec<Vec<u8>> = state.collect();
    format!("{}{:016x}", prefix(root), hash(&state.iter().map(Vec::as_slice).collect::<Vec<_>>()))
}

/// Folders of `copy` with a package.json whose packages the project has.
fn installed(root: &Path, copy: &Path) -> Result<Vec<String>, String> {
    let files = walk(copy)?.into_keys();
    let dirs = files.filter_map(|f| f.strip_suffix("package.json").map(|dir| dir.trim_end_matches('/').to_string()));
    Ok(dirs.filter(|dir| root.join(dir).join(MODULES).is_dir()).collect())
}

/// Held while shared packages are made or removed.
static ONE: Mutex<()> = Mutex::new(());

/// Gives `copy` the packages installed in `root`.
pub fn share(data: &Path, root: &Path, copy: &Path) -> Result<(), String> {
    // Agents start together: the first one makes it, the others wait for it.
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let dirs = installed(&root, copy)?;
    if dirs.is_empty() {
        return Ok(());
    }
    let packages = store(data).join(PACKAGES);
    let name = key(&root, &dirs);
    let shared = packages.join(&name);
    if !shared.is_dir() {
        if dirs.iter().map(|dir| size_of(&root.join(dir).join(MODULES))).sum::<u64>() > MAX_BYTES {
            return Err("the installed packages are too big".into());
        }
        let partial = packages.join(format!("{name}.partial"));
        drop_tree(&partial)?;
        let mut files = Vec::new();
        for dir in &dirs {
            let at = Path::new(dir).join(MODULES);
            plan_copy(&root, &shared, &root.join(&at), &partial.join(&at), &mut files).map_err(|e| e.to_string())?;
        }
        copy_files(&files).map_err(|e| e.to_string())?;
        fs::rename(&partial, &shared).map_err(|e| e.to_string())?;
        lock(&shared)?;
    }
    for dir in &dirs {
        let at = Path::new(dir).join(MODULES);
        link_packages(&root, &shared, copy, &at).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn is_link(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink())
}

/// A link's target inside the project, and whether it is one of the packages.
fn target(root: &Path, link: &Path) -> Option<(PathBuf, bool)> {
    let rel = link.canonicalize().ok()?.strip_prefix(root).ok()?.to_path_buf();
    let package = rel.components().any(|c| c.as_os_str() == MODULES);
    Some((rel, package))
}

/// Makes the folders and links of `to`, and lists the files to copy. Links go to
/// `shared`, where this will be. Links to the project's own code are left out.
fn plan_copy(root: &Path, shared: &Path, from: &Path, to: &Path, files: &mut Vec<(PathBuf, PathBuf)>) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let (src, dst) = (e.path(), to.join(e.file_name()));
        let kind = e.file_type()?;
        if CACHES.iter().any(|c| e.file_name() == *c) {
            continue;
        }
        if kind.is_symlink() {
            if let Some((rel, true)) = target(root, &src) {
                let goal = shared.join(rel);
                if src.is_dir() {
                    link_dir(&goal, &dst)?;
                } else {
                    #[cfg(unix)]
                    std::os::unix::fs::symlink(goal, &dst)?;
                }
            }
        } else if kind.is_dir() {
            plan_copy(root, shared, &src, &dst, files)?;
        } else if kind.is_file() {
            files.push((src, dst));
        }
    }
    Ok(())
}

/// Tens of thousands of small files: several at a time.
fn copy_files(files: &[(PathBuf, PathBuf)]) -> io::Result<()> {
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get().clamp(2, 8));
    std::thread::scope(|s| {
        let chunks = files.chunks(files.len().div_ceil(threads).max(1));
        let work: Vec<_> = chunks.map(|part| s.spawn(move || part.iter().try_for_each(|(a, b)| fs::copy(a, b).map(|_| ())))).collect();
        work.into_iter().try_for_each(|w| w.join().unwrap_or_else(|_| Err(io::Error::other("copying stopped"))))
    })
}

/// `copy/at` with a link for each package. `@scope` folders are real as well.
fn link_packages(root: &Path, shared: &Path, copy: &Path, at: &Path) -> io::Result<()> {
    let to = copy.join(at);
    if to.symlink_metadata().is_ok() {
        return Ok(()); // it has its own
    }
    fs::create_dir_all(&to)?;
    for e in fs::read_dir(root.join(at))? {
        let name = e?.file_name();
        let at = at.join(&name);
        let (src, goal, dst) = (root.join(&at), shared.join(&at), copy.join(&at));
        if CACHES.iter().any(|c| name == *c) {
            continue;
        }
        if let (true, Some((rel, false))) = (is_link(&src), target(root, &src)) {
            let own = copy.join(rel);
            if own.is_dir() {
                link_dir(&own, &dst)?;
            }
        } else if name.to_string_lossy().starts_with('@') && !is_link(&src) {
            link_packages(root, shared, copy, &at)?;
        } else if goal.is_dir() {
            link_dir(&goal, &dst)?;
        } else if goal.is_file() {
            fs::copy(&goal, &dst)?;
        }
    }
    Ok(())
}

/// Removes shared packages, except those of projects in `keep`.
pub fn drop_unused(data: &Path, keep: &[String]) {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let keep: Vec<String> = keep.iter().map(|root| prefix(&Path::new(root).canonicalize().unwrap_or_else(|_| root.into()))).collect();
    for e in fs::read_dir(store(data).join(PACKAGES)).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !keep.iter().any(|p| name.starts_with(p)) {
            if let Err(e) = drop_tree(&e.path()) {
                log::warn!("agent packages: {e}");
            }
        }
    }
}

fn drop_tree(dir: &Path) -> Result<(), String> {
    if dir.symlink_metadata().is_err() {
        return Ok(());
    }
    #[cfg(windows)]
    icacls(dir, &["/remove:d", EVERYONE])?;
    // Renamed first: one that is half gone must not pass for a whole one.
    let gone = dir.with_extension("partial");
    if gone != dir {
        drop_tree(&gone)?;
        fs::rename(dir, &gone).map_err(|e| e.to_string())?;
    }
    delete_tree(&gone)
}

#[cfg(windows)]
const EVERYONE: &str = "*S-1-1-0";

/// Denies everyone, agents' processes included, to change what is below `dir`.
#[cfg(windows)]
fn lock(dir: &Path) -> Result<(), String> {
    icacls(dir, &["/deny", &format!("{EVERYONE}:(OI)(CI)(WD,AD,WEA,WA,DC,DE)")])
}

#[cfg(windows)]
fn icacls(dir: &Path, args: &[&str]) -> Result<(), String> {
    let mut cmd = std::process::Command::new("icacls.exe");
    cmd.arg(to_canon(dir).replace('/', "\\")).args(args).arg("/q");
    crate::modules::proc::hide_console(&mut cmd);
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(format!("icacls: {}", String::from_utf8_lossy(&out.stderr).trim())) }
}

#[cfg(unix)]
fn lock(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    for e in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let kind = e.file_type().map_err(|e| e.to_string())?;
        if kind.is_dir() {
            lock(&e.path())?;
        } else if kind.is_file() {
            let mode = e.metadata().map_err(|e| e.to_string())?.permissions().mode();
            fs::set_permissions(e.path(), fs::Permissions::from_mode(mode & !0o222)).map_err(|e| e.to_string())?;
        }
    }
    fs::set_permissions(dir, fs::Permissions::from_mode(0o555)).map_err(|e| e.to_string())
}

#[cfg(unix)]
pub fn link_dir(from: &Path, to: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(from, to)
}

/// A junction: symlinks need a privilege most Windows users don't have. `from`
/// need not exist yet.
#[cfg(windows)]
pub fn link_dir(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT};
    use windows_sys::Win32::System::IO::DeviceIoControl;

    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const MOUNT_POINT: u32 = 0xA000_0003;
    let shown = to_canon(from).replace('/', "\\");
    if !from.is_absolute() || shown.starts_with("\\\\") {
        return Err(io::Error::other(format!("can't link to {shown}")));
    }
    let real: Vec<u16> = format!("\\??\\{shown}").encode_utf16().collect();
    let shown: Vec<u16> = shown.encode_utf16().collect();
    let bytes = |n: usize| u16::try_from(n * 2).map_err(io::Error::other);
    // REPARSE_DATA_BUFFER: tag, length, reserved, then where the two names are.
    let names = [0, bytes(real.len())?, bytes(real.len() + 1)?, bytes(shown.len())?];
    let mut buf = vec![MOUNT_POINT as u16, (MOUNT_POINT >> 16) as u16, bytes(names.len() + real.len() + shown.len() + 2)?, 0];
    buf.extend(names);
    buf.extend(real.iter().chain(&[0]).chain(&shown).chain(&[0]));

    fs::create_dir(to)?;
    let set = || {
        let dir = fs::OpenOptions::new().write(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(to)?;
        let mut returned = 0;
        // SAFETY: the handle is open for the call and `buf` is as long as given.
        let ok = unsafe {
            DeviceIoControl(dir.as_raw_handle(), FSCTL_SET_REPARSE_POINT, buf.as_ptr().cast(), (buf.len() * 2) as u32, std::ptr::null_mut(), 0, &mut returned, std::ptr::null_mut())
        };
        if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    };
    set().inspect_err(|_| {
        let _ = fs::remove_dir(to);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(path: PathBuf, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn packages_are_shared_read_only_and_never_the_projects_own() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, data) = (tmp.path().join("my proj"), tmp.path().join("data"));
        let copy = store(&data).join("w1");
        for base in [&root, &copy] {
            put(base.join("package.json"), "{}");
            put(base.join("packages/ui/package.json"), "{}");
            put(base.join("packages/ui/index.js"), if base == &root { "project" } else { "copy" });
        }
        let modules = root.join(MODULES);
        put(modules.join("react/index.js"), "react");
        put(modules.join("@scope/tool/index.js"), "tool");
        put(modules.join(".vite/deps.json"), "cache");
        // As pnpm and workspaces do it: links between packages, and to sources.
        put(modules.join(".pnpm/vue@3/node_modules/vue/index.js"), "vue");
        link_dir(&modules.join(".pnpm/vue@3/node_modules/vue"), &modules.join("vue")).unwrap();
        link_dir(&root.join("packages/ui"), &modules.join("ui")).unwrap();
        fs::create_dir_all(root.join("packages/ui/node_modules")).unwrap();
        link_dir(&modules.join(".pnpm/vue@3/node_modules/vue"), &root.join("packages/ui/node_modules/vue")).unwrap();

        share(&data, &root, &copy).unwrap();
        let text = |rel: &str| fs::read_to_string(copy.join(rel)).unwrap_or_default();
        assert_eq!((text("node_modules/react/index.js"), text("node_modules/@scope/tool/index.js")), ("react".into(), "tool".into()));
        assert_eq!((text("node_modules/vue/index.js"), text("packages/ui/node_modules/vue/index.js")), ("vue".into(), "vue".into()));
        assert_eq!(text("node_modules/ui/index.js"), "copy", "a monorepo's own package is the copy's");
        assert!(!copy.join("node_modules/.vite").exists());
        let leads = |rel: &str| copy.join(rel).canonicalize().unwrap();
        let project = root.canonicalize().unwrap();
        assert!(["node_modules/react", "node_modules/vue", "node_modules/ui"].iter().all(|rel| !leads(rel).starts_with(&project)));

        // Nothing in it can be changed; the copy's own folder can.
        #[cfg(unix)]
        let root_user = unsafe { libc::geteuid() } == 0;
        #[cfg(windows)]
        let root_user = false;
        if !root_user {
            assert!(fs::write(copy.join("node_modules/react/index.js"), "x").is_err());
            assert!(fs::write(copy.join("node_modules/react/new.js"), "x").is_err());
            assert!(fs::remove_file(copy.join("node_modules/vue/index.js")).is_err());
        }
        put(copy.join("node_modules/.vite/deps.json"), "mine");

        // A second copy uses the same one; deleting a copy leaves it whole.
        let packages = || fs::read_dir(store(&data).join(PACKAGES)).unwrap().count();
        let other = store(&data).join("w2");
        put(other.join("package.json"), "{}");
        put(other.join("packages/ui/package.json"), "{}");
        share(&data, &root, &other).unwrap();
        assert_eq!(packages(), 1);
        delete_tree(&copy).unwrap();
        assert_eq!(fs::read_to_string(other.join("node_modules/react/index.js")).unwrap(), "react");
        assert_eq!(fs::read_to_string(modules.join("react/index.js")).unwrap(), "react");

        drop_unused(&data, &[to_canon(&root)]);
        assert_eq!(packages(), 1);
        drop_unused(&data, &[]);
        assert_eq!(packages(), 0);
        assert_eq!(fs::read_to_string(modules.join("react/index.js")).unwrap(), "react");
    }
}
