---
title: "Run any file in Maurf with Run File"
h1: "Run File"
description: "Run the file open in Maurf's editor with one key: Python, JavaScript, TypeScript, Rust, C, C++, Go, Java, C# and more, in a terminal tab, with your own commands."
section: "Workspace"
order: 33
summary: "Run the open file in a terminal tab with one key, and set your own command per file type."
updated: 2026-12-11
---

Run File runs the file open in the editor, in the **Run** tab of the terminal panel. Press the **Run** button in the editor, or <kbd>Ctrl</kbd>+<kbd>F5</kbd> on any system. The tab shows the exact command first, then the program's output, then its exit code and how long it took.

To pass arguments, open the menu next to the Run button and choose **Run File with Arguments**.

## What runs

Maurf picks the command in this order:

1. **Your command for the file type**, set in **Settings › Run**, for this project or for all projects.
2. **The file's `#!` line** on macOS and Linux, for scripts that name their interpreter.
3. **The built-in command** for the file type:

| File | Runs |
|---|---|
| `.py` | Python, using the project's `.venv` or `venv` first |
| `.js`, `.mjs`, `.cjs` | Node.js |
| `.ts`, `.mts`, `.cts` | Bun, `deno run` or tsx, whichever you have |
| `.rs` | `cargo run` inside a Cargo package, otherwise `rustc`, then the program |
| `.c`, `.cpp`, `.cc`, `.cxx` | Your C or C++ compiler, then the program |
| `.go` | `go run` |
| `.java` | `java` |
| `.cs` | `dotnet run` |
| `.php`, `.rb`, `.lua` | PHP, Ruby, Lua |
| `.sh`, `.bash`, `.ps1` | Your shell, or PowerShell |
| `.bat`, `.cmd` | On Windows |
| `.html`, `.htm` | Opens in your default browser |

Compiled programs are built into Maurf's own output folder, never next to your source files. Maurf never installs an interpreter or compiler for you. If one is missing, the Run tab says which, with a link to its download page.

## Your own commands

In **Settings › Run**, add a file extension and type the command for it. These placeholders are filled in, with paths quoted for you:

| Placeholder | Means |
|---|---|
| `${file}` | The full path of the file |
| `${fileDir}` | The folder it is in |
| `${fileName}` | Its name with the extension |
| `${fileBasenameNoExt}` | Its name without the extension |
| `${workspaceFolder}` | The open project folder |
| `${outDir}` | Maurf's output folder for compiled programs |

Tool placeholders such as `${python}`, `${node}` or `${cc}` stand for the tool Maurf found, so a command keeps working on another machine. Settings for a project take priority over the ones for all projects.

The same page chooses whether to save the file before running, which folder the program starts in, and what happens when you run again while a run is still going: stop it and start over, or ask first.

## Firmware files

In an Arduino, PlatformIO or embedded Rust project, **Verify** and **Upload** on the firmware toolbar build for the board instead. See [firmware and boards](/docs/firmware/).
