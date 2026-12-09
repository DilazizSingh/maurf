//! Downloads the official arduino-cli release for this OS and CPU into Maurf's
//! app data folder, only when the user asks. The archive must match the
//! release's published SHA-256 before its binary is written.

use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sha2::{Digest, Sha256};

use super::arduino::{self, EXE};

const LATEST: &str = "https://api.github.com/repos/arduino/arduino-cli/releases/latest";
const RELEASES: &str = "https://github.com/arduino/arduino-cli/releases/download";
/// The real archives are ~40 MB.
const MAX_ARCHIVE: u64 = 256 << 20;

/// Release asset suffix for this machine, as arduino-cli names them.
pub fn asset_suffix() -> Option<&'static str> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "Windows_64bit.zip",
        ("windows", "x86") => "Windows_32bit.zip",
        ("windows", "aarch64") => "Windows_ARM64.zip",
        ("macos", "x86_64") => "macOS_64bit.tar.gz",
        ("macos", "aarch64") => "macOS_ARM64.tar.gz",
        ("linux", "x86_64") => "Linux_64bit.tar.gz",
        ("linux", "x86") => "Linux_32bit.tar.gz",
        ("linux", "aarch64") => "Linux_ARM64.tar.gz",
        ("linux", "arm") => "Linux_ARMv7.tar.gz",
        _ => return None,
    })
}

fn client() -> Result<reqwest::Client, String> {
    crate::modules::net::ensure_crypto_provider();
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .user_agent(concat!("Maurf/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

async fn get(client: &reqwest::Client, url: &str) -> Result<reqwest::Response, String> {
    client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("download failed: {e}"))
}

/// The newest release version, without the leading `v`.
pub async fn latest_version() -> Result<String, String> {
    let client = client()?;
    let body = get(&client, LATEST).await?.bytes().await.map_err(|e| e.to_string())?;
    let json: serde_json::Value = serde_json::from_slice(&body).map_err(|_| "GitHub sent an unexpected release answer".to_string())?;
    let tag = json.get("tag_name").and_then(|t| t.as_str()).unwrap_or_default();
    let version = tag.trim_start_matches('v');
    let plain = !version.is_empty() && version.chars().all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c));
    plain.then(|| version.to_string()).ok_or_else(|| "GitHub sent an unexpected release tag".into())
}

/// The SHA-256 for `file` in a goreleaser checksums list.
pub fn checksum_for(list: &str, file: &str) -> Option<String> {
    list.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let (hash, name) = (parts.next()?, parts.next()?);
        (name.trim_start_matches('*') == file && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()))
            .then(|| hash.to_ascii_lowercase())
    })
}

/// Only the arduino-cli binary is taken out of the archive; nothing else is written.
pub fn extract_binary(archive: &[u8], zip: bool) -> Result<Vec<u8>, String> {
    let is_exe = |path: &Path| path.file_name().is_some_and(|n| n == EXE);
    let mut out = Vec::new();
    if zip {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(archive)).map_err(|e| e.to_string())?;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
            if entry.is_file() && entry.enclosed_name().is_some_and(|p| is_exe(&p)) {
                entry.read_to_end(&mut out).map_err(|e| e.to_string())?;
                return Ok(out);
            }
        }
    } else {
        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
        for entry in tar.entries().map_err(|e| e.to_string())? {
            let mut entry = entry.map_err(|e| e.to_string())?;
            if entry.header().entry_type().is_file() && entry.path().is_ok_and(|p| is_exe(&p)) {
                entry.read_to_end(&mut out).map_err(|e| e.to_string())?;
                return Ok(out);
            }
        }
    }
    Err("the download did not contain arduino-cli".into())
}

