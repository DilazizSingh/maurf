//! What kind of work a prompt asks for, from fixed clues: the chat mode, error
//! output, attachments and wording. Takes microseconds and sends nothing
//! anywhere. A prompt without a clear clue is `Other`.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

/// Earlier ones win when the clues are even.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Task {
    Commit,
    Debug,
    Plan,
    Refactor,
    Review,
    Summary,
    Code,
    Question,
    Other,
}

impl Task {
    pub const ALL: [Task; 9] = [
        Task::Question,
        Task::Code,
        Task::Refactor,
        Task::Debug,
        Task::Plan,
        Task::Review,
        Task::Summary,
        Task::Commit,
        Task::Other,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Commit => "Commit message",
            Self::Debug => "Debugging",
            Self::Plan => "Planning",
            Self::Refactor => "Large refactor",
            Self::Review => "Code review",
            Self::Summary => "Summary",
            Self::Code => "Writing code",
            Self::Question => "Quick question",
            Self::Other => "General",
        }
    }

    /// The same, as a stage of a longer task.
    pub fn stage(self) -> &'static str {
        match self {
            Self::Plan => "planning",
            Self::Debug => "debugging",
            _ => "edits",
        }
    }
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Ask,
    Plan,
    #[default]
    Agent,
    /// Agent's tools, aimed at finding a root cause.
    Debug,
}

#[derive(Debug, PartialEq)]
pub struct Verdict {
    pub task: Task,
    /// False when another kind is nearly as likely, or nothing pointed anywhere.
    pub sure: bool,
    /// What it was judged by, for the log. Never words from the prompt.
    pub clues: Vec<&'static str>,
}

/// Longer prompts say what they want early on.
const READ: usize = 4_000;
/// A prompt longer than this is no quick question.
const QUICK: usize = 300;
const MANY_FILES: usize = 4;

fn pattern(text: &str) -> Regex {
    Regex::new(&format!("(?i){text}")).expect("task pattern")
}

struct Clue {
    task: Task,
    name: &'static str,
    points: u32,
    pattern: Regex,
}

static CLUES: LazyLock<Vec<Clue>> = LazyLock::new(|| {
    [
        (Task::Commit, "asks for a commit message", 9, r"^commit (message|msg)|\b(write|generate|draft|suggest|create|give me|need|propose)\b.{0,30}\bcommit (message|msg|title)s?(\s+(for|of|from|based|that|about|describing|please)\b|[\s.?!]*$)"),
        (Task::Debug, "debugging words", 3, r"\b(fix(es|ed|ing)?|debug(ging)?|bugs?|crash(es|ed|ing)?|broken|fail(s|ed|ing|ures?)?|(not|stopped) working|(does|do|did|is|are|wo|ca)n[’']?t (work|run|start|load|compile|build)(ing)?|troubleshoot|regression|root cause|hangs?|freez(es|ing)|(uncaught|unhandled|throws?)|stack ?trace|(this|the|these|that|an?|getting|following) (\w+ )?errors?|errors? (when|on|in|while|after|from))\b"),
        (Task::Plan, "planning words", 3, r"\b(plan(ning)?|architect(ure|ural)?|roadmap|strateg(y|ies)|milestones?|proposal|break (this|it) down|design (a|an|the|our|doc|document|decision)s?)\b"),
        (Task::Plan, "weighs options", 6, r"\b(trade-?offs?|pros and cons|(best|right|better|cleanest) (way|approach|strategy|architecture|structure|pattern)|how (should|would) (we|i|you)|should (we|i) (use|go|pick|choose|split|move))\b"),
        (Task::Refactor, "refactoring words", 4, r"\b(refactor(s|ed|ing)?|restructur(e|ing)|re-?organi[sz]e|migrat(e|es|ing|ion)|re-?write|re-?architect|moderni[sz]e|modulari[sz]e|decouple|clean ?up)\b"),
        (Task::Review, "review words", 4, r"\b(review(s|ed|ing)?|audit|critique|code smells?|security (check|holes?|issues?|risks?)|vulnerabilit(y|ies)|feedback on)\b"),
        (Task::Summary, "summary words", 4, r"\b(summar(y|ies|i[sz]e[sd]?|i[sz]ing)|tl;?dr|recap|overview|change ?log|release notes|key points|in a nutshell|condense)\b"),
        (Task::Code, "coding words", 2, r"\b(implement|write|add|create|build|generate|make|update|change|extend|support|integrate|set ?up|convert|rename|remove|delete|replace|move|wire|scaffold|insert|install|hook up|turn)\b"),
        (Task::Code, "carries out a plan", 7, r"\b(approve the plan|(implement|execute|build|carry out|follow) (it now|(the|this|that|your) (plan|steps?|design|proposal)))\b"),
        (Task::Question, "a question", 5, r"^(what([’']?s| is| are| does| do| did)|who|when|where|which|define|explain|describe|tell me|(the )?difference between)\b"),
        (Task::Question, "a question", 2, r"^(how|why|is|are|can|could|does|do|did|should|would|will|has|have)\b|\?\s*$"),
    ]
    .map(|(task, name, points, text)| Clue { task, name, points, pattern: pattern(text) })
    .into()
});

