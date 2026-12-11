//! Keeps every model request inside the model's context window. Room for the
//! reply, the system prompt and the tools is set aside first; what is left goes
//! to the conversation and the code picked for the prompt. When it does not fit,
//! the least useful parts go first: superseded file reads, old tool results,
//! attachments of earlier prompts, whole earlier turns (kept as a short summary),
//! low-ranked code, and only then parts of the current turn.
//!
//! The app sends the messages, gets back a list of edits and applies them, so
//! nothing is ever removed from the saved chat.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{LazyLock, Mutex};

use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::code_intel::chunk;

// ---- budget --------------------------------------------------------------------

/// Share of the window kept free for the reply, within bounds.
const REPLY_SHARE: f32 = 0.2;
const REPLY_TOKENS: (f32, f32) = (1_000.0, 32_000.0);
/// Share kept free for tool results still to come, when choosing how much code to add.
const RESULTS_SHARE: f32 = 0.15;
/// System prompt and tool definitions, before they are counted exactly.
const FIXED_TOKENS: f32 = 9_000.0;
/// Code picked for a prompt: at least this share of the window (older turns make
/// room), at most this share and this many tokens.
const CODE_SHARE: (f32, f32) = (0.08, 0.2);
const CODE_TOKENS: f32 = 12_000.0;

/// Percent of the room for messages at which each measure starts and stops.
const STALE_READS_AT: usize = 55;
const OLD_RESULTS_AT: usize = 70;
const OLD_RESULTS_TO: usize = 60;
const OLD_TURNS_AT: usize = 90;
const OLD_TURNS_TO: usize = 70;
/// Newest messages whose tool results are left alone while older ones can go.
const KEEP_TAIL: usize = 24;
/// Steps of the running turn that always stay.
const KEEP_STEPS: usize = 2;
/// Cuts are made in groups this large, so the start of the request stays the
/// same for several steps and provider prompt caches keep working.
const GROUP: usize = 6;

const MESSAGE_TOKENS: usize = 4;
const MEDIA_TOKENS: usize = 1_600;
const MIN_ROOM: usize = 400;

/// Tokens the provider counts for one counted here (OpenAI's encoding). Set on
/// the high side: overshooting the window fails the request.
fn scale(provider: &str) -> f32 {
    match provider {
        "openai" => 1.03,
        "anthropic" => 1.35,
        _ => 1.15,
    }
}

static COUNTED: LazyLock<Mutex<HashMap<u64, u32>>> = LazyLock::new(Mutex::default);

/// Tokens in `text`. Longer texts are remembered: a chat re-sends the same ones every step.
pub fn count(text: &str) -> usize {
    // Half the size of o200k in the app, and it rather counts too many than too few.
    let tokenizer = bpe_openai::cl100k_base();
    if text.len() < 200 {
        return tokenizer.count(text);
    }
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    let key = hasher.finish();
    let counted = || COUNTED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(&n) = counted().get(&key) {
        return n as usize;
    }
    let n = tokenizer.count(text);
    let mut counted = counted();
    if counted.len() > 20_000 {
        counted.clear();
    }
    counted.insert(key, n as u32);
    n
}

/// `max_output` is the limit sent with the request, when the user set one:
/// servers refuse input that does not leave room for all of it.
fn reply(window: f32, max_output: Option<u32>) -> f32 {
    let wanted = max_output.map_or_else(
        || (window * REPLY_SHARE).clamp(REPLY_TOKENS.0, REPLY_TOKENS.1),
        |tokens| (tokens as f32).max(REPLY_TOKENS.0),
    );
    wanted.min(window / 2.0)
}

/// Tokens (as counted here) to spend on code for a prompt, when the
/// conversation already takes `used`.
pub fn code_budget(window: u32, provider: &str, used: u32) -> usize {
    let window = window.max(2_000) as f32;
    let free = window * (1.0 - RESULTS_SHARE) - reply(window, None) - FIXED_TOKENS - used as f32;
    let most = (window * CODE_SHARE.1).min(CODE_TOKENS);
    let least = (window * CODE_SHARE.0).min(most);
    (free.clamp(least, most) / scale(provider)) as usize
}

// ---- fitting a request -------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    window: u32,
    #[serde(default)]
    max_output: Option<u32>,
    provider: String,
    system: String,
    /// Tool names, descriptions and schemas.
    tools: String,
    /// Messages as they go to the provider, without image data.
    messages: Vec<Value>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Edit {
    message: usize,
    /// The part to replace; None replaces plain text content or, in a message
    /// made of parts, adds a text part at the start.
    part: Option<usize>,
    text: String,
}

