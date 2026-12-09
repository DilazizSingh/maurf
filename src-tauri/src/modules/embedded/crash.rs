//! ESP crash decoding: spots ESP32 and ESP8266 crash dumps in serial output and
//! turns their code addresses into function, file and line with `addr2line`
//! from the board's own toolchain and the ELF file of the last build.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::modules::proc::capture::{self, Limits};

/// A dump longer than this ended without the line that closes it.
const MAX_DUMP_LINES: usize = 400;
/// Lines after the backtrace that may still belong to the dump (the ELF hash).
const TAIL_LINES: usize = 3;
const MAX_ADDRESSES: usize = 64;
const META_FILE: &str = "maurf-elf.json";

const NO_ELF: &str = "Can't decode this crash: there is no build of this project yet. Verify or Upload, reproduce the crash, and it will be decoded here.";
const OTHER_FIRMWARE: &str = "Can't decode this crash: the board runs different firmware than the last build here. Upload the current code and reproduce the crash.";
const CHANGED: &str = "Can't decode this crash reliably: the code changed since the last build, so file and line numbers would be off. Upload again and reproduce the crash.";
const NO_TOOL: &str = "Can't decode this crash: addr2line was not found in the board's toolchain. Reinstall the board's core or platform.";
const RUST: &str = "Crash decoding works for Arduino sketches and PlatformIO projects. For Rust firmware, espflash's monitor decodes backtraces.";

/// Where a build left its firmware, recorded when the build succeeds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ElfMeta {
    pub elf: PathBuf,
    pub addr2line: Option<PathBuf>,
    /// `build::fingerprint` of the sources the ELF was built from.
    pub fingerprint: u64,
    /// The board (FQBN) or environment, part of the fingerprint.
    pub board: String,
}

pub fn save_meta(build_dir: &Path, meta: &ElfMeta) {
    if let Ok(json) = serde_json::to_vec_pretty(meta) {
        let _ = std::fs::create_dir_all(build_dir);
        let _ = crate::modules::fs::file::write_atomic(&build_dir.join(META_FILE), &json);
    }
}

pub fn load_meta(build_dir: &Path) -> Option<ElfMeta> {
    serde_json::from_slice(&std::fs::read(build_dir.join(META_FILE)).ok()?).ok()
}

fn exe(name: String) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name
    }
}

/// The toolchain's addr2line from arduino-cli's build properties:
/// `compiler.path` plus the compiler's prefix (`xtensa-esp32-elf-`, `avr-`).
pub fn arduino_addr2line(properties: &[&str]) -> Option<PathBuf> {
    let get = |key: &str| {
        properties
            .iter()
            .find_map(|p| p.strip_prefix(key)?.strip_prefix('='))
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let dir = get("compiler.path")?;
    let prefix = get("compiler.prefix").map(str::to_string).or_else(|| {
        let cmd = get("compiler.c.cmd")?;
        Some(cmd.strip_suffix("gcc")?.to_string())
    })?;
    let tool = Path::new(dir).join(exe(format!("{prefix}addr2line")));
    tool.is_file().then_some(tool)
}

/// The ELF's CPU, from its header: Xtensa (94), RISC-V (243), AVR (83), ARM (40).
fn elf_machine(elf: &Path) -> Option<u16> {
    use std::io::Read;
    let mut head = [0u8; 20];
    std::fs::File::open(elf).ok()?.read_exact(&mut head).ok()?;
    (head[..4] == *b"\x7fELF").then(|| u16::from_le_bytes([head[18], head[19]]))
}

/// addr2line from PlatformIO's toolchain packages, for the ELF's CPU.
pub fn pio_addr2line(elf: &Path, esp8266: bool) -> Option<PathBuf> {
    let prefix = match elf_machine(elf)? {
        94 => "xtensa-",
        243 => "riscv32-",
        83 => "avr-",
        40 => "arm-none-eabi-",
        _ => return None,
    };
    let core = std::env::var_os("PLATFORMIO_CORE_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".platformio")))?;
    let mut found: Vec<PathBuf> = std::fs::read_dir(core.join("packages"))
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|pkg| std::fs::read_dir(pkg.path().join("bin")).ok())
        .flatten()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
                n.starts_with(prefix) && n.trim_end_matches(".exe").ends_with("-addr2line")
            })
        })
        .collect();
    // Line lookup reads DWARF, which any Xtensa addr2line does; prefer the matching core anyway.
    found.sort_by_key(|p| p.to_string_lossy().contains("lx106") != esp8266);
    found.into_iter().next()
}

