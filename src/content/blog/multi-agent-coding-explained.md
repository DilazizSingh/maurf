---
title: "Multi-agent coding explained: how AI agent teams work"
h1: "Multi-agent coding, explained"
description: "Multi-agent coding splits one goal across specialist AI agents working in parallel. How it works, the hard problems, and when one agent is enough."
published: 2026-12-09
tags: ["multi-agent", "agentic coding"]
---

**Multi-agent coding means splitting one software task across several AI agents, each with its own job, instead of giving the whole thing to a single agent.** One agent plans, others build different parts at the same time, another writes tests, another reviews. Done well, you get the work faster, at a lower cost, and with fewer of the mistakes a single overloaded agent makes.

Done badly, you get agents overwriting each other's files and a bill to match. This guide explains how multi-agent coding works, the problems it creates, and how good tools solve them.

## Why use more than one agent?

A single coding agent hits limits on big tasks:

- **Context.** Everything the agent reads stays in one context window. On a large change, early details get pushed out or summarized, and quality drops.
- **Focus.** One agent switching between database code, UI code and tests does each part with the context of all three crowding it.
- **Time.** One agent works one step at a time. Independent parts of the job wait in line.
- **Cost.** One agent means one model for everything, so you pay premium prices for test boilerplate and documentation too.

Several agents address each of these. Each one gets a **narrow job and a small context**: the backend agent reads backend code. **Independent parts run in parallel.** And each agent can run on **the model that suits its job**: a strong coding model for the hard part, a cheaper reasoning model for planning, a fast or local model for tests.

## The common patterns

### Orchestrator and workers

An orchestrator agent reads the goal and the code, then writes a plan: subtasks, an agent for each, and the order they depend on ("tests wait for the API change"). Worker agents carry out the subtasks. This is the most common pattern for coding, because most real tasks have parts that can run at the same time and parts that can't.

### Pipeline

Work flows through stages: plan, implement, review, test. Each stage is an agent with a clear input and output. It is simple to reason about but slower, because stages run one after another.

### Builder and reviewer

One agent writes the change and another reviews it, ideally on a different model so they don't share the same blind spots. It is the smallest multi-agent setup and a good first step.

## The hard problems, and how to solve them

### Agents overwriting each other

If two agents edit the same working directory at once, one can overwrite the other's change mid-task, or run tests against half of someone else's edit. The fix is **isolation**: each agent gets its own copy of the project. With git, a [worktree](https://git-scm.com/docs/git-worktree) on its own branch is a natural fit: separate files, shared history.

### Bringing the work back together

Isolated agents produce several sets of changes. They need to be **merged**, and where two agents touched the same lines, someone has to resolve the overlap. Then the merged result needs the project's **own checks**, the build and the test suite, because each agent only tested its own piece.

### Agreeing on interfaces

When a backend agent and a frontend agent work in parallel, they must agree on the shape of the data between them. A planning agent can define that **contract** up front, and agents need a way to **ask each other** when something is unclear, instead of guessing.

### Runaway cost and loops

Agents that can start other agents can spawn without end, and agents that wait for each other can deadlock. Good systems enforce hard limits in code: a budget per run, a maximum number of agents and steps, and **one level of delegation** so a worker can't start its own team.

### Trust

More agents means more changes to review. Each agent's permissions should match its job (a planner only reads; a tester may run tests), every action that matters should still need your approval, and the final result should arrive as one reviewable diff.

## A worked example

Goal: "Move invoice totals from the UI into the API, with tests."

1. **Plan.** The orchestrator reads the API and UI code and proposes four subtasks: an Architect defines the contract, a Backend agent adds the totals to the API, a Frontend agent switches the UI to use them, and a Tester covers the change. Backend and Frontend both wait for the Architect; the Tester waits for Backend.
2. **Approve.** You read the plan and start it.
3. **Parallel work.** After the Architect finishes, Backend and Frontend start at the same time, each in its own isolated copy.
4. **Coordination.** Frontend asks Backend whether a total can be missing. Backend answers. No human needed.
5. **Testing.** The Tester writes tests against the new API.
6. **Merge and check.** The three copies are merged, the type checker and test suite run on the result.
7. **Review.** You read one combined diff and apply it.

You can watch a scripted version of exactly this run in the [Maurf live demo](/demo/).

## When one agent is enough

Multi-agent isn't always better. Use one agent when:

- the task is small: a bug fix, a rename, a single function,
- the parts can't run in parallel anyway,
- the coordination cost would exceed the work: three agents for a ten-line change is waste.

A good rule: if you would hand the task to one developer for an hour, use one agent. If you would split it across a small team for a day, consider several.

## How Maurf does it

In Maurf, multi-agent runs happen in **Mission Control**. You give a goal, pick agents and a budget, and approve the orchestrator's plan. Each agent works in its own git worktree or copy, agents message each other through a shared bus, and limits on cost, steps and delegation are enforced in Maurf's Rust core. When they finish, the work is merged line by line, your project's checks run on the result, and you review it file by file before anything reaches your project. Read more on the [multi-agent page](/multi-agent/) or in the [Mission Control docs](/docs/mission-control/).
