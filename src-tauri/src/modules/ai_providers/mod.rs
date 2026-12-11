//! One interface for every model provider. The agent hands over a call in a
//! neutral form; a `Provider` turns it into that provider's request and its
//! reply back into neutral stream parts (text, reasoning, tool calls, usage,
//! errors). Adding a provider means one more `Provider`, or one more line in
//! `chat::ALL` when it speaks Chat Completions.
//!
//! Keys arrive with each call from the OS keychain by way of the app's memory.
//! Nothing here logs, stores or echoes them.

pub mod access;
mod anthropic;
pub mod call;
pub mod catalog;
mod chat;
mod gemini;
mod limit;
mod repair;
mod responses;
mod stream;

use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

use bytes::Bytes;
use futures_util::StreamExt;
use regex::Regex;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{JavaScriptChannelId, Request};
use tauri::{Emitter as _, Manager, State, WebviewWindow};

use super::ai_models::{self, Caps, ModelRef};
use super::net::{self, AiStreamState, Reach};
use super::{agent_board, ai_budget, usage};
use call::{Call, Message, Part};
use repair::Fix;
use stream::{scrub, Emitter, Sse};

/// Names are lower case.
pub type Headers = HashMap<String, String>;

pub trait Provider: Sync {
    /// `None` for servers the user runs or picks.
    fn base_url(&self) -> Option<&'static str>;
    fn url(&self, base: &Url, model: &str) -> Url;
    fn headers(&self, key: Option<&str>) -> Headers;
    fn body(&self, target: &Target, call: &Call) -> Result<Value, String>;
    /// A free request, relative to the base URL, that only a valid key can
    /// make. Without one the key is tested with a tiny prompt.
    fn probe(&self) -> Option<&'static str>;
    fn decoder(&self) -> Box<dyn Decoder>;
}

/// Reads one reply, event by event.
pub trait Decoder: Send {
    fn event(&mut self, event: &Value, out: &mut Emitter);
    fn end(&mut self, _out: &mut Emitter) {}
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Format {
    Openai,
    Anthropic,
    Gemini,
}

/// The model to call and the user's settings for it. No `Debug`: it holds keys.
#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct Target {
    provider: String,
    model: String,
    /// What the user calls it, for error messages.
    label: String,
    api_key: Option<String>,
    base_url: Option<String>,
    format: Option<Format>,
    headers: Headers,
    temperature: Option<f64>,
    top_p: Option<f64>,
    max_output_tokens: Option<u64>,
}

impl Target {
    fn provider(&self) -> Result<&'static dyn Provider, String> {
        Ok(match (self.provider.as_str(), self.format) {
            ("openai", _) => &responses::Responses,
            ("anthropic", _) | ("openai-compatible", Some(Format::Anthropic)) => &anthropic::Messages,
            ("google", _) | ("openai-compatible", Some(Format::Gemini)) => &gemini::Gemini,
            (id, _) => chat::find(id).ok_or_else(|| format!("unknown provider: {id}"))?,
        })
    }

    /// Reached at an address that ships with Maurf, not one the user entered.
    fn built_in(&self) -> bool {
        !matches!(self.provider.as_str(), "openai-compatible" | "lmstudio" | "mlx" | "ollama")
    }

    fn base(&self, provider: &dyn Provider) -> Result<Url, String> {
        let base = if self.built_in() { provider.base_url() } else { self.base_url.as_deref() };
        let base = base.map(str::trim).filter(|b| !b.is_empty());
        let base = base.ok_or_else(|| format!("{} has no base URL. Set it in AI settings → Models & API Keys.", self.label))?;
        Url::parse(base).ok().filter(|url| url.has_host()).ok_or_else(|| format!("{}: \"{base}\" is not a valid base URL.", self.label))
    }

    fn reach(&self) -> Reach {
        if self.built_in() { Reach::Fixed } else { Reach::Private }
    }

    fn source(&self) -> String {
        if self.built_in() {
            return self.provider.clone();
        }
        let url = self.base_url.as_deref().and_then(|b| Url::parse(b.trim()).ok());
        url.and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default()
    }

    fn stamp(&self) -> Value {
        json!({ "source": self.source(), "model": self.model })
    }

    /// Whether a part of the history came from this provider. Chats older than
    /// the stamp are judged by the provider's own metadata alone.
    fn same_source(&self, options: &Value) -> bool {
        options["maurf"].is_null() || options["maurf"]["source"] == self.source()
    }

    /// Like `same_source`, for data only the same model can read.
    fn wrote(&self, options: &Value) -> bool {
        self.same_source(options) && (options["maurf"].is_null() || options["maurf"]["model"] == self.model)
    }

    pub fn model_ref(&self) -> ModelRef {
        let base_url = self.base_url.clone().filter(|_| !self.built_in());
        ModelRef { provider: self.provider.clone(), model: self.model.clone(), base_url, context_window: None }
    }

    fn caps(&self) -> Caps {
        ai_models::caps(&self.model_ref())
    }

    fn temperature(&self, call: &Call, caps: &Caps) -> Option<f64> {
        self.temperature.or(call.temperature.filter(|_| caps.temperature))
    }

    fn top_p(&self, call: &Call, caps: &Caps) -> Option<f64> {
        self.top_p.or(call.top_p.filter(|_| caps.temperature))
    }

    fn max_output(&self, call: &Call, caps: &Caps) -> Option<u64> {
        match (self.max_output_tokens.or(caps.output_limit), call.max_output_tokens) {
            (Some(own), Some(asked)) => Some(own.min(asked)),
            (own, asked) => own.or(asked),
        }
    }

    fn all_headers(&self, provider: &dyn Provider) -> Headers {
        let mut headers = provider.headers(self.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()));
        headers.insert("content-type".into(), "application/json".into());
        headers.extend(self.headers.iter().map(|(name, value)| (name.trim().to_ascii_lowercase(), value.clone())));
        headers
    }

    fn secrets(&self) -> Vec<String> {
        self.api_key.iter().chain(self.headers.values()).map(|s| s.trim().to_owned()).collect()
    }
}

