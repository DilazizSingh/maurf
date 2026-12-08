//! Finds how to run, build and test a project from the files at its root.

use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;

#[derive(Serialize, Debug, PartialEq)]
pub struct Candidate {
    pub command: String,
    /// The file it came from, shown next to the command.
    pub source: &'static str,
}

#[derive(Serialize, Debug, Default)]
pub struct ProjectCommands {
    pub run: Vec<Candidate>,
    pub test: Vec<Candidate>,
    /// Commands that only check that it compiles.
    pub build: Vec<Candidate>,
}

const PY: &str = if cfg!(windows) { "python" } else { "python3" };

fn read(root: &Path, name: &str) -> Option<String> {
    std::fs::read_to_string(root.join(name)).ok()
}

/// The commands that tell whether the project still works: for each project
/// file one build and one test command. A Makefile only wraps the others.
pub fn checks(root: &Path, max: usize) -> Vec<String> {
    let found = detect(root);
    let mut out: Vec<Candidate> = Vec::new();
    for list in [found.build, found.test] {
        let mut seen = HashSet::new();
        out.extend(list.into_iter().filter(|c| seen.insert(c.source)));
    }
    if out.iter().any(|c| c.source != "Makefile") {
        out.retain(|c| c.source != "Makefile");
    }
    out.into_iter().map(|c| c.command).take(max).collect()
}

pub fn detect(root: &Path) -> ProjectCommands {
    let mut out = ProjectCommands::default();
    let has = |name: &str| root.join(name).exists();
    let add = |list: &mut Vec<Candidate>, command: String, source| {
        if !list.iter().any(|c| c.command == command) {
            list.push(Candidate { command, source });
        }
    };

    if let Some(json) = read(root, "package.json")
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
    {
        let pm = if has("pnpm-lock.yaml") {
            "pnpm"
        } else if has("yarn.lock") {
            "yarn"
        } else if has("bun.lockb") || has("bun.lock") {
            "bun"
        } else {
            "npm"
        };
        let scripts = json.get("scripts").and_then(|s| s.as_object());
        for name in ["dev", "start", "serve", "preview"] {
            if scripts.is_some_and(|s| s.contains_key(name)) {
                add(&mut out.run, format!("{pm} run {name}"), "package.json");
            }
        }
        for name in ["typecheck", "type-check", "check-types", "build"] {
            if scripts.is_some_and(|s| s.contains_key(name)) {
                add(&mut out.build, format!("{pm} run {name}"), "package.json");
            }
        }
        // npm init's placeholder test script only prints an error.
        let test = scripts.and_then(|s| s.get("test")).and_then(|t| t.as_str());
        if test.is_some_and(|t| !t.contains("no test specified")) {
            let cmd = if pm == "bun" { "bun run test".into() } else { format!("{pm} test") };
            add(&mut out.test, cmd, "package.json");
        }
    }

    if has("Cargo.toml") {
        add(&mut out.run, "cargo run".into(), "Cargo.toml");
        add(&mut out.test, "cargo test".into(), "Cargo.toml");
    }

    if has("go.mod") {
        add(&mut out.run, "go run .".into(), "go.mod");
        add(&mut out.build, "go build ./...".into(), "go.mod");
        add(&mut out.test, "go test -v ./...".into(), "go.mod");
    }

    let pyproject = read(root, "pyproject.toml");
    if has("manage.py") {
        add(&mut out.run, format!("{PY} manage.py runserver"), "manage.py");
    }
    if let Some(script) = pyproject
        .as_deref()
        .and_then(|s| toml::from_str::<toml::Table>(s).ok())
        .and_then(|t| {
            t.get("project")?
                .get("scripts")?
                .as_table()?
                .keys()
                .next()
                .cloned()
        })
    {
        add(&mut out.run, script, "pyproject.toml");
    }
    for main in ["main.py", "app.py"] {
        if has(main) {
            add(&mut out.run, format!("{PY} {main}"), "main.py");
        }
    }
    let pytest = pyproject.as_deref().is_some_and(|s| s.contains("[tool.pytest"))
        || has("pytest.ini")
        || has("conftest.py")
        || ((pyproject.is_some() || has("requirements.txt") || has("setup.py"))
            && has("tests"));
    if pytest {
        add(&mut out.test, format!("{PY} -m pytest"), "pytest");
    }

    if let Some(makefile) = read(root, "Makefile") {
        let targets: Vec<&str> = makefile
            .lines()
            .filter_map(|l| l.split_once(':').map(|(t, _)| t.trim()))
            .collect();
        for t in ["run", "dev", "start", "serve"] {
            if targets.contains(&t) {
                add(&mut out.run, format!("make {t}"), "Makefile");
            }
        }
        for t in ["test", "check"] {
            if targets.contains(&t) {
                add(&mut out.test, format!("make {t}"), "Makefile");
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, name: &str, body: &str) {
        std::fs::write(dir.join(name), body).unwrap();
    }

    fn commands(list: &[Candidate]) -> Vec<&str> {
        list.iter().map(|c| c.command.as_str()).collect()
    }

    #[test]
    fn detects_node_rust_python_go_and_make() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path();
        write(p, "package.json", r#"{"scripts":{"dev":"vite","test":"vitest run"}}"#);
        write(p, "pnpm-lock.yaml", "");
        write(p, "Cargo.toml", "[package]\nname='x'");
        write(p, "go.mod", "module x");
        write(p, "pyproject.toml", "[project.scripts]\nserve-x = 'x:main'\n[tool.pytest.ini_options]\n");
        write(p, "Makefile", "run:\n\techo\ntest: build\n\techo\n");
        let c = detect(p);
        assert_eq!(
            commands(&c.run),
            ["pnpm run dev", "cargo run", "go run .", "serve-x", "make run"]
        );
        assert_eq!(
            commands(&c.test),
            ["pnpm test", "cargo test", "go test -v ./...", &format!("{PY} -m pytest"), "make test"]
        );
    }

    #[test]
    fn checks_take_one_build_and_one_test_per_project_file() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path();
        write(p, "Makefile", "test:\n\techo\ncheck:\n\techo\n");
        assert_eq!(checks(p, 4), ["make test"]);
        write(p, "package.json", r#"{"scripts":{"build":"tsc && vite build","check-types":"tsc","test":"vitest run"}}"#);
        write(p, "Cargo.toml", "[package]\nname='x'");
        assert_eq!(checks(p, 4), ["npm run check-types", "npm test", "cargo test"]);
        assert_eq!(checks(p, 1).len(), 1);
    }

    #[test]
    fn ignores_npm_placeholder_test_and_empty_folders() {
        let d = tempfile::tempdir().unwrap();
        write(
            d.path(),
            "package.json",
            r#"{"scripts":{"test":"echo \"Error: no test specified\" && exit 1"}}"#,
        );
        let c = detect(d.path());
        assert!(c.run.is_empty() && c.test.is_empty());
        assert!(detect(tempfile::tempdir().unwrap().path()).run.is_empty());
    }
}