// ---------------------------------------------------------------- detection

/// A finished crash dump: the code addresses in it and where it ended.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    /// The last line of the dump; the decoded trace shows under it.
    pub after: u64,
    pub addresses: Vec<u64>,
    /// "ELF file SHA256" an ESP32 prints: the start of its firmware's hash.
    pub elf_sha: Option<String>,
}

#[derive(Debug)]
struct Dump {
    lines: Vec<String>,
    last: u64,
    /// Lines left after the backtrace before the dump counts as done.
    tail: Option<usize>,
    esp8266: bool,
}

/// Watches lines for a crash dump and reports it once it is complete.
#[derive(Debug, Default)]
pub struct Detector {
    dump: Option<Dump>,
}

static HEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b0x([0-9a-fA-F]{8})\b").expect("hex"));
static STACK_WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(4[0-9a-fA-F]{7})\b").expect("stack word"));
static ELF_SHA: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"ELF file SHA256:\s*([0-9a-fA-F]{8,64})").expect("elf sha"));

fn starts_esp32(line: &str) -> bool {
    line.contains("Guru Meditation Error")
        || line.contains("abort() was called at PC")
        || line.starts_with("assert failed:")
        || line.contains("***ERROR*** A stack overflow")
}

fn starts_esp8266(line: &str) -> bool {
    line.contains("CUT HERE FOR EXCEPTION DECODER")
        || line.starts_with("Exception (")
        || line.contains(">>>stack>>>")
        || line.starts_with("Soft WDT reset")
}

/// A boot banner: the board restarted, so any dump in progress is over.
fn is_boot(line: &str) -> bool {
    line.starts_with("rst:0x") || line.starts_with("ets ") || line.starts_with("ESP-ROM:") || line.starts_with("Rebooting...")
}

impl Detector {
    pub fn push(&mut self, seq: u64, line: &str) -> Option<Report> {
        let line = line.trim_end();
        let Some(dump) = self.dump.as_ref() else {
            let esp8266 = starts_esp8266(line);
            if esp8266 || starts_esp32(line) || line.starts_with("Backtrace:") {
                self.dump = Some(Dump { lines: Vec::new(), last: seq, tail: None, esp8266 });
                return self.take_line(seq, line);
            }
            return None;
        };
        if is_boot(line) {
            return self.finish();
        }
        if !dump.esp8266 && starts_esp32(line) && dump.tail.is_some() {
            // A second crash right after the first: report the first.
            let report = self.finish();
            self.dump = Some(Dump { lines: Vec::new(), last: seq, tail: None, esp8266: false });
            let _ = self.take_line(seq, line);
            return report;
        }
        self.take_line(seq, line)
    }

    fn take_line(&mut self, seq: u64, line: &str) -> Option<Report> {
        let dump = self.dump.as_mut()?;
        dump.lines.push(line.to_string());
        let done = if dump.esp8266 {
            dump.last = seq;
            line.contains("<<<stack<<<")
        } else if line.contains("ELF file SHA256:") {
            dump.last = seq;
            true
        } else {
            // After the backtrace, only the ELF hash still belongs to the dump.
            if line.starts_with("Backtrace:") {
                dump.last = seq;
                dump.tail = Some(TAIL_LINES);
            } else if let Some(left) = dump.tail.as_mut() {
                *left -= usize::from(!line.is_empty());
            } else {
                dump.last = seq;
            }
            dump.tail == Some(0)
        };
        if done || dump.lines.len() >= MAX_DUMP_LINES {
            return self.finish();
        }
        None
    }

    /// Reports a dump that stopped without its closing line (the board hung).
    pub fn finish(&mut self) -> Option<Report> {
        let dump = self.dump.take()?;
        let addresses = if dump.esp8266 { esp8266_addresses(&dump.lines) } else { esp32_addresses(&dump.lines) };
        let elf_sha = dump.lines.iter().find_map(|l| Some(ELF_SHA.captures(l)?[1].to_lowercase()));
        (!addresses.is_empty()).then_some(Report { after: dump.last, addresses, elf_sha })
    }

