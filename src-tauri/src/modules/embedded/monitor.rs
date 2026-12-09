//! What the Serial Monitor makes of the bytes a board sends: lines, text that
//! is safe to show, numbers for the Serial Plotter, and a bounded log. No I/O
//! here, so recorded and simulated serial data test it directly.

use std::collections::VecDeque;
use std::fmt::Write as _;

use serde::Serialize;

use crate::modules::shell::diagnose::strip_ansi;

/// Longer lines are cut: binary data or a wrong baud rate rarely sends newlines.
pub const MAX_LINE: usize = 4096;
const MAX_LOG_LINES: usize = 20_000;
const MAX_LOG_BYTES: usize = 4 << 20;
const MAX_SAMPLES: usize = 100_000;
/// More values than this on one line is data, not a few signals to plot.
const MAX_VALUES: usize = 16;
const MAX_LABEL: usize = 40;

/// A line as it arrived: its bytes (line ending included) and when it began.
#[derive(Debug, Clone, PartialEq)]
pub struct Raw {
    /// Milliseconds since the Unix epoch.
    pub t: u64,
    pub bytes: Vec<u8>,
}

/// Cuts a byte stream into lines at LF, CRLF or a lone CR.
#[derive(Debug, Default)]
pub struct Splitter {
    cur: Vec<u8>,
    t: u64,
}

impl Splitter {
    pub fn push(&mut self, bytes: &[u8], now: u64, out: &mut Vec<Raw>) {
        for &b in bytes {
            // A CR that no LF follows ends its line (CR-only line endings).
            if self.cur.last() == Some(&b'\r') && b != b'\n' {
                self.finish(out);
            }
            if self.cur.is_empty() {
                self.t = now;
            }
            self.cur.push(b);
            if b == b'\n' || self.cur.len() >= MAX_LINE {
                self.finish(out);
            }
        }
    }

    fn finish(&mut self, out: &mut Vec<Raw>) {
        out.push(Raw {
            t: self.t,
            bytes: std::mem::take(&mut self.cur),
        });
    }

    /// The line still arriving (a prompt, or output without a newline yet).
    pub fn partial(&self) -> Option<Raw> {
        (!self.cur.is_empty()).then(|| Raw {
            t: self.t,
            bytes: self.cur.clone(),
        })
    }
}

/// A line made safe to show: invalid UTF-8 becomes U+FFFD, terminal colour
/// codes are dropped, and control or text-direction characters become visible
/// symbols, so no byte can break or reorder the view.
pub fn text(bytes: &[u8]) -> String {
    let body = bytes.strip_suffix(b"\n").unwrap_or(bytes);
    let body = body.strip_suffix(b"\r").unwrap_or(body);
    let lossy = String::from_utf8_lossy(body);
    strip_ansi(&lossy)
        .chars()
        .map(|c| match c {
            '\t' => c,
            '\0'..='\u{1f}' => char::from_u32(0x2400 + c as u32).unwrap_or('\u{fffd}'),
            '\u{7f}' => '\u{2421}',
            '\u{80}'..='\u{9f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => '\u{fffd}',
            _ => c,
        })
        .collect()
}

/// `48 65 6C 6C 6F 0D 0A`: every byte, line ending included.
pub fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 3);
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let _ = write!(out, "{b:02X}");
    }
    out
}

/// A line as the UI shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shown {
    pub seq: u64,
    pub t: u64,
    pub text: String,
}

/// Values the Serial Plotter draws, with when their line arrived.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Sample {
    pub t: u64,
    /// `(label, value)`; unlabeled values are "Value 1", "Value 2", ...
    pub values: Vec<(String, f64)>,
}

/// Numbers to plot from one line: values separated by commas, tabs or spaces,
/// each a plain number or `label:number`. A line with anything else is text,
/// not data, and is not plotted.
pub fn values(line: &str) -> Option<Vec<(String, f64)>> {
    let line = line.trim();
    let fields: Vec<&str> = if line.contains([',', '\t']) {
        line.split([',', '\t'])
            .map(str::trim)
            .filter(|f| !f.is_empty())
            .collect()
    } else {
        line.split_whitespace().collect()
    };
    if fields.is_empty() || fields.len() > MAX_VALUES {
        return None;
    }
    fields
        .iter()
        .enumerate()
        .map(|(i, field)| {
            let (label, value) = match field.rsplit_once(':') {
                Some((label, value)) => (label.trim().to_string(), value.trim()),
                None => (format!("Value {}", i + 1), *field),
            };
            let value: f64 = value.parse().ok().filter(|v: &f64| v.is_finite())?;
            (!label.is_empty() && label.len() <= MAX_LABEL).then_some((label, value))
        })
        .collect()
}