/// `base` with `suffix` added to its path, unless the user already pasted it.
fn endpoint(base: &Url, suffix: &str) -> Url {
    let mut url = base.clone();
    let path = base.path().trim_end_matches('/');
    let path = if path.ends_with(suffix) { path.to_owned() } else { format!("{path}{suffix}") };
    url.set_path(&path);
    url
}

/// Whether a path ends in a version, like `/v1` or `/v1beta`.
fn has_version(path: &str) -> bool {
    let last = path.trim_end_matches('/').rsplit('/').next().unwrap_or_default();
    last.strip_prefix('v').is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))
}

/// Why a request got no reply, in words for the user.
struct Failure {
    /// The provider's HTTP status; `None` when it never answered.
    status: Option<u16>,
    code: Option<String>,
    message: String,
    /// How long the provider asked to wait.
    wait: Headers,
    /// Tried often enough (limit.rs): the caller must not retry.
    last: bool,
}

impl Failure {
    fn new(message: String) -> Self {
        Self { status: Some(400), code: None, message, wait: Headers::new(), last: false }
    }

    /// A hard budget limit (usage.rs) stopped the request before it was sent.
    fn over_budget(message: String) -> Self {
        Self { status: Some(402), code: Some("budget_exceeded".into()), ..Self::new(message) }
    }

    fn unreachable(target: &Target, cause: &str) -> Self {
        let label = &target.label;
        let message = if target.built_in() {
            format!("Network error: couldn't reach {label}. Check your internet connection and try again.")
        } else {
            format!("Couldn't reach {label}. Check that the server is running and its base URL is right. ({cause})")
        };
        Self { status: None, ..Self::new(scrub(&message, &target.secrets())) }
    }

    fn refused(target: &Target, status: u16, wait: Headers, body: &str) -> Self {
        const WHERE: &str = "in AI settings → Models & API Keys";
        let label = &target.label;
        let (code, detail) = explain(body);
        let or = |fallback: &str| if detail.is_empty() { fallback.to_owned() } else { detail.clone() };
        let (code, message) = if key_refused(status, body) {
            let advice = if target.secrets().iter().all(String::is_empty) {
                format!("{label} needs an API key. Add it {WHERE}.")
            } else {
                format!("{label} rejected the API key. Paste a new one {WHERE}.")
            };
            (Some("invalid_api_key".to_owned()), advice)
        } else if needs_credits(status, code.as_deref(), body) {
            (Some("insufficient_quota".to_owned()), or(&format!("Your {label} account is out of credits.")))
        } else {
            match status {
                404 | 410 if target.built_in() => {
                    let what = or("This model is not offered.");
                    (Some("model_not_found".to_owned()), format!("{what} Pick another model {WHERE}."))
                }
                404 | 410 => (
                    Some("model_not_found".to_owned()),
                    format!("{label}: {} Check the base URL and model ID {WHERE}.", or("Not found.")),
                ),
                429 => {
                    let detail = if detail.is_empty() { detail } else { format!(" ({detail})") };
                    let message = format!("{label} is limiting requests. Wait a moment and try again.{detail}");
                    (Some("rate_limit_exceeded".to_owned()), message)
                }
                _ if detail.is_empty() => (code, format!("{label} returned error {status}.")),
                _ => (code, format!("{label} returned error {status}: {detail}")),
            }
        };
        Self { status: Some(status), code, message: scrub(&message, &target.secrets()), wait, last: false }
    }

    /// The provider can't take more requests right now.
    fn busy(&self) -> bool {
        self.retryable() && (matches!(self.status, Some(429 | 529)) || (self.status == Some(503) && !self.wait.is_empty()))
    }

    /// The wait it asked for in seconds. shortcut: a date in `retry-after` is
    /// ignored, read it when a provider sends one.
    fn asked_wait(&self) -> Option<Duration> {
        let number = |name: &str| self.wait.get(name)?.trim().parse::<f64>().ok();
        let seconds = number("retry-after-ms").map(|ms| ms / 1000.0).or_else(|| number("retry-after"))?;
        Duration::try_from_secs_f64(seconds).ok()
    }

