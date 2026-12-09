---
title: "Run Claude Code, Codex and Gemini CLI side by side, safely"
h1: "How to run Claude Code, Codex and Gemini CLI side by side"
description: "Run several CLI coding agents at once without conflicts: one git worktree per agent, a layout that shows who needs you, and a clean merge."
published: 2026-12-09
tags: ["cli agents", "git", "multi-agent"]
---

**To run several CLI coding agents at once without them stepping on each other, give each agent its own git worktree, watch them in one place, and review each branch before you merge it.** This guide shows the setup with plain git and a terminal, then how Maurf makes it shorter.

Running Claude Code, Codex and Gemini CLI in parallel is a great way to get more done, or to compare how different agents handle the same task. Running them in the same folder is a great way to lose work.

## The problem with one folder

CLI agents edit files directly in the directory you start them in. Put two in the same folder and:

- one agent's edit can overwrite another's while both are mid-task,
- a test run picks up half of someone else's change and fails for the wrong reason,
- `git diff` shows everyone's changes mixed together, so you can't tell who did what.

## Step 1: one worktree per agent

A [git worktree](https://git-scm.com/docs/git-worktree) is a second working directory for the same repository, on its own branch. Agents get separate files but share history, so merging back is ordinary git.

From your repository:

```bash
git worktree add ../myapp-claude -b agent/claude
git worktree add ../myapp-codex  -b agent/codex
git worktree add ../myapp-gemini -b agent/gemini
```

Each command creates a folder next to your project with a fresh branch. Install dependencies in each one if your project needs them (`npm install`, `pnpm install` and so on).

## Step 2: start each agent in its own worktree

Open a terminal per worktree and start the agent there:

```bash
cd ../myapp-claude && claude
cd ../myapp-codex  && codex
cd ../myapp-gemini && gemini
```

Give each one a task. Either split a job ("Claude: the API; Codex: the UI; Gemini: the tests") or give all three the same task to compare their approaches.

## Step 3: know who needs you

The real cost of parallel agents is attention. Agents stop to ask for permission or a decision, and if you don't notice, they sit idle. Arrange your terminals so you can see them all, and check in often. Some terminals can notify you when a process rings the bell or goes quiet; use that if yours can.

## Step 4: review each branch

When an agent is done, review its work on its own:

```bash
git -C ../myapp-claude diff main...agent/claude
```

Read the diff, run the tests in that worktree, and ask the agent for fixes there if needed. Commit inside the worktree when you're happy.

## Step 5: merge and clean up

Back in your main checkout:

```bash
git merge agent/claude
git merge agent/codex
```

If two agents touched the same lines, git shows a conflict; resolve it like any other. Run your full test suite on the merged result, because each agent only tested its own part.

Then remove the worktrees and branches you no longer need:

```bash
git worktree remove ../myapp-claude
git branch -d agent/claude
```

## Tips

- **Split by area,** not by step. Agents working on different folders rarely conflict.
- **Agree on interfaces first.** If two agents depend on the same API, write its shape down before they start.
- **Keep secrets out.** Check each agent's settings for what it may read and run, and keep `.env` files out of reach.
- **Watch the bill.** Three agents use roughly three times the tokens. Check each tool's usage view.

## The shorter way, in Maurf

Maurf's agent launcher starts Claude Code, Codex, Gemini CLI, Pi, OpenCode and Grok side by side in its GPU terminal, several of each, and its notification bell tells you when any of them is done or waiting, with a shortcut to jump straight there. The source control panel handles worktrees, diffs and the history graph in the same window. See [CLI agents in Maurf](/docs/cli-agents/).

And if you'd rather have agents coordinate themselves, Maurf's own [Mission Control](/multi-agent/) does steps 1 to 5 for you: isolated copies per agent, agents that message each other, a line-by-line merge, your project's checks on the result, and one review before anything reaches your project.
