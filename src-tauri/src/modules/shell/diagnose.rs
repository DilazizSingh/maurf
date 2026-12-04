//! Turns command output into structured problems (compiler, linter, crash)
//! and test results, so the chat can list them and the agent can fix them.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

const MAX_PROBLEMS: usize = 50;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Problem {
    pub file: String,
    pub line: u32,
    pub column: Option<u32>,
    pub severity: &'static str,
    pub message: String,
    pub source: &'static str,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct TestFailure {
    pub name: String,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub message: String,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct TestSummary {
    pub framework: &'static str,
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
    pub failures: Vec<TestFailure>,
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("diagnose pattern")
}

static ANSI: LazyLock<Regex> = LazyLock::new(|| re(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07"));

pub fn strip_ansi(text: &str) -> std::borrow::Cow<'_, str> {
    ANSI.replace_all(text, "")
}

// ── problems ────────────────────────────────────────────────────────────────

static RUSTC_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"^(error|warning)(?:\[\w+\])?: (.+)$"));
static RUSTC_AT: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*--> (.+?):(\d+):(\d+)"));
static PANIC: LazyLock<Regex> =
    LazyLock::new(|| re(r"panicked at (?:'(.*)', )?(.+?):(\d+):(\d+):?\s*(.*)$"));
static TSC_PAREN: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+: .+)$"));
static TSC_DASH: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(.+?):(\d+):(\d+) - (error|warning) (TS\d+: .+)$"));
/// gcc, clang, go build, mypy, ruff, eslint `unix` format.
static GENERIC: LazyLock<Regex> = LazyLock::new(|| {
    re(r"^((?:[A-Za-z]:)?[^:\s][^:]*\.[A-Za-z]\w*):(\d+)(?::(\d+))?:\s+(?:(fatal error|error|warning|note)\s*:\s*)?(.+)$")
});
static ESLINT_FILE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^((?:[A-Za-z]:\\|/)\S.*\.[A-Za-z]\w*)$"));
static ESLINT_ROW: LazyLock<Regex> =
    LazyLock::new(|| re(r"^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}\S+)?$"));