/// Where the window goes, in the provider's tokens.
#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    window: u32,
    reply: u32,
    system: u32,
    tools: u32,
    code: u32,
    results: u32,
    /// Everything else: prompts, attachments and replies.
    conversation: u32,
    total: u32,
}

#[derive(Serialize, Debug, Default)]
pub struct Fit {
    edits: Vec<Edit>,
    /// Messages to leave out, by index.
    drops: Vec<usize>,
    usage: Usage,
    /// What was shortened, for the user.
    notice: Option<String>,
}

#[derive(PartialEq, Clone, Copy)]
enum Kind {
    Text,
    Result,
    Other,
}

struct Piece {
    message: usize,
    part: Option<usize>,
    kind: Kind,
    text: String,
    tokens: usize,
    edited: bool,
}

#[derive(Default)]
struct Cuts {
    results: usize,
    attachments: usize,
    turns: usize,
    code: usize,
    steps: usize,
    clipped: usize,
}

struct Work<'a> {
    messages: &'a [Value],
    pieces: Vec<Piece>,
    gone: Vec<bool>,
    total: usize,
    room: usize,
    /// The prompt being answered.
    prompt: usize,
    cuts: Cuts,
}

static CODE: LazyLock<Regex> = LazyLock::new(|| re(r"(?s)<project_context\b[^>]*>\n.*?</project_context>\n*"));
static CODE_ITEM: LazyLock<Regex> = LazyLock::new(|| re(r"(?ms)^<(code|recent_errors)\b.*?^</(?:code|recent_errors)>\n"));
static ATTACHED: LazyLock<Regex> = LazyLock::new(|| re(r"(?s)<(file|selection|snippet)\b([^>]*)>\n(.*?)\n</(?:file|selection|snippet)>"));
static BLOCKS: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?s)<(?:file|selection|snippet|env|project_context|terminal-context)\b[^>]*>.*?</(?:file|selection|snippet|env|project_context|terminal-context)>|<maurf-command[^>]*/>")
});
static ATTR: LazyLock<Regex> = LazyLock::new(|| re(r#"\b(\w+)="([^"]*)""#));

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("budget pattern")
}

fn role(message: &Value) -> &str {
    message["role"].as_str().unwrap_or("")
}

fn parts(message: &Value) -> &[Value] {
    message["content"].as_array().map_or(&[], Vec::as_slice)
}

fn output_text(part: &Value) -> String {
    match &part["output"]["value"] {
        Value::String(text) => text.clone(),
        Value::Null => part["output"].to_string(),
        value => value.to_string(),
    }
}

/// One attached block of a message.
pub struct Attached<'t> {
    pub tag: &'t str,
    attrs: &'t str,
    pub body: &'t str,
}

impl<'t> Attached<'t> {
    pub fn attr(&self, name: &str) -> Option<&'t str> {
        ATTR.captures_iter(self.attrs).find(|c| &c[1] == name).and_then(|c| c.get(2)).map(|v| v.as_str())
    }
}

pub fn attached_blocks(text: &str) -> Vec<Attached<'_>> {
    ATTACHED
        .captures_iter(text)
        .filter_map(|c| Some(Attached { tag: c.get(1)?.as_str(), attrs: c.get(2)?.as_str(), body: c.get(3)?.as_str() }))
        .collect()
}

/// `text` without the attached context blocks.
pub fn typed_text(text: &str) -> String {
    BLOCKS.replace_all(text, "").trim().to_string()
}

fn one_line(text: &str, chars: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= chars {
        return flat;
    }
    flat.chars().take(chars).chain(['…']).collect()
}

/// The start and end of `text` in at most `max` tokens.
pub fn clip(text: &str, max: usize) -> String {
    let tokens = count(text);
    if tokens <= max {
        return text.to_string();
    }
    let mut keep = text.len() * max / tokens;
    loop {
        let head = text.floor_char_boundary(keep * 6 / 10);
        let tail = text.ceil_char_boundary(text.len() - keep * 3 / 10);
        let out = format!("{}\n[… trimmed to fit the model's context window …]\n{}", &text[..head], &text[tail..]);
        if count(&out) <= max || keep < 40 {
            return out;
        }
        keep = keep * 8 / 10;
    }
}