/// Downloads `version` into `dir`, reporting `(done, total)` bytes, and
/// returns the installed binary's path once it has run.
pub async fn install(
    dir: &Path,
    version: &str,
    cancel: &AtomicBool,
    progress: impl Fn(u64, Option<u64>),
) -> Result<std::path::PathBuf, String> {
    let suffix = asset_suffix().ok_or("arduino-cli has no release for this computer")?;
    let file = format!("arduino-cli_{version}_{suffix}");
    let client = client()?;
    let sums = get(&client, &format!("{RELEASES}/v{version}/{version}-checksums.txt")).await?.text().await.map_err(|e| e.to_string())?;
    let expected = checksum_for(&sums, &file).ok_or("the release lists no checksum for this computer's download")?;

    let mut resp = get(&client, &format!("{RELEASES}/v{version}/{file}")).await?;
    let total = resp.content_length();
    if total.is_some_and(|t| t > MAX_ARCHIVE) {
        return Err("the download is unexpectedly large".into());
    }
    let mut bytes: Vec<u8> = Vec::with_capacity(total.unwrap_or(0) as usize);
    progress(0, total);
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("download failed: {e}"))? {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        bytes.extend_from_slice(&chunk);
        if bytes.len() as u64 > MAX_ARCHIVE {
            return Err("the download is unexpectedly large".into());
        }
        progress(bytes.len() as u64, total);
    }
    let got = format!("{:x}", Sha256::digest(&bytes));
    if got != expected {
        return Err("the download failed its checksum check; nothing was installed".into());
    }

    let dir = dir.to_path_buf();
    let version = version.to_string();
    crate::modules::fs::blocking(move || {
        let binary = extract_binary(&bytes, suffix.ends_with(".zip"))?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Run the new copy before it replaces the old one.
        let staged = dir.join(if cfg!(windows) { "arduino-cli.new.exe" } else { "arduino-cli.new" });
        std::fs::write(&staged, &binary).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        let ran = arduino::version(&staged);
        if ran.as_deref() != Ok(version.as_str()) {
            let _ = std::fs::remove_file(&staged);
            return Err(format!("the downloaded arduino-cli did not run: {}", ran.err().unwrap_or_else(|| "wrong version".into())));
        }
        let target = dir.join(EXE);
        std::fs::rename(&staged, &target).map_err(|e| {
            let _ = std::fs::remove_file(&staged);
            format!("could not replace arduino-cli (is it still running?): {e}")
        })?;
        Ok(target)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn checksum_lines_match_the_exact_file() {
        let a = "a".repeat(64);
        let b = "B".repeat(64);
        let list = format!("{a}  arduino-cli_1.6.0_Windows_64bit.msi\n{b}  arduino-cli_1.6.0_Windows_64bit.zip\nshort  x.zip\n");
        assert_eq!(checksum_for(&list, "arduino-cli_1.6.0_Windows_64bit.zip"), Some("b".repeat(64)));
        assert_eq!(checksum_for(&list, "arduino-cli_1.6.0_Windows_64bit"), None);
        assert_eq!(checksum_for(&list, "x.zip"), None);
    }

    #[test]
    fn every_desktop_target_has_an_asset() {
        if cfg!(any(windows, target_os = "macos", target_os = "linux")) {
            assert!(asset_suffix().is_some());
        }
    }

    #[test]
    fn only_the_binary_comes_out_of_a_zip() {
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            zip.start_file("LICENSE.txt", opts).unwrap();
            zip.write_all(b"license").unwrap();
            zip.start_file(format!("../{EXE}"), opts).unwrap();
            zip.write_all(b"escape").unwrap();
            zip.start_file(EXE, opts).unwrap();
            zip.write_all(b"binary").unwrap();
            zip.finish().unwrap();
        }
        assert_eq!(extract_binary(buf.get_ref(), true).unwrap(), b"binary");
        assert!(extract_binary(b"not a zip", true).is_err());
    }

    #[test]
    fn only_the_binary_comes_out_of_a_tarball() {
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        for (name, body) in [("LICENSE.txt", &b"license"[..]), (EXE, &b"binary"[..])] {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tar.append_data(&mut header, name, body).unwrap();
        }
        let gz = tar.into_inner().unwrap().finish().unwrap();
        assert_eq!(extract_binary(&gz, false).unwrap(), b"binary");
    }

    /// Real network: `cargo test embedded::install -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn installs_the_real_latest_release() {
        let tmp = tempfile::tempdir().unwrap();
        let version = latest_version().await.unwrap();
        let path = install(tmp.path(), &version, &AtomicBool::new(false), |_, _| {}).await.unwrap();
        assert_eq!(arduino::version(&path).unwrap(), version);
    }
}
