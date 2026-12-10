# Maurf — phase prompts for Claude Code

**Setup, once:**
1. Put `CLAUDE.md` in the repo root (merge with the existing one if there is one).
2. Put `changes.md` at `docs/roadmap/changes.md`.
3. Run one phase per Claude Code session. Paste the phase prompt, let it finish, check the app, then `/clear` and start the next phase. If a session stops with a `HANDOFF.md`, start the next session with: "Continue from docs/roadmap/HANDOFF.md."

Phases 5a–5g are your existing `changes.md`. Phases 5h–5n add the Agent Roles USP and the workspace features inspired by Orca (no mobile features).

---

## 5a — Providers, BYOK, model selection, switching, custom models

```
Read CLAUDE.md, then build section 5a of docs/roadmap/changes.md.

Notes for this phase:
- Maurf already has 14 providers, keychain key storage, Test connection and status badges in AI panel › AI settings › Models & API Keys. Audit them against the 5a list and finish only what is missing: the shared Rust provider trait (request building, streaming, tool calls, usage, errors) if providers do not all go through one, the "Get an API key" link, model switching with history conversion, the "Switched to <model>" divider, per-message model labels, safe context trimming, and custom model configurations.
- "Opens Settings at Models & API Keys" means the AI panel's AI settings view, not the Settings window.
- Model switching must convert tool-call history correctly between OpenAI, Anthropic and Gemini formats. Add Rust unit tests for each direction.
- Keep the model selector fast: virtualised list, search runs locally, no network call when it opens.
```

## 5b — Local models and Ollama

```
Read CLAUDE.md, then build section 5b of docs/roadmap/changes.md.

Notes for this phase:
- LM Studio, MLX and Ollama already exist as providers. Audit and finish: auto-detection of running local servers, the full native Ollama features (model list with size, quantisation and context length, details, pull with progress, delete, keep-alive, thinking models), "not installed" and "not running" states with Retry, the "Local" badge, and the tool-calling warning in Agent mode.
- Ollama and LM Studio have no logo in the provider logo folder; use the monogram tile from CLAUDE.md.
- Detection runs once when the AI settings view opens and on Retry, never in a tight loop.
```

## 5c — Automatic retry and provider fallback

```
Read CLAUDE.md, then build section 5c of docs/roadmap/changes.md.

Notes for this phase:
- Put retry, backoff, circuit breaker and fallback in one Rust layer that every provider call goes through, so Agent Roles (phase 5h) can reuse it per role.
- Stream recovery must never duplicate text already shown. Test it with a fake provider that drops the stream midway.
- The fallback chain lives in AI panel › AI settings. Defaults: auto-fallback on, never local → cloud, never to a more expensive model, unless the user allows it.
```

## 5d — Capability registry, coding and reasoning models, autocomplete model, prompt adapters

```
Read CLAUDE.md, then build section 5d of docs/roadmap/changes.md.

Notes for this phase:
- The model picker already shows capability ratings and Settings already has an autocomplete model. Build the Rust capability registry as the single source of truth and point existing UI at it rather than keeping two copies.
- Add one more capability field the later phases need: a relative cost tier (free, low, medium, high, unknown), filled from the pricing table when it exists and otherwise from the built-in table.
- Prompt adapter rules live in editable files under the app config folder, shipped with good defaults. Invalid files fall back to defaults with a visible, non-blocking note.
```

## 5e — Task-based model selection and automatic routing

```
Read CLAUDE.md, then build section 5e of docs/roadmap/changes.md.

Notes for this phase:
- Routing must take well under a millisecond: heuristics only, no network, on the send path in Rust.
- Design the router so phase 5h can call it per role and per step. Keep the task types and the role list in one shared Rust enum or config so the two features never drift apart.
```

## 5f — Model comparison and response quality

```
Read CLAUDE.md, then build section 5f of docs/roadmap/changes.md.

Notes for this phase:
- Compare mode opens as a docked tab in the editor area. Streams are batched per animation frame per column.
- Store ratings and wins in the same local SQLite database that phase 5g will use for usage. Create the database and a migrations setup now if it does not exist.
```

## 5g — Token usage, cost tracking, dashboard, budgets

```
Read CLAUDE.md, then build section 5g of docs/roadmap/changes.md.

Notes for this phase:
- Reuse the SQLite database and migrations from 5f. Usage writes go through a Rust channel to a background writer, never on the send or stream path.
- Record the agent role (from 5h, nullable for now) on every usage row, so cost per role can be shown later.
- The dashboard is a lazy-loaded docked tab. Aggregations are computed in Rust; the UI only draws them.
```

