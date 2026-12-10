---
title: "How to cut AI coding costs: a model for each agent role"
h1: "How to cut AI coding costs with a model for each role"
description: "Where the tokens go in an AI coding agent task, and how to match planner, coder, tester and writer roles to the right model to spend less."
published: 2026-12-09
tags: ["models", "costs", "multi-agent"]
---

**The quickest way to lower what you spend on AI coding agents is to stop using one premium model for every step.** Give the hard coding work to your strongest model, and planning, tests, docs and routine edits to cheaper, faster or local models. This guide explains where the money goes in an agent task and how to split the work so you pay premium prices only where they make a difference.

## Where the tokens go

Providers bill per token: input tokens (everything you send) and output tokens (everything the model writes), usually at different prices, with output costing more per token. Many providers also discount **cached input**, repeated content at the start of a request they have seen recently.

An agent task is a loop of many requests. Each step re-sends the conversation so far, plus what the agent just read. That means:

- **Input dominates.** Files, search results and test output the agent reads are sent again on later steps. A task that writes 200 lines of code may read thousands.
- **Long tasks grow.** Every step adds to the context the next step must carry, until older parts are trimmed.
- **Steps aren't equal.** Deciding how to restructure a module takes real reasoning. Writing a docstring or running a test command and reading "12 passed" doesn't.

So the expensive part isn't the code the agent writes. It's the reading, repeated across many steps, all billed at whatever rate your one model charges.

## Match the model to the job

Think of an agent task as a small team. Each role has different needs:

| Role | What it does | What it needs | Good fit |
|---|---|---|---|
| Planner / Architect | Reads the code, splits the work | Reasoning, a large context window | A reasoning model, often mid-priced |
| Coder | Writes the hard changes | The best coding quality you can get | Your strongest coding model |
| Reviewer | Reads diffs, finds mistakes | Careful reading, a second opinion | A solid model, ideally from a different provider than the coder |
| Tester | Writes and runs tests, reads output | Speed, tool use | A fast, low-cost or local model |
| Writer | Docs, comments, PR notes | Clear prose | A fast or local model |

Only one of those five roles truly needs the premium model. If the coder accounts for a large share of the work, you still save on everything else, and a fast model often finishes test and doc steps sooner too.

Try it with your own numbers: the [role picker on our home page](/#roles) lets you set a tier per role and see the relative cost change. It uses example weights, not real prices, so treat it as a way to think, not a quote.

## Three rules of thumb

1. **Premium for decisions that are hard to undo.** Architecture, tricky logic, security-sensitive code.
2. **Cheap for work that's easy to check.** Tests either pass or fail. Docs are easy to read over. A fast model's mistake here costs you a minute, not a day.
3. **Local for anything repetitive or private.** A model on your own machine costs nothing per request and keeps code local.

## Use fewer tokens, too

Picking cheaper models is half the job. The other half is sending less:

- **Smaller tasks.** "Add pagination to `listInvoices`" reads less than "improve the invoices module".
- **Point at the files.** Attaching the right file saves the agent searching for it.
- **Use code intelligence.** An agent that can ask for a function's callers reads three files instead of grepping thirty.
- **Plan first** for big changes. A short plan you approve avoids expensive wrong turns.
- **Keep project instructions short.** They go with every request.

## Put a ceiling on it

Even with a good split, set limits:

- A **budget per run** for multi-agent tasks.
- **Daily and monthly budgets**, which warn you or stop new requests at the limit.
- A **spending limit at the provider** as a backstop, if they offer one.

And measure. Look at cost per task for a week, see which steps are expensive, and adjust which model each role uses.

## Doing this in Maurf

Maurf is built around this idea. In [Mission Control](/docs/mission-control/), each agent (Architect, Backend, Frontend, Tester, Documentation Writer and more) can run on its own model, or on a kind of model like "reasoning" or "fast" that Maurf fills from your connected providers. **Auto model routing** picks a model per request when you'd rather not choose. Every chat shows tokens, cached tokens and cost, and the [usage view](/docs/usage-and-budgets/) adds charts and daily, monthly and per-run budgets. Local models through [Ollama, LM Studio or MLX](/docs/local-models/) cost nothing. You bring your own keys, so you pay providers' prices with no markup.