static PY_FRAME: LazyLock<Regex> = LazyLock::new(|| re(r#"^\s*File "(.+?)", line (\d+)"#));
static NODE_ERROR: LazyLock<Regex> = LazyLock::new(|| re(r"^(?:Uncaught )?(\w*Error): (.+)$"));
static STACK_FRAME: LazyLock<Regex> =
    LazyLock::new(|| re(r"^\s+at (?:.*?\()?((?:[A-Za-z]:)?[^():]+):(\d+):(\d+)\)?$"));

fn resolve(cwd: &Path, file: &str) -> String {
    let file = file.trim();
    // A leading slash counts as absolute even on Windows (WSL and Node paths).
    if file.starts_with(['/', '\\'])
        || Path::new(file).is_absolute()
        || cwd.as_os_str().is_empty()
    {
        return file.to_string();
    }
    // shortcut: plain join; a WSL path under a Windows host stays as printed.
    cwd.join(file.trim_start_matches("./")).to_string_lossy().into_owned()
}

fn num(s: &str) -> u32 {
    s.parse().unwrap_or(0)
}

/// Compiler, linter and crash locations in `text`, paths resolved against `cwd`.
pub fn problems(text: &str, cwd: &Path) -> Vec<Problem> {
    let text = strip_ansi(text);
    let lines: Vec<&str> = text.lines().collect();
    let mut out: Vec<Problem> = Vec::new();
    let push = |p: Problem, out: &mut Vec<Problem>| {
        if out.len() < MAX_PROBLEMS
            && !out
                .iter()
                .any(|o| o.file == p.file && o.line == p.line && o.message == p.message)
        {
            out.push(p);
        }
    };
    let mut eslint_file: Option<String> = None;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if let Some(c) = RUSTC_HEAD.captures(line) {
            let at = lines[i + 1..lines.len().min(i + 4)]
                .iter()
                .find_map(|l| RUSTC_AT.captures(l));
            if let Some(at) = at {
                push(
                    Problem {
                        file: resolve(cwd, &at[1]),
                        line: num(&at[2]),
                        column: Some(num(&at[3])),
                        severity: if &c[1] == "error" { "error" } else { "warning" },
                        message: c[2].to_string(),
                        source: "rustc",
                    },
                    &mut out,
                );
            }
        } else if let Some(c) = PANIC.captures(line) {
            let message = c
                .get(1)
                .map(|m| m.as_str().to_string())
                .filter(|m| !m.is_empty())
                .or_else(|| Some(c[5].to_string()).filter(|m| !m.is_empty()))
                .or_else(|| lines.get(i + 1).map(|l| l.trim().to_string()))
                .unwrap_or_else(|| "panicked".into());
            push(
                Problem {
                    file: resolve(cwd, &c[2]),
                    line: num(&c[3]),
                    column: Some(num(&c[4])),
                    severity: "error",
                    message,
                    source: "panic",
                },
                &mut out,
            );
        } else if let Some(c) = TSC_PAREN.captures(line).or_else(|| TSC_DASH.captures(line)) {
            push(
                Problem {
                    file: resolve(cwd, &c[1]),
                    line: num(&c[2]),
                    column: Some(num(&c[3])),
                    severity: if &c[4] == "error" { "error" } else { "warning" },
                    message: c[5].to_string(),
                    source: "tsc",
                },
                &mut out,
            );
        } else if line.starts_with("Traceback (most recent call last)") {
            let mut frame = None;
            let mut j = i + 1;
            while j < lines.len() && (lines[j].starts_with(' ') || lines[j].is_empty()) {
                if let Some(c) = PY_FRAME.captures(lines[j]) {
                    frame = Some((c[1].to_string(), num(&c[2])));
                }
                j += 1;
            }
            if let (Some((file, line_no)), Some(message)) = (frame, lines.get(j)) {
                push(
                    Problem {
                        file: resolve(cwd, &file),
                        line: line_no,
                        column: None,
                        severity: "error",
                        message: message.trim().to_string(),
                        source: "python",
                    },
                    &mut out,
                );
            }
            i = j;
        } else if let Some(c) = NODE_ERROR.captures(line) {
            let frame = lines[i + 1..lines.len().min(i + 12)]
                .iter()
                .take_while(|l| l.trim_start().starts_with("at "))
                .filter_map(|l| STACK_FRAME.captures(l))
                .find(|f| !f[1].contains("node_modules") && !f[1].starts_with("node:"));
            if let Some(f) = frame {
                push(
                    Problem {
                        file: resolve(cwd, &f[1]),
                        line: num(&f[2]),
                        column: Some(num(&f[3])),
                        severity: "error",
                        message: format!("{}: {}", &c[1], &c[2]),
                        source: "node",
                    },
                    &mut out,
                );
            }
        } else if let Some(c) = GENERIC.captures(line) {
            let severity = c.get(4).map_or("error", |m| m.as_str());
            if severity != "note" {
                push(
                    Problem {
                        file: resolve(cwd, &c[1]),
                        line: num(&c[2]),
                        column: c.get(3).map(|m| num(m.as_str())),
                        severity: if severity == "warning" { "warning" } else { "error" },
                        message: c[5].to_string(),
                        source: "build",
                    },
                    &mut out,
                );
            }
        } else if let Some(c) = ESLINT_FILE.captures(line) {
            eslint_file = Some(c[1].to_string());
        } else if let (Some(file), Some(c)) = (&eslint_file, ESLINT_ROW.captures(line)) {
            push(
                Problem {
                    file: file.clone(),
                    line: num(&c[1]),
                    column: Some(num(&c[2])),
                    severity: if &c[3] == "error" { "error" } else { "warning" },
                    message: c[4].trim().to_string(),
                    source: "eslint",
                },
                &mut out,
            );
        } else if line.trim().is_empty() {
            eslint_file = None;
        }
        i += 1;
    }
    out
}

// ── tests ───────────────────────────────────────────────────────────────────

static CARGO_RESULT: LazyLock<Regex> = LazyLock::new(|| {
    re(r"^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored")
});
static CARGO_FAIL_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"^---- (\S+) stdout ----$"));
static PYTEST_SUMMARY: LazyLock<Regex> = LazyLock::new(|| re(r"^=+ (.+) in [\d.]+s.*=+$"));
static PYTEST_FAILED: LazyLock<Regex> = LazyLock::new(|| re(r"^FAILED (\S+?)(?: - (.*))?$"));
static PY_LOCATION: LazyLock<Regex> = LazyLock::new(|| re(r"^(\S+\.py):(\d+): "));
static VITEST_TESTS: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*Tests\s+(.+?)\s*\(\d+\)\s*$"));
static VITEST_FAIL: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*FAIL\s+(\S+) > (.+?)\s*$"));
static VITEST_AT: LazyLock<Regex> = LazyLock::new(|| re(r"❯ (\S+?):(\d+):(\d+)"));
static JEST_TESTS: LazyLock<Regex> = LazyLock::new(|| re(r"^Tests:\s+(.+)$"));
static JEST_FAIL: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*● (.+)$"));
static GO_RESULT: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*--- (PASS|FAIL|SKIP): (\S+)"));
static GO_LOCATION: LazyLock<Regex> = LazyLock::new(|| re(r"^\s+(\S+\.go):(\d+): (.+)$"));
static COUNT: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(\d+) (passed|failed|skipped|error|errors|todo|xfailed|xpassed|total)")
});