    pub fn active(&self) -> bool {
        self.dump.is_some()
    }
}

fn push_unique(out: &mut Vec<u64>, addr: u64) {
    if out.len() < MAX_ADDRESSES && !out.contains(&addr) {
        out.push(addr);
    }
}

/// ESP32 code lives at 0x4000_0000 and up (IRAM, flash, ROM); data below.
fn esp32_code(addr: u64) -> bool {
    (0x4000_0000..0x5000_0000).contains(&addr)
}

/// The faulting PC, the abort site and the backtrace PCs (Xtensa), or MEPC
/// and RA (RISC-V chips such as the ESP32-C3).
fn esp32_addresses(lines: &[String]) -> Vec<u64> {
    let mut out = Vec::new();
    for line in lines {
        let found: Vec<u64> = if let Some(rest) = line.strip_prefix("Backtrace:") {
            // `PC:SP` pairs; the stack pointer is not code.
            rest.split_whitespace()
                .filter_map(|pair| u64::from_str_radix(pair.split(':').next()?.trim_start_matches("0x"), 16).ok())
                .collect()
        } else if line.starts_with("PC ") || line.starts_with("MEPC ") || line.contains("abort() was called at PC") {
            let wanted = ["PC", "MEPC", "RA"];
            let mut picked = Vec::new();
            let mut words = line.split_whitespace().peekable();
            while let Some(word) = words.next() {
                if wanted.contains(&word) {
                    while let Some(&next) = words.peek() {
                        if next == ":" {
                            words.next();
                            continue;
                        }
                        if let Some(addr) = HEX.captures(next).and_then(|c| u64::from_str_radix(&c[1], 16).ok()) {
                            picked.push(addr);
                        }
                        break;
                    }
                }
            }
            picked
        } else {
            Vec::new()
        };
        for addr in found.into_iter().filter(|a| esp32_code(*a)) {
            push_unique(&mut out, addr);
        }
    }
    out
}

/// ESP8266 code: IRAM at 0x4010_0000 and flash at 0x4020_0000 (ROM below is not in the ELF).
fn esp8266_code(addr: u64) -> bool {
    (0x4010_0000..0x4030_0000).contains(&addr)
}

/// epc1-3 of the exception, then every code address found on the stack.
fn esp8266_addresses(lines: &[String]) -> Vec<u64> {
    let mut out = Vec::new();
    let mut in_stack = false;
    for line in lines {
        if line.contains(">>>stack>>>") {
            in_stack = true;
            continue;
        }
        if line.contains("<<<stack<<<") {
            in_stack = false;
            continue;
        }
        if line.starts_with("epc1=") {
            for part in line.split_whitespace().filter(|p| p.starts_with("epc")) {
                if let Some(addr) = part.split_once('=').and_then(|(_, v)| u64::from_str_radix(v.trim_start_matches("0x"), 16).ok()) {
                    if esp8266_code(addr) {
                        push_unique(&mut out, addr);
                    }
                }
            }
        } else if in_stack {
            // `3ffffe30:  3fffdad0 00000000 3ffee7f4 40201043`: skip the address column.
            let words = line.split_once(':').map_or("", |(_, w)| w);
            for c in STACK_WORD.captures_iter(words) {
                if let Ok(addr) = u64::from_str_radix(&c[1], 16) {
                    if esp8266_code(addr) {
                        push_unique(&mut out, addr);
                    }
                }
            }
        }
    }
    out
}

// ---------------------------------------------------------------- decoding

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub address: String,
    pub function: Option<String>,
    pub file: Option<String>,
    pub line: Option<u32>,
    /// Inlined into the frame above it.
    pub inlined: bool,
}

/// A decoded crash, shown under its last line in the monitor.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Crash {
    pub after: u64,
    pub frames: Vec<Frame>,
    /// Why there are no frames, or what to keep in mind about them.
    pub note: Option<String>,
}

/// `func at file:line`, `?? ??:0`, `file:line (discriminator 2)`.
fn location(text: &str) -> (Option<String>, Option<String>, Option<u32>) {
    let (function, place) = match text.rsplit_once(" at ") {
        Some((f, p)) => (Some(f.trim()), p.trim()),
        None => (None, text.trim()),
    };
    let place = place.split(" (discriminator").next().unwrap_or(place);
    let (file, line) = match place.rsplit_once(':') {
        Some((file, line)) => (file, line.trim().parse::<u32>().ok().filter(|l| *l > 0)),
        None => (place, None),
    };
    let known = |s: &str| (!s.starts_with("??") && !s.is_empty()).then(|| s.to_string());
    (function.and_then(known), known(file), line.filter(|_| known(file).is_some()))
}

