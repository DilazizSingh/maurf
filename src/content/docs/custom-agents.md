---
title: "Custom agents: tools, permissions and a model per agent"
h1: "Custom agents"
description: "Create your own AI agents in Maurf from ten built-in templates: instructions, tools, file and command permissions, and a preferred model per agent."
section: "Agents"
order: 23
summary: "Build specialist agents with their own instructions, tools, permissions and preferred model."
updated: 2026-12-09
---

Every agent in Maurf has one job, the tools it needs for that job and nothing more. You can use the built-in agents as they are, or make your own.

## Built-in templates

Maurf ships ten templates. They are read-only; duplicate one to change it.

| Agent | What it does |
|---|---|
| Architect | Plans changes and weighs designs before code is written. Read-only. Prefers a reasoning model. |
| Frontend | UI components, styling, layout, accessibility and client state. |
| Backend | APIs, services, data models, queries and migrations. |
| Tester | Writes and runs tests, and reports what fails and why. |
| Debugger | Reproduces a bug, finds its root cause and fixes it. |
| Code Reviewer | Reviews changes for bugs, risk and maintainability. |
| Security Reviewer | Threat-models changes and finds vulnerabilities. Prefers a reasoning model. |
| Documentation Writer | Writes and updates READMEs, guides and API docs. |
| Refactorer | Improves structure without changing behavior. |
| DevOps | CI pipelines, containers, build and deployment configuration. |

## Make your own

Open the agent library in [Mission Control](/docs/mission-control/) and create an agent, or duplicate a template. An agent has:

- **Name, handle, icon and description**, so you can tell agents apart at a glance.
- **Instructions:** what it is, how it works and what it reports when it finishes.
- **Tools:** for example reading and searching files, editing, running commands, running tests, finding references and callers, or reading project memory. An agent gets only the tools you list.
- **Permissions:** whether it may edit files or only read them, which commands it may run (patterns such as `pnpm test*`), and whether it may use the network.
- **Model:** a specific model, or a kind of model ("coding", "reasoning" or "fast") that Maurf fills with a connected model of that kind. If the preferred model has no key, the model selected in the panel is used.
- **Limits and focus:** a maximum number of steps, and the folders it should focus on.

You can export your agents as one file to share them.

## Good agent design

- **One job per agent.** A reviewer that only reviews is easier to trust than one that also fixes.
- **Fewest permissions.** If an agent only needs to read, make it read-only. Writing files and running commands still follow your approval setting either way.
- **Ask for a report.** End the instructions with what the agent should report: files changed, commands run, what is left to do.
- **Match the model to the job.** Reasoning-heavy agents (Architect, Security Reviewer) benefit from strong reasoning models; Tester and Documentation Writer often do well on fast or local ones.
