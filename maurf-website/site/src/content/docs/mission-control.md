---
title: "Mission Control: run a team of AI agents in Maurf"
h1: "Mission Control"
description: "Use Mission Control to split a goal across specialist AI agents: approve a plan, run agents in parallel in isolated copies, then merge and review."
section: "Agents"
order: 22
summary: "Start a multi-agent run: plan, parallel agents in isolated copies, merge, checks and review."
updated: 2026-12-09
---

Mission Control is where you give a goal to a team of agents and watch them work. For the idea behind it, read [multi-agent coding in Maurf](/multi-agent/).

## Start a run

1. Run **Open Mission Control** from the command palette, or open it from a plan in the AI panel.
2. Start a new run: describe the **goal**, pick the **agents** to use, choose a **model** (each agent can also keep its own preferred model), and set a **budget** in dollars.
3. The orchestrator reads the code and drafts a **plan**: subtasks, the agent for each, and which subtask waits for which.
4. Read the plan, edit it if you like, and start it. A run started from Mission Control always waits for your review before it begins.

The first time agents work in a git repository, Maurf asks once whether they may use git worktrees. If you agree, each agent gets a worktree on its own branch (`maurf/agent-…`); otherwise it gets a plain copy of the project.

## While it runs

- Subtasks start as soon as what they wait for is done, so independent agents work in parallel.
- Each agent works only in its **own copy**. It cannot write to your project or to another agent's copy, and commands it runs stay inside its copy.
- Agents **message each other** and share decisions, findings and contracts. You can read every message. A question nobody answers goes to the orchestrator, then to you.
- Each agent shows its progress as a **Crawl**: filled segments for finished steps, a ticking head while it works, a coral head when it needs you, a red head when it failed.
- Your approval setting still applies to every agent, and an agent can never approve its own action.
- The run shows what it has spent against its budget.

## Merge, check and review

When the agents finish:

1. Their work is merged into one copy, line by line. Where two agents changed the same lines, the overlap is flagged; a model can propose a resolution for you to review.
2. Your project's own build and test commands run on the merged copy. Maurf asks before running them.
3. You review the combined result with a decision per file, and each agent's own work. Apply it, apply part of it, or discard it.
4. After you apply, the checks run once more in your project and the chat hears how it went.

If checks fail or edits overlap, the plan waits for you: check again, plan again, or finish as it is.

## Limits

Maurf's Rust core enforces limits on every run: plan size, agents at once and in total, steps per agent and per run, tokens, cost, retries and re-plans. A subtask's agent can never start a plan of its own. Every model request is checked against the limits before it is sent.

## Choosing agents

Start with the built-in specialists, such as Architect, Backend, Frontend and Tester, or [create your own](/docs/custom-agents/). Give the planning and hard coding work to your strongest models, and tests, docs and routine edits to cheaper or [local models](/docs/local-models/).