/// `addr2line -pfiaC` output: one `0xADDR: func at file:line` per address,
/// each followed by ` (inlined by) func at file:line` lines.
pub fn parse_addr2line(out: &str) -> Vec<Frame> {
    let mut frames = Vec::new();
    for line in out.lines() {
        let (address, rest, inlined) = if let Some(rest) = line.trim_start().strip_prefix("(inlined by)") {
            let Some(address) = frames.last().map(|f: &Frame| f.address.clone()) else { continue };
            (address, rest, true)
        } else if let Some((addr, rest)) = line.split_once(": ").filter(|(a, _)| a.starts_with("0x")) {
            (addr.to_string(), rest, false)
        } else {
            continue;
        };
        let (function, file, line) = location(rest);
        frames.push(Frame { address, function, file, line, inlined });
    }
    frames
}

fn run_addr2line(tool: &Path, elf: &Path, addresses: &[u64]) -> Result<Vec<Frame>, String> {
    let mut cmd = Command::new(tool);
    cmd.arg("-pfiaC").arg("-e").arg(elf);
    cmd.args(addresses.iter().map(|a| format!("0x{a:08x}")));
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    crate::modules::proc::hide_console(&mut cmd);
    let limits = Limits { stdout: 1 << 20, stderr: 64 << 10, stop_on_stdout_cap: true };
    let out = capture::run(&mut cmd, Duration::from_secs(30), limits).map_err(|e| format!("Could not run addr2line: {e}"))?;
    if out.exit_code != Some(0) {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("addr2line failed: {}", err.lines().next().unwrap_or("no output")));
    }
    Ok(parse_addr2line(&String::from_utf8_lossy(&out.stdout)))
}

fn sha256_hex(path: &Path) -> Option<String> {
    use sha2::Digest;
    let bytes = std::fs::read(path).ok()?;
    Some(sha2::Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect())
}

/// The last build of the open project, to decode a crash with.
pub struct Build {
    pub meta: Option<ElfMeta>,
    /// The sources' fingerprint now, for a board; only computed when needed.
    pub fingerprint: Box<dyn Fn(&str) -> u64 + Send>,
    pub rust: bool,
}