/// An attachment cut to its signatures, or to its first lines when it is not code.
fn collapse(c: &Captures, max: usize) -> String {
    let (tag, attrs, body) = (&c[1], &c[2], &c[3]);
    if attrs.contains("collapsed=") || count(body) <= max.min(120) {
        return c[0].to_string();
    }
    let name = Attached { tag, attrs, body }.attr("name").unwrap_or("");
    let (text, how) = match chunk::outline(name, body).filter(|_| tag == "file") {
        Some(outline) => (clip(&outline, max), "signatures only"),
        None => (clip(body, max), "shortened"),
    };
    format!("<{tag}{attrs} collapsed=\"{how}, to save context; read the file for the rest\">\n{text}\n</{tag}>")
}

impl<'a> Work<'a> {
    fn new(messages: &'a [Value], room: usize) -> Work<'a> {
        let mut pieces = Vec::new();
        for (m, message) in messages.iter().enumerate() {
            if let Some(text) = message["content"].as_str() {
                pieces.push(Piece { message: m, part: None, kind: Kind::Text, text: text.to_string(), tokens: 0, edited: false });
            }
            for (p, part) in parts(message).iter().enumerate() {
                let (kind, text) = match part["type"].as_str().unwrap_or("") {
                    "text" => (Kind::Text, part["text"].as_str().unwrap_or("").to_string()),
                    "reasoning" => (Kind::Other, part["text"].as_str().unwrap_or("").to_string()),
                    "tool-result" => (Kind::Result, output_text(part)),
                    "tool-call" => (Kind::Other, format!("{} {}", part["toolName"], part["input"])),
                    _ => (Kind::Other, String::new()),
                };
                let media = matches!(part["type"].as_str(), Some("file" | "image"));
                let tokens = if media { MEDIA_TOKENS } else { 0 };
                pieces.push(Piece { message: m, part: Some(p), kind, text, tokens, edited: false });
            }
        }
        for piece in &mut pieces {
            piece.tokens += count(&piece.text);
        }
        let total = pieces.iter().map(|p| p.tokens).sum::<usize>() + messages.len() * MESSAGE_TOKENS;
        let prompt = messages.iter().rposition(|m| role(m) == "user").unwrap_or(0);
        Work { messages, pieces, gone: vec![false; messages.len()], total, room, prompt, cuts: Cuts::default() }
    }

    fn over(&self, percent: usize) -> bool {
        self.total * 100 > self.room * percent
    }

    fn set(&mut self, piece: usize, text: String) {
        let piece = &mut self.pieces[piece];
        let tokens = count(&text);
        self.total = self.total + tokens - piece.tokens;
        (piece.text, piece.tokens, piece.edited) = (text, tokens, true);
    }

    fn drop_message(&mut self, m: usize) {
        if !std::mem::replace(&mut self.gone[m], true) {
            self.total -= MESSAGE_TOKENS + self.pieces.iter().filter(|p| p.message == m).map(|p| p.tokens).sum::<usize>();
        }
    }

    fn part(&self, piece: usize) -> &'a Value {
        let p = &self.pieces[piece];
        p.part.map_or(&Value::Null, |i| &parts(&self.messages[p.message])[i])
    }

    /// Pieces still in the request for which `test` holds, oldest first.
    fn find(&self, test: impl Fn(&Piece) -> bool) -> Vec<usize> {
        (0..self.pieces.len()).filter(|&i| !self.gone[self.pieces[i].message] && test(&self.pieces[i])).collect()
    }

    fn elide(&mut self, piece: usize) {
        let again = match self.part(piece)["toolName"].as_str() {
            Some("read_file") => "To see the file again, call read_file with offset 0.",
            _ => "Run the tool again if you need it.",
        };
        let note = format!("[Older result left out to save context. {again}]");
        if count(&note) < self.pieces[piece].tokens {
            self.set(piece, note);
            self.cuts.results += 1;
        }
    }

    /// Elides `pieces` in order until the request is under `percent`, then up to the next full group.
    fn elide_to(&mut self, pieces: &[usize], percent: usize) {
        for (done, &piece) in pieces.iter().enumerate() {
            if !self.over(percent) && done % GROUP == 0 {
                break;
            }
            self.elide(piece);
        }
    }