/// The lines and samples of this monitor session, oldest dropped first.
#[derive(Debug, Default)]
pub struct Log {
    lines: VecDeque<(u64, Raw)>,
    bytes: usize,
    next: u64,
    pub partial: Option<Raw>,
    samples: VecDeque<Sample>,
}

impl Log {
    /// Keeps the line; returns its number.
    pub fn push(&mut self, raw: Raw) -> u64 {
        let seq = self.next;
        self.next += 1;
        self.bytes += raw.bytes.len();
        self.lines.push_back((seq, raw));
        while self.lines.len() > MAX_LOG_LINES || self.bytes > MAX_LOG_BYTES {
            let Some((_, old)) = self.lines.pop_front() else {
                break;
            };
            self.bytes -= old.bytes.len();
        }
        seq
    }

    /// The number the next line will get.
    pub fn next_seq(&self) -> u64 {
        self.next
    }

    pub fn push_sample(&mut self, sample: Sample) {
        if self.samples.len() >= MAX_SAMPLES {
            self.samples.pop_front();
        }
        self.samples.push_back(sample);
    }

    /// Lines only: the plotter keeps its data.
    pub fn clear_lines(&mut self) {
        self.lines.clear();
        self.bytes = 0;
        self.partial = None;
    }

    /// The newest `count` lines, in order.
    pub fn tail(&self, count: usize) -> impl Iterator<Item = (u64, &Raw)> {
        let skip = self.lines.len().saturating_sub(count);
        self.lines.iter().skip(skip).map(|(seq, raw)| (*seq, raw))
    }

    pub fn samples(&self, count: usize) -> impl Iterator<Item = &Sample> + Clone {
        self.samples.iter().skip(self.samples.len().saturating_sub(count))
    }
}

/// Every sample as CSV: seconds since the first one, then one column per
/// label in the order the labels first appeared.
pub fn csv<'a>(samples: impl Iterator<Item = &'a Sample> + Clone) -> String {
    let mut labels: Vec<&str> = Vec::new();
    for s in samples.clone() {
        for (label, _) in &s.values {
            if !labels.contains(&label.as_str()) {
                labels.push(label);
            }
        }
    }
    let quote = |s: &str| {
        if s.contains([',', '"', '\n']) {
            format!("\"{}\"", s.replace('"', "\"\""))
        } else {
            s.to_string()
        }
    };
    let mut out = String::from("time_s");
    for label in &labels {
        out.push(',');
        out.push_str(&quote(label));
    }
    out.push('\n');
    let start = samples.clone().next().map_or(0, |s| s.t);
    for s in samples {
        let _ = write!(out, "{:.3}", s.t.saturating_sub(start) as f64 / 1000.0);
        for label in &labels {
            out.push(',');
            if let Some((_, v)) = s.values.iter().find(|(l, _)| l == label) {
                let _ = write!(out, "{v}");
            }
        }
        out.push('\n');
    }
    out
}