/// Attachments the composer puts in front of what the user typed.
static BLOCKS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r#"(?s)<(?:file|selection|snippet)\s[^>]*>.*?</(?:file|selection|snippet)>|<maurf-command\s[^>]*>"#)
});

/// Output of compilers, test runners and crashed programs.
static ERRORS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?m)Traceback \(most recent call last\)|\berror(\[E\d{4}\]|: | TS\d{4}:)|^\s*at .+[:(]\d+(:\d+)?\)?\s*$|\bpanicked at\b|^Caused by:|\bnpm (ERR!|error)|^(FAIL|FAILED|E  )\s|\b\w*(Error|Exception): |[Ss]egmentation fault|\bexit(ed with)? (code|status):? [1-9]|\bfatal: |\bcommand not found\b|undefined reference to",
    )
    .expect("error pattern")
});

static COURTESY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"^(hey|hi|hello|ok(ay)?|so|now|then|also|and|please|pls|kindly|just|(can|could|would|will) you|i (want|need) you to|i[’']?d like (you )?to|i (want|need) to|let[’']?s|help me( to)?|go ahead and)[,:!.]?\s+")
});

static WHOLE_PROJECT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"\b((across|throughout|everywhere)\b|(every|all)( of)?( the| our)? (files?|usages?|callers?|components?|modules?|occurrences?|call ?sites?|imports?|tests?|screens?|pages?)|(whole|entire) (code ?base|project|repo(sitory)?|app|module))")
});

static CARRY_ON: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(continue|resume|keep going|carry on)\b"));

static REPLY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"^(y|yes|yep|yeah|no|nope|ok(ay)?|sure|go|do (it|that|so)|proceed|next|again|try again|retry|done|thanks?|thank you|perfect|great|good|nice|approved?|sounds good|looks good|lgtm|the (first|second|third|last) one|option \w+|\d+)\b")
});

/// Without attachments and "could you please".
fn typed(prompt: &str) -> String {
    let text = BLOCKS.replace_all(prompt, " ");
    let mut text = text.trim();
    while let Some(polite) = COURTESY.find(text) {
        text = &text[polite.end()..];
    }
    text.chars().take(READ).collect()
}

/// `previous` is the kind of work this chat was on before the prompt.
pub fn classify(prompt: &str, mode: Mode, previous: Option<Task>) -> Verdict {
    if mode == Mode::Plan {
        return Verdict { task: Task::Plan, sure: true, clues: vec!["plan mode"] };
    }
    if mode == Mode::Debug {
        return Verdict { task: Task::Debug, sure: true, clues: vec!["debug mode"] };
    }
    let text = typed(prompt);
    if let Some(task) = previous.filter(|_| CARRY_ON.is_match(&text)) {
        return Verdict { task, sure: true, clues: vec!["carries on"] };
    }
    let quick = text.chars().count() <= QUICK;
    let mut points = [0u32; Task::ALL.len()];
    let mut clues = Vec::new();
    for clue in CLUES.iter() {
        let Some(found) = clue.pattern.find(&text) else { continue };
        if clue.task == Task::Question && !quick {
            continue;
        }
        // "Refactor this so adding tests is easy" is told by its first word.
        let worth = clue.points + if found.start() == 0 { 2 } else { 0 };
        let so_far = &mut points[clue.task as usize];
        // A question is told once, by its first word or by its mark.
        *so_far = if clue.task == Task::Question { clue.points.max(*so_far) } else { *so_far + worth };
        if !clues.contains(&clue.name) {
            clues.push(clue.name);
        }
    }
    if ERRORS.is_match(prompt) {
        points[Task::Debug as usize] += 7;
        clues.push("error output");
    }
    if clues.is_empty() {
        return match previous {
            Some(task) if quick && REPLY.is_match(&text) => Verdict { task, sure: true, clues: vec!["a short reply"] },
            _ => Verdict { task: Task::Other, sure: false, clues },
        };
    }
    match mode {
        Mode::Agent | Mode::Debug => points[Task::Code as usize] += 1,
        _ => points[Task::Question as usize] += 1,
    }

    let mut ranked: Vec<(Task, u32)> = Task::ALL.map(|t| (t, points[t as usize])).into();
    ranked.sort_by_key(|(task, points)| (std::cmp::Reverse(*points), *task as usize));
    let (mut task, best) = ranked[0];
    if task == Task::Code {
        let files = prompt.matches("<file ").count();
        if WHOLE_PROJECT.is_match(&text) {
            task = Task::Refactor;
            clues.push("all over the project");
        } else if files >= MANY_FILES {
            task = Task::Refactor;
            clues.push("many files");
        }
    }
    Verdict { task, sure: best >= ranked[1].1 + 2, clues }
}