    /// Reads of a file that was read again or changed afterwards.
    fn stale_reads(&mut self) {
        let mut path_of: HashMap<&str, &str> = HashMap::new();
        let mut last: HashMap<&str, usize> = HashMap::new();
        for (m, message) in self.messages.iter().enumerate() {
            for part in parts(message) {
                let id = part["toolCallId"].as_str().unwrap_or("");
                match (part["type"].as_str(), part["toolName"].as_str()) {
                    (Some("tool-call"), Some(tool)) => {
                        let Some(path) = part["input"]["path"].as_str() else { continue };
                        match tool {
                            "read_file" => {
                                path_of.insert(id, path);
                            }
                            "edit" | "multi_edit" | "write_file" => {
                                last.insert(path, m);
                            }
                            _ => {}
                        }
                    }
                    // An "unchanged" answer points back at the earlier read, so it replaces nothing.
                    (Some("tool-result"), _) if part["output"]["value"]["unchanged"] != true => {
                        if let Some(path) = path_of.get(id) {
                            last.insert(path, m);
                        }
                    }
                    _ => {}
                }
            }
        }
        let stale = self.find(|p| p.kind == Kind::Result);
        for piece in stale {
            let read = self.part(piece)["toolCallId"].as_str().and_then(|id| path_of.get(id)).and_then(|path| last.get(path));
            if read.is_some_and(|&m| m > self.pieces[piece].message) {
                self.elide(piece);
            }
        }
    }

    fn collapse_attachments(&mut self, pieces: Vec<usize>, max: usize) {
        for piece in pieces {
            let text = &self.pieces[piece].text;
            let next = ATTACHED.replace_all(text, |c: &Captures| collapse(c, max)).into_owned();
            if count(&next) < self.pieces[piece].tokens {
                self.set(piece, next);
                self.cuts.attachments += 1;
            }
        }
    }

    /// What a run of messages was about, in a few lines.
    fn describe(&self, range: std::ops::Range<usize>) -> Vec<String> {
        let mut files: Vec<&str> = Vec::new();
        let mut commands: Vec<String> = Vec::new();
        let (mut asked, mut said) = (String::new(), String::new());
        for message in &self.messages[range] {
            let text = message["content"].as_str().map(str::to_string).unwrap_or_else(|| {
                parts(message).iter().filter_map(|p| p["text"].as_str().filter(|_| p["type"] == "text")).collect::<Vec<_>>().join(" ")
            });
            match role(message) {
                "user" => asked = one_line(&typed_text(&text), 220),
                "assistant" if !text.trim().is_empty() => said = one_line(&text, 260),
                _ => {}
            }
            for part in parts(message).iter().filter(|p| p["type"] == "tool-call") {
                match part["toolName"].as_str().unwrap_or("") {
                    "edit" | "multi_edit" | "write_file" => {
                        files.extend(part["input"]["path"].as_str().filter(|p| !files.contains(p)));
                    }
                    "bash_run" | "run_tests" if commands.len() < 4 => {
                        commands.extend(part["input"]["command"].as_str().map(|c| one_line(c, 80)));
                    }
                    _ => {}
                }
            }
        }
        let mut out = Vec::new();
        if !asked.is_empty() {
            out.push(format!("User: {asked}"));
        }
        if !files.is_empty() {
            files.truncate(12);
            out.push(format!("Files changed: {}", files.join(", ")));
        }
        if !commands.is_empty() {
            out.push(format!("Commands run: {}", commands.join("; ")));
        }
        if !said.is_empty() {
            out.push(format!("Assistant: {said}"));
        }
        out
    }

    /// Puts `lines` (newest kept) in front of the text of the user message `at`.
    fn note(&mut self, at: usize, tag: &str, mut lines: Vec<String>) {
        let max = (self.room / 12).clamp(80, 1_500);
        let mut left_out = 0;
        while lines.len() > 1 && count(&lines.join("\n")) > max {
            // What was asked and changed outlives how it was answered.
            let answer = lines[..lines.len() - 1].iter().position(|l| l.starts_with("Assistant: "));
            lines.remove(answer.unwrap_or(0));
            left_out += usize::from(answer.is_none());
        }
        if left_out > 0 {
            lines.insert(0, "(older parts left out)".into());
        }
        let note = format!("<{tag} note=\"Shortened to fit the model's context window.\">\n{}\n</{tag}>", clip(&lines.join("\n"), max));
        match self.find(|p| p.message == at && p.kind == Kind::Text).first() {
            Some(&piece) => {
                let text = format!("{note}\n\n{}", self.pieces[piece].text);
                self.set(piece, text);
            }
            None => {
                self.total += count(&note);
                self.pieces.push(Piece { message: at, part: None, kind: Kind::Text, tokens: count(&note), text: note, edited: true });
            }
        }
    }