/// `HH:MM:SS.mmm` local time, from the UI's offset to UTC in minutes.
pub fn clock(t: u64, offset_minutes: i32) -> String {
    let local = t as i64 + i64::from(offset_minutes) * 60_000;
    let ms = local.rem_euclid(86_400_000);
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(chunks: &[&[u8]]) -> Vec<Vec<u8>> {
        let mut s = Splitter::default();
        let mut out = Vec::new();
        for c in chunks {
            s.push(c, 0, &mut out);
        }
        out.into_iter().map(|r| r.bytes).collect()
    }

    #[test]
    fn splits_any_line_ending_across_reads() {
        assert_eq!(
            split(&[b"a\r", b"\nb\n", b"c\rd\r\n"]),
            [&b"a\r\n"[..], b"b\n", b"c\r", b"d\r\n"]
        );
        let mut s = Splitter::default();
        let mut out = Vec::new();
        s.push(b"Enter SSID: ", 7, &mut out);
        assert!(out.is_empty());
        assert_eq!(s.partial().unwrap().t, 7);
        let long = vec![b'x'; MAX_LINE * 2 + 5];
        assert_eq!(split(&[&long]).iter().map(Vec::len).collect::<Vec<_>>(), [MAX_LINE, MAX_LINE]);
    }

    #[test]
    fn shows_any_bytes_safely() {
        assert_eq!(text(b"temp 21\xC2\xB0C\r\n"), "temp 21°C");
        assert_eq!(text(b"\x00\x07a\tb\x7f"), "\u{2400}\u{2407}a\tb\u{2421}");
        assert_eq!(text(b"\xff\xfeok\n"), "\u{fffd}\u{fffd}ok");
        assert_eq!(text(b"\x1b[32mgreen\x1b[0m\n"), "green");
        assert_eq!(text("a\u{202e}b".as_bytes()), "a\u{fffd}b");
        assert_eq!(hex(b"Hi\r\n"), "48 69 0D 0A");
    }

    #[test]
    fn reads_plotter_values() {
        let v = |line: &str| values(line).map(|v| v.into_iter().map(|(l, x)| format!("{l}={x}")).collect::<Vec<_>>().join(" "));
        assert_eq!(v("1,2.5,-3").as_deref(), Some("Value 1=1 Value 2=2.5 Value 3=-3"));
        assert_eq!(v("10 20\t").as_deref(), Some("Value 1=10 Value 2=20"));
        assert_eq!(v("a\t1e3").as_deref(), None);
        assert_eq!(v("1\t1e3").as_deref(), Some("Value 1=1 Value 2=1000"));
        assert_eq!(v("temp:21.5 hum:40").as_deref(), Some("temp=21.5 hum=40"));
        assert_eq!(v("Temp C:21, Hum %: 40").as_deref(), Some("Temp C=21 Hum %=40"));
        for text in ["", "Connecting to WiFi 3", "nan", "inf,1", "x:", "ok:1 then", ":5"] {
            assert_eq!(values(text), None, "{text}");
        }
        assert_eq!(values(&"1,".repeat(MAX_VALUES + 1)), None);
    }

    #[test]
    fn keeps_a_bounded_log_under_a_flood() {
        // Fast noisy output: random bytes at 2 Mbaud for a while.
        let mut seed = 0x2545_f491_u32;
        let mut noise = vec![0u8; 6 << 20];
        for b in noise.iter_mut() {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            *b = seed as u8;
        }
        let (mut s, mut log, mut out) = (Splitter::default(), Log::default(), Vec::new());
        for chunk in noise.chunks(4096) {
            s.push(chunk, 1, &mut out);
            for raw in out.drain(..) {
                let shown = text(&raw.bytes);
                assert!(!shown.chars().any(|c| c.is_control() && c != '\t'));
                if let Some(values) = values(&shown) {
                    log.push_sample(Sample { t: raw.t, values });
                }
                log.push(raw);
            }
        }
        assert!(log.lines.len() <= MAX_LOG_LINES && log.bytes <= MAX_LOG_BYTES);
        let tail: Vec<u64> = log.tail(3).map(|(seq, _)| seq).collect();
        assert_eq!(tail, [log.next_seq() - 3, log.next_seq() - 2, log.next_seq() - 1]);
    }

    #[test]
    fn exports_samples_as_csv() {
        let s = |t, values: &[(&str, f64)]| Sample {
            t,
            values: values.iter().map(|(l, v)| (l.to_string(), *v)).collect(),
        };
        let samples = [s(1000, &[("a", 1.0)]), s(1500, &[("b,c", 2.5), ("a", -1.0)])];
        assert_eq!(csv(samples.iter()), "time_s,a,\"b,c\"\n0.000,1,\n0.500,-1,2.5\n");
        assert_eq!(clock(3_723_004, 60), "02:02:03.004");
        assert_eq!(clock(0, -30), "23:30:00.000");
    }
}
