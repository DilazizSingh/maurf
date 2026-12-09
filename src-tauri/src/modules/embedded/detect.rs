//! Which kind of firmware project a folder is. A handful of stat calls and at
//! most three small file reads, so it can run on every folder open. File
//! contents are never logged: sketches and configs can hold WiFi passwords.

use std::path::Path;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum EmbeddedProject {
    /// `<root>/<root name>.ino`, the Arduino sketch layout.
    Arduino { root: String, sketch: String, sketch_yaml: bool },
    Platformio { root: String, environments: Vec<String>, default_envs: Vec<String> },
    /// A Cargo project built for a microcontroller.
    Rust { root: String, target: Option<String>, runner: Option<String> },
}

/// Config files bigger than this are not configs anyone wrote by hand.
const MAX_CONFIG: u64 = 512 * 1024;

fn read_small(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

pub fn detect(root: &Path) -> Option<EmbeddedProject> {
    let root_str = crate::modules::fs::to_canon(root);
    let ini = root.join("platformio.ini");
    if ini.is_file() {
        let (environments, default_envs) = platformio_envs(&read_small(&ini).unwrap_or_default());
        return Some(EmbeddedProject::Platformio { root: root_str, environments, default_envs });
    }
    if let Some(name) = root.file_name().and_then(|n| n.to_str()) {
        let sketch = root.join(format!("{name}.ino"));
        if sketch.is_file() {
            return Some(EmbeddedProject::Arduino {
                root: root_str,
                sketch: crate::modules::fs::to_canon(&sketch),
                sketch_yaml: root.join("sketch.yaml").is_file(),
            });
        }
    }
    if root.join("Cargo.toml").is_file() {
        let cargo = root.join(".cargo");
        let config = read_small(&cargo.join("config.toml")).or_else(|| read_small(&cargo.join("config")));
        let toolchain = read_small(&root.join("rust-toolchain.toml")).or_else(|| read_small(&root.join("rust-toolchain")));
        let (target, runner) = rust_target(config.as_deref(), toolchain.as_deref());
        if runner.is_some() || target.as_deref().is_some_and(is_embedded_triple) {
            return Some(EmbeddedProject::Rust { root: root_str, target, runner });
        }
    }
    None
}

/// `[env:NAME]` sections in file order and `[platformio] default_envs`.
// shortcut: envs pulled in through `extra_configs` files are not read; parse them when the env selector needs them.
pub(super) fn platformio_envs(text: &str) -> (Vec<String>, Vec<String>) {
    let mut envs: Vec<String> = Vec::new();
    let mut defaults: Vec<String> = Vec::new();
    let mut section = String::new();
    let mut in_defaults = false;
    for raw in text.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with(';') || trimmed.starts_with('#') {
            continue;
        }
        // Inline comments need whitespace before the `;`.
        let line = trimmed.find(" ;").or_else(|| trimmed.find("\t;")).map_or(trimmed, |i| trimmed[..i].trim_end());
        let continuation = raw.starts_with([' ', '\t']);
        if !continuation && line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_string();
            in_defaults = false;
            if let Some(name) = section.strip_prefix("env:").map(str::trim) {
                if !name.is_empty() && !envs.iter().any(|e| e == name) {
                    envs.push(name.to_string());
                }
            }
            continue;
        }
        if section != "platformio" {
            continue;
        }
        let value = if continuation {
            if !in_defaults {
                continue;
            }
            line
        } else {
            let Some((key, value)) = line.split_once('=') else { continue };
            in_defaults = key.trim() == "default_envs";
            if !in_defaults {
                continue;
            }
            value
        };
        for name in value.split([',', ' ', '\t']).map(str::trim).filter(|s| !s.is_empty()) {
            if !defaults.iter().any(|d| d == name) {
                defaults.push(name.to_string());
            }
        }
    }
    (envs, defaults)
}

/// Bare-metal and ESP triples; hosted ones such as `x86_64-unknown-linux-gnu` are not.
fn is_embedded_triple(t: &str) -> bool {
    ["thumbv", "riscv32", "xtensa-", "avr-", "msp430-"].iter().any(|p| t.starts_with(p))
        || t.contains("-none")
        || t.ends_with("-espidf")
}

fn runner_kind(runner: &toml::Value) -> Option<String> {
    let text = match runner {
        toml::Value::String(s) => s.clone(),
        toml::Value::Array(parts) => parts.iter().filter_map(|p| p.as_str()).collect::<Vec<_>>().join(" "),
        _ => return None,
    };
    ["espflash", "probe-rs"].iter().find(|tool| text.contains(*tool)).map(|t| t.to_string())
}

fn first_str(value: &toml::Value) -> Option<String> {
    match value {
        toml::Value::String(s) => Some(s.clone()),
        toml::Value::Array(items) => items.iter().find_map(|i| i.as_str()).map(str::to_string),
        _ => None,
    }
}