    /// Replaces the oldest turns by a summary.
    fn old_turns(&mut self) {
        let starts: Vec<usize> = (0..=self.prompt).filter(|&m| role(&self.messages[m]) == "user").collect();
        let mut lines = Vec::new();
        let mut kept = 0;
        for (i, pair) in starts.windows(2).enumerate() {
            // In pairs, for the same reason as GROUP.
            if !self.over(OLD_TURNS_TO) && i % 2 == 0 {
                break;
            }
            let from = if i == 0 { 0 } else { pair[0] };
            lines.extend(self.describe(from..pair[1]));
            for m in (from..pair[1]).filter(|&m| role(&self.messages[m]) != "system") {
                self.drop_message(m);
            }
            kept = i + 1;
            self.cuts.turns += 1;
        }
        if let Some(&at) = starts.get(kept).filter(|_| !lines.is_empty()) {
            self.note(at, "earlier_conversation", lines);
        }
    }

    /// Drops the lowest-ranked code (the last items) first.
    fn code(&mut self) {
        for piece in self.find(|p| p.message == self.prompt && p.kind == Kind::Text) {
            while self.over(100) {
                let text = &self.pieces[piece].text;
                let Some(block) = CODE.find(text) else { break };
                let items: Vec<_> = CODE_ITEM.find_iter(block.as_str()).collect();
                let cut = match items.last() {
                    Some(last) if items.len() > 1 || block.as_str().contains("\n<memory ") => block.start() + last.start()..block.start() + last.end(),
                    _ => block.range(),
                };
                let next = format!("{}{}", &text[..cut.start], &text[cut.end..]);
                self.set(piece, next);
                self.cuts.code += 1;
            }
        }
    }

    /// Replaces the oldest steps of the running turn by a summary. A step is an
    /// assistant message with the results of its tool calls, so no call loses its result.
    fn old_steps(&mut self) {
        let steps: Vec<usize> = (self.prompt + 1..self.messages.len()).filter(|&m| role(&self.messages[m]) == "assistant").collect();
        let mut lines = Vec::new();
        for pair in steps.windows(2).take(steps.len().saturating_sub(KEEP_STEPS)) {
            if !self.over(80) {
                break;
            }
            lines.extend(self.describe(pair[0]..pair[1]));
            for m in pair[0]..pair[1] {
                self.drop_message(m);
            }
            self.cuts.steps += 1;
        }
        if self.cuts.steps > 0 {
            lines.push(format!("({} earlier steps of this task were left out.)", self.cuts.steps));
            self.note(self.prompt, "earlier_steps", lines);
        }
    }

    /// Cuts the largest of `pieces` until everything fits.
    fn shorten(&mut self, mut pieces: Vec<usize>, least: usize) {
        while self.over(100) {
            pieces.sort_by_key(|&p| std::cmp::Reverse(self.pieces[p].tokens));
            let Some(&largest) = pieces.first().filter(|&&p| self.pieces[p].tokens > least) else { return };
            let excess = self.total - self.room;
            let tokens = self.pieces[largest].tokens;
            let text = clip(&self.pieces[largest].text, tokens.saturating_sub(excess).max(tokens / 3).max(least));
            if count(&text) >= tokens {
                return;
            }
            self.set(largest, text);
            self.cuts.clipped += 1;
        }
    }

    fn run(&mut self) {
        let prompt = self.prompt;
        if self.over(STALE_READS_AT) {
            self.stale_reads();
        }
        if self.over(OLD_RESULTS_AT) {
            let tail = self.messages.len().saturating_sub(KEEP_TAIL);
            let old = self.find(|p| p.kind == Kind::Result && p.message < tail);
            self.elide_to(&old, OLD_RESULTS_TO);
        }
        if self.over(OLD_TURNS_AT) {
            let old = self.find(|p| p.kind == Kind::Result && p.message < prompt);
            self.elide_to(&old, OLD_TURNS_TO);
        }
        if self.over(OLD_TURNS_AT) {
            let old = self.find(|p| p.kind == Kind::Text && p.message < prompt && role(&self.messages[p.message]) == "user");
            self.collapse_attachments(old, 200);
        }
        if self.over(OLD_TURNS_AT) {
            self.old_turns();
        }
        if self.over(100) {
            self.code();
        }
        if self.over(100) {
            let results: Vec<usize> = (prompt..self.messages.len()).filter(|&m| role(&self.messages[m]) == "tool").collect();
            let tail = results.len().checked_sub(KEEP_STEPS).map_or(0, |i| results[i]);
            let old = self.find(|p| p.kind == Kind::Result && p.message > prompt && p.message < tail);
            self.elide_to(&old, 80);
        }
        if self.over(100) {
            self.old_steps();
        }
        if self.over(100) {
            self.shorten(self.find(|p| p.kind == Kind::Result), 300);
        }
        if self.over(100) {
            let max = (self.room / 4).max(300);
            self.collapse_attachments(self.find(|p| p.kind == Kind::Text && p.message == prompt), max);
        }
        if self.over(100) {
            self.shorten(self.find(|p| p.kind == Kind::Text && role(&self.messages[p.message]) == "user"), 60);
        }
        if self.over(100) {
            self.shorten(self.find(|p| p.kind == Kind::Result), 40);
        }
    }
}