/// One finished tool call.
#[derive(Deserialize, Debug)]
pub struct Action {
    pub tool: String,
    pub ok: bool,
}

/// Every change of model reads the conversation anew, at full price.
const MOST_STAGES: usize = 4;

/// What the agent is at now: a large change is planned before it is made, and a
/// check that fails after an edit has to be understood before the next one.
pub fn stage(task: Task, done: &[Action]) -> Task {
    let edits = if task == Task::Debug { Task::Code } else { task };
    let mut now = match task {
        Task::Refactor => Task::Plan,
        Task::Code | Task::Debug => task,
        _ => return task,
    };
    let (mut edited, mut changes) = (false, 0);
    for action in done {
        let next = match action.tool.as_str() {
            "edit" | "multi_edit" | "write_file" | "create_directory" => {
                edited = true;
                edits
            }
            "todo_write" if now == Task::Plan => edits,
            "bash_run" | "run_tests" | "run_app" if edited && !action.ok => Task::Debug,
            _ => now,
        };
        if next != now && changes < MOST_STAGES {
            now = next;
            changes += 1;
        }
    }
    now
}

/// Asks a small model to sort a prompt the clues say too little about.
pub const QUESTION: &str = "Sort the request a user sent to a coding assistant into one kind of work. Don't carry it out.\n\
    question: a quick question or explanation\n\
    code: write or change some code\n\
    refactor: a large change across many files\n\
    debug: find or fix an error or wrong behavior\n\
    plan: plan, design or compare approaches\n\
    review: check code for problems\n\
    summary: summarize or document\n\
    commit: write a commit message\n\
    other: anything else\n\
    Answer with that one word only.";

/// What the small model gets to read.
pub fn excerpt(prompt: &str) -> String {
    typed(prompt).chars().take(1_500).collect()
}

