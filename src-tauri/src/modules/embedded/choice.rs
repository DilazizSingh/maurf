//! The board (or PlatformIO environment) and port chosen per project. A
//! sketch keeps them in its sketch.yaml (`default_fqbn`, `default_port`), so
//! arduino-cli alone builds it the same way; other projects keep them in
//! Maurf's config folder, with the recently used boards.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const FILE: &str = "embedded-projects.json";
const RECENT: usize = 5;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    /// FQBN for a sketch, environment for PlatformIO.
    pub board: Option<String>,
    pub port: Option<String>,
}

/// The Serial Monitor and Plotter settings of one project.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SerialSettings {
    pub baud: u32,
    /// Sent after each message: "", "\n", "\r" or "\r\n".
    pub ending: String,
    pub timestamps: bool,
    pub hex: bool,
    pub dtr: bool,
    pub rts: bool,
    /// The plotter's time window in seconds.
    pub window: u32,
}

impl Default for SerialSettings {
    fn default() -> Self {
        Self {
            baud: 115_200,
            ending: "\n".into(),
            timestamps: false,
            hex: false,
            dtr: true,
            rts: true,
            window: 10,
        }
    }
}

pub fn valid_baud(baud: u32) -> bool {
    (50..=4_000_000).contains(&baud)
}

/// What is sent after each message: nothing, LF, CR or CR LF.
pub fn valid_ending(ending: &str) -> bool {
    ["", "\n", "\r", "\r\n"].contains(&ending)
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Remembered {
    recent_boards: Vec<String>,
    projects: BTreeMap<String, Choice>,
    serial: BTreeMap<String, SerialSettings>,
    /// Embedded mode (toolbar shown) the user set per open folder; "" is no folder.
    modes: BTreeMap<String, bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChoiceInfo {
    pub board: Option<String>,
    pub port: Option<String>,
    pub recent_boards: Vec<String>,
}

/// A value safe to write as a plain YAML scalar and pass as one argument.
pub fn valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '/' || c == '\\')
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.:/=,-\\".contains(c))
}

/// A top-level `key: value` of a sketch.yaml.
pub fn yaml_key(text: &str, key: &str) -> Option<String> {
    text.lines()
        .find_map(|l| l.strip_prefix(key)?.strip_prefix(':'))
        .map(|v| {
            v.split(" #")
                .next()
                .unwrap_or_default()
                .trim()
                .trim_matches(['"', '\''])
                .to_string()
        })
        .filter(|v| !v.is_empty())
}

/// Sets (or removes) a top-level `key: value` line, keeping every other line as written.
pub fn set_yaml_key(text: &str, key: &str, value: Option<&str>) -> String {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let prefix = format!("{key}:");
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    match (lines.iter().position(|l| l.starts_with(&prefix)), value) {
        (Some(i), Some(v)) => lines[i] = format!("{key}: {v}"),
        (Some(i), None) => {
            lines.remove(i);
        }
        (None, Some(v)) => lines.push(format!("{key}: {v}")),
        (None, None) => {}
    }
    let mut out = lines.join(eol);
    if !out.is_empty() {
        out.push_str(eol);
    }
    out
}