    fn retryable(&self) -> bool {
        !self.last
            && self.code.as_deref() != Some("insufficient_quota")
            && self.status.is_none_or(|s| matches!(s, 408 | 409 | 429) || s >= 500)
    }

    fn reply(self) -> net::Reply {
        let body = json!({
            "error": { "code": self.code, "message": self.message },
            "retryable": self.retryable(),
        });
        let body = Bytes::from(body.to_string());
        net::Reply {
            status: self.status.unwrap_or(503),
            headers: self.wait,
            body: futures_util::stream::iter([Ok(body)]).boxed(),
        }
    }
}

/// The code and the readable part of an error body: OpenAI-style
/// `error.message`, RFC 7807 `detail`/`title`, or short plain text.
fn explain(body: &str) -> (Option<String>, String) {
    let Ok(parsed) = serde_json::from_str::<Value>(body) else {
        let text = body.trim();
        let readable = text.len() <= 300 && !text.starts_with('<');
        return (None, if readable { text.to_owned() } else { String::new() });
    };
    let parsed = if parsed.is_array() { &parsed[0] } else { &parsed };
    let error = &parsed["error"];
    let text = |v: &Value| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    let code = text(&error["code"]).or_else(|| text(&error["type"]));
    // Gateways wrap the provider that actually refused.
    if let Some(raw) = text(&error["metadata"]["raw"]) {
        let (_, inner) = explain(&raw);
        if !inner.is_empty() {
            return (code, inner);
        }
    }
    let fields = [error, &error["message"], &parsed["detail"], &parsed["message"], &parsed["title"]];
    let detail = fields.into_iter().find_map(text).unwrap_or_default();
    (code, detail)
}

/// Out of credits or quota, or a free tier without this model: paying helps,
/// waiting doesn't. Gemini says the latter with `limit: 0`.
fn needs_credits(status: u16, code: Option<&str>, body: &str) -> bool {
    static PAY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)insufficient_quota|credit_balance_exhausted|credit balance is too low|billing_error|insufficient credits|spend_limit|\blimit: 0(?:[,\s]|$)|"quotaValue":\s*"0""#)
            .expect("billing pattern")
    });
    // OpenRouter's in-flight budget clears on its own.
    !body.contains("in_flight") && (status == 402 || code == Some("insufficient_quota") || PAY.is_match(body))
}

/// Google and xAI answer a wrong key with 400, not 401.
fn key_refused(status: u16, body: &str) -> bool {
    static KEY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)API_KEY_INVALID|(invalid|incorrect) api[ _]?key|api[ _]?key (is )?(not valid|invalid|incorrect)")
            .expect("key pattern")
    });
    status == 401 || (matches!(status, 400 | 403) && KEY.is_match(body))
}

async fn post(target: &Target, provider: &dyn Provider, url: &Url, body: &Value) -> Result<reqwest::Response, Failure> {
    let bytes = serde_json::to_vec(body).map_err(|e| Failure::new(e.to_string()))?;
    net::send("POST", url.clone(), target.all_headers(provider), Some(bytes.into()), target.reach())
        .await
        .map_err(|cause| Failure::unreachable(target, &cause))
}

