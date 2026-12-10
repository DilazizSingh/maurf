---
title: "Reviewing AI changes: diffs, checkpoints and git"
h1: "Reviewing changes"
description: "Review every AI agent change in Maurf as a diff: accept or reject in place, restore checkpoints, search agent history, and stage or revert hunks."
section: "Agents"
order: 21
summary: "AI diff tabs, accept and reject, checkpoints, agent history and the source control panel."
updated: 2026-12-09
---

Maurf is built around one habit: read what an agent changed before you keep it.

## AI diff tabs

Each file an agent changes opens as an **AI diff** tab showing the lines removed and added. Accept the change or reject it in place. In a [Mission Control](/docs/mission-control/) run you review the merged result with a decision per file, plus each agent's own work.

## Checkpoints

A checkpoint is saved before every change, so any point of a task can be restored later. In a git repository, Maurf also records a checkpoint per agent turn as a private git object, without touching your index, branches or working files until you restore one.

## Agent history

Every agent task is kept in a searchable history after the chat moves on: what the agent said, which tools it called, what you approved or rejected, and the diff of each changed file. Text is redacted before it is saved, protected files get no diff, and old entries are cleaned up automatically.

## Source control

The Git panel in the sidebar shows changed files. From there you can:

- open a file's diff, and stage, unstage or revert individual hunks,
- stage, discard and commit,
- check out local branches and manage worktrees,
- open the history graph to browse and search commits.

Agents' changes are ordinary file changes: commit them like any other.

## Tips

- Ask for small tasks. A short diff is easier to review than a long one.
- Use **Plan** mode first for changes you want to shape before any code is written.
- If you reject a change, say why in the chat. The agent uses that on its next try.