impl Cuts {
    fn notice(&self) -> Option<String> {
        let mut out = Vec::new();
        let mut say = |n: usize, one: &str, many: &str| {
            if n > 0 {
                out.push(format!("{n} {}", if n == 1 { one } else { many }));
            }
        };
        say(self.turns, "earlier turn summarized", "earlier turns summarized");
        say(self.steps, "earlier step summarized", "earlier steps summarized");
        say(self.results, "older tool result left out", "older tool results left out");
        say(self.attachments, "attachment cut to signatures", "attachments cut to signatures");
        say(self.code, "lower-ranked code item dropped", "lower-ranked code items dropped");
        say(self.clipped, "long text shortened", "long texts shortened");
        (!out.is_empty()).then(|| out.join(", "))
    }
}

pub fn fit(req: &Request) -> Result<Fit, String> {
    let window = req.window.max(1) as f32;
    let reply = reply(window, req.max_output);
    let scale = scale(&req.provider);
    let (system, tools) = (count(&req.system), count(&req.tools));
    let input = ((window - reply) / scale) as usize;
    let room = input.saturating_sub(system + tools);
    let real = |tokens: usize| (tokens as f32 * scale).ceil() as u32;
    let too_small = || {
        format!(
            "This model's context window ({} tokens) is too small for this request: the instructions and tools alone take about {}. Pick a model with a larger window, or raise the window in AI settings if the model supports more.",
            req.window,
            real(system + tools)
        )
    };
    if room < MIN_ROOM {
        return Err(too_small());
    }
    let mut work = Work::new(&req.messages, room);
    work.run();
    if work.over(100) {
        return Err(too_small());
    }

    let held = |test: &dyn Fn(&Piece) -> bool| -> usize {
        work.pieces.iter().filter(|p| !work.gone[p.message] && test(p)).map(|p| p.tokens).sum()
    };
    let results = held(&|p| p.kind == Kind::Result);
    let code = held(&|p| p.message == work.prompt && p.kind == Kind::Text && p.text.contains("<project_context"));
    let code = if code == 0 {
        0
    } else {
        work.pieces.iter().filter(|p| p.message == work.prompt).filter_map(|p| CODE.find(&p.text)).map(|c| count(c.as_str())).sum()
    };
    Ok(Fit {
        usage: Usage {
            window: req.window,
            reply: reply as u32,
            system: real(system),
            tools: real(tools),
            code: real(code),
            results: real(results),
            conversation: real(work.total.saturating_sub(code + results)),
            total: real(system + tools + work.total),
        },
        notice: work.cuts.notice(),
        drops: (0..work.gone.len()).filter(|&m| work.gone[m]).collect(),
        edits: work
            .pieces
            .iter()
            .filter(|p| p.edited && !work.gone[p.message])
            .map(|p| Edit { message: p.message, part: p.part, text: p.text.clone() })
            .collect(),
    })
}

