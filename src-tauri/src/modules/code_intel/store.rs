//! The index and the project graph on disk, so a restart re-parses and re-links
//! only what changed while the app was closed. One file each per root in the user
//! cache directory (which AI reads refuse). A file is written whole to a temporary
//! file, synced and renamed over the old copy, so a crash leaves the old or the new
//! one; a checksum catches anything else, and a damaged file is rebuilt from the tree.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::index::{FileEntry, Index, Stamp};
use super::parse::{Facts, Lang};
use crate::modules::fs::to_canon;

const MAGIC: &[u8; 8] = b"MAURFIDX";
/// Bump when this layout or the parser's facts change shape.
const VERSION: u32 = 2;
/// Magic, version, payload length, payload sha256.
const HEADER: usize = 8 + 4 + 8 + 32;

/// Seconds and nanoseconds since the epoch; None before it.
type SavedStamp = (Option<(u64, u32)>, u64);

#[derive(Serialize)]
struct SaveRef<'a> {
    root: &'a str,
    files: Vec<FileRef<'a>>,
    rejected: Vec<(&'a str, SavedStamp)>,
}

#[derive(Serialize)]
struct FileRef<'a> {
    rel: &'a str,
    lang: Lang,
    stamp: SavedStamp,
    hash: u64,
    facts: &'a Facts,
}

#[derive(Deserialize)]
struct Saved {
    root: String,
    files: Vec<SavedFile>,
    rejected: Vec<(String, SavedStamp)>,
}

#[derive(Deserialize)]
struct SavedFile {
    rel: String,
    lang: Lang,
    stamp: SavedStamp,
    hash: u64,
    facts: Facts,
}

pub enum Loaded {
    Missing,
    /// Present but unreadable: truncated, bit-flipped, not ours.
    Corrupt,
    Index(Index),
}

fn pack((time, len): Stamp) -> SavedStamp {
    let since = time.and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    (since.map(|d| (d.as_secs(), d.subsec_nanos())), len)
}

fn unpack((time, len): SavedStamp) -> Stamp {
    (time.map(|(secs, nanos)| UNIX_EPOCH + Duration::new(secs, nanos)), len)
}

/// Where `root`'s file of this kind (`idx`, `graph`, `summaries.json`) lives.
pub fn path_for(root: &Path, kind: &str) -> Option<PathBuf> {
    let digest = Sha256::digest(to_canon(root).as_bytes());
    let name: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    Some(dirs::cache_dir()?.join("maurf").join("code-index").join(format!("{name}.{kind}")))
}

pub fn save(index: &Index) -> Result<(), String> {
    save_to(&path_for(&index.root, "idx").ok_or("no cache directory")?, index)
}

pub fn load(root: &Path) -> Loaded {
    path_for(root, "idx").map_or(Loaded::Missing, |path| load_from(&path, root))
}

pub fn remove(root: &Path) {
    if let Some(path) = path_for(root, "idx") {
        let _ = std::fs::remove_file(path);
    }
}

fn save_to(path: &Path, index: &Index) -> Result<(), String> {
    let root = to_canon(&index.root);
    write_sealed(path, &SaveRef {
        root: &root,
        // Entries parsed from unsaved buffers describe text that is not on disk.
        files: index
            .files
            .iter()
            .filter(|f| !f.buffer)
            .map(|f| FileRef { rel: &f.rel, lang: f.lang, stamp: pack(f.stamp), hash: f.hash, facts: &f.facts })
            .collect(),
        rejected: index.rejected.iter().map(|(rel, stamp)| (rel.as_str(), pack(*stamp))).collect(),
    })
}

pub fn write_sealed<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let payload = postcard::to_stdvec(value).map_err(|e| e.to_string())?;
    let parent = path.parent().ok_or("index path has no parent")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    let file = tmp.as_file_mut();
    for part in [
        &MAGIC[..],
        &VERSION.to_le_bytes(),
        &(payload.len() as u64).to_le_bytes(),
        &Sha256::digest(&payload)[..],
        &payload,
    ] {
        file.write_all(part).map_err(|e| e.to_string())?;
    }
    file.sync_all().map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}

pub enum Sealed<T> {
    Missing,
    Corrupt,
    Value(T),
}

pub fn read_sealed<T: serde::de::DeserializeOwned>(path: &Path) -> Sealed<T> {
    let Ok(bytes) = std::fs::read(path) else { return Sealed::Missing };
    if bytes.len() < HEADER || &bytes[..8] != MAGIC {
        return Sealed::Corrupt;
    }
    let word = |at: usize, len: usize| bytes[at..at + len].to_vec();
    if word(8, 4) != VERSION.to_le_bytes() {
        // An older layout, not damage: rebuilt without a notice.
        return Sealed::Missing;
    }
    let payload = &bytes[HEADER..];
    if word(12, 8) != (payload.len() as u64).to_le_bytes() || bytes[20..HEADER] != Sha256::digest(payload)[..] {
        return Sealed::Corrupt;
    }
    postcard::from_bytes(payload).map_or(Sealed::Corrupt, Sealed::Value)
}

fn load_from(path: &Path, root: &Path) -> Loaded {
    let saved: Saved = match read_sealed(path) {
        Sealed::Missing => return Loaded::Missing,
        Sealed::Corrupt => return Loaded::Corrupt,
        Sealed::Value(saved) => saved,
    };
    if saved.root != to_canon(root) {
        return Loaded::Missing;
    }
    let files = saved
        .files
        .into_iter()
        .map(|f| {
            Arc::new(FileEntry {
                rel: f.rel,
                lang: f.lang,
                stamp: unpack(f.stamp),
                hash: f.hash,
                buffer: false,
                facts: Arc::new(f.facts),
            })
        })
        .collect();
    let rejected = saved.rejected.into_iter().map(|(rel, stamp)| (rel, unpack(stamp))).collect();
    Loaded::Index(Index::restored(root.to_path_buf(), files, rejected))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::code_intel::index::{build, Buffers};

    #[test]
    fn round_trips_and_detects_damage() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::write(root.join("a.rs"), "pub fn alpha() {}\nfn beta() { alpha(); }\n").unwrap();
        let index = build(&root, None, &Buffers::default());
        let file = tempfile::tempdir().unwrap();
        let path = file.path().join("x.idx");
        save_to(&path, &index).unwrap();

        let Loaded::Index(loaded) = load_from(&path, &root) else { panic!("a saved index loads") };
        assert!(loaded.same_files(&index));
        assert_eq!(loaded.files[0].facts.defs.len(), index.files[0].facts.defs.len());
        // A load from the restored copy reuses every file without parsing.
        let again = build(&root, Some(&loaded), &Buffers::default());
        assert!(Arc::ptr_eq(&again.files[0].facts, &loaded.files[0].facts));

        let mut bytes = std::fs::read(&path).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 0xff;
        std::fs::write(&path, &bytes).unwrap();
        assert!(matches!(load_from(&path, &root), Loaded::Corrupt));
        std::fs::write(&path, &bytes[..HEADER + 3]).unwrap();
        assert!(matches!(load_from(&path, &root), Loaded::Corrupt));
        std::fs::write(&path, b"junk").unwrap();
        assert!(matches!(load_from(&path, &root), Loaded::Corrupt));
        assert!(matches!(load_from(&file.path().join("none.idx"), &root), Loaded::Missing));
    }
}