/// The build target and flashing tool from `.cargo/config.toml`, falling back
/// to an embedded target listed in `rust-toolchain.toml`.
fn rust_target(config: Option<&str>, toolchain: Option<&str>) -> (Option<String>, Option<String>) {
    let mut target = None;
    let mut runner = None;
    if let Some(table) = config.and_then(|c| c.parse::<toml::Table>().ok()) {
        target = table.get("build").and_then(|b| b.get("target")).and_then(first_str);
        if let Some(targets) = table.get("target").and_then(|t| t.as_table()) {
            for (triple, section) in targets {
                if let Some(kind) = section.get("runner").and_then(runner_kind) {
                    runner.get_or_insert(kind);
                }
                if target.is_none() && is_embedded_triple(triple) {
                    target = Some(triple.clone());
                }
            }
        }
    }
    if target.is_none() {
        if let Some(table) = toolchain.and_then(|c| c.parse::<toml::Table>().ok()) {
            target = table
                .get("toolchain")
                .and_then(|t| t.get("targets"))
                .and_then(|t| t.as_array())
                .and_then(|items| items.iter().filter_map(|i| i.as_str()).find(|t| is_embedded_triple(t)))
                .map(str::to_string);
        }
    }
    (target, runner)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn arduino_sketch_needs_the_folder_name() {
        let tmp = dir();
        let root = tmp.path().join("Blink");
        write(&root, "Blink.ino", "void setup(){}");
        match detect(&root) {
            Some(EmbeddedProject::Arduino { sketch, sketch_yaml, .. }) => {
                assert!(sketch.ends_with("Blink.ino"));
                assert!(!sketch_yaml);
            }
            other => panic!("{other:?}"),
        }
        write(&root, "sketch.yaml", "default_fqbn: arduino:avr:uno");
        assert!(matches!(detect(&root), Some(EmbeddedProject::Arduino { sketch_yaml: true, .. })));

        let other = tmp.path().join("Other");
        write(&other, "Blink.ino", "");
        assert_eq!(detect(&other), None);
    }

    #[test]
    fn platformio_wins_and_lists_envs() {
        let tmp = dir();
        let root = tmp.path().join("Blink");
        write(&root, "Blink.ino", "");
        write(
            &root,
            "platformio.ini",
            "; comment\n[platformio]\ndefault_envs = uno, esp32dev ; inline\n  nodemcu\nsrc_dir = src\n\n[env]\nframework = arduino\n\n[env:uno]\nplatform = atmelavr\nbuild_flags = -DWIFI_PASS=\"secret\"\n\n[env:esp32dev]\nboard = esp32dev\n# [env:commented]\n[env:nodemcu]\n",
        );
        match detect(&root) {
            Some(EmbeddedProject::Platformio { environments, default_envs, .. }) => {
                assert_eq!(environments, ["uno", "esp32dev", "nodemcu"]);
                assert_eq!(default_envs, ["uno", "esp32dev", "nodemcu"]);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn embedded_rust_needs_a_target_or_flasher() {
        let tmp = dir();
        let root = tmp.path().join("fw");
        write(&root, "Cargo.toml", "[package]\nname='fw'");
        assert_eq!(detect(&root), None);

        write(&root, ".cargo/config.toml", "[build]\ntarget = \"x86_64-unknown-linux-gnu\"\n");
        assert_eq!(detect(&root), None);

        write(&root, ".cargo/config.toml", "[build]\ntarget = \"thumbv7em-none-eabihf\"\n[target.'cfg(all(target_arch = \"arm\", target_os = \"none\"))']\nrunner = \"probe-rs run --chip STM32F411CEUx\"\n");
        assert_eq!(
            detect(&root),
            Some(EmbeddedProject::Rust {
                root: crate::modules::fs::to_canon(&root),
                target: Some("thumbv7em-none-eabihf".into()),
                runner: Some("probe-rs".into()),
            })
        );

        write(&root, ".cargo/config.toml", "[target.riscv32imc-unknown-none-elf]\nrunner = [\"espflash\", \"flash\", \"--monitor\"]\n");
        assert!(matches!(
            detect(&root),
            Some(EmbeddedProject::Rust { target: Some(t), runner: Some(r), .. }) if t == "riscv32imc-unknown-none-elf" && r == "espflash"
        ));

        std::fs::remove_dir_all(root.join(".cargo")).unwrap();
        write(&root, "rust-toolchain.toml", "[toolchain]\nchannel = \"stable\"\ntargets = [\"wasm32-unknown-unknown\", \"thumbv6m-none-eabi\"]\n");
        assert!(matches!(detect(&root), Some(EmbeddedProject::Rust { target: Some(t), runner: None, .. }) if t == "thumbv6m-none-eabi"));
    }

    #[test]
    fn plain_folders_are_not_embedded() {
        let tmp = dir();
        write(tmp.path(), "package.json", "{}");
        assert_eq!(detect(tmp.path()), None);
    }

    #[test]
    fn serializes_as_a_tagged_union() {
        let p = EmbeddedProject::Platformio { root: "/p".into(), environments: vec!["uno".into()], default_envs: vec![] };
        assert_eq!(
            serde_json::to_value(&p).unwrap(),
            serde_json::json!({"kind": "platformio", "root": "/p", "environments": ["uno"], "defaultEnvs": []})
        );
    }
}
