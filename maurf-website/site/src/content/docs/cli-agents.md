---
title: "Run Claude Code, Codex and Gemini CLI in Maurf"
h1: "CLI agents side by side"
description: "Launch Claude Code, Codex, Gemini CLI, Pi, OpenCode and Grok side by side in Maurf's GPU terminal, several of each, with one notification when any agent needs you."
section: "Agents"
order: 24
summary: "Launch Claude Code, Codex, Gemini CLI and more in terminals, with one notification flow."
updated: 2026-12-09
---

Maurf treats command-line coding agents as equals to its own agent. You can run them side by side in Maurf's terminals and get one notification flow for all of them.

## Supported CLI agents

The agent launcher knows **Claude Code**, **Codex**, **Gemini CLI**, **Pi**, **OpenCode** and **Grok**. They are optional: install each one the usual way (see its own documentation) and sign in to it as you normally would. Maurf runs the CLI you installed; it does not bundle or modify them.

## Launch agents

1. Open a new tab and choose **Agents** to open the launcher.
2. Pick the agents and how many instances of each you want.
3. Adjust the launch command if you need extra flags; you can reset it to the default at any time.

Each agent runs in its own terminal tab, on Maurf's GPU terminal. Split panes and Spaces let you arrange several at once.

## Know when one needs you

When an agent finishes or waits for input, Maurf shows it on the notification bell and as a toast, with an optional sound. Jump straight to the agent that needs attention with <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>A</kbd> (macOS) or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> (Windows, Linux).

## Good to know

- CLI agents talk to their own providers with their own settings and accounts, exactly as they would in any other terminal.
- A **private terminal** is hidden from Maurf's AI. Use one for anything you don't want the built-in agent to see.
- To review what a CLI agent changed, use the Git panel's diffs and the history graph, the same as for your own changes.
