//! Project architecture: languages, frameworks, build systems, workspace
//! layout, entry points, modules and their layers, configuration and tests.
//! Read off manifests, the folder layout and the file dependency graph with
//! fixed rules, so the same tree always gives the same answer and no model is
//! involved. Only names are taken from manifests (never versions, URLs or
//! scripts, which can hold credentials).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, LazyLock};

use globset::{Glob, GlobSetBuilder};
use regex::Regex;
use serde::Serialize;

use super::graph::FileLinks;
use super::index::{abs, dir_of, join, strip_jsonc, under, Index, Stamp};
use super::parse::{Kind, Lang, NONE};
use super::query::is_test_file;
use crate::modules::fs::read_policy::readable;
use crate::modules::shell::redact::redact;

const MAX_MODULES: usize = 300;
const MAX_LINKS: usize = 5_000;
const MAX_CONFIGS: usize = 300;
const MAX_TEST_LOCATIONS: usize = 40;
const KEY_FILES: usize = 6;
const MAX_DESCRIPTION: usize = 300;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Layer {
    Ui,
    Core,
    Data,
    Network,
    Tests,
    Tooling,
}

impl Layer {
    pub const ALL: [Layer; 6] = [Layer::Ui, Layer::Core, Layer::Data, Layer::Network, Layer::Tests, Layer::Tooling];