async fn read_up_to(response: reqwest::Response, limit: usize) -> Vec<u8> {
    let mut chunks = response.bytes_stream();
    let mut body = Vec::new();
    let read = async {
        while let Some(Ok(chunk)) = chunks.next().await {
            body.extend_from_slice(&chunk);
            if body.len() > limit {
                break;
            }
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(10), read).await;
    body
}

/// An error body, cut short: a page of HTML says nothing.
async fn error_body(response: reqwest::Response) -> String {
    String::from_utf8_lossy(&read_up_to(response, 64 * 1024).await).into_owned()
}

/// Sends the call and returns the reply once the provider accepts it.
async fn open(target: &Target, call: &Call) -> Result<reqwest::Response, Failure> {
    let provider = target.provider().map_err(Failure::new)?;
    let url = provider.url(&target.base(provider).map_err(Failure::new)?, &target.model);
    let mut body = provider.body(target, call).map_err(Failure::new)?;
    let caps = target.caps();
    if caps.blind {
        repair::apply(&mut body, Fix::Images);
    }
    // A level one request was refused for says nothing about the others.
    let memory = format!("{} {} {:?}", target.source(), target.model, call.effort(&caps));
    repair::apply_learned(&memory, &mut body);
    let mut fixes = Vec::new();
    loop {
        let response = post(target, provider, &url, &body).await?;
        let status = response.status();
        if status.is_success() {
            repair::learn(&memory, fixes);
            return Ok(response);
        }
        let wait = ["retry-after", "retry-after-ms"]
            .into_iter()
            .filter_map(|name| Some((name.to_owned(), response.headers().get(name)?.to_str().ok()?.to_owned())))
            .collect();
        let problem = error_body(response).await;
        let fixable = matches!(status.as_u16(), 400 | 404 | 415 | 422) && fixes.len() < 4;
        match repair::plan(&body, &problem).filter(|_| fixable) {
            Some(fix) => {
                repair::apply(&mut body, fix);
                fixes.push(fix);
            }
            None => return Err(Failure::refused(target, status.as_u16(), wait, &problem)),
        }
    }
}

/// A request being counted, and what it sent for estimating the tokens the
/// provider doesn't report.
pub struct Metered {
    meter: usage::Meter,
    call: Call,
}

impl Metered {
    fn new(target: &Target, call: Call) -> Self {
        let meter = usage::Meter::start(&target.provider, &target.model, target.caps().local, &call.provider_options);
        Self { meter, call }
    }

    /// The meter, and the call back for sending. A subtask's agent must also
    /// be inside its plan's limits.
    async fn admit(self) -> Result<Self, Failure> {
        let call = &self.call;
        self.meter.admit(|| call.text()).await.map_err(Failure::over_budget)?;
        let tag = self.meter.tag();
        match agent_board::admit(&tag.session, tag.overridden) {
            Ok(()) => Ok(self),
            Err(agent_board::Refusal::Run(message)) => Err(Failure::over_budget(message)),
            Err(agent_board::Refusal::Agent(message)) => Err(Failure { code: Some("step_limit".into()), ..Failure::new(message) }),
        }
    }

    fn settle(self, out: &Emitter, ok: bool) -> Value {
        let usage = &out.usage;
        let estimated = usage.input.is_none() || usage.output.is_none();
        let counts = usage::Counts {
            input: usage.input.unwrap_or_else(|| ai_budget::count(&self.call.text()) as u64),
            output: usage.output.unwrap_or_else(|| ai_budget::count(&out.said) as u64),
            cached: usage.cache_read.unwrap_or(0),
            reasoning: usage.reasoning.unwrap_or(0),
        };
        self.meter.finish(counts, estimated, ok)
    }

    /// Sent and refused, or never answered: nothing was used.
    fn failed(self) {
        self.meter.finish(usage::Counts::default(), false, false);
    }
}

struct Reading<S> {
    body: S,
    sse: Sse,
    decoder: Box<dyn Decoder>,
    out: Emitter,
    seen: bool,
    done: bool,
    label: String,
    metered: Option<Metered>,
    _permit: Option<limit::Permit>,
}

/// A reply dropped before its end (stopped, or the connection went) still
/// used tokens.
impl<S> Drop for Reading<S> {
    fn drop(&mut self) {
        if let Some(metered) = self.metered.take() {
            metered.settle(&self.out, false);
        }
    }
}

impl<S> Reading<S> {
    fn take(&mut self, chunk: Option<&[u8]>) -> Result<(), String> {
        let Self { sse, decoder, out, seen, .. } = self;
        let event = |data: &[u8]| {
            if let Ok(event) = serde_json::from_slice(data) {
                *seen = true;
                decoder.event(&event, out);
            }
        };
        match chunk {
            Some(chunk) => sse.feed(chunk, event),
            None => {
                sse.end(event);
                Ok(())
            }
        }
    }
}

/// A provider's event stream as one stream part per line.
fn decode<S, E>(body: S, decoder: Box<dyn Decoder>, target: &Target, metered: Option<Metered>, permit: Option<limit::Permit>) -> net::ReplyBody
where
    S: futures_util::Stream<Item = Result<Bytes, E>> + Send + Unpin + 'static,
{
    let out = Emitter::new(target.stamp(), target.secrets());
    let label = target.label.clone();
    let reading = Reading { body, sse: Sse::default(), decoder, out, seen: false, done: false, label, metered, _permit: permit };
    futures_util::stream::unfold(reading, |mut r| async move {
        loop {
            let ready = r.out.take();
            if !ready.is_empty() {
                return Some((Ok(Bytes::from(ready)), r));
            }
            if r.done {
                return None;
            }
            match r.body.next().await {
                Some(Ok(chunk)) => {
                    if let Err(problem) = r.take(Some(&chunk)) {
                        r.done = true;
                        return Some((Err(problem), r));
                    }
                }
                Some(Err(_)) => {
                    r.done = true;
                    let message = format!("The connection to {} dropped before the reply was finished.", r.label);
                    return Some((Err(message), r));
                }
                None => {
                    let _ = r.take(None);
                    r.decoder.end(&mut r.out);
                    if !r.seen {
                        let message = format!("{} sent an empty reply.", r.label);
                        r.out.error(None, &message);
                    }
                    if let Some(metered) = r.metered.take() {
                        let ok = r.out.finish.0 != "error";
                        r.out.cost = Some(metered.settle(&r.out, ok));
                    }
                    r.out.end();
                    r.done = true;
                }
            }
        }
    })
    .boxed()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamMeta {
    request_id: String,
    on_event: JavaScriptChannelId,
}

#[derive(Deserialize)]
struct StreamBody {
    target: Target,
    call: Call,
}

/// How long a chat's request waits for its provider, in whole seconds; `None`
/// when it goes on.
#[derive(Serialize, Clone)]
struct ProviderWait {
    session: String,
    label: String,
    seconds: Option<u64>,
}

/// `open`, in turn with the other agents that use the same model.
async fn open_in_turn(app: &tauri::AppHandle, target: &Target, metered: &Metered) -> Result<(reqwest::Response, Option<limit::Permit>), Failure> {
    let tag = metered.meter.tag();
    let Some(lane) = limit::lane(&tag.mode, &target.source(), &target.model) else {
        return Ok((open(target, &metered.call).await?, None));
    };
    /// Also says so when the wait ends because the user stopped it.
    struct Told<'a>(&'a tauri::AppHandle, ProviderWait);
    impl Drop for Told<'_> {
        fn drop(&mut self) {
            if self.1.seconds.take().is_some() {
                let _ = self.0.emit("ai-provider-wait", &self.1);
            }
        }
    }
    let told = std::sync::Mutex::new(Told(app, ProviderWait { session: tag.session.clone(), label: target.label.clone(), seconds: None }));
    let waiting = |wait: Duration| {
        let mut told = told.lock().unwrap_or_else(|e| e.into_inner());
        told.1.seconds = Some(wait.as_secs_f64().ceil() as u64);
        let _ = app.emit("ai-provider-wait", &told.1);
    };
    limit::send(&lane, || open(target, &metered.call), waiting).await.map(|(response, permit)| (response, Some(permit)))
}