/// Decodes a crash, or says why it can't be decoded without guessing.
pub fn decode(report: &Report, build: Build) -> Crash {
    let note = |text: &str| Crash { after: report.after, frames: Vec::new(), note: Some(text.into()) };
    if build.rust {
        return note(RUST);
    }
    let Some(meta) = build.meta.filter(|m| m.elf.is_file()) else {
        return note(NO_ELF);
    };
    // The ESP32 prints the start of its firmware's ELF hash: the surest check.
    if let Some(sha) = report.elf_sha.as_deref().filter(|s| s.chars().any(|c| c != '0')) {
        if !sha256_hex(&meta.elf).is_some_and(|h| h.starts_with(sha)) {
            return note(OTHER_FIRMWARE);
        }
    }
    // shortcut: an ESP8266 prints no hash, so older firmware still on the board decodes against this build.
    if (build.fingerprint)(&meta.board) != meta.fingerprint {
        return note(CHANGED);
    }
    let Some(tool) = meta.addr2line.filter(|t| t.is_file()) else {
        return note(NO_TOOL);
    };
    match run_addr2line(&tool, &meta.elf, &report.addresses) {
        Ok(frames) if !frames.is_empty() => Crash { after: report.after, frames, note: None },
        Ok(_) => note("addr2line found none of these addresses in the build."),
        Err(e) => note(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(text: &str) -> Vec<Report> {
        let mut d = Detector::default();
        let mut out: Vec<Report> = text.lines().enumerate().filter_map(|(i, l)| d.push(i as u64, l)).collect();
        out.extend(d.finish());
        out
    }

    const ESP32: &str = "starting
Guru Meditation Error: Core  1 panic'ed (StoreProhibited). Exception was unhandled.

Core  1 register dump:
PC      : 0x400d15f1  PS      : 0x00060630  A0      : 0x800d1607  A1      : 0x3ffb2260
A2      : 0x0000002a  A3      : 0x00000000  A4      : 0x00000000  A5      : 0x00000000
EXCVADDR: 0x00000000  LBEG    : 0x40086111  LEND    : 0x40086121  LCOUNT  : 0xfffffffc


Backtrace: 0x400d15ee:0x3ffb2260 0x400d1604:0x3ffb2280 0x400d3a5d:0x3ffb22a0 0x40088e15:0x3ffb22c0




ELF file SHA256: 891bde184f3fe1f2

Rebooting...
ets Jul 29 2019 12:21:46
";

    #[test]
    fn finds_an_esp32_panic() {
        let reports = feed(ESP32);
        assert_eq!(reports.len(), 1);
        let r = &reports[0];
        assert_eq!(r.after, 14, "under the ELF hash line");
        assert_eq!(r.addresses, [0x400d15f1, 0x400d15ee, 0x400d1604, 0x400d3a5d, 0x40088e15]);
        assert_eq!(r.elf_sha.as_deref(), Some("891bde184f3fe1f2"));
    }

    #[test]
    fn finds_abort_and_riscv_and_esp8266_dumps() {
        let abort = "abort() was called at PC 0x400d2c3b on core 1\n\nBacktrace: 0x40083a1d:0x3ffb1e60 0x4008b8f5:0x3ffb1e80 |<-CORRUPTED\n\n\n\nhello\n";
        let r = feed(abort);
        assert_eq!(r[0].addresses, [0x400d2c3b, 0x40083a1d, 0x4008b8f5]);
        assert_eq!(r[0].after, 2, "under the backtrace, not the output after it");

        let riscv = "Guru Meditation Error: Core  0 panic'ed (Store access fault). Exception was unhandled.\n\nCore  0 register dump:\nMEPC    : 0x42000a5e  RA      : 0x42000a52  SP      : 0x3fc98d60  GP      : 0x3fc8d800\nA0      : 0x00000000\n\nStack memory:\n3fc98d60: 0xa5a5a5a5 0x42000a52\n\nELF file SHA256: 0000000000000000\n\nRebooting...\n";
        let r = feed(riscv);
        assert_eq!(r[0].addresses, [0x42000a5e, 0x42000a52]);
        assert_eq!(r[0].elf_sha.as_deref(), Some("0000000000000000"));

        let esp8266 = "\n--------------- CUT HERE FOR EXCEPTION DECODER ---------------\n\nException (28):\nepc1=0x40201043 epc2=0x00000000 epc3=0x00000000 excvaddr=0x00000000 depc=0x00000000\n\n>>>stack>>>\n\nctx: cont\nsp: 3ffffe20 end: 3fffffc0 offset: 0190\n3fffffb0:  3fffdad0 00000000 3ffee7f4 40201068  \n3fffffc0:  feefeffe feefeffe 3ffe85d8 40100c01  \n<<<stack<<<\n\n--------------- CUT HERE FOR EXCEPTION DECODER ---------------\n";
        let r = feed(esp8266);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].addresses, [0x40201043, 0x40201068, 0x40100c01]);
        assert_eq!(r[0].elf_sha, None);

        assert!(feed("Backtrace: 0x3ffb0000:0x3ffb1e60\nok\n").is_empty(), "no code addresses, nothing to decode");
        assert!(feed("all good\nvalue: 0x400d15f1\n").is_empty());
    }

    #[test]
    fn reads_addr2line_output() {
        let out = "0x400d15f1: crash(int) at C:\\Users\\me\\Crash/Crash.ino:4\n0x400d1604: loop() at C:\\Users\\me\\Crash/Crash.ino:13 (discriminator 1)\n (inlined by) helper() at /src/a.h:7\n0x40088e15: ?? ??:0\n0x400d3a5d: loopTask(void*) at /home/u/main.cpp:?\n";
        let frames = parse_addr2line(out);
        assert_eq!(frames.len(), 5);
        assert_eq!(frames[0].function.as_deref(), Some("crash(int)"));
        assert_eq!(frames[0].file.as_deref(), Some("C:\\Users\\me\\Crash/Crash.ino"));
        assert_eq!(frames[0].line, Some(4));
        assert_eq!((frames[1].line, frames[2].inlined, frames[2].address.as_str()), (Some(13), true, "0x400d1604"));
        assert_eq!((frames[3].function.clone(), frames[3].file.clone()), (None, None));
        assert_eq!((frames[4].file.as_deref(), frames[4].line), (Some("/home/u/main.cpp"), None));
    }

    #[test]
    fn finds_addr2line_from_build_properties() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        std::fs::write(bin.join(exe("avr-addr2line".into())), "").unwrap();
        let path = format!("compiler.path={}/", bin.display());
        assert_eq!(arduino_addr2line(&[&path, "compiler.c.cmd=avr-gcc"]), Some(bin.join(exe("avr-addr2line".into()))));
        assert_eq!(arduino_addr2line(&[&path, "compiler.prefix=xtensa-esp32-elf-"]), None);
        assert_eq!(arduino_addr2line(&["compiler.c.cmd=avr-gcc"]), None);
    }

    #[test]
    fn refuses_to_guess_with_a_stale_or_missing_build() {
        let tmp = tempfile::tempdir().unwrap();
        let elf = tmp.path().join("fw.elf");
        std::fs::write(&elf, b"\x7fELF firmware").unwrap();
        let report = Report { after: 9, addresses: vec![0x400d15f1], elf_sha: None };
        let meta = ElfMeta { elf: elf.clone(), addr2line: None, fingerprint: 7, board: "b".into() };
        let build = |meta: Option<ElfMeta>, now: u64| Build { meta, fingerprint: Box::new(move |_| now), rust: false };
        assert_eq!(decode(&report, build(None, 7)).note.as_deref(), Some(NO_ELF));
        assert_eq!(decode(&report, build(Some(meta.clone()), 8)).note.as_deref(), Some(CHANGED));
        assert_eq!(decode(&report, build(Some(meta.clone()), 7)).note.as_deref(), Some(NO_TOOL));
        let other = Report { elf_sha: Some("0123456789abcdef".into()), ..report.clone() };
        assert_eq!(decode(&other, build(Some(meta.clone()), 7)).note.as_deref(), Some(OTHER_FIRMWARE));
        let same = Report { elf_sha: Some(sha256_hex(&elf).unwrap()[..16].to_string()), ..report.clone() };
        assert_eq!(decode(&same, build(Some(meta), 7)).note.as_deref(), Some(NO_TOOL));
        assert_eq!(decode(&report, Build { meta: None, fingerprint: Box::new(|_| 0), rust: true }).note.as_deref(), Some(RUST));
        save_meta(tmp.path(), &ElfMeta { elf, addr2line: None, fingerprint: 1, board: "x".into() });
        assert_eq!(load_meta(tmp.path()).map(|m| m.fingerprint), Some(1));
    }

    /// Decodes a synthetic dump against a real ESP32 build:
    /// MAURF_TEST_ESP_ELF=<Crash.ino.elf> MAURF_TEST_ADDR2LINE=<xtensa-esp32-elf-addr2line>
    /// MAURF_TEST_CRASH_PC=<an address in crash(), inlined into loop()> cargo test decodes_a_real_esp32_build -- --ignored
    #[test]
    #[ignore]
    fn decodes_a_real_esp32_build() {
        let elf = PathBuf::from(std::env::var("MAURF_TEST_ESP_ELF").unwrap());
        let tool = PathBuf::from(std::env::var("MAURF_TEST_ADDR2LINE").unwrap());
        let pc = std::env::var("MAURF_TEST_CRASH_PC").unwrap();
        let sha = sha256_hex(&elf).unwrap()[..16].to_string();
        let dump = ESP32.replace("0x400d15f1", &pc).replace("891bde184f3fe1f2", &sha);
        let report = feed(&dump).remove(0);
        let meta = ElfMeta { elf, addr2line: Some(tool), fingerprint: 1, board: "esp32".into() };
        let crash = decode(&report, Build { meta: Some(meta), fingerprint: Box::new(|_| 1), rust: false });
        assert_eq!(crash.note, None);
        let first = &crash.frames[0];
        assert!(first.function.as_deref().unwrap().starts_with("crash"), "{crash:?}");
        assert!(first.file.as_deref().unwrap().ends_with("Crash.ino"), "{crash:?}");
        assert_eq!(first.line, Some(4));
    }
}