/// Called before every step of an agent run, with everything it would send.
#[tauri::command]
pub async fn ai_context_fit(request: Request) -> Result<Fit, String> {
    super::fs::blocking(move || fit(&request)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashSet;

    fn user(text: &str) -> Value {
        json!({ "role": "user", "content": [{ "type": "text", "text": text }] })
    }
    fn says(text: &str) -> Value {
        json!({ "role": "assistant", "content": [{ "type": "text", "text": text }] })
    }
    fn call(id: &str, tool: &str, input: Value) -> Value {
        json!({ "role": "assistant", "content": [{ "type": "tool-call", "toolCallId": id, "toolName": tool, "input": input }] })
    }
    fn result(id: &str, tool: &str, value: &str) -> Value {
        json!({ "role": "tool", "content": [{ "type": "tool-result", "toolCallId": id, "toolName": tool, "output": { "type": "text", "value": value } }] })
    }
    /// About `n` tokens of text.
    fn text(n: usize) -> String {
        "alpha beta ".repeat(n / 2)
    }

    /// Applies a fit as the app does.
    fn apply(messages: &[Value], fit: &Fit) -> Vec<Value> {
        let mut out = messages.to_vec();
        for e in &fit.edits {
            let content = &mut out[e.message]["content"];
            match e.part {
                None if content.is_array() => content.as_array_mut().unwrap().insert(0, json!({ "type": "text", "text": e.text })),
                None => *content = json!(e.text),
                Some(p) if content[p]["type"] == "tool-result" => content[p]["output"] = json!({ "type": "text", "value": e.text }),
                Some(p) => content[p]["text"] = json!(e.text),
            }
        }
        let mut m = 0;
        out.retain(|_| {
            m += 1;
            !fit.drops.contains(&(m - 1))
        });
        out
    }

    #[test]
    fn a_set_output_limit_is_kept_free_up_to_half_the_window() {
        assert_eq!(reply(100_000.0, None), 20_000.0);
        assert_eq!(reply(100_000.0, Some(40_000)), 40_000.0);
        assert_eq!(reply(100_000.0, Some(90_000)), 50_000.0);
        assert_eq!(reply(100_000.0, Some(10)), 1_000.0);
    }

    fn run(window: u32, messages: &[Value]) -> (Fit, Vec<Value>) {
        let req = Request { window, max_output: None, provider: "openai".into(), system: "sys".into(), tools: String::new(), messages: messages.to_vec() };
        let fit = fit(&req).unwrap();
        let out = apply(messages, &fit);
        let again = Work::new(&out, 1).total;
        assert!(
            (again as f32 * 1.03) as u32 + fit.usage.reply <= window + 5,
            "{again} tokens do not fit {window}"
        );
        // Every result still has its call, and every call its result.
        let ids = |kind: &str| -> HashSet<String> {
            out.iter().flat_map(parts).filter(|p| p["type"] == kind).map(|p| p["toolCallId"].to_string()).collect()
        };
        assert_eq!(ids("tool-call"), ids("tool-result"));
        assert_eq!(out.iter().find(|m| role(m) != "system").map(role), Some("user"));
        (fit, out)
    }

    #[test]
    fn a_request_that_fits_is_left_alone() {
        let (fit, _) = run(8_000, &[user("hi"), says("hello"), user(&text(100))]);
        assert!(fit.edits.is_empty() && fit.drops.is_empty() && fit.notice.is_none());
        assert!(fit.usage.total < 200 && fit.usage.window == 8_000);
    }

    #[test]
    fn only_reads_that_were_replaced_are_elided() {
        let big = text(1_000);
        let chat = [
            user("go"),
            call("a", "read_file", json!({ "path": "/a" })),
            result("a", "read_file", &big),
            call("w", "edit", json!({ "path": "/a" })),
            result("w", "edit", "ok"),
            call("b", "read_file", json!({ "path": "/a" })),
            result("b", "read_file", &big),
            call("c", "read_file", json!({ "path": "/b" })),
            result("c", "read_file", &big),
        ];
        let (fit, out) = run(6_000, &chat);
        assert!(out[2].to_string().contains("call read_file with offset 0"));
        assert!(out[6].to_string().contains("alpha") && out[8].to_string().contains("alpha"));
        assert_eq!(fit.notice.as_deref(), Some("1 older tool result left out"));
        // Roomy window: nothing happens.
        assert!(run(60_000, &chat).0.edits.is_empty());
    }

    #[test]
    fn a_smaller_window_summarizes_the_oldest_turns_and_keeps_the_prompt() {
        let mut chat = Vec::new();
        for i in 0..12 {
            chat.push(user(&format!("question {i}")));
            chat.push(call(&format!("t{i}"), "write_file", json!({ "path": format!("/f{i}.rs"), "content": text(300) })));
            chat.push(result(&format!("t{i}"), "write_file", "ok"));
            chat.push(says(&format!("answer {i} {}", text(400))));
        }
        chat.push(user("the final question"));
        let (fit, out) = run(6_000, &chat);
        assert!(!fit.drops.is_empty());
        let first = out[0].to_string();
        assert!(first.contains("<earlier_conversation") && first.contains("/f0.rs") && first.contains("User: question 0"), "{first}");
        assert!(out.last().unwrap().to_string().contains("the final question"));
        assert!(fit.notice.unwrap().contains("earlier turns summarized"));
        // Adding a step does not move the cut every time, so prompt caches survive.
        let mut cuts = HashSet::new();
        for i in 0..4 {
            chat.push(call(&format!("s{i}"), "grep", json!({ "pattern": "x" })));
            chat.push(result(&format!("s{i}"), "grep", "one line"));
            cuts.insert(run(6_000, &chat).0.drops.len());
        }
        assert!(cuts.len() <= 2, "{cuts:?}");
    }

    #[test]
    fn a_long_run_in_one_turn_is_kept_under_the_limit() {
        let mut chat = vec![user("fix everything")];
        for i in 0..30 {
            chat.push(call(&format!("r{i}"), "bash_run", json!({ "command": format!("make {i}"), "pad": text(150) })));
            chat.push(result(&format!("r{i}"), "bash_run", &text(900)));
        }
        let (_, out) = run(6_000, &chat);
        assert!(out[0].to_string().contains("fix everything") && out[0].to_string().contains("make 0"));
        assert!(out.last().unwrap().to_string().contains("alpha"));
    }

    #[test]
    fn low_ranked_code_goes_before_the_prompt_and_attachments_become_signatures() {
        let item = |i: usize| format!("<code path=\"f{i}.rs\">\n{}\n</code>\n", text(700));
        let code = format!("<project_context note=\"x\">\n{}</project_context>\n\n", (0..6).map(item).collect::<String>());
        let (fit, out) = run(4_000, &[user(&format!("{code}do it"))]);
        let left = out[0].to_string();
        assert!(left.contains("f0.rs") && !left.contains("f5.rs") && left.contains("do it") && fit.usage.code > 500);

        // Project memory outlasts the last piece of code.
        let memory = format!("<project_context note=\"x\">\n<memory note=\"y\">\nUse tabs.\n</memory>\n{}</project_context>\n\n", item(0).repeat(6));
        let left = run(1_000, &[user(&format!("{memory}do it"))]).1[0].to_string();
        assert!(left.contains("Use tabs.") && !left.contains("f0.rs"), "{left}");

        let body = format!("fn first() {{\n{}}}\nfn second() {{\n{}}}\n", "    step();\n".repeat(900), "    step();\n".repeat(900));
        let (_, out) = run(4_000, &[user(&format!("<file name=\"a.rs\" mediaType=\"text/plain\">\n{body}\n</file>\n\nexplain"))]);
        let left = out[0]["content"][0]["text"].as_str().unwrap();
        assert!(left.contains("fn first() {\n…\nfn second() {") && left.contains("collapsed=") && left.ends_with("explain"), "{left}");
    }

    #[test]
    fn one_huge_paste_is_shortened_and_a_hopeless_window_is_refused() {
        let (_, out) = run(4_000, &[user(&format!("start {} end", text(20_000)))]);
        let left = out[0]["content"][0]["text"].as_str().unwrap();
        assert!(left.starts_with("start") && left.ends_with("end") && left.contains("trimmed to fit"));
        let req = Request { window: 1_000, max_output: None, provider: "ollama".into(), system: text(2_000), tools: String::new(), messages: vec![user("hi")] };
        assert!(fit(&req).unwrap_err().contains("too small"));
    }

    #[test]
    fn plain_content_images_and_multibyte_text_are_handled() {
        let image = json!({ "role": "user", "content": [{ "type": "image", "image": null }] });
        let mut chat = vec![json!({ "role": "user", "content": "é".repeat(9_000) }), says("ok"), image];
        let (fit, out) = run(8_000, &chat);
        assert!(fit.drops.len() == 2 && out[0]["content"][0]["text"].as_str().unwrap().contains("earlier_conversation"));
        chat.truncate(1);
        assert!(run(4_000, &chat).1[0]["content"].as_str().unwrap().contains("trimmed"));
    }

    #[test]
    fn code_gets_what_the_conversation_leaves() {
        let big = code_budget(1_000_000, "openai", 0);
        assert!((11_000..=12_000).contains(&big));
        let small = code_budget(32_000, "ollama", 0);
        assert!((4_000..=6_000).contains(&small), "{small}");
        // A full window still leaves a little for the code the prompt is about.
        assert_eq!(code_budget(32_000, "ollama", 500_000), (32_000.0 * CODE_SHARE.0 / 1.15) as usize);
    }
}