fn counts(summary: &str) -> (u32, u32, u32, Option<u32>) {
    let (mut passed, mut failed, mut skipped, mut total) = (0, 0, 0, None);
    for c in COUNT.captures_iter(summary) {
        let n = num(&c[1]);
        match &c[2] {
            "passed" | "xpassed" => passed += n,
            "failed" | "error" | "errors" => failed += n,
            "skipped" | "todo" | "xfailed" => skipped += n,
            _ => total = Some(n),
        }
    }
    (passed, failed, skipped, total)
}

fn summary(framework: &'static str, passed: u32, failed: u32, skipped: u32) -> TestSummary {
    TestSummary {
        framework,
        total: passed + failed + skipped,
        passed,
        failed,
        skipped,
        failures: Vec::new(),
    }
}

/// First line in `window` that looks like an error message.
fn error_line<'a>(window: &[&'a str]) -> Option<&'a str> {
    window
        .iter()
        .map(|l| l.trim())
        .find(|l| l.contains("Error") || l.starts_with("assert") || l.starts_with("expected"))
}

/// Test results in `text`, or None when it is not test-runner output.
pub fn tests(text: &str, cwd: &Path) -> Option<TestSummary> {
    let text = strip_ansi(text);
    let lines: Vec<&str> = text.lines().collect();
    let window = |i: usize, n: usize| &lines[i + 1..lines.len().min(i + 1 + n)];

    let cargo: Vec<_> = lines.iter().filter_map(|l| CARGO_RESULT.captures(l)).collect();
    if !cargo.is_empty() {
        let mut s = summary(
            "cargo",
            cargo.iter().map(|c| num(&c[1])).sum(),
            cargo.iter().map(|c| num(&c[2])).sum(),
            cargo.iter().map(|c| num(&c[3])).sum(),
        );
        for (i, l) in lines.iter().enumerate() {
            if let Some(c) = CARGO_FAIL_HEAD.captures(l) {
                let w = window(i, 12);
                let at = w.iter().find_map(|l| PANIC.captures(l));
                let message = at
                    .as_ref()
                    .and_then(|p| {
                        p.get(1)
                            .map(|m| m.as_str().to_string())
                            .or_else(|| Some(p[5].to_string()))
                            .filter(|m| !m.is_empty())
                    })
                    .or_else(|| {
                        let k = w.iter().position(|l| PANIC.is_match(l))?;
                        w.get(k + 1).map(|l| l.trim().to_string())
                    })
                    .unwrap_or_else(|| "failed".into());
                s.failures.push(TestFailure {
                    name: c[1].to_string(),
                    file: at.as_ref().map(|p| resolve(cwd, &p[2])),
                    line: at.as_ref().map(|p| num(&p[3])),
                    message,
                });
            }
        }
        return Some(s);
    }

    if let Some(c) = lines.iter().rev().find_map(|l| PYTEST_SUMMARY.captures(l)) {
        if COUNT.is_match(&c[1]) {
            let (p, f, sk, _) = counts(&c[1]);
            let mut s = summary("pytest", p, f, sk);
            for l in &lines {
                if let Some(c) = PYTEST_FAILED.captures(l) {
                    let node = c[1].to_string();
                    let file = node.split("::").next().unwrap_or(&node).to_string();
                    let line = lines
                        .iter()
                        .filter_map(|l| PY_LOCATION.captures(l))
                        .find(|m| m[1].ends_with(&file) || file.ends_with(&m[1]))
                        .map(|m| num(&m[2]));
                    s.failures.push(TestFailure {
                        name: node.clone(),
                        file: Some(resolve(cwd, &file)),
                        line,
                        message: c.get(2).map_or("failed".into(), |m| m.as_str().to_string()),
                    });
                }
            }
            return Some(s);
        }
    }

    if let Some(c) = lines.iter().find_map(|l| VITEST_TESTS.captures(l)) {
        let (p, f, sk, _) = counts(&c[1]);
        let mut s = summary("vitest", p, f, sk);
        for (i, l) in lines.iter().enumerate() {
            if let Some(c) = VITEST_FAIL.captures(l) {
                let w = window(i, 30);
                let at = w
                    .iter()
                    .filter_map(|l| VITEST_AT.captures(l))
                    .find(|a| a[1].ends_with(&c[1]) || c[1].ends_with(&a[1]));
                let name = format!("{} > {}", &c[1], &c[2]);
                if s.failures.iter().any(|f| f.name == name) {
                    continue;
                }
                s.failures.push(TestFailure {
                    name,
                    file: Some(resolve(cwd, &c[1])),
                    line: at.map(|a| num(&a[2])),
                    message: error_line(w).unwrap_or("failed").to_string(),
                });
            }
        }
        return Some(s);
    }

    if let Some(c) = lines.iter().find_map(|l| JEST_TESTS.captures(l)) {
        let (p, f, sk, total) = counts(&c[1]);
        let mut s = summary("jest", p, f, sk);
        s.total = total.unwrap_or(s.total);
        for (i, l) in lines.iter().enumerate() {
            if let Some(c) = JEST_FAIL.captures(l) {
                let w = window(i, 40);
                let at = w
                    .iter()
                    .filter_map(|l| STACK_FRAME.captures(l))
                    .find(|f| !f[1].contains("node_modules"));
                s.failures.push(TestFailure {
                    name: c[1].trim().to_string(),
                    file: at.as_ref().map(|f| resolve(cwd, &f[1])),
                    line: at.as_ref().map(|f| num(&f[2])),
                    message: w
                        .iter()
                        .map(|l| l.trim())
                        .find(|l| !l.is_empty())
                        .unwrap_or("failed")
                        .to_string(),
                });
            }
        }
        return Some(s);
    }

    let go: Vec<_> = lines
        .iter()
        .enumerate()
        .filter_map(|(i, l)| GO_RESULT.captures(l).map(|c| (i, c)))
        .collect();
    if !go.is_empty() {
        let n = |kind: &str| go.iter().filter(|(_, c)| &c[1] == kind).count() as u32;
        let mut s = summary("go", n("PASS"), n("FAIL"), n("SKIP"));
        for (i, c) in go.iter().filter(|(_, c)| &c[1] == "FAIL") {
            let at = window(*i, 10).iter().find_map(|l| GO_LOCATION.captures(l));
            s.failures.push(TestFailure {
                name: c[2].to_string(),
                file: at.as_ref().map(|a| resolve(cwd, &a[1])),
                line: at.as_ref().map(|a| num(&a[2])),
                message: at.as_ref().map_or("failed".into(), |a| a[3].to_string()),
            });
        }
        return Some(s);
    }
    None
}