    pub fn label(self) -> &'static str {
        match self {
            Layer::Ui => "UI",
            Layer::Core => "Core logic",
            Layer::Data => "Data",
            Layer::Network => "Networking",
            Layer::Tests => "Tests",
            Layer::Tooling => "Tooling",
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Language {
    pub name: &'static str,
    pub files: u32,
}

/// A framework or build system and the manifest or config that shows it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Tech {
    pub name: String,
    pub area: &'static str,
    pub source: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub name: String,
    pub dir: String,
    pub ecosystem: &'static str,
    pub description: Option<String>,
    /// Directories of the project packages it depends on.
    pub depends_on: Vec<String>,
    /// Third-party dependencies, by name.
    pub dependencies: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Workspace {
    pub kind: &'static str,
    pub dir: String,
    /// Member package directories.
    pub members: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Entry {
    pub rel: String,
    pub kind: &'static str,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Module {
    pub name: String,
    pub dir: String,
    /// Directory of the package that owns it.
    pub package: String,
    pub layer: Layer,
    /// What decided the layer.
    pub why: Vec<String>,
    pub files: u32,
    pub languages: Vec<Language>,
    /// The files most of the project depends on.
    pub key_files: Vec<String>,
}

/// `files` files of module `from` depend on module `to` (directories).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ModuleLink {
    pub from: String,
    pub to: String,
    pub files: u32,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LayerInfo {
    pub layer: Layer,
    pub label: &'static str,
    /// Module directories.
    pub modules: Vec<String>,
    pub files: u32,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ConfigFile {
    pub rel: String,
    pub kind: &'static str,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct TestLocation {
    pub dir: String,
    pub files: u32,
    /// "folder" | "beside the code" | "inline"
    pub style: &'static str,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Tests {
    pub frameworks: Vec<String>,
    pub locations: Vec<TestLocation>,
    pub files: u32,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Arch {
    pub name: String,
    pub description: Option<String>,
    pub languages: Vec<Language>,
    pub frameworks: Vec<Tech>,
    pub build_systems: Vec<Tech>,
    pub workspaces: Vec<Workspace>,
    pub packages: Vec<Package>,
    pub entry_points: Vec<Entry>,
    pub modules: Vec<Module>,
    pub layers: Vec<LayerInfo>,
    pub links: Vec<ModuleLink>,
    pub configs: Vec<ConfigFile>,
    pub tests: Tests,
    /// Module of each indexed file (`NONE`: no module), by file id.
    #[serde(skip)]
    pub module_of: Vec<u32>,
}

// ---------- Languages and configs ----------

pub fn language(rel: &str) -> Option<&'static str> {
    if rel.ends_with(".min.js") || rel.ends_with(".min.css") {
        return None;
    }
    let (_, ext) = rel.rsplit('/').next()?.rsplit_once('.')?;
    Some(match ext {
        "rs" => "Rust",
        "ts" | "tsx" | "mts" | "cts" => "TypeScript",
        "js" | "jsx" | "mjs" | "cjs" => "JavaScript",
        "py" | "pyi" => "Python",
        "go" => "Go",
        "java" => "Java",
        "kt" | "kts" => "Kotlin",
        "scala" => "Scala",
        "cs" => "C#",
        "fs" => "F#",
        "c" | "h" => "C",
        "cpp" | "cc" | "cxx" | "hpp" | "hh" => "C++",
        "m" | "mm" => "Objective-C",
        "swift" => "Swift",
        "rb" => "Ruby",
        "php" => "PHP",
        "dart" => "Dart",
        "ex" | "exs" => "Elixir",
        "erl" => "Erlang",
        "hs" => "Haskell",
        "ml" => "OCaml",
        "clj" | "cljs" => "Clojure",
        "lua" => "Lua",
        "jl" => "Julia",
        "zig" => "Zig",
        "vue" => "Vue",
        "svelte" => "Svelte",
        "astro" => "Astro",
        "html" => "HTML",
        "css" | "scss" | "sass" | "less" => "CSS",
        "sql" => "SQL",
        "sh" | "bash" | "zsh" | "ps1" => "Shell",
        "proto" => "Protocol Buffers",
        "graphql" | "gql" => "GraphQL",
        "tf" => "Terraform",
        "sol" => "Solidity",
        "wgsl" | "glsl" | "hlsl" => "Shaders",
        _ => return None,
    })
}

/// What a manifest or tool config is for; None for every other file.
pub fn config_kind(rel: &str) -> Option<&'static str> {
    let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    let starts = |prefixes: &[&str]| prefixes.iter().any(|p| name.starts_with(p));
    Some(match name {
        "Cargo.toml" | "package.json" | "pyproject.toml" | "setup.py" | "setup.cfg" | "Pipfile" | "go.mod"
        | "pom.xml" | "build.gradle" | "build.gradle.kts" | "Gemfile" | "composer.json" | "pubspec.yaml"
        | "mix.exs" | "Package.swift" | "deno.json" | "deno.jsonc" | "CMakeLists.txt" => "manifest",
        "pnpm-workspace.yaml" | "lerna.json" | "nx.json" | "turbo.json" | "rush.json" | "go.work"
        | "settings.gradle" | "settings.gradle.kts" => "workspace",
        "Makefile" | "justfile" | "Justfile" | "Taskfile.yml" | "BUILD.bazel" | "WORKSPACE" | "MODULE.bazel"
        | "meson.build" | "build.zig" | "build.sbt" => "build",
        "jsconfig.json" => "typescript",
        "angular.json" | "tauri.conf.json" | "manage.py" | "artisan" | "config.ru" => "framework",
        "biome.json" | "biome.jsonc" | "rustfmt.toml" | "clippy.toml" | "ruff.toml" | "mypy.ini" | "deny.toml"
        | "knip.json" => "lint",
        "pytest.ini" | "tox.ini" | "noxfile.py" | "phpunit.xml" | "karma.conf.js" => "test",
        "vercel.json" | "netlify.toml" | "fly.toml" | "wrangler.toml" | "serverless.yml" | "Procfile"
        | "Chart.yaml" | "skaffold.yaml" => "deploy",
        _ if name.ends_with(".csproj") || name.ends_with(".fsproj") => "manifest",
        _ if name.ends_with(".sln") => "workspace",
        _ if name.starts_with("requirements") && name.ends_with(".txt") => "manifest",
        _ if name.starts_with("tsconfig") && name.ends_with(".json") => "typescript",
        _ if starts(&["vitest.config.", "jest.config.", "playwright.config.", "cypress.config."]) => "test",
        _ if starts(&["next.config.", "nuxt.config.", "svelte.config.", "astro.config.", "tailwind.config.", "electron-builder."]) => {
            "framework"
        }
        _ if starts(&["vite.config.", "webpack.config.", "rollup.config.", "rspack.config.", "esbuild.config.", "tsup.config.", "babel.config.", "postcss.config.", "gulpfile."]) => {
            "build"
        }
        _ if name.starts_with("eslint.config.") => "lint",
        _ if name.starts_with("Dockerfile") || starts(&["docker-compose.", "compose.y"]) => "deploy",
        // Pages near the top can name a web entry script.
        _ if name.ends_with(".html") && dir.matches('/').count() < 2 => "page",
        _ => return None,
    })
}

/// Dotfiles the index walk skips, looked up by name at the root.
const HIDDEN_CONFIGS: &[(&str, &str)] = &[
    (".github/workflows", "ci"),
    (".gitlab-ci.yml", "ci"),
    (".circleci/config.yml", "ci"),
    (".eslintrc.json", "lint"),
    (".eslintrc.js", "lint"),
    (".eslintrc.cjs", "lint"),
    (".prettierrc", "lint"),
    (".prettierrc.json", "lint"),
    (".golangci.yml", "lint"),
    (".pre-commit-config.yaml", "lint"),
    (".editorconfig", "lint"),
    (".cargo/config.toml", "build"),
];

// ---------- Known libraries ----------

/// (ecosystem, dependency, display name or "" for evidence only, area).
/// The area places a module in a layer when its files import the library.
const TECH: &[(&str, &str, &str, &str)] = &[
    ("npm", "react", "React", "ui"),
    ("npm", "react-dom", "", "ui"),
    ("npm", "next", "Next.js", "ui"),
    ("npm", "vue", "Vue", "ui"),
    ("npm", "nuxt", "Nuxt", "ui"),
    ("npm", "svelte", "Svelte", "ui"),
    ("npm", "@sveltejs/kit", "SvelteKit", "ui"),
    ("npm", "@angular/core", "Angular", "ui"),
    ("npm", "solid-js", "Solid", "ui"),
    ("npm", "preact", "Preact", "ui"),
    ("npm", "lit", "Lit", "ui"),
    ("npm", "astro", "Astro", "ui"),
    ("npm", "@remix-run/react", "Remix", "ui"),
    ("npm", "react-native", "React Native", "ui"),
    ("npm", "expo", "Expo", "ui"),
    ("npm", "tailwindcss", "Tailwind CSS", "ui"),
    ("npm", "three", "Three.js", "ui"),
    ("npm", "electron", "Electron", "app"),
    ("npm", "@tauri-apps/api", "Tauri", "app"),
    ("npm", "express", "Express", "network"),
    ("npm", "fastify", "Fastify", "network"),
    ("npm", "koa", "Koa", "network"),
    ("npm", "hono", "Hono", "network"),
    ("npm", "@nestjs/core", "NestJS", "network"),
    ("npm", "@trpc/server", "tRPC", "network"),
    ("npm", "graphql", "GraphQL", "network"),
    ("npm", "socket.io", "Socket.IO", "network"),
    ("npm", "ws", "", "network"),
    ("npm", "axios", "", "network"),
    ("npm", "undici", "", "network"),
    ("npm", "@prisma/client", "Prisma", "data"),
    ("npm", "drizzle-orm", "Drizzle ORM", "data"),
    ("npm", "typeorm", "TypeORM", "data"),
    ("npm", "sequelize", "Sequelize", "data"),
    ("npm", "mongoose", "Mongoose", "data"),
    ("npm", "pg", "", "data"),
    ("npm", "redis", "", "data"),
    ("npm", "better-sqlite3", "", "data"),
    ("npm", "vitest", "Vitest", "test"),
    ("npm", "jest", "Jest", "test"),
    ("npm", "mocha", "Mocha", "test"),
    ("npm", "@playwright/test", "Playwright", "test"),
    ("npm", "cypress", "Cypress", "test"),
    ("cargo", "tauri", "Tauri", "app"),
    ("cargo", "axum", "Axum", "network"),
    ("cargo", "actix-web", "Actix Web", "network"),
    ("cargo", "rocket", "Rocket", "network"),
    ("cargo", "warp", "Warp", "network"),
    ("cargo", "hyper", "Hyper", "network"),
    ("cargo", "tonic", "Tonic", "network"),
    ("cargo", "reqwest", "", "network"),
    ("cargo", "tungstenite", "", "network"),
    ("cargo", "tokio-tungstenite", "", "network"),
    ("cargo", "tokio", "Tokio", "runtime"),
    ("cargo", "bevy", "Bevy", "ui"),
    ("cargo", "eframe", "egui", "ui"),
    ("cargo", "egui", "egui", "ui"),
    ("cargo", "iced", "iced", "ui"),
    ("cargo", "gpui", "GPUI", "ui"),
    ("cargo", "slint", "Slint", "ui"),
    ("cargo", "leptos", "Leptos", "ui"),
    ("cargo", "yew", "Yew", "ui"),
    ("cargo", "dioxus", "Dioxus", "ui"),
    ("cargo", "ratatui", "Ratatui", "ui"),
    ("cargo", "clap", "clap", "cli"),
    ("cargo", "sqlx", "SQLx", "data"),
    ("cargo", "diesel", "Diesel", "data"),
    ("cargo", "sea-orm", "SeaORM", "data"),
    ("cargo", "rusqlite", "rusqlite", "data"),
    ("cargo", "redis", "", "data"),
    ("cargo", "sled", "", "data"),
    ("cargo", "criterion", "Criterion", "test"),
    ("cargo", "proptest", "proptest", "test"),
    ("python", "django", "Django", "network"),
    ("python", "flask", "Flask", "network"),
    ("python", "fastapi", "FastAPI", "network"),
    ("python", "starlette", "Starlette", "network"),
    ("python", "tornado", "Tornado", "network"),
    ("python", "aiohttp", "aiohttp", "network"),
    ("python", "requests", "", "network"),
    ("python", "httpx", "", "network"),
    ("python", "sqlalchemy", "SQLAlchemy", "data"),
    ("python", "psycopg2", "", "data"),
    ("python", "pandas", "pandas", "data"),
    ("python", "torch", "PyTorch", "runtime"),
    ("python", "tensorflow", "TensorFlow", "runtime"),
    ("python", "celery", "Celery", "runtime"),
    ("python", "streamlit", "Streamlit", "ui"),
    ("python", "pyqt6", "PyQt", "ui"),
    ("python", "click", "Click", "cli"),
    ("python", "typer", "Typer", "cli"),
    ("python", "pytest", "pytest", "test"),
    ("go", "github.com/gin-gonic/gin", "Gin", "network"),
    ("go", "github.com/labstack/echo", "Echo", "network"),
    ("go", "github.com/gofiber/fiber", "Fiber", "network"),
    ("go", "github.com/go-chi/chi", "chi", "network"),
    ("go", "github.com/gorilla/mux", "Gorilla Mux", "network"),
    ("go", "google.golang.org/grpc", "gRPC", "network"),
    ("go", "net/http", "", "network"),
    ("go", "gorm.io/gorm", "GORM", "data"),
    ("go", "database/sql", "", "data"),
    ("go", "github.com/spf13/cobra", "Cobra", "cli"),
    ("go", "github.com/stretchr/testify", "Testify", "test"),
    ("ruby", "rails", "Ruby on Rails", "network"),
    ("ruby", "sinatra", "Sinatra", "network"),
    ("ruby", "rspec", "RSpec", "test"),
    ("php", "laravel/framework", "Laravel", "network"),
    ("php", "symfony/framework-bundle", "Symfony", "network"),
    ("php", "phpunit/phpunit", "PHPUnit", "test"),
    ("jvm", "org.springframework.boot", "Spring Boot", "network"),
    ("jvm", "io.quarkus", "Quarkus", "network"),
    ("jvm", "io.ktor", "Ktor", "network"),
    ("jvm", "org.hibernate", "Hibernate", "data"),
    ("jvm", "com.android.application", "Android", "ui"),
    ("jvm", "org.junit.jupiter", "JUnit", "test"),
    ("jvm", "junit", "JUnit", "test"),
    ("dotnet", "Microsoft.NET.Sdk.Web", "ASP.NET Core", "network"),
    ("dotnet", "Microsoft.EntityFrameworkCore", "Entity Framework Core", "data"),
    ("dotnet", "xunit", "xUnit", "test"),
    ("dotnet", "NUnit", "NUnit", "test"),
    ("dart", "flutter", "Flutter", "ui"),
    ("elixir", "phoenix", "Phoenix", "network"),
    ("elixir", "ecto", "Ecto", "data"),
];

/// Dependency names compare the way their registry does.
fn norm(eco: &str, name: &str) -> String {
    match eco {
        "cargo" | "python" => name.to_lowercase().replace('_', "-"),
        _ => name.to_string(),
    }
}

fn tech(eco: &str, name: &str) -> Option<(&'static str, &'static str)> {
    type Table = HashMap<(&'static str, &'static str), (&'static str, &'static str)>;
    static TABLE: LazyLock<Table> =
        LazyLock::new(|| TECH.iter().map(|&(eco, dep, label, area)| ((eco, dep), (label, area))).collect());
    let name = norm(eco, name);
    let mut name = name.as_str();
    loop {
        if let Some(&hit) = TABLE.get(&(eco, name)) {
            return Some(hit);
        }
        // Go imports name a package inside the module; Maven ids are group:artifact.
        name = match eco {
            "go" => name.rsplit_once('/')?.0,
            "jvm" => name.rsplit_once(':')?.0,
            _ => return None,
        };
    }
}

pub fn ecosystem(lang: Lang) -> &'static str {
    match lang.family() {
        Lang::Rust => "cargo",
        Lang::Python => "python",
        Lang::Go => "go",
        _ => "npm",
    }
}

// ---------- Manifests ----------

#[derive(Default, Debug, PartialEq)]
pub struct Manifest {
    eco: &'static str,
    /// Describes a package (a workspace-only manifest or a page does not).
    package: bool,
    name: Option<String>,
    description: Option<String>,
    deps: Vec<String>,
    /// (workspace kind, member globs).
    workspace: Option<(&'static str, Vec<String>)>,
    builds: Vec<&'static str>,
    /// Entry files it names (rel), existing or not.
    entries: Vec<(String, &'static str)>,
}

/// Parsed manifests, re-read only when a file's stamp moves.
#[derive(Default, Clone)]
pub struct Manifests(BTreeMap<String, (Stamp, Arc<Manifest>)>);

impl Manifests {
    pub fn read(ix: &Index, prev: Option<&Manifests>) -> Manifests {
        Manifests(
            ix.walk
                .manifests
                .iter()
                .map(|(rel, stamp)| {
                    let old = prev.and_then(|p| p.0.get(rel)).filter(|(s, _)| s == stamp);
                    let parsed = old.map_or_else(|| Arc::new(parse_manifest(&ix.root, rel)), |(_, m)| Arc::clone(m));
                    (rel.clone(), (*stamp, parsed))
                })
                .collect(),
        )
    }

    fn iter(&self) -> impl Iterator<Item = (&str, &Manifest)> {
        self.0.iter().map(|(rel, (_, m))| (rel.as_str(), m.as_ref()))
    }
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("valid pattern")
}

/// A dependency name with nothing else in it: no versions, URLs or credentials.
fn dep_name(text: &str) -> Option<String> {
    static NAME: LazyLock<Regex> = LazyLock::new(|| re(r"^@?[A-Za-z0-9][A-Za-z0-9._/:-]*"));
    let name = NAME.find(text.trim())?.as_str().trim_end_matches(['.', '-', ':', '/']);
    (!name.contains("://") && name.len() <= 120 && redact(name) == name).then(|| name.to_string())
}

fn one_line(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = redact(&line).chars().take(MAX_DESCRIPTION).collect();
    (!clipped.is_empty()).then_some(clipped)
}

fn toml_keys(table: Option<&toml::Value>) -> Vec<String> {
    table
        .and_then(|t| t.as_table())
        .map(|t| {
            t.iter()
                // `alias = { package = "real-name" }`
                .filter_map(|(k, v)| dep_name(v.get("package").and_then(|p| p.as_str()).unwrap_or(k)))
                .collect()
        })
        .unwrap_or_default()
}

fn toml_strings(value: Option<&toml::Value>) -> Vec<String> {
    value
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

fn captures(pattern: &str, text: &str) -> Vec<String> {
    re(pattern).captures_iter(text).filter_map(|c| dep_name(c.get(1)?.as_str())).collect()
}

fn parse_manifest(root: &Path, rel: &str) -> Manifest {
    let Ok(text) = std::fs::read_to_string(abs(root, rel)) else { return Manifest::default() };
    let (dir, name) = (dir_of(rel), rel.rsplit('/').next().unwrap_or(rel));
    let here = |file: &str| join(dir, file).unwrap_or_default();
    let folder = dir.rsplit('/').next().filter(|d| !d.is_empty()).map(str::to_string);
    match name {
        "Cargo.toml" => cargo(&text, &here),
        "package.json" => npm(&text, root, dir, &here),
        "pyproject.toml" => pyproject(&text, &here),
        "Pipfile" => {
            let table = text.parse::<toml::Table>().unwrap_or_default();
            let deps = [toml_keys(table.get("packages")), toml_keys(table.get("dev-packages"))].concat();
            Manifest { eco: "python", package: true, name: folder, deps, builds: vec!["Pipenv"], ..Default::default() }
        }
        "setup.py" | "setup.cfg" => Manifest {
            eco: "python",
            package: true,
            name: captures(r#"(?m)^\s*name\s*=\s*["']?([\w.-]+)"#, &text).pop().or(folder),
            builds: vec!["setuptools"],
            ..Default::default()
        },
        "go.mod" => {
            let module = text.lines().find_map(|l| l.trim().strip_prefix("module ")).map(|m| m.trim().trim_matches('"').to_string());
            let deps = captures(r"(?m)^\s*(?:require\s+)?([\w.-]+\.[\w-]+/[^\s]+)\s+v\d", &text);
            Manifest { eco: "go", package: true, name: module, deps, builds: vec!["Go modules"], ..Default::default() }
        }
        "go.work" => Manifest {
            workspace: Some(("Go workspace", captures(r"(?m)^\s*(?:use\s+)?\.?/?([\w./-]+)\s*$", &text))),
            ..Default::default()
        },
        "pom.xml" => {
            let own = re(r"(?s)<parent>.*?</parent>").replace(&text, "").into_owned();
            let deps = re(r"(?s)<(?:dependency|plugin)>\s*<groupId>([^<]+)</groupId>\s*<artifactId>([^<]+)</artifactId>")
                .captures_iter(&text)
                .filter_map(|c| dep_name(&format!("{}:{}", c[1].trim(), c[2].trim())))
                .collect();
            let members = captures(r"<module>([^<]+)</module>", &text);
            Manifest {
                eco: "jvm",
                package: true,
                name: captures(r"<artifactId>([^<]+)</artifactId>", &own).into_iter().next().or(folder),
                deps,
                workspace: (!members.is_empty()).then_some(("Maven modules", members)),
                builds: vec!["Maven"],
                ..Default::default()
            }
        }
        "build.gradle" | "build.gradle.kts" => {
            let mut deps = captures(
                r#"(?m)^\s*(?:implementation|api|compileOnly|runtimeOnly|testImplementation|kapt|ksp)\s*\(?\s*(?:platform\()?["']([^"':]+:[^"':]+)"#,
                &text,
            );
            deps.extend(captures(r#"\bid\s*\(?\s*["']([\w.-]+)["']"#, &text));
            Manifest { eco: "jvm", package: true, name: folder, deps, builds: vec!["Gradle"], ..Default::default() }
        }
        "settings.gradle" | "settings.gradle.kts" => {
            let members = re(r#"["']:([\w:.-]+)["']"#).captures_iter(&text).map(|c| c[1].replace(':', "/")).collect();
            Manifest { workspace: Some(("Gradle multi-project", members)), builds: vec!["Gradle"], ..Default::default() }
        }
        "Gemfile" => Manifest {
            eco: "ruby",
            package: true,
            name: folder,
            deps: captures(r#"(?m)^\s*gem\s+["']([\w.-]+)["']"#, &text),
            builds: vec!["Bundler"],
            ..Default::default()
        },
        "composer.json" => {
            let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            Manifest {
                eco: "php",
                package: true,
                name: v["name"].as_str().and_then(dep_name).or(folder),
                description: v["description"].as_str().and_then(one_line),
                deps: [json_keys(&v["require"]), json_keys(&v["require-dev"])].concat(),
                builds: vec!["Composer"],
                ..Default::default()
            }
        }
        "pubspec.yaml" => Manifest {
            eco: "dart",
            package: true,
            name: captures(r"(?m)^name:\s*(\w+)", &text).pop().or(folder),
            deps: captures(r"(?m)^  ([a-z_][a-z0-9_]*):", &text),
            builds: vec!["pub"],
            ..Default::default()
        },
        "mix.exs" => Manifest {
            eco: "elixir",
            package: true,
            name: captures(r"app:\s*:(\w+)", &text).into_iter().next().or(folder),
            deps: captures(r"\{\s*:(\w+)\s*,", &text),
            builds: vec!["Mix"],
            ..Default::default()
        },
        "Package.swift" => Manifest {
            eco: "swift",
            package: true,
            name: captures(r#"name:\s*"([\w.-]+)""#, &text).into_iter().next().or(folder),
            builds: vec!["Swift Package Manager"],
            ..Default::default()
        },
        "CMakeLists.txt" => {
            let name = captures(r"(?i)\bproject\s*\(\s*([\w.-]+)", &text).into_iter().next();
            Manifest { eco: "cmake", package: name.is_some(), name, builds: vec!["CMake"], ..Default::default() }
        }
        "deno.json" | "deno.jsonc" => Manifest { builds: vec!["Deno"], ..Default::default() },
        "pnpm-workspace.yaml" => {
            let members = text
                .lines()
                .skip_while(|l| l.trim() != "packages:")
                .skip(1)
                .map_while(|l| l.trim().strip_prefix('-').or_else(|| l.trim().is_empty().then_some("")))
                .map(|l| l.trim().trim_matches(['"', '\'']).to_string())
                .filter(|l| !l.is_empty())
                .collect();
            Manifest { workspace: Some(("pnpm workspace", members)), builds: vec!["pnpm"], ..Default::default() }
        }
        "lerna.json" => {
            let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            Manifest { workspace: Some(("Lerna monorepo", json_strings(&v["packages"]))), builds: vec!["Lerna"], ..Default::default() }
        }
        "nx.json" => Manifest { builds: vec!["Nx"], ..Default::default() },
        "turbo.json" => Manifest { builds: vec!["Turborepo"], ..Default::default() },
        "rush.json" => Manifest { builds: vec!["Rush"], ..Default::default() },
        "Makefile" => Manifest { builds: vec!["Make"], ..Default::default() },
        "justfile" | "Justfile" => Manifest { builds: vec!["just"], ..Default::default() },
        "Taskfile.yml" => Manifest { builds: vec!["Task"], ..Default::default() },
        "BUILD.bazel" | "WORKSPACE" | "MODULE.bazel" => Manifest { builds: vec!["Bazel"], ..Default::default() },
        "meson.build" => Manifest { builds: vec!["Meson"], ..Default::default() },
        "build.zig" => Manifest { builds: vec!["Zig build"], ..Default::default() },
        "build.sbt" => Manifest { builds: vec!["sbt"], ..Default::default() },
        _ if name.ends_with(".csproj") || name.ends_with(".fsproj") => {
            let mut deps = captures(r#"<PackageReference\s+Include="([^"]+)""#, &text);
            deps.extend(captures(r#"<Project\s+Sdk="([^"]+)""#, &text));
            // Project references name sibling packages by their file stem.
            deps.extend(re(r#"<ProjectReference\s+Include="(?:[^"]*[\\/])?([^"\\/]+)\.\w+proj""#).captures_iter(&text).map(|c| c[1].to_string()));
            let stem = name.rsplit_once('.').map(|(s, _)| s.to_string());
            Manifest { eco: "dotnet", package: true, name: stem, deps, builds: vec![".NET SDK"], ..Default::default() }
        }
        _ if name.ends_with(".sln") => Manifest { workspace: Some((".NET solution", vec!["**".into()])), ..Default::default() },
        _ if name.starts_with("requirements") => Manifest {
            eco: "python",
            package: true,
            name: folder,
            deps: text.lines().filter(|l| !l.trim_start().starts_with(['#', '-'])).filter_map(dep_name).collect(),
            builds: vec!["pip"],
            ..Default::default()
        },
        _ if name.ends_with(".html") => Manifest {
            entries: re(r#"<script[^>]*\ssrc=["']([^"':?]+)["']"#)
                .captures_iter(&text)
                .map(|c| (here(c[1].trim_start_matches('/')), "web page script"))
                .collect(),
            ..Default::default()
        },
        _ => {
            const BUNDLERS: [(&str, &str); 8] = [
                ("vite.", "Vite"),
                ("webpack.", "Webpack"),
                ("rollup.", "Rollup"),
                ("rspack.", "Rspack"),
                ("esbuild.", "esbuild"),
                ("tsup.", "tsup"),
                ("babel.", "Babel"),
                ("gulpfile.", "gulp"),
            ];
            let builds = BUNDLERS.iter().filter(|(p, _)| name.starts_with(p)).map(|(_, b)| *b).collect();
            Manifest { builds, ..Default::default() }
        }
    }
}

fn cargo(text: &str, here: &dyn Fn(&str) -> String) -> Manifest {
    let table = text.parse::<toml::Table>().unwrap_or_default();
    let package = table.get("package");
    let field = |key: &str| package.and_then(|p| p.get(key)).and_then(|v| v.as_str());
    const KINDS: [&str; 3] = ["dependencies", "dev-dependencies", "build-dependencies"];
    let mut deps: Vec<String> = KINDS.iter().flat_map(|k| toml_keys(table.get(*k))).collect();
    if let Some(targets) = table.get("target").and_then(|t| t.as_table()) {
        deps.extend(targets.values().flat_map(|t| KINDS.iter().flat_map(|k| toml_keys(t.get(*k))).collect::<Vec<_>>()));
    }
    let mut entries = Vec::new();
    if package.is_some() {
        let lib = table.get("lib").and_then(|l| l.get("path")).and_then(|p| p.as_str());
        entries.push((here("src/main.rs"), "binary"));
        entries.push((here(lib.unwrap_or("src/lib.rs")), "library"));
        for bin in table.get("bin").and_then(|b| b.as_array()).into_iter().flatten() {
            if let Some(path) = bin.get("path").and_then(|p| p.as_str()) {
                entries.push((here(path), "binary"));
            }
        }
    }
    Manifest {
        eco: "cargo",
        package: package.is_some(),
        name: field("name").and_then(dep_name),
        description: field("description").and_then(one_line),
        deps,
        workspace: table.get("workspace").map(|w| ("Cargo workspace", toml_strings(w.get("members")))),
        builds: vec!["Cargo"],
        entries,
    }
}

fn json_keys(value: &serde_json::Value) -> Vec<String> {
    value.as_object().map(|o| o.keys().filter_map(|k| dep_name(k)).collect()).unwrap_or_default()
}

fn json_strings(value: &serde_json::Value) -> Vec<String> {
    value.as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn npm(text: &str, root: &Path, dir: &str, here: &dyn Fn(&str) -> String) -> Manifest {
    let v: serde_json::Value = serde_json::from_str(&strip_jsonc(text)).unwrap_or_default();
    let deps = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
        .iter()
        .flat_map(|k| json_keys(&v[*k]))
        .collect();
    let members = match &v["workspaces"] {
        serde_json::Value::Object(o) => o.get("packages").map(json_strings).unwrap_or_default(),
        list => json_strings(list),
    };
    let mut entries = Vec::new();
    match &v["bin"] {
        serde_json::Value::String(path) => entries.push((here(path), "command")),
        serde_json::Value::Object(o) => entries.extend(o.values().filter_map(|p| p.as_str()).map(|p| (here(p), "command"))),
        _ => {}
    }
    for key in ["source", "module", "main"] {
        entries.extend(v[key].as_str().map(|p| (here(p), "library")));
    }
    let declared = v["packageManager"].as_str().and_then(|p| p.split('@').next()).unwrap_or("");
    let locked = |file: &str| abs(root, dir).join(file).is_file();
    let manager = match declared {
        "pnpm" => Some("pnpm"),
        "yarn" => Some("Yarn"),
        "bun" => Some("Bun"),
        "npm" => Some("npm"),
        _ if locked("pnpm-lock.yaml") => Some("pnpm"),
        _ if locked("yarn.lock") => Some("Yarn"),
        _ if locked("bun.lock") || locked("bun.lockb") => Some("Bun"),
        _ if locked("package-lock.json") => Some("npm"),
        _ => None,
    };
    Manifest {
        eco: "npm",
        package: true,
        name: v["name"].as_str().and_then(dep_name).or_else(|| dir.rsplit('/').next().and_then(dep_name)),
        description: v["description"].as_str().and_then(one_line),
        deps,
        workspace: (!members.is_empty()).then_some(("npm workspaces", members)),
        builds: manager.into_iter().collect(),
        entries,
    }
}

fn pyproject(text: &str, here: &dyn Fn(&str) -> String) -> Manifest {
    let table = text.parse::<toml::Table>().unwrap_or_default();
    let project = table.get("project");
    let tool = table.get("tool");
    let poetry = tool.and_then(|t| t.get("poetry"));
    let field = |key: &str| {
        [project, poetry].into_iter().flatten().find_map(|t| t.get(key).and_then(|v| v.as_str()))
    };
    let names = |v: Option<&toml::Value>| toml_strings(v).iter().filter_map(|d| dep_name(d)).collect::<Vec<_>>();
    let mut deps = names(project.and_then(|p| p.get("dependencies")));
    for groups in [project.and_then(|p| p.get("optional-dependencies")), table.get("dependency-groups")] {
        deps.extend(groups.and_then(|g| g.as_table()).into_iter().flatten().flat_map(|(_, v)| names(Some(v))));
    }
    deps.extend(toml_keys(poetry.and_then(|p| p.get("dependencies"))));
    for (_, group) in poetry.and_then(|p| p.get("group")).and_then(|g| g.as_table()).into_iter().flatten() {
        deps.extend(toml_keys(group.get("dependencies")));
    }
    deps.retain(|d| d != "python");
    let mut entries = Vec::new();
    for scripts in [project.and_then(|p| p.get("scripts")), poetry.and_then(|p| p.get("scripts"))] {
        for (_, target) in scripts.and_then(|s| s.as_table()).into_iter().flatten() {
            let Some(module) = target.as_str().and_then(|t| t.split(':').next()) else { continue };
            let path = module.replace('.', "/");
            for file in [format!("{path}.py"), format!("src/{path}.py"), format!("{path}/__init__.py"), format!("src/{path}/__init__.py")] {
                entries.push((here(&file), "command"));
            }
        }
    }
    let backend = table.get("build-system").and_then(|b| b.get("build-backend")).and_then(|b| b.as_str()).unwrap_or("");
    let members = toml_strings(tool.and_then(|t| t.get("uv")).and_then(|u| u.get("workspace")).and_then(|w| w.get("members")));
    let build = [("poetry", "Poetry"), ("hatchling", "Hatch"), ("flit", "Flit"), ("pdm", "PDM"), ("maturin", "maturin"), ("uv_build", "uv"), ("setuptools", "setuptools")]
        .iter()
        .find(|(needle, _)| backend.contains(needle))
        .map(|(_, label)| *label)
        .or_else(|| tool.and_then(|t| t.get("uv")).map(|_| "uv"));
    Manifest {
        eco: "python",
        package: project.is_some() || poetry.is_some(),
        name: field("name").and_then(dep_name),
        description: field("description").and_then(one_line),
        deps,
        workspace: (!members.is_empty()).then_some(("uv workspace", members)),
        builds: build.into_iter().collect(),
        entries,
    }
}

// ---------- Detection ----------

fn count_languages<'a>(dirs: impl Iterator<Item = &'a BTreeMap<&'static str, u32>>) -> Vec<Language> {
    let mut total: BTreeMap<&'static str, u32> = BTreeMap::new();
    for counts in dirs {
        for (name, files) in counts {
            *total.entry(name).or_default() += files;
        }
    }
    let mut out: Vec<Language> = total.into_iter().map(|(name, files)| Language { name, files }).collect();
    out.sort_by_key(|l| std::cmp::Reverse(l.files));
    out
}

/// Languages of the files under `dir` ("" is the project).
pub fn languages_under(ix: &Index, dir: &str) -> Vec<Language> {
    count_languages(ix.walk.languages.iter().filter(|(d, _)| under(d, dir)).map(|(_, l)| l))
}

/// `uses[f]`: the project files `f` depends on, without repeats.
pub fn detect(ix: &Index, manifests: &Manifests, links: &[Arc<FileLinks>], uses: &[Vec<u32>]) -> Arch {
    let root_name = ix.root.file_name().map_or_else(|| "project".to_string(), |n| n.to_string_lossy().into_owned());
    let mut used_by = vec![0u32; ix.files.len()];
    for &t in uses.iter().flatten() {
        used_by[t as usize] += 1;
    }
    let packages = packages(manifests, &root_name);
    let (modules, module_of) = modules(ix, &packages, links, &used_by);
    let (frameworks, build_systems) = technologies(manifests);
    let mut layers: Vec<LayerInfo> = Vec::new();
    for layer in Layer::ALL {
        let of: Vec<&Module> = modules.iter().filter(|m| m.layer == layer).collect();
        if !of.is_empty() {
            layers.push(LayerInfo {
                layer,
                label: layer.label(),
                modules: of.iter().map(|m| m.dir.clone()).collect(),
                files: of.iter().map(|m| m.files).sum(),
            });
        }
    }
    let home = packages.iter().find(|p| p.dir.is_empty());
    Arch {
        name: home.map_or(root_name, |p| p.name.clone()),
        description: home
            .and_then(|p| p.description.clone())
            .or_else(|| packages.iter().find_map(|p| p.description.clone())),
        languages: languages_under(ix, ""),
        links: module_links(&modules, &module_of, uses),
        entry_points: entry_points(ix, manifests, &used_by),
        workspaces: workspaces(manifests, &packages),
        configs: configs(ix),
        tests: tests(ix, &frameworks, &modules, &module_of),
        frameworks,
        build_systems,
        packages,
        modules,
        layers,
        module_of,
    }
}

fn packages(manifests: &Manifests, root_name: &str) -> Vec<Package> {
    /// Name, description and dependencies.
    type Found<'a> = (Option<&'a str>, Option<&'a str>, BTreeSet<&'a str>);
    // Several manifests in one directory (pyproject and requirements) are one package.
    let mut found: BTreeMap<(&str, &str), Found> = BTreeMap::new();
    for (rel, m) in manifests.iter().filter(|(_, m)| m.package) {
        let entry = found.entry((dir_of(rel), m.eco)).or_default();
        // `pyproject.toml` sorts before `requirements.txt`, whose name is only the folder's.
        entry.0 = entry.0.or(m.name.as_deref());
        entry.1 = entry.1.or(m.description.as_deref());
        entry.2.extend(m.deps.iter().map(String::as_str));
    }
    let dirs: HashMap<(&str, String), &str> = found
        .iter()
        .filter_map(|((dir, eco), (name, ..))| Some(((*eco, norm(eco, (*name)?)), *dir)))
        .collect();
    found
        .iter()
        .map(|((dir, eco), (name, description, deps))| {
            let (mut depends_on, mut dependencies) = (Vec::new(), Vec::new());
            for dep in deps {
                match dirs.get(&(*eco, norm(eco, dep))) {
                    Some(d) if d != dir => depends_on.push(d.to_string()),
                    Some(_) => {}
                    None => dependencies.push(dep.to_string()),
                }
            }
            Package {
                name: name.map_or_else(|| if dir.is_empty() { root_name } else { dir }.to_string(), str::to_string),
                dir: dir.to_string(),
                ecosystem: eco,
                description: description.map(str::to_string),
                depends_on,
                dependencies,
            }
        })
        .collect()
}

fn workspaces(manifests: &Manifests, packages: &[Package]) -> Vec<Workspace> {
    manifests
        .iter()
        .filter_map(|(rel, m)| {
            let (kind, globs) = m.workspace.as_ref()?;
            let dir = dir_of(rel);
            let mut include = GlobSetBuilder::new();
            let mut exclude = GlobSetBuilder::new();
            for glob in globs {
                let (set, glob) = match glob.strip_prefix('!') {
                    Some(rest) => (&mut exclude, rest),
                    None => (&mut include, glob.as_str()),
                };
                if let Some(glob) = join(dir, glob).and_then(|g| Glob::new(&g).ok()) {
                    set.add(glob);
                }
            }
            let (include, exclude) = (include.build().ok()?, exclude.build().ok()?);
            let mut members: Vec<String> = packages
                .iter()
                .filter(|p| p.dir == dir || (include.is_match(&p.dir) && !exclude.is_match(&p.dir)))
                // A pnpm workspace does not own the Cargo packages next to it.
                .filter(|p| m.eco.is_empty() || p.ecosystem == m.eco)
                .filter(|p| !kind.starts_with("pnpm") || p.ecosystem == "npm")
                .map(|p| p.dir.clone())
                .collect();
            members.dedup();
            (!members.is_empty()).then(|| Workspace { kind, dir: dir.to_string(), members })
        })
        .collect()
}

fn technologies(manifests: &Manifests) -> (Vec<Tech>, Vec<Tech>) {
    let (mut frameworks, mut builds): (Vec<Tech>, Vec<Tech>) = (Vec::new(), Vec::new());
    let add = |list: &mut Vec<Tech>, name: &str, area: &'static str, source: &str| {
        // The manifest nearest the root stands for the rest.
        match list.iter_mut().find(|t| t.name == name) {
            Some(t) if source.matches('/').count() < t.source.matches('/').count() => t.source = source.to_string(),
            Some(_) => {}
            None => list.push(Tech { name: name.to_string(), area, source: source.to_string() }),
        }
    };
    for (rel, m) in manifests.iter() {
        for dep in &m.deps {
            if let Some((label, area)) = tech(m.eco, dep).filter(|(label, _)| !label.is_empty()) {
                add(&mut frameworks, label, area, rel);
            }
        }
        for build in &m.builds {
            add(&mut builds, build, "build", rel);
        }
    }
    let order = |area: &str| ["app", "ui", "network", "data", "runtime", "cli", "test"].iter().position(|a| *a == area);
    frameworks.sort_by(|a, b| (order(a.area), &a.name).cmp(&(order(b.area), &b.name)));
    builds.sort_by(|a, b| (a.source.matches('/').count(), &a.name).cmp(&(b.source.matches('/').count(), &b.name)));
    (frameworks, builds)
}

fn configs(ix: &Index) -> Vec<ConfigFile> {
    let hidden = HIDDEN_CONFIGS
        .iter()
        .filter(|(rel, _)| ix.root.join(rel).exists() && readable(&ix.root.join(rel)).is_ok())
        .map(|(rel, kind)| ConfigFile { rel: rel.to_string(), kind });
    let mut out: Vec<ConfigFile> = ix
        .walk
        .manifests
        .keys()
        .filter_map(|rel| Some(ConfigFile { rel: rel.clone(), kind: config_kind(rel).filter(|k| *k != "page")? }))
        .chain(hidden)
        .collect();
    out.sort_by(|a, b| (a.rel.matches('/').count(), &a.rel).cmp(&(b.rel.matches('/').count(), &b.rel)));
    out.truncate(MAX_CONFIGS);
    out
}

fn entry_points(ix: &Index, manifests: &Manifests, used_by: &[u32]) -> Vec<Entry> {
    let mut out: BTreeMap<&str, &'static str> = BTreeMap::new();
    let npm_dirs: BTreeSet<&str> = manifests.iter().filter(|(_, m)| m.eco == "npm").map(|(rel, _)| dir_of(rel)).collect();
    for (rel, m) in manifests.iter() {
        // A page is the app's only where a package says there is one; the rest are demos.
        if rel.ends_with(".html") && !npm_dirs.contains(dir_of(rel)) {
            continue;
        }
        for (file, kind) in &m.entries {
            if let Some(&f) = ix.by_rel.get(file) {
                out.entry(&ix.file(f).rel).or_insert(kind);
            }
        }
    }
    for (f, file) in ix.files.iter().enumerate() {
        let rel = file.rel.as_str();
        if is_test_file(rel) {
            continue;
        }
        let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        let main = || file.facts.id("main").is_some_and(|id| {
            file.facts.defs.iter().any(|d| d.name == id && d.kind == Kind::Function && d.container == NONE)
        });
        // Nothing in the project uses it: started from outside.
        let unused = used_by[f] == 0;
        let kind = match file.lang.family() {
            Lang::Rust if dir.ends_with("src/bin") || (name == "main.rs" && dir_of(dir).ends_with("src/bin")) => "binary",
            Lang::Go if main() => "binary",
            Lang::Python if matches!(name, "__main__.py" | "manage.py") => "command",
            Lang::Python if unused && matches!(name, "main.py" | "app.py" | "wsgi.py" | "asgi.py" | "cli.py") => "script",
            Lang::TypeScript => {
                let stem = name.split('.').next().unwrap_or(name);
                let top = npm_dirs.iter().any(|d| dir == *d || dir == join(d, "src").unwrap_or_default());
                let app_router = (dir == "app" || dir.ends_with("/app")) && stem == "layout";
                let pages_router = (dir == "pages" || dir.ends_with("/pages")) && stem == "_app";
                if unused && (app_router || pages_router) {
                    "app shell"
                } else if unused && top && matches!(stem, "index" | "main" | "server" | "app" | "cli") {
                    "script"
                } else {
                    continue;
                }
            }
            _ => continue,
        };
        out.entry(rel).or_insert(kind);
    }
    let mut out: Vec<Entry> = out.into_iter().map(|(rel, kind)| Entry { rel: rel.to_string(), kind }).collect();
    out.sort_by(|a, b| (a.rel.matches('/').count(), &a.rel).cmp(&(b.rel.matches('/').count(), &b.rel)));
    out.truncate(MAX_CONFIGS);
    out
}

// ---------- Modules and layers ----------

/// Folders that only group modules.
const CONTAINERS: &[&str] = &[
    "src", "source", "sources", "packages", "apps", "crates", "modules", "features", "internal", "pkg", "cmd",
    "projects", "libs", "domains", "java", "kotlin",
];
/// Grouping folders only at the top of a package without a `src`.
const TOP_CONTAINERS: &[&str] = &["lib", "app", "main"];

#[derive(Default)]
struct Folder {
    /// Source files directly inside.
    direct: usize,
    /// Source files anywhere below.
    total: usize,
    children: BTreeSet<String>,
}

struct Splitter<'a> {
    tree: &'a HashMap<String, Folder>,
    total: usize,
    out: Vec<String>,
}

impl Splitter<'_> {
    fn split(&mut self, dir: &str, top: bool) {
        let folder = &self.tree[dir];
        if folder.direct > 0 {
            self.out.push(dir.to_string());
        }
        let has_src = folder.children.iter().any(|c| c.rsplit('/').next() == Some("src"));
        for child in &folder.children {
            let mut child = child.as_str();
            // `com/acme/app`: a chain of folders that hold nothing themselves.
            while self.tree[child].direct == 0 && self.tree[child].children.len() == 1 {
                child = self.tree[child].children.first().expect("one child");
            }
            let name = child.rsplit('/').next().unwrap_or(child);
            let groups = CONTAINERS.contains(&name)
                || (top && !has_src && TOP_CONTAINERS.contains(&name))
                // One folder holding most of the package is where its modules are.
                || (!is_test_file(&format!("{child}/x")) && self.tree[child].total * 10 > self.total * 6);
            if groups && self.tree[child].children.len() > usize::from(!CONTAINERS.contains(&name)) {
                self.split(child, false);
            } else {
                self.out.push(child.to_string());
            }
        }
    }
}

/// The nearest package directory above `rel`. `packages` holds "", so it ends.
fn owner<'a>(rel: &'a str, packages: &BTreeSet<&str>) -> &'a str {
    let mut dir = dir_of(rel);
    while !packages.contains(dir) {
        dir = dir_of(dir);
    }
    dir
}

fn modules(ix: &Index, packages: &[Package], links: &[Arc<FileLinks>], used_by: &[u32]) -> (Vec<Module>, Vec<u32>) {
    let package_dirs: BTreeSet<&str> = packages.iter().map(|p| p.dir.as_str()).chain([""]).collect();
    // Tool configs written in a source language (vite.config.ts, build.rs) are no module.
    let forms_module = |rel: &str| config_kind(rel).is_none() && rel.rsplit('/').next() != Some("build.rs");
    let mut owned: BTreeMap<&str, Vec<u32>> = BTreeMap::new();
    for (f, file) in ix.files.iter().enumerate() {
        if forms_module(&file.rel) {
            owned.entry(owner(&file.rel, &package_dirs)).or_default().push(f as u32);
        }
    }
    let mut found: Vec<(String, &str)> = Vec::new();
    for (&package, files) in &owned {
        let mut tree: HashMap<String, Folder> = HashMap::from([(package.to_string(), Folder::default())]);
        for &f in files {
            let mut dir = dir_of(&ix.file(f).rel);
            tree.entry(dir.to_string()).or_default().direct += 1;
            loop {
                tree.entry(dir.to_string()).or_default().total += 1;
                if dir == package {
                    break;
                }
                let parent = dir_of(dir);
                tree.entry(parent.to_string()).or_default().children.insert(dir.to_string());
                dir = parent;
            }
        }
        let mut splitter = Splitter { tree: &tree, total: files.len(), out: Vec::new() };
        splitter.split(package, true);
        let mut dirs = splitter.out;
        if dirs.len() == 1 {
            dirs = vec![package.to_string()];
        }
        found.extend(dirs.into_iter().map(|d| (d, package)));
    }
    let id_of: HashMap<&str, u32> = found.iter().enumerate().map(|(i, (d, _))| (d.as_str(), i as u32)).collect();
    let mut module_of = vec![NONE; ix.files.len()];
    let mut members: Vec<Vec<u32>> = vec![Vec::new(); found.len()];
    for (f, file) in ix.files.iter().enumerate() {
        let stop = owner(&file.rel, &package_dirs);
        let mut dir = dir_of(&file.rel);
        loop {
            if let Some(&m) = id_of.get(dir) {
                module_of[f] = m;
                members[m as usize].push(f as u32);
                break;
            }
            if dir == stop {
                break;
            }
            dir = dir_of(dir);
        }
    }
    // Keep the largest, numbered by directory so the order never depends on size.
    let mut keep: Vec<usize> = (0..found.len()).filter(|&i| !members[i].is_empty()).collect();
    keep.sort_by_key(|&i| std::cmp::Reverse(members[i].len()));
    keep.truncate(MAX_MODULES);
    keep.sort_by(|&a, &b| found[a].0.cmp(&found[b].0));
    let mut renumber = vec![NONE; found.len()];
    for (new, &old) in keep.iter().enumerate() {
        renumber[old] = new as u32;
    }
    for m in module_of.iter_mut().filter(|m| **m != NONE) {
        *m = renumber[*m as usize];
    }
    let modules = keep
        .iter()
        .map(|&i| {
            let (dir, package) = (found[i].0.as_str(), found[i].1);
            let (layer, why) = layer(ix, dir, &members[i], links);
            let mut key: Vec<u32> = members[i].iter().copied().filter(|&f| layer == Layer::Tests || !is_test_file(&ix.file(f).rel)).collect();
            key.sort_by_key(|&f| (std::cmp::Reverse(used_by[f as usize]), std::cmp::Reverse(ix.file(f).facts.defs.len()), f));
            let package_name = packages.iter().find(|p| p.dir == dir).map(|p| p.name.clone());
            let folder = dir.rsplit('/').next().filter(|d| !d.is_empty());
            let mut languages: BTreeMap<&'static str, u32> = BTreeMap::new();
            for &f in &members[i] {
                *languages.entry(language(&ix.file(f).rel).unwrap_or("Other")).or_default() += 1;
            }
            Module {
                name: package_name.unwrap_or_else(|| folder.unwrap_or("root").to_string()),
                dir: dir.to_string(),
                package: package.to_string(),
                layer,
                why,
                files: members[i].len() as u32,
                languages: count_languages(std::iter::once(&languages)),
                key_files: key.iter().take(KEY_FILES).map(|&f| ix.file(f).rel.clone()).collect(),
            }
        })
        .collect();
    (modules, module_of)
}

fn layer_of_name(name: &str) -> Option<Layer> {
    Some(match name.to_lowercase().as_str() {
        "ui" | "components" | "component" | "views" | "view" | "pages" | "screens" | "widgets" | "styles" | "theme"
        | "themes" | "frontend" | "layouts" | "layout" | "templates" | "presentation" | "icons" | "renderer" => Layer::Ui,
        "api" | "net" | "network" | "networking" | "http" | "server" | "routes" | "router" | "routers" | "controllers"
        | "handlers" | "rpc" | "grpc" | "websocket" | "ws" | "gateway" | "proxy" | "ipc" | "protocol" | "endpoints"
        | "middleware" => Layer::Network,
        "db" | "database" | "data" | "models" | "model" | "storage" | "repository" | "repositories" | "migrations"
        | "schema" | "schemas" | "entities" | "persistence" | "cache" | "sql" | "prisma" | "dao" => Layer::Data,
        "tests" | "test" | "__tests__" | "e2e" | "spec" | "specs" | "fixtures" | "benches" => Layer::Tests,
        "scripts" | "script" | "tools" | "tooling" | "ci" | "config" | "configs" | "examples" | "example" | "bench"
        | "build" | "xtask" | "docs" | "public" | "deploy" | "design" => Layer::Tooling,
        _ => return None,
    })
}

/// Folder name, the kind of files and the libraries they import each vote; the
/// most points win, and a module nothing speaks for is core logic.
fn layer(ix: &Index, dir: &str, files: &[u32], links: &[Arc<FileLinks>]) -> (Layer, Vec<String>) {
    // Tests beside the code say nothing about the layer of the code.
    let files: Vec<u32> = files.iter().copied().filter(|&f| !is_test_file(&ix.file(f).rel)).collect();
    let all = files.len();
    if all == 0 {
        return (Layer::Tests, vec!["every file is a test".into()]);
    }
    let name = dir.rsplit('/').next().unwrap_or(dir);
    let named = layer_of_name(name);
    if let Some(layer @ (Layer::Tests | Layer::Tooling)) = named {
        return (layer, vec![format!("folder name `{name}`")]);
    }
    let mut votes: BTreeMap<Layer, (u32, Vec<String>)> = BTreeMap::new();
    let mut vote = |layer: Layer, points: u32, why: String| {
        let entry = votes.entry(layer).or_default();
        entry.0 += points;
        entry.1.push(why);
    };
    if let Some(layer) = named {
        vote(layer, 3, format!("folder name `{name}`"));
    }
    let markup = files.iter().filter(|&&f| ix.file(f).lang == Lang::Tsx || ix.file(f).rel.ends_with(".jsx")).count();
    if markup * 10 >= all * 3 {
        vote(Layer::Ui, 3, format!("{markup} of {all} files are UI components"));
    }
    let mut libraries: BTreeMap<(Layer, &str), usize> = BTreeMap::new();
    let mut importing: BTreeMap<Layer, usize> = BTreeMap::new();
    for &f in &files {
        let eco = ecosystem(ix.file(f).lang);
        let mut layers = HashSet::new();
        for (dep, _) in &links[f as usize].external {
            let layer = match tech(eco, dep) {
                Some((_, "ui")) => Layer::Ui,
                Some((_, "network")) => Layer::Network,
                Some((_, "data")) => Layer::Data,
                _ => continue,
            };
            *libraries.entry((layer, dep)).or_default() += 1;
            layers.insert(layer);
        }
        for layer in layers {
            *importing.entry(layer).or_default() += 1;
        }
    }
    for (layer, count) in importing {
        if count * 10 >= all * 3 {
            let top = libraries.iter().filter(|((l, _), _)| *l == layer).max_by_key(|(_, n)| **n).map_or("", |((_, d), _)| d);
            vote(layer, 2, format!("{count} of {all} files import {top} or similar"));
        }
    }
    votes
        .into_iter()
        // On a tie the earlier layer wins: `max_by_key` alone would keep the last.
        .rev()
        .max_by_key(|(_, (points, _))| *points)
        .map_or((Layer::Core, vec!["no UI, data or networking signals".into()]), |(layer, (_, why))| (layer, why))
}

fn module_links(modules: &[Module], module_of: &[u32], uses: &[Vec<u32>]) -> Vec<ModuleLink> {
    let mut counts: BTreeMap<(u32, u32), u32> = BTreeMap::new();
    for (f, targets) in uses.iter().enumerate() {
        let from = module_of[f];
        let to: BTreeSet<u32> = targets.iter().map(|&t| module_of[t as usize]).filter(|&t| t != NONE && t != from).collect();
        if from != NONE {
            for t in to {
                *counts.entry((from, t)).or_default() += 1;
            }
        }
    }
    let mut out: Vec<ModuleLink> = counts
        .into_iter()
        .map(|((a, b), files)| ModuleLink { from: modules[a as usize].dir.clone(), to: modules[b as usize].dir.clone(), files })
        .collect();
    out.sort_by_key(|l| std::cmp::Reverse(l.files));
    out.truncate(MAX_LINKS);
    out
}

fn tests(ix: &Index, frameworks: &[Tech], modules: &[Module], module_of: &[u32]) -> Tests {
    let mut places: BTreeMap<(String, &'static str), u32> = BTreeMap::new();
    let mut files = 0;
    let (mut rust, mut go) = (false, false);
    for (f, file) in ix.files.iter().enumerate() {
        let rel = file.rel.as_str();
        let module = || modules.get(module_of[f] as usize).map_or(dir_of(rel), |m| m.dir.as_str()).to_string();
        if is_test_file(rel) {
            rust |= file.lang == Lang::Rust;
            go |= file.lang == Lang::Go;
            let dir = dir_of(rel);
            // The outermost folder that makes everything below it a test.
            let folder = dir
                .match_indices('/')
                .map(|(i, _)| &dir[..i])
                .chain([dir])
                .find(|d| !d.is_empty() && is_test_file(&format!("{d}/x")));
            let place = folder.map_or_else(|| (module(), "beside the code"), |d| (d.to_string(), "folder"));
            *places.entry(place).or_default() += 1;
        } else if file.facts.defs.iter().any(|d| d.test) {
            rust = true;
            *places.entry((module(), "inline")).or_default() += 1;
        } else {
            continue;
        }
        files += 1;
    }
    let mut locations: Vec<TestLocation> =
        places.into_iter().map(|((dir, style), files)| TestLocation { dir, files, style }).collect();
    locations.sort_by_key(|l| std::cmp::Reverse(l.files));
    locations.truncate(MAX_TEST_LOCATIONS);
    let mut names: Vec<String> = frameworks.iter().filter(|t| t.area == "test").map(|t| t.name.clone()).collect();
    names.extend(rust.then(|| "cargo test".to_string()));
    names.extend(go.then(|| "go test".to_string()));
    Tests { frameworks: names, locations, files }
}