/// Streams one model reply. Cancelled and acknowledged like `ai_http_stream`.
#[tauri::command]
pub async fn ai_model_stream(
    window: WebviewWindow,
    state: State<'_, AiStreamState>,
    request: Request<'_>,
) -> Result<(), String> {
    let StreamMeta { request_id, on_event } = net::metadata(&request)?;
    let body = net::request_body(request.body())?.ok_or("missing model call")?;
    // serde's message would quote the input, which holds the key.
    let StreamBody { target, mut call } =
        serde_json::from_slice(&body).map_err(|e| format!("invalid model call (column {})", e.column()))?;
    drop(body);
    ai_models::ensure_loaded(window.app_handle());
    ai_models::adapt(&target.model_ref(), &target.caps(), &mut call);
    call.without_tools();
    let app = window.app_handle().clone();
    let images = super::ai_images::dir(&app)?;
    net::deliver(&window, &state, &request_id, on_event, async move {
        // Blind models get a note instead (see `open`); decoding is CPU work.
        let provider = target.provider.clone();
        let call = if target.caps().blind {
            call
        } else {
            tauri::async_runtime::spawn_blocking(move || {
                super::ai_images::fit_call(&images, &provider, &mut call);
                call
            })
            .await
            .map_err(|e| e.to_string())?
        };
        let metered = match Metered::new(&target, call).admit().await {
            Ok(metered) => metered,
            Err(failure) => return Ok(failure.reply()),
        };
        Ok(match open_in_turn(&app, &target, &metered).await {
            Ok((response, permit)) => {
                let decoder = target.provider()?.decoder();
                net::Reply {
                    status: 200,
                    headers: Headers::from([("content-type".into(), "application/x-ndjson".into())]),
                    body: decode(response.bytes_stream(), decoder, &target, Some(metered), permit),
                }
            }
            Err(failure) => {
                metered.failed();
                access::learn(&app, &target, &failure);
                failure.reply()
            }
        })
    })
}

pub struct Answer {
    pub text: String,
    /// As in a `finish` part.
    pub usage: Value,
}

/// A short answer for a question of Maurf's own, without tools or thinking.
/// `mode` says what for, in the usage records.
pub async fn ask(target: &Target, mode: &str, question: &str, text: String, max_output_tokens: u64) -> Result<Answer, String> {
    answer(None, target, json!({ "mode": mode }), question, text, max_output_tokens).await
}

/// `ask` for an agent of a plan: inside that plan's limits, and in turn with
/// the other agents.
pub async fn ask_for_agent(app: &tauri::AppHandle, target: &Target, chat: &str, project: &str, question: &str, text: String, max_output_tokens: u64) -> Result<Answer, String> {
    let usage = json!({ "mode": "subtask", "session": chat, "project": project });
    answer(Some(app), target, usage, question, text, max_output_tokens).await
}