/// Both, with a location already listed as a test failure kept out of problems.
pub fn analyze(text: &str, cwd: &Path) -> (Vec<Problem>, Option<TestSummary>) {
    let tests = tests(text, cwd);
    let mut problems = problems(text, cwd);
    if let Some(t) = &tests {
        problems.retain(|p| {
            !t.failures
                .iter()
                .any(|f| f.file.as_deref() == Some(p.file.as_str()) && f.line == Some(p.line))
        });
    }
    (problems, tests)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cwd() -> std::path::PathBuf {
        std::env::temp_dir().join("proj")
    }

    fn rel(p: &str) -> String {
        cwd().join(p).to_string_lossy().into_owned()
    }

    #[test]
    fn rustc_tsc_generic_python_node_and_eslint_problems() {
        let out = "\
error[E0308]: mismatched types
  --> src/main.rs:4:18
   |
warning: unused variable: `x`
 --> src/lib.rs:2:9
error: could not compile `demo`
src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.
web/x.ts:9:1 - error TS1005: ';' expected.
main.c:5:3: error: expected ';' before '}' token
./main.go:7:2: undefined: foo
Traceback (most recent call last):
  File \"app.py\", line 10, in <module>
    main()
  File \"app.py\", line 6, in main
    raise ValueError('bad')
ValueError: bad
TypeError: x is not a function
    at run (/srv/app/index.js:12:5)
    at Object.<anonymous> (/srv/app/node_modules/lib.js:1:1)
";
        let p = problems(out, &cwd());
        let brief: Vec<_> = p
            .iter()
            .map(|p| (p.source, p.severity, p.line, p.message.as_str()))
            .collect();
        assert_eq!(
            brief,
            vec![
                ("rustc", "error", 4, "mismatched types"),
                ("rustc", "warning", 2, "unused variable: `x`"),
                ("tsc", "error", 3, "TS2322: Type 'string' is not assignable to type 'number'."),
                ("tsc", "error", 9, "TS1005: ';' expected."),
                ("build", "error", 5, "expected ';' before '}' token"),
                ("build", "error", 7, "undefined: foo"),
                ("python", "error", 6, "ValueError: bad"),
                ("node", "error", 12, "TypeError: x is not a function"),
            ]
        );
        assert_eq!(p[0].file, rel("src/main.rs"));
        assert_eq!(p[5].file, rel("main.go"));
        assert_eq!(p[7].file, "/srv/app/index.js");

        let eslint = "\n/repo/src/a.js\n  3:10  error    'x' is defined but never used  no-unused-vars\n  5:1   warning  Unexpected console statement   no-console\n\n";
        let e = problems(eslint, &cwd());
        assert_eq!(e.len(), 2);
        assert_eq!((e[0].file.as_str(), e[0].line, e[0].column), ("/repo/src/a.js", 3, Some(10)));
        assert_eq!(e[0].message, "'x' is defined but never used");
        assert_eq!(e[1].severity, "warning");
    }

    #[test]
    fn plain_logs_have_no_problems() {
        let log = "Compiling demo v0.1.0\n   Finished dev in 1.2s\n12:30:45 server started\nGET /index.html 200\n";
        assert!(problems(log, &cwd()).is_empty());
        assert!(tests(log, &cwd()).is_none());
    }

    #[test]
    fn cargo_test_results_and_failures() {
        let out = "\
running 3 tests
test a ... ok
test tests::adds ... FAILED

failures:

---- tests::adds stdout ----

thread 'tests::adds' panicked at src/lib.rs:10:9:
assertion `left == right` failed
  left: 3

test result: FAILED. 2 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s

test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.10s
";
        let (problems, t) = analyze(out, &cwd());
        let t = t.unwrap();
        assert_eq!((t.framework, t.total, t.passed, t.failed, t.skipped), ("cargo", 8, 6, 1, 1));
        assert_eq!(t.failures[0].name, "tests::adds");
        assert_eq!(t.failures[0].file.as_deref(), Some(rel("src/lib.rs").as_str()));
        assert_eq!(t.failures[0].line, Some(10));
        assert_eq!(t.failures[0].message, "assertion `left == right` failed");
        assert!(problems.is_empty(), "the panic is listed as a test failure only");
    }

    #[test]
    fn pytest_vitest_jest_and_go_results() {
        let py = "\
tests/test_math.py:12: AssertionError
=========================== short test summary info ============================
FAILED tests/test_math.py::test_add - assert 3 == 4
==================== 1 failed, 3 passed, 1 skipped in 0.12s ====================
";
        let t = tests(py, &cwd()).unwrap();
        assert_eq!((t.framework, t.total, t.passed, t.failed, t.skipped), ("pytest", 5, 3, 1, 1));
        assert_eq!(t.failures[0].line, Some(12));
        assert_eq!(t.failures[0].message, "assert 3 == 4");

        let vi = "\
 FAIL  src/sum.test.ts > sum > adds
AssertionError: expected 3 to be 4 // Object.is equality
 ❯ src/sum.test.ts:5:17
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed | 1 skipped (4)
";
        let t = tests(vi, &cwd()).unwrap();
        assert_eq!((t.framework, t.total, t.failed), ("vitest", 4, 1));
        assert_eq!(t.failures[0].line, Some(5));
        assert!(t.failures[0].message.starts_with("AssertionError"));

        let jest = "\
  ● math › adds

    expect(received).toBe(expected)

      at Object.toBe (src/math.test.js:4:15)

Tests:       1 failed, 1 skipped, 2 passed, 4 total
";
        let t = tests(jest, &cwd()).unwrap();
        assert_eq!((t.framework, t.total, t.passed, t.failed, t.skipped), ("jest", 4, 2, 1, 1));
        assert_eq!(t.failures[0].name, "math › adds");
        assert_eq!(t.failures[0].line, Some(4));

        let go = "\
=== RUN   TestAdd
--- FAIL: TestAdd (0.00s)
    math_test.go:9: got 3, want 4
--- PASS: TestSub (0.00s)
FAIL
";
        let t = tests(go, &cwd()).unwrap();
        assert_eq!((t.framework, t.passed, t.failed), ("go", 1, 1));
        assert_eq!(t.failures[0].message, "got 3, want 4");
        assert_eq!(t.failures[0].file.as_deref(), Some(rel("math_test.go").as_str()));
    }
}