pub fn parse_answer(answer: &str) -> Option<Task> {
    let answer = answer.to_lowercase();
    let mut words = answer.split(|c: char| !c.is_ascii_alphabetic());
    words.find_map(|word| serde_json::from_value(word.into()).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(prompt: &str, mode: Mode) -> Task {
        classify(prompt, mode, None).task
    }

    #[test]
    fn sorts_everyday_prompts() {
        for (prompt, expected) in [
            ("What does the useEffect cleanup do?", Task::Question),
            ("where is the retry logic for failed requests?", Task::Question),
            ("what is a database migration", Task::Question),
            ("Explain how this function works", Task::Question),
            ("is this thread safe?", Task::Question),
            ("Add a dark mode toggle to the header", Task::Code),
            ("can you please write a function that parses CSV?", Task::Code),
            ("Add error handling to the upload route", Task::Code),
            ("I'd like to add tests for the parser", Task::Code),
            ("Refactor the auth module so it is easier to test", Task::Refactor),
            ("Migrate the project from webpack to vite", Task::Refactor),
            ("Rename getUser to fetchUser across the codebase", Task::Refactor),
            ("Replace moment with date-fns in all files", Task::Refactor),
            ("Fix the login button, nothing happens on click", Task::Debug),
            ("why does the build fail on Windows?", Task::Debug),
            ("The app crashes when I open settings", Task::Debug),
            ("I'm getting this error when I add a user", Task::Debug),
            ("How should we structure the new billing service?", Task::Plan),
            ("what's the best way to cache these responses?", Task::Plan),
            ("Design a plugin architecture for the editor", Task::Plan),
            ("Review my changes for security issues", Task::Review),
            ("Summarize what this module does", Task::Summary),
            ("give me a tl;dr of the README", Task::Summary),
            ("write a commit message for these changes", Task::Commit),
            ("Generate a commit message", Task::Commit),
            ("I approve the plan above. Implement it now: follow the steps in order", Task::Code),
            ("the sidebar is a bit too wide", Task::Other),
            ("", Task::Other),
        ] {
            assert_eq!(task(prompt, Mode::Agent), expected, "{prompt}");
        }
        assert_eq!(task("Fix the commit message generator", Mode::Agent), Task::Debug);
        assert_eq!(task("why does the build fail?", Mode::Ask), Task::Debug);
        assert_eq!(task("what's the best way to cache this?", Mode::Ask), Task::Plan);
        assert_eq!(task("what does this do?", Mode::Plan), Task::Plan);
        assert_eq!(task("add a settings page", Mode::Debug), Task::Debug);
    }

    #[test]
    fn reads_attachments_for_errors_only() {
        let trace = "<selection source=\"terminal\">\nTypeError: x is undefined\n    at run (a.js:3:1)\n</selection>\n\n";
        assert_eq!(task(&format!("{trace}what is this?"), Mode::Ask), Task::Debug);
        assert_eq!(task("error[E0382]: borrow of moved value: `a`", Mode::Agent), Task::Debug);
        let file = "<file name=\"a.md\" mediaType=\"text/plain\">\nrefactor, fix and review everything\n</file>\n\n";
        assert_eq!(task(&format!("{file}what is this about?"), Mode::Ask), Task::Question);
        assert_eq!(task(&format!("{}Add logging", file.repeat(4)), Mode::Agent), Task::Refactor);
    }

    #[test]
    fn short_replies_stay_with_the_task() {
        let after = |prompt: &str| classify(prompt, Mode::Agent, Some(Task::Debug));
        assert_eq!(after("yes, do it").task, Task::Debug);
        assert_eq!(after("Continue from where you stopped. Don't recap.").task, Task::Debug);
        assert_eq!(after("Resume the task that failed.\n\nGoal: write a summary").task, Task::Debug);
        assert_eq!(after("ok now write a commit message").task, Task::Commit);
        assert_eq!(after("the sidebar is a bit too wide").task, Task::Other);
        assert!(!after("the sidebar is a bit too wide").sure);
        assert!(after("Refactor the parser").sure);
    }

    #[test]
    fn a_task_moves_through_its_stages() {
        let did = |calls: &[(&str, bool)]| calls.iter().map(|(tool, ok)| Action { tool: (*tool).into(), ok: *ok }).collect::<Vec<_>>();
        assert_eq!(stage(Task::Refactor, &[]), Task::Plan);
        assert_eq!(stage(Task::Refactor, &did(&[("read_file", true), ("bash_run", false)])), Task::Plan);
        assert_eq!(stage(Task::Refactor, &did(&[("todo_write", true)])), Task::Refactor);
        assert_eq!(stage(Task::Debug, &did(&[("edit", true)])), Task::Code);
        assert_eq!(stage(Task::Code, &did(&[("edit", true), ("run_tests", false)])), Task::Debug);
        assert_eq!(stage(Task::Code, &did(&[("edit", true), ("run_tests", false), ("edit", true)])), Task::Code);
        assert_eq!(stage(Task::Question, &did(&[("edit", true)])), Task::Question);
        // It settles instead of going back and forth forever.
        let cycles = did(&[("edit", true), ("run_tests", false)].repeat(3));
        assert_eq!(stage(Task::Code, &cycles), stage(Task::Code, &did(&[("edit", true), ("run_tests", false)].repeat(9))));
    }

    #[test]
    fn reads_a_small_models_answer() {
        assert_eq!(parse_answer("Debug."), Some(Task::Debug));
        assert_eq!(parse_answer("**refactor**\n"), Some(Task::Refactor));
        assert_eq!(parse_answer("I cannot say"), None);
    }
}