---

## 5h — Agent Roles: the Maurf USP

```
Read CLAUDE.md. Build Agent Roles, Maurf's core feature. It builds on the provider layer (5a), retry and fallback (5c), the capability registry (5d), routing (5e) and usage tracking (5g).

1. Roles
   - Built-in roles: Planner, Coder, Reviewer, Tester, Debugger, Writer (docs, commit messages, PR text), Researcher. The existing specialist agents (Frontend, Backend, Testing) and custom agents become roles too; nothing is lost.
   - Each role has: name, icon, short description, instructions, assigned model, an optional fallback chain, allowed tools (read, edit, run commands, web), and a cost cap per task.
   - Users can add, edit, duplicate, reorder and delete roles in AI panel › AI settings › Agent Roles.

2. Model per role
   - Each role has a model picker that lists only connected models, with capability and cost badges, and shows a warning when a model lacks something the role needs (tools for the Coder, for example).
   - "Auto-assign" picks sensible defaults from the connected models using the registry: strongest coding model for Coder, a reasoning model for Planner, a fast cheap model for Writer, and so on. Defaults apply on first use with zero setup.
   - Team presets: "Best quality", "Balanced", "Credit saver" and "Local only". One click assigns all roles. The user can save their own preset.

3. Orchestration
   - In Agent mode, a coordinator (the Planner role) splits the request into steps and assigns each step to a role. The user sees the plan, with the role and model on each step and an estimated cost, and can edit assignments before it runs. Respect the existing plan review flow.
   - Steps run on their assigned model through the 5c retry and fallback layer. Independent steps may run in parallel; edits to the same files never run in parallel.
   - Hand-offs between roles carry only what the next role needs (the plan, the relevant files and the previous step's result), not the whole conversation. This is what saves credits; make it a tested Rust function.
   - Show progress as a Crawl: one segment per step, labelled with the role. Coral head when a step needs approval.

4. Credits view
   - On each finished task, show a small line: total cost and tokens, and the cost split by role. In the usage dashboard (5g), add a "By role" breakdown.
   - Show "Saved vs single model" only when it can be computed honestly from the pricing table (what the same tokens would have cost on the most expensive model used in the task). If prices are unknown, show nothing rather than a guess.

5. Simplicity
   - A new user who never opens Agent Roles still gets the benefit: Auto-assign plus the Balanced preset is the default.
   - One switch in the chat input, "Roles: on/off", turns orchestration off and sends everything to the selected model.
```

## 5i — Parallel worktrees and agent workspaces

```
Read CLAUDE.md. Build parallel agent workspaces. Maurf already has git worktrees, background agents, parallel execution and isolated workspaces; audit them and finish only what is missing.

1. One task, one worktree: starting a task (from a prompt, a GitHub issue or a Linear issue) can create a git worktree on a new branch from a chosen base branch, in a sibling folder, and open a Space for it. Works for Maurf's own agent and for any CLI agent from the launcher.
2. Agents board: a docked view listing every running agent across all worktrees and Spaces, each with its Crawl, role, model, branch, elapsed time, cost so far, and state (running, needs you, failed, done). Click to jump to it. "Focus agent needing attention" goes to the oldest coral one.
3. Orchestrated workers: when the Planner (5h) splits a large task into independent parts, it can offer to run each part in its own worktree in parallel, then collect the results. The user approves before worktrees are created.
4. Finish a worktree: from the board, open its combined diff, merge into the base branch, open a PR (5j), or discard it. Discard asks once and cleans up the folder and branch.
5. Chat or terminal: a CLI agent session can switch between its raw terminal view and a chat-style view of the same session without losing context, where the CLI's output allows it. If it cannot be parsed reliably, keep the terminal view and do not fake it.
```

## 5j — Review, git and task trackers

```
Read CLAUDE.md. Build these. Audit first; the AI diff tab, source control panel and git history already exist.

1. Annotate AI diffs: in any diff (AI diff tab, git diff, worktree diff), the user can comment on a specific line or range. "Send to agent" sends all pending comments, with file and line, to the agent that made the change (or a chosen role), which revises the change. Comments are kept with the session until resolved.
2. Commit messages and PRs: "Draft commit message" in the source control panel and "Draft PR" from a worktree, both written by the Writer role from the actual diff. The user edits before anything is committed or pushed.
3. GitHub, native: with the user's own token (stored through the existing secrets commands), list issues and PRs for the open repo, start a worktree task from an issue, open a PR from a worktree, show check status on the board, and send a failing check's log or a review comment back to an agent with one click. Use a well-maintained Rust crate (for example octocrab) or plain REST via reqwest.
4. Linear, native: same pattern with the user's Linear API key: list assigned issues, start a task from one, and link the PR back.
5. No hosted backend: everything runs from the desktop app with the user's own tokens. Status refresh backs off and pauses when the window is inactive.
```

