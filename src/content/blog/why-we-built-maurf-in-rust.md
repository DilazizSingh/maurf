---
title: "Why we built Maurf in Rust: an AI IDE on Tauri"
h1: "Why we built Maurf in Rust"
description: "Why Maurf's core is Rust: long-running AI agents, safety rules a model can't argue with, secure key storage, small native installers, and the trade-offs."
published: 2026-12-09
tags: ["rust", "engineering"]
---

**Maurf is a desktop AI coding agent IDE whose core is written in Rust, with the interface in React and TypeScript, built on Tauri 2.** This post explains why we split it that way, what Rust does for an app full of AI agents, and what it costs us.

## What an agent IDE asks of its core

A text editor mostly waits for keystrokes. An agent IDE does a lot more in the background, for a long time:

- Several agents run at once, each in a loop that reads files, runs commands and streams model output.
- Terminals run builds and test suites that print thousands of lines.
- A code index watches the file system and re-parses files as they change.
- Every agent action passes a permission check before it runs.
- Git operations, merges and checks happen while you keep typing.

All of that has to happen without the window stuttering. And some of it, like "may this agent delete that file?", has to be correct every single time.

## Why Rust

### Work off the UI thread

In Maurf, the heavy work lives in Rust: file system access, git, terminals (PTYs), the tree-sitter code index, model provider clients and streaming, usage records, and the agent runtime pieces such as plans, isolated workspaces and merges. It runs on Rust async tasks, away from the interface. The UI renders state and calls Rust commands; it doesn't do the heavy lifting itself.

### Safety rules a model can't talk its way around

An AI agent's output is untrusted input. If the rule "never read `.env` files" lived in a prompt, a confused or manipulated model could ignore it. In Maurf, rules like that live in compiled Rust:

- which files AI may never read, checked against where a path really leads, links and `..` included,
- whether an action needs your approval, decided from the action itself,
- which commands keep an agent inside its isolated copy,
- the limits on a multi-agent run: budget, steps, agents and delegation depth.

The model can ask; the Rust core decides.

### Correctness under concurrency

Several agents, terminals and file watchers touch shared state at once. Rust's ownership rules and type system catch whole classes of data races and memory bugs at compile time, which matters for code that runs for hours and handles your files.

### Real OS integration

Rust makes it straightforward to use each platform properly: API keys in the macOS Keychain or the Windows Credential Manager, native window chrome, PTYs for real terminals, and git through the system's own tools.

### Small native apps

Tauri uses the operating system's own web view instead of shipping a full browser engine with the app. Together with a Rust backend, that keeps installers small: most Maurf downloads are around 20 MB.

## Why not Rust for everything?

The interface is React and TypeScript, and that's deliberate. Rich UI, such as an editor (CodeMirror), chat rendering, diff views and theming, has a mature ecosystem on the web, and a web view renders it well. The split gives us the best of both: a fast, safe core in Rust and a flexible, accessible interface.

The terminal is a special case: it is built on the Ghostty core, compiled to WebAssembly and drawn with a GPU renderer, so terminal output stays fast even when an agent runs a noisy build.

## What it costs

Rust has real trade-offs, and we accepted them knowingly:

- **Compile times.** The first build of the backend takes minutes. Incremental builds are quick, but release builds with full optimization are slow.
- **Two languages.** Contributors may need to know both Rust and TypeScript, and every feature has a boundary to design.
- **A smaller ecosystem** for some tasks than JavaScript has.

We keep the boundary simple: logic goes in Rust, the UI stays thin, and performance budgets for startup, bundle size and animation are enforced by automated tests so speed can't quietly regress.

## The result

An app that can run several agents, terminals and an index at once and stay responsive, with safety rules no model output can change. If you want to see the code, it's [open source on GitHub](https://github.com/DilazizSingh/maurf). If you want to see the app, [download it](/download/) or [try the demo](/demo/).
