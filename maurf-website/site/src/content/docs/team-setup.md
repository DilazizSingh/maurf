---
title: "Team setup: AGENTS.md, shared models and project memory"
h1: "Team setup"
description: "Share AI agent rules with your team through the repo: AGENTS.md, recommended models and budgets in .maurf/models.toml, and project memory."
section: "Workspace"
order: 30
summary: "Share instructions, recommended models, budgets and memory through your repo, with no server."
updated: 2026-12-09
---

Maurf has no server and no accounts, so teams share their AI setup the way they share code: through files in the repository. Run **Open project AI setup** from the command palette to see and manage all of it for the open project.

## Instructions every agent follows

Maurf reads two files at the root of the project, in this order:

1. `AGENTS.md`, the common file many AI tools read.
2. `.maurf/instructions.md`, for anything specific to Maurf.

Use them for conventions ("we use pnpm", "tests live next to the code"), commands, and things agents must not do.

These files arrive with a clone, so Maurf treats them as **untrusted**. Nothing in them is applied until you have read and trusted that exact content, and when a file changes, Maurf asks again.

## Recommended models, routing and budgets

`.maurf/models.toml` lets a team recommend models (written as `provider/model`), routing rules and budgets: dollars per multi-agent run, per day and per month, and whether to stop at the limit or only warn. It **never** holds API keys; everyone uses their own.

Each person chooses to accept the file, merge it with their own settings, or ignore it. That choice is stored in the app's data folder, not in the project.

## Project memory

Maurf keeps short facts about a project that carry over between chats: conventions, decisions, how to build and test, pitfalls and preferences. Memory lives in a Markdown file in the app's data folder that you can read and edit by hand.

Turn on sharing and a copy is kept in the project at `.maurf/memory.md`, so the team can commit it and review changes in pull requests. Entries others add or delete there are picked up. Text that looks like a secret is never written to memory.

## Share a conversation

Run **Export this conversation** to save a chat, or a whole multi-agent run, as a Markdown file in the project's conversations folder. People can read it on GitHub, and Maurf can import it to continue from where it ended. You preview every item before it is written and can drop any of them. Anything that looks like a secret is masked, and Maurf refuses to write a file that still looks like it holds one.