fn remembered(config_dir: &Path) -> Remembered {
    std::fs::read(config_dir.join(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save(config_dir: &Path, r: &Remembered) -> Result<(), String> {
    std::fs::create_dir_all(config_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(r).map_err(|e| e.to_string())?;
    crate::modules::fs::file::write_atomic(&config_dir.join(FILE), &json).map_err(|e| e.to_string())
}

/// `sketch` is the sketch.yaml path for an Arduino sketch, None otherwise.
pub fn get(config_dir: &Path, root: &str, sketch: Option<&Path>) -> ChoiceInfo {
    let r = remembered(config_dir);
    let choice = match sketch {
        Some(yaml) => {
            let text = std::fs::read_to_string(yaml).unwrap_or_default();
            Choice {
                board: yaml_key(&text, "default_fqbn"),
                port: yaml_key(&text, "default_port"),
            }
        }
        None => r.projects.get(root).cloned().unwrap_or_default(),
    };
    ChoiceInfo {
        board: choice.board,
        port: choice.port,
        recent_boards: r.recent_boards,
    }
}

pub fn set(
    config_dir: &Path,
    root: &str,
    sketch: Option<&Path>,
    choice: Choice,
) -> Result<ChoiceInfo, String> {
    for value in [&choice.board, &choice.port].into_iter().flatten() {
        if !valid(value) {
            return Err(format!("Not a valid board or port: {value}"));
        }
    }
    let mut r = remembered(config_dir);
    match sketch {
        Some(yaml) => {
            let old = std::fs::read_to_string(yaml).unwrap_or_default();
            let text = set_yaml_key(&old, "default_fqbn", choice.board.as_deref());
            let text = set_yaml_key(&text, "default_port", choice.port.as_deref());
            if text != old {
                crate::modules::fs::file::write_atomic(yaml, text.as_bytes())
                    .map_err(|e| format!("Could not save sketch.yaml: {e}"))?;
            }
        }
        None => {
            r.projects.insert(root.to_string(), choice.clone());
        }
    }
    // FQBNs (vendor:arch:board) are the recent boards; PlatformIO environments are not.
    if let Some(board) = choice.board.as_ref().filter(|b| sketch.is_some() || b.split(':').count() >= 3) {
        r.recent_boards.retain(|b| b != board);
        r.recent_boards.insert(0, board.clone());
        r.recent_boards.truncate(RECENT);
    }
    save(config_dir, &r)?;
    Ok(ChoiceInfo {
        board: choice.board,
        port: choice.port,
        recent_boards: r.recent_boards,
    })
}

/// The project's serial settings; until saved, `base` (the Settings defaults)
/// with `default_baud` (PlatformIO's monitor_speed) when the project names one.
pub fn serial_get(config_dir: &Path, root: &str, default_baud: Option<u32>, base: SerialSettings) -> SerialSettings {
    remembered(config_dir).serial.remove(root).unwrap_or_else(|| SerialSettings {
        baud: default_baud.filter(|b| valid_baud(*b)).unwrap_or(base.baud),
        ..base
    })
}

/// Whether embedded mode is on for a folder: the user's own choice for it,
/// else on for Arduino and PlatformIO projects when `auto` is set.
pub fn mode_for(stored: Option<bool>, auto: bool, project: Option<&super::EmbeddedProject>) -> bool {
    use super::EmbeddedProject::{Arduino, Platformio};
    stored.unwrap_or(auto && matches!(project, Some(Arduino { .. } | Platformio { .. })))
}

pub fn mode_get(config_dir: &Path, root: &str) -> Option<bool> {
    remembered(config_dir).modes.get(root).copied()
}

pub fn mode_set(config_dir: &Path, root: &str, on: bool) -> Result<(), String> {
    let mut r = remembered(config_dir);
    r.modes.insert(root.to_string(), on);
    save(config_dir, &r)
}

pub fn serial_set(config_dir: &Path, root: &str, settings: SerialSettings) -> Result<(), String> {
    if !valid_baud(settings.baud)
        || !valid_ending(&settings.ending)
        || !(1..=3600).contains(&settings.window)
    {
        return Err("Not valid serial settings.".into());
    }
    let mut r = remembered(config_dir);
    r.serial.insert(root.to_string(), settings);
    save(config_dir, &r)
}

pub fn sketch_yaml(root: &str) -> PathBuf {
    Path::new(root).join("sketch.yaml")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_sketch_yaml_in_place() {
        let text = "profiles:\r\n  uno:\r\n    fqbn: arduino:avr:uno\r\ndefault_fqbn: arduino:avr:nano # old\r\n";
        let out = set_yaml_key(text, "default_fqbn", Some("esp32:esp32:esp32"));
        let out = set_yaml_key(&out, "default_port", Some("COM3"));
        assert_eq!(out, "profiles:\r\n  uno:\r\n    fqbn: arduino:avr:uno\r\ndefault_fqbn: esp32:esp32:esp32\r\ndefault_port: COM3\r\n");
        assert_eq!(
            yaml_key(&out, "default_fqbn").as_deref(),
            Some("esp32:esp32:esp32")
        );
        assert_eq!(
            yaml_key(text, "default_fqbn").as_deref(),
            Some("arduino:avr:nano")
        );
        assert_eq!(yaml_key(&out, "default_port").as_deref(), Some("COM3"));
        // The indented profile fqbn is not the default.
        assert_eq!(yaml_key("profiles:\n  fqbn: x:y:z\n", "fqbn"), None);
        assert_eq!(
            set_yaml_key(&out, "default_port", None)
                .matches("default_port")
                .count(),
            0
        );
        assert_eq!(
            set_yaml_key("", "default_port", Some("/dev/ttyUSB0")),
            "default_port: /dev/ttyUSB0\n"
        );
    }

    #[test]
    fn remembers_serial_settings_per_project() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = tmp.path();
        let base = SerialSettings::default();
        assert_eq!(serial_get(cfg, "C:/a", Some(9600), base.clone()).baud, 9600);
        assert_eq!(serial_get(cfg, "C:/a", Some(7), base.clone()).baud, 115_200);
        let mine = SerialSettings { baud: 74_880, hex: true, ..SerialSettings::default() };
        serial_set(cfg, "C:/a", mine.clone()).unwrap();
        assert_eq!(serial_get(cfg, "C:/a", Some(9600), base.clone()), mine);
        assert_eq!(serial_get(cfg, "C:/b", None, base.clone()), SerialSettings::default());
        // The Settings defaults apply until the project saves its own.
        let defaults = SerialSettings { baud: 9600, ending: "
".into(), timestamps: true, ..SerialSettings::default() };
        assert_eq!(serial_get(cfg, "C:/b", None, defaults.clone()), defaults);
        assert_eq!(serial_get(cfg, "C:/b", Some(57_600), defaults).baud, 57_600);
        let bad = SerialSettings { ending: "x".into(), ..SerialSettings::default() };
        assert!(serial_set(cfg, "C:/a", bad).is_err());
        assert!(serial_set(cfg, "C:/a", SerialSettings { baud: 10, ..SerialSettings::default() }).is_err());
    }

    #[test]
    fn embedded_mode_is_per_folder_and_auto_only_for_firmware_projects() {
        use super::super::EmbeddedProject;
        let tmp = tempfile::tempdir().unwrap();
        let cfg = tmp.path();
        let sketch = EmbeddedProject::Arduino { root: "C:/Blink".into(), sketch: "Blink.ino".into(), sketch_yaml: false };
        let pio = EmbeddedProject::Platformio { root: "C:/fw".into(), environments: vec![], default_envs: vec![] };
        let rust = EmbeddedProject::Rust { root: "C:/rs".into(), target: None, runner: None };
        assert!(mode_for(None, true, Some(&sketch)));
        assert!(mode_for(None, true, Some(&pio)));
        assert!(!mode_for(None, true, Some(&rust)));
        assert!(!mode_for(None, true, None));
        assert!(!mode_for(None, false, Some(&sketch)));
        // The user's choice wins both ways.
        assert!(!mode_for(Some(false), true, Some(&sketch)));
        assert!(mode_for(Some(true), false, None));

        assert_eq!(mode_get(cfg, "C:/web"), None);
        mode_set(cfg, "C:/web", true).unwrap();
        mode_set(cfg, "C:/Blink", false).unwrap();
        assert_eq!(mode_get(cfg, "C:/web"), Some(true));
        assert_eq!(mode_get(cfg, "C:/Blink"), Some(false));
        assert_eq!(mode_get(cfg, "C:/other"), None);
    }

    #[test]
    fn accepts_only_plain_boards_and_ports() {
        for ok in [
            "arduino:avr:uno",
            "esp32:esp32:esp32:PartitionScheme=huge_app,UploadSpeed=921600",
            "COM3",
            "/dev/cu.usbserial-1410",
            "esp32dev",
        ] {
            assert!(valid(ok), "{ok}");
        }
        for bad in ["", "a b", "x\ny", "#x", "-rf", "\"q\"", "a;b"] {
            assert!(!valid(bad), "{bad}");
        }
    }

    #[test]
    fn remembers_per_project_and_recent_boards() {
        let tmp = tempfile::tempdir().unwrap();
        let sketch = tmp.path().join("Blink");
        std::fs::create_dir(&sketch).unwrap();
        let yaml = sketch.join("sketch.yaml");
        let cfg = tmp.path().join("cfg");
        let root = sketch.to_string_lossy().into_owned();
        set(
            &cfg,
            &root,
            Some(&yaml),
            Choice {
                board: Some("arduino:avr:uno".into()),
                port: Some("COM3".into()),
            },
        )
        .unwrap();
        set(
            &cfg,
            &root,
            Some(&yaml),
            Choice {
                board: Some("arduino:avr:nano".into()),
                port: None,
            },
        )
        .unwrap();
        let got = get(&cfg, &root, Some(&yaml));
        assert_eq!(
            (got.board.as_deref(), got.port.as_deref()),
            (Some("arduino:avr:nano"), None)
        );
        assert_eq!(got.recent_boards, ["arduino:avr:nano", "arduino:avr:uno"]);
        assert_eq!(
            std::fs::read_to_string(&yaml).unwrap(),
            "default_fqbn: arduino:avr:nano\n"
        );

        set(
            &cfg,
            "C:/fw",
            None,
            Choice {
                board: Some("esp32dev".into()),
                port: Some("COM5".into()),
            },
        )
        .unwrap();
        assert_eq!(get(&cfg, "C:/fw", None).board.as_deref(), Some("esp32dev"));
        // An environment is not a recent board; a one-file build's FQBN is.
        assert_eq!(get(&cfg, "", None).recent_boards, ["arduino:avr:nano", "arduino:avr:uno"]);
        set(&cfg, "C:/code/main.cpp", None, Choice { board: Some("esp32:esp32:esp32".into()), port: None }).unwrap();
        assert_eq!(get(&cfg, "", None).recent_boards[0], "esp32:esp32:esp32");
        assert!(set(
            &cfg,
            "C:/fw",
            None,
            Choice {
                board: Some("x y".into()),
                port: None
            }
        )
        .is_err());
    }
}
