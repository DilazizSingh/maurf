---
title: "What is an agentic IDE? A plain-language guide"
h1: "What is an agentic IDE?"
description: "An agentic IDE lets AI agents read code, run tools and make changes while you approve and review. How it works and how it differs from a chat sidebar."
published: 2026-12-09
tags: ["agentic coding", "basics"]
---

**An agentic IDE is a development environment where AI agents don't just suggest code: they take actions.** They read files, search the codebase, run commands and tests, and edit code to finish a task you describe, while you decide what they are allowed to do and review what they changed.

That one difference, acting instead of only answering, changes how you work with AI. This guide explains what is inside an agentic IDE, how it differs from the AI features you may already use, and what to look for when you choose one.

## From autocomplete to agents

AI in the editor has gone through three broad stages:

1. **Autocomplete.** The model predicts the next few lines as you type. You stay in full control, and the AI sees only the file in front of you.
2. **Chat.** You ask a question in a sidebar and get an answer, maybe with a code block to paste. The AI can see the files you share with it, but you still do the work of applying the answer.
3. **Agents.** You describe a goal, and the AI works toward it in a loop: it decides what to look at, uses tools, checks the result and keeps going until the task is done or it needs you.

An agentic IDE is built for the third stage. Autocomplete and chat are still there, but the core of the product is the loop.

## The agent loop

Every coding agent runs some version of the same loop:

1. **Read the task** and the context it already has.
2. **Choose a tool:** read a file, search for a symbol, run a command, edit a file.
3. **Look at the result** of that tool.
4. **Decide what's next:** another tool, a question for you, or "done".

A simple bug fix might take ten turns of this loop: run the failing test, read the error, open the file, search for the function's callers, edit it, run the test again. The agent does in a minute what would take you several context switches.

## What makes an IDE agentic

A chat sidebar can call an API and get back an edit. An agentic IDE is designed around the loop, which needs a few things a plain editor doesn't have.

### Tools the agent can use

The agent needs real tools: reading and searching files, running shell commands, running tests, and finding definitions, references and callers. The better the tools, the fewer tokens the agent wastes guessing. An agent that can ask "who calls this function?" reads three files instead of thirty.

### Context that fits

Models have a limited context window. A good agentic IDE decides what goes into each request: the files the agent read, the relevant code from an index of your project, your conversation, and the project's own instructions. When it doesn't all fit, it drops the least useful parts first instead of failing.

### Permissions and approvals

An agent that can run commands can also delete files. An agentic IDE has to answer: which actions may the agent take on its own, and which must wait for you? The safest designs decide that **in code, from the action itself**, not by asking the model whether its action is risky.

### Diffs and checkpoints

Every change an agent makes should be visible as a diff you can accept or reject, and reversible after the fact. Checkpoints, snapshots taken before each change, let you roll back any step without relying on the agent to undo its own work.

### Visibility

When an agent works for minutes at a time, you need to know what it's doing: which file it read, which command it ran, whether it's waiting for you. A good agentic IDE shows that at a glance instead of making you scroll through a transcript.

## Agentic IDE vs. an editor with a chat sidebar

| | Editor with a chat sidebar | Agentic IDE |
|---|---|---|
| Who does the work | You, with suggestions | The agent, with your approval |
| What the AI can touch | What you paste or attach | Files, search, terminal, tests, through tools |
| How changes arrive | Code blocks you copy | Diffs you accept or reject |
| Safety | Not needed: the AI can't act | Approvals, protected files, checkpoints |
| Long tasks | One question at a time | A loop that runs until done or blocked |

Neither is better for everything. For a quick question, chat is enough. For "fix this failing test" or "add pagination to this endpoint", an agent saves real time.

## Multi-agent: the next step

Some tasks are too big for one agent and one context window. **Multi-agent coding** splits a goal across several agents with different jobs: one plans, others build different parts in parallel, another tests, another reviews. It brings new problems, such as agents overwriting each other's files, which good tools solve with isolated workspaces and a merge step. We cover it in depth in [multi-agent coding explained](/blog/multi-agent-coding-explained/).

## Risks to keep in mind

Agentic tools are powerful, and that cuts both ways.

- **Wrong but confident changes.** Agents can produce code that looks right and isn't. Review diffs, and keep your test suite meaningful.
- **Destructive commands.** Keep approvals on for deletes, installs and anything outside the project.
- **Secrets.** An agent shouldn't be able to read `.env` files or private keys. Check that your tool blocks them.
- **Cost.** An agent loop sends many requests. Watch token usage, use cheaper models where they're good enough, and set a budget.
- **Data leaving your machine.** With a cloud model, your code goes to that provider. Know their data policy, or use a local model.

## What to look for in an agentic IDE

- **Approvals you can tune**, decided by the tool and not by the model.
- **Every change as a diff**, plus checkpoints to undo any step.
- **Model choice**: bring your own key, many providers, local models, and ideally a different model per task.
- **Code intelligence** the agent can query, not just grep.
- **Clear status**: what each agent is doing and when it needs you.
- **Cost visibility**: tokens and spend per request, with budgets.
- **Privacy you can verify**: where your code goes, where keys are stored, whether there's telemetry.

## Where Maurf fits

Maurf is an agentic IDE built around those points: Ask, Plan, Agent and Debug modes; approvals decided in its Rust core; diffs and checkpoints for every change; 14 model providers with your own key or local models; and Mission Control for multi-agent runs where every agent works in its own copy of your project. You can [try the loop in your browser](/demo/) before installing anything, or read [how it works](/how-it-works/) step by step.
