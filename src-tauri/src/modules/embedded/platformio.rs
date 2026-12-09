//! The user's own PlatformIO install. Maurf only finds and runs it, never installs it.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PioInfo {
    pub path: String,
    /// None when `pio` exists but did not answer (a broken install).
    pub version: Option<String>,
}

/// The penv PlatformIO's installer (and the VS Code extension) creates.
fn default_install(core_dir: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    let core = core_dir.or_else(|| home.map(|h| h.join(".platformio")))?;
    let bin = if cfg!(windows) { core.join("penv").join("Scripts").join("pio.exe") } else { core.join("penv").join("bin").join("pio") };
    bin.is_file().then_some(bin)
}

pub fn locate() -> Option<PathBuf> {
    use crate::modules::lsp::env::resolve_binary;
    resolve_binary("pio")
        .or_else(|| resolve_binary("platformio"))
        .or_else(|| default_install(std::env::var_os("PLATFORMIO_CORE_DIR").map(PathBuf::from), dirs::home_dir()))
}

fn version(pio: &Path) -> Option<String> {
    let mut cmd = Command::new(pio);
    cmd.args(["system", "info", "--json-output"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    crate::modules::proc::hide_console(&mut cmd);
    let limits = crate::modules::proc::capture::Limits { stdout: 1 << 20, stderr: 1 << 20, stop_on_stdout_cap: true };
    let out = crate::modules::proc::capture::run(&mut cmd, Duration::from_secs(30), limits).ok()?;
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    json.pointer("/core_version/value").and_then(|v| v.as_str()).map(str::to_string)
}

pub fn info() -> Option<PioInfo> {
    let path = locate()?;
    Some(PioInfo { version: version(&path), path: path.to_string_lossy().into_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_default_penv() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(default_install(None, Some(tmp.path().into())), None);
        let rel = if cfg!(windows) { ".platformio/penv/Scripts/pio.exe" } else { ".platformio/penv/bin/pio" };
        let bin = tmp.path().join(rel);
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, "").unwrap();
        assert_eq!(default_install(None, Some(tmp.path().into())), Some(bin));
        // PLATFORMIO_CORE_DIR replaces ~/.platformio.
        assert_eq!(default_install(Some(tmp.path().join("elsewhere")), Some(tmp.path().into())), None);
    }
}