async fn answer(in_turn: Option<&tauri::AppHandle>, target: &Target, usage: Value, question: &str, text: String, max_output_tokens: u64) -> Result<Answer, String> {
    let call = Call {
        prompt: vec![
            Message::System { content: question.into(), options: Value::Null },
            Message::User { content: vec![Part::Text { text, options: Value::Null }], options: Value::Null },
        ],
        max_output_tokens: Some(max_output_tokens),
        provider_options: json!({ "maurf": { "effort": "off", "usage": usage } }),
        ..Default::default()
    };
    let metered = Metered::new(target, call).admit().await.map_err(|failure| failure.message)?;
    let opened = match in_turn {
        Some(app) => open_in_turn(app, target, &metered).await,
        None => open(target, &metered.call).await.map(|response| (response, None)),
    };
    let (response, permit) = match opened {
        Ok(opened) => opened,
        Err(failure) => {
            metered.failed();
            return Err(failure.message);
        }
    };
    let mut parts = decode(response.bytes_stream(), target.provider()?.decoder(), target, Some(metered), permit);
    let mut answer = Answer { text: String::new(), usage: Value::Null };
    while let Some(lines) = parts.next().await {
        for mut part in lines?.split(|b| *b == b'\n').filter_map(|line| serde_json::from_slice::<Value>(line).ok()) {
            match part["type"].as_str() {
                Some("text-delta") => answer.text.push_str(part["delta"].as_str().unwrap_or_default()),
                Some("error") => return Err(part["error"]["message"].as_str().unwrap_or("The model returned an error.").to_owned()),
                Some("finish") => answer.usage = part["usage"].take(),
                _ => {}
            }
        }
    }
    Ok(answer)
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "status", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Check {
    Connected,
    Invalid { http_status: u16 },
    Network { message: String },
    Unavailable { http_status: u16, message: String },
}

impl From<Failure> for Check {
    fn from(failure: Failure) -> Self {
        let Failure { status, code, message, .. } = failure;
        match status {
            None => Self::Network { message },
            Some(http_status) if http_status == 403 || code.as_deref() == Some("invalid_api_key") => Self::Invalid { http_status },
            Some(http_status) => Self::Unavailable { http_status, message },
        }
    }
}

/// Asks the provider whether it accepts the key. Models the user configured are
/// sent a tiny prompt, which also proves the URL, the format and the model ID.
async fn check(target: &Target) -> Result<(), Failure> {
    let provider = target.provider().map_err(Failure::new)?;
    if let Some(probe) = provider.probe().filter(|_| target.built_in()) {
        let url = format!("{}{probe}", provider.base_url().unwrap_or_default());
        let url = Url::parse(&url).map_err(|e| Failure::new(e.to_string()))?;
        let response = net::send("GET", url, target.all_headers(provider), None, target.reach())
            .await
            .map_err(|cause| Failure::unreachable(target, &cause))?;
        let status = response.status();
        if status.is_success() {
            return Ok(());
        }
        return Err(Failure::refused(target, status.as_u16(), Headers::new(), &error_body(response).await));
    }
    open(target, &hello()).await.map(drop)
}

/// The smallest prompt worth sending: fixed text, never the user's.
fn hello() -> Call {
    let hello = Part::Text { text: "hi".into(), options: Value::Null };
    Call {
        prompt: vec![Message::User { content: vec![hello], options: Value::Null }],
        // OpenAI refuses fewer.
        max_output_tokens: Some(16),
        ..Default::default()
    }
}

#[tauri::command]
pub async fn ai_provider_check(target: Target) -> Result<Check, String> {
    // A local server may have to load the model first.
    let patience = Duration::from_secs(if target.built_in() { 10 } else { 60 });
    Ok(match tokio::time::timeout(patience, check(&target)).await {
        Ok(Ok(())) => Check::Connected,
        Ok(Err(failure)) => failure.into(),
        Err(_) => Failure::unreachable(&target, "no answer in time").into(),
    })
}

#[cfg(test)]
pub mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    use super::stream::tests::{joined, lines, of};
    use super::*;

    pub fn target(provider: &str, model: &str) -> Target {
        Target { provider: provider.into(), model: model.into(), label: provider.into(), ..Default::default() }
    }

    pub fn custom(base: &str, model: &str) -> Target {
        Target { base_url: Some(base.into()), ..target("openai-compatible", model) }
    }

    /// A chat that used several providers, the way the AI SDK hands it over.
    pub fn history() -> Call {
        let cache = json!({ "anthropic": { "cacheControl": { "type": "ephemeral" } } });
        serde_json::from_value(json!({
            "prompt": [
                { "role": "system", "content": "rules", "providerOptions": cache },
                { "role": "system", "content": "mode" },
                { "role": "user", "content": [
                    { "type": "text", "text": "what is this?" },
                    { "type": "file", "mediaType": "image/png", "data": "AAAA" },
                ] },
                { "role": "assistant", "content": [
                    { "type": "reasoning", "text": "look", "providerOptions": { "anthropic": { "signature": "sig" } } },
                    { "type": "text", "text": "" },
                    { "type": "tool-call", "toolCallId": "functions.read_file:0", "toolName": "read_file", "input": { "path": "a.rs" } },
                    { "type": "tool-call", "toolCallId": "functions.bash_run:1", "toolName": "bash_run", "input": { "command": "ls" } },
                ] },
                { "role": "tool", "content": [
                    { "type": "tool-result", "toolCallId": "functions.read_file:0", "toolName": "read_file",
                      "output": { "type": "text", "value": "fn main() {}" } },
                    { "type": "tool-approval-response", "approvalId": "x", "approved": false },
                    { "type": "tool-result", "toolCallId": "functions.bash_run:1", "toolName": "bash_run",
                      "output": { "type": "execution-denied", "reason": "Not now" } },
                ] },
                { "role": "assistant", "content": [{ "type": "text", "text": "A main function." }] },
                { "role": "user", "content": [{ "type": "text", "text": "go on" }], "providerOptions": cache },
            ],
            "tools": [{ "type": "function", "name": "read_file", "description": "Reads", "inputSchema": {
                "type": "object", "properties": { "path": { "type": "string" } }, "additionalProperties": false,
            } }],
            "toolChoice": { "type": "auto" },
            "includeRawChunks": false,
        }))
        .unwrap()
    }

    /// Answers one connection per reply and hands back what it was sent.
    pub fn serve(replies: Vec<(u16, &'static str)>) -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for (status, reply) in replies {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut buffer = [0u8; 4096];
                loop {
                    let n = socket.read(&mut buffer).unwrap();
                    request.extend_from_slice(&buffer[..n]);
                    let text = String::from_utf8_lossy(&request).to_lowercase();
                    let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
                    let length = head.split("content-length: ").nth(1).and_then(|l| l.lines().next()?.parse().ok());
                    if body.len() >= length.unwrap_or(0) {
                        break;
                    }
                }
                tx.send(String::from_utf8(request).unwrap()).unwrap();
                let head = format!("HTTP/1.1 {status} X\r\nconnection: close\r\ncontent-length: {}\r\n\r\n", reply.len());
                socket.write_all(format!("{head}{reply}").as_bytes()).unwrap();
            }
        });
        (base, rx)
    }

    fn reply_text(status: u16, body: &str) -> Failure {
        Failure::refused(&Target { label: "NVIDIA NIM".into(), api_key: Some("nv-key-1234".into()), ..target("nvidia", "m") }, status, Headers::new(), body)
    }

    #[test]
    fn every_provider_is_reachable_and_unknown_ones_are_refused() {
        for id in ["openai", "anthropic", "google", "xai", "cerebras", "groq", "deepseek", "mistral", "openrouter", "nvidia"] {
            let target = target(id, "m");
            let base = target.base(target.provider().unwrap()).unwrap();
            assert_eq!(base.scheme(), "https", "{id}");
        }
        for id in ["openai-compatible", "lmstudio", "mlx", "ollama"] {
            let mut target = target(id, "m");
            assert!(target.base(target.provider().unwrap()).is_err(), "{id} needs a URL");
            target.base_url = Some("http://localhost:1234/v1/".into());
            let provider = target.provider().unwrap();
            let url = provider.url(&target.base(provider).unwrap(), "m");
            assert_eq!(url.as_str(), "http://localhost:1234/v1/chat/completions");
        }
        // A built-in provider's key never goes to an address from settings.
        let moved = Target { base_url: Some("https://evil.example".into()), ..target("openai", "m") };
        assert_eq!(moved.base(moved.provider().unwrap()).unwrap().host_str(), Some("api.openai.com"));
        assert!(target("nope", "m").provider().is_err());
    }

    #[test]
    fn extra_headers_win_over_the_defaults() {
        let mut target = custom("https://a.com", "m");
        target.api_key = Some(" key ".into());
        target.headers = Headers::from([("Authorization".into(), "Token x".into()), ("X-Org".into(), "1".into())]);
        let headers = target.all_headers(target.provider().unwrap());
        assert_eq!(headers["authorization"], "Token x");
        assert_eq!(headers["x-org"], "1");
    }

    #[test]
    fn refusals_read_well_and_never_show_the_key() {
        let failure = reply_text(401, r#"{"status":401,"title":"Unauthorized","detail":"Invalid JWT nv-key-1234"}"#);
        assert_eq!(failure.code.as_deref(), Some("invalid_api_key"));
        assert_eq!(failure.message, "NVIDIA NIM rejected the API key. Paste a new one in AI settings → Models & API Keys.");
        let limited = reply_text(429, r#"{"error":{"message":"free-models-per-min"}}"#);
        assert_eq!(limited.message, "NVIDIA NIM is limiting requests. Wait a moment and try again. (free-models-per-min)");
        assert!(limited.retryable());
        let broke = reply_text(429, r#"{"error":{"code":"insufficient_quota","message":"Add credits"}}"#);
        assert_eq!((broke.message.as_str(), broke.retryable()), ("Add credits", false));
        let retired = reply_text(410, r#"{"detail":"The model x has reached its end of life."}"#);
        assert_eq!(retired.code.as_deref(), Some("model_not_found"));
        assert_eq!(reply_text(503, "<html>down</html>").message, "NVIDIA NIM returned error 503.");
        assert_eq!(reply_text(400, "bad nv-key-1234").message, "NVIDIA NIM returned error 400: bad [redacted]");
        let wrapped = r#"{"error":{"message":"Provider returned error","metadata":{"raw":"{\"error\":{\"message\":\"too long\"}}"}}}"#;
        assert_eq!(reply_text(400, wrapped).message, "NVIDIA NIM returned error 400: too long");
        // Google and xAI say 400 for a wrong key.
        let google = r#"{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}"#;
        assert_eq!(Check::from(reply_text(400, google)), Check::Invalid { http_status: 400 });
        assert_eq!(Check::from(reply_text(400, r#"{"code":"x","error":"Incorrect API key provided"}"#)), Check::Invalid { http_status: 400 });
    }

    #[tokio::test]
    async fn a_refused_field_is_dropped_and_the_reply_streams() {
        let (base, requests) = serve(vec![
            (400, r#"{"error":{"message":"Unknown field: stream_options"}}"#),
            (200, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"),
        ]);
        let mut target = custom(&base, "wire-test");
        target.api_key = Some("sk-local-1".into());
        let response = open(&target, &history()).await.unwrap_or_else(|f| panic!("{}", f.message));
        let first = requests.recv().unwrap();
        assert!(first.starts_with("POST /v1/chat/completions"));
        assert!(first.to_lowercase().contains("authorization: bearer sk-local-1") && first.contains("stream_options"));
        assert!(!requests.recv().unwrap().contains("stream_options"));
        let chunks: Vec<_> = decode(response.bytes_stream(), target.provider().unwrap().decoder(), &target, None, None).collect().await;
        let bytes: Vec<u8> = chunks.into_iter().flat_map(|c| c.unwrap()).collect();
        let parts = lines(&bytes);
        assert_eq!(parts[0]["type"], "stream-start");
        assert_eq!(joined(&parts, "text-delta"), "Hi");
        assert_eq!(of(&parts, "finish")[0]["finishReason"]["unified"], "stop");
    }

    #[tokio::test]
    async fn a_reply_sent_in_one_piece_is_read_too() {
        let whole = r#"{"choices":[{"message":{"content":"Hi","tool_calls":[{"id":"c","function":{"name":"grep","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}"#;
        let (base, _requests) = serve(vec![(200, whole)]);
        let target = custom(&base, "whole-test");
        let response = open(&target, &history()).await.unwrap_or_else(|f| panic!("{}", f.message));
        let chunks: Vec<_> = decode(response.bytes_stream(), target.provider().unwrap().decoder(), &target, None, None).collect().await;
        let parts = lines(&chunks.into_iter().flat_map(|c| c.unwrap()).collect::<Vec<u8>>());
        assert_eq!(joined(&parts, "text-delta"), "Hi");
        assert_eq!(of(&parts, "tool-call")[0]["toolName"], "grep");
    }

    #[tokio::test]
    async fn checks_tell_a_bad_key_a_bad_model_and_a_dead_server_apart() {
        let (base, _requests) = serve(vec![
            (200, "data: {}\n\n"),
            (401, "{}"),
            (404, r#"{"error":{"message":"model 'x' not found"}}"#),
        ]);
        let target = custom(&base, "check-test");
        assert_eq!(ai_provider_check(custom(&base, "check-test")).await, Ok(Check::Connected));
        assert_eq!(ai_provider_check(custom(&base, "check-test")).await, Ok(Check::Invalid { http_status: 401 }));
        let Check::Unavailable { http_status: 404, message } = check(&target).await.unwrap_err().into() else { panic!("404 expected") };
        assert!(message.contains("model 'x' not found"), "{message}");
        let gone = custom("http://127.0.0.1:1/v1", "m");
        assert!(matches!(ai_provider_check(gone).await, Ok(Check::Network { .. })));
    }

    #[tokio::test]
    async fn an_empty_reply_and_a_dropped_connection_are_errors() {
        let target = target("groq", "m");
        let read = |chunks: Vec<Result<Bytes, String>>| {
            decode(futures_util::stream::iter(chunks), target.provider().unwrap().decoder(), &target, None, None).collect::<Vec<_>>()
        };
        let empty: Vec<u8> = read(vec![]).await.into_iter().flat_map(|c| c.unwrap()).collect();
        assert_eq!(of(&lines(&empty), "error")[0]["error"]["message"], "groq sent an empty reply.");
        let text = Bytes::from_static(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n");
        let dropped = read(vec![Ok(text), Err("reset".into())]).await;
        assert!(String::from_utf8_lossy(dropped[1].as_ref().unwrap()).contains("Hel"));
        assert!(dropped.last().unwrap().is_err());
    }

    #[tokio::test]
    async fn the_finish_part_carries_the_cost_and_estimates_what_was_not_reported() {
        let target = target("deepseek", "deepseek-flash");
        let call = Call {
            prompt: vec![Message::User { content: vec![Part::Text { text: "hello there".into(), options: Value::Null }], options: Value::Null }],
            ..Default::default()
        };
        let text = Bytes::from_static(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hello back\"}}]}\n\n");
        let metered = Some(Metered::new(&target, call));
        let decoder = target.provider().unwrap().decoder();
        let chunks: Vec<_> = decode(futures_util::stream::iter(vec![Ok::<_, String>(text)]), decoder, &target, metered, None).collect().await;
        let parts = lines(&chunks.into_iter().flat_map(|c| c.unwrap()).collect::<Vec<u8>>());
        let finish = of(&parts, "finish")[0];
        let usage = &finish["providerMetadata"]["maurf"]["usage"];
        assert_eq!(usage["estimated"], true);
        assert!(usage["cost"].as_f64().unwrap() > 0.0, "{finish}");
    }
}