## 5k — Built-in browser Design Mode, drag and drop, jump anywhere, split anything

```
Read CLAUDE.md. Build these on top of the existing web preview tab.

1. Design Mode: a toggle in the web preview. Hovering highlights elements; clicking one sends its outer HTML, computed styles, a CSS selector and a cropped screenshot to the active agent's prompt as one attachment. If a dev source map is available, include the source file and line. Escape leaves Design Mode.
2. Drag to agent: files from the explorer, images, and files from the OS can be dropped into any agent prompt (Maurf's own chat and CLI agent terminals) as attachments or paths.
3. Jump anywhere: one shortcut opens a quick switcher across all Spaces, worktrees, tabs, agents and files, extending the existing command palette rather than adding a second one.
4. Split anything: agents, terminals, browser previews, diffs and editors can sit side by side in split panes in any combination. Reuse the existing pane tree.
5. Rich previews: images, PDFs and Markdown an agent produced open in a docked preview next to that agent. Add PDF preview only if it is missing.
```

## 5l — Automations, agent memory, CLI agent usage, maurf-cli

```
Read CLAUDE.md. Build these.

1. Automations: schedule a prompt on a repo (for example "nightly dependency check" or "weekly issue triage") with a chosen role or preset. Runs locally while Maurf is open, in its own worktree, and lands as a reviewable result on the Agents board. Nothing is pushed or merged automatically. Simple schedule picker (daily, weekly, custom cron in Advanced).
2. Triggers: an automation can also run when a GitHub PR opens, a check fails, or a Linear issue is assigned to the user, detected by the 5j status refresh. No webhooks and no server.
3. Agent memory in Markdown: each role and each custom agent has editable Markdown files for its instructions and memory, stored in the project (`.maurf/agents/`) or globally, so the user can read and edit exactly what an agent remembers.
4. CLI agent usage and accounts: where Claude Code, Codex or other CLI agents expose usage, limits or reset times locally, show them on the Agents board. Allow switching between accounts the user has already logged into, where the CLI supports it. If a CLI does not expose this, show nothing rather than estimating.
5. maurf-cli: extend the existing sidecar so agents and scripts can drive Maurf: create a worktree, start a task with a role or preset, list agents and their state, and take a browser preview snapshot. Document the commands in `maurf-cli --help`.
6. Dictation: if voice input already exists, make sure it works in CLI agent terminals as well as the chat. If it does not exist, skip it.
```

## 5m — SSH remote worktrees

```
Read CLAUDE.md. Let users run agents on a more powerful remote machine over SSH.

1. Add SSH hosts in Settings (host, user, port, key file or agent; reuse ~/.ssh/config entries). Never store private keys or passphrases outside the existing secrets storage.
2. A Space or worktree can live on an SSH host: file tree, editor, git, terminals and agents all work remotely. Use a Rust SSH crate (for example russh) and SFTP for files.
3. Auto-reconnect after network drops or sleep, with a clear status chip in the Space header. Port forwarding for previews of servers running remotely.
4. Agents keep running on the remote host when the laptop sleeps (run them inside a remote tmux or equivalent if available), and Maurf reattaches on reconnect.
```

## 5n — Speed and simplicity pass

```
Read CLAUDE.md. This phase adds no features. Make Maurf feel as fast and simple as a website.

1. Measure cold start, time to first editor paint, time to open the AI panel, model picker, Agents board and usage dashboard, and first-token latency overhead added by Maurf. Fix anything slow: move work off the UI thread, lazy-load, virtualise, batch IPC.
2. Add or tighten budget tests so new phases cannot regress startup or bundle size.
3. Walk through first launch as a brand-new user with one API key: open folder, ask a question, run an Agent task with roles. Remove every unnecessary click, confusing label or empty state without a next step. Advanced options go behind "Advanced".
4. Check all 16 themes in light and dark on every new view from 5a–5m. Fix contrast and focus rings to WCAG 2.2 AA.
5. Do not remove any feature to make things simpler; move it or hide it behind a disclosure instead.
```

---

## Deliberately left out for now

Mobile companion app, iOS and Android emulators, Slack bots, a remote Maurf server or cloud VMs per worktree, a hosted plugin marketplace, and computer use of desktop apps. Most of these need a hosted backend or accounts, which these rules forbid. Revisit them after the first public test.
