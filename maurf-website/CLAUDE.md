# Maurf — standing rules for Claude Code

These rules apply to every session in this repo. Each phase prompt in `docs/roadmap/` builds on them. If a phase prompt and this file disagree, the phase prompt wins for that phase only.

## What Maurf is

Maurf is a desktop, AI-native code editor and terminal workspace (Tauri 2 + Rust backend, React 19 + TypeScript UI in the webview, CodeMirror 6, Ghostty-core GPU terminal). External CLI agents (Claude, Codex, Gemini, Pi, OpenCode, Grok) and Maurf's own multi-provider agent are treated as equals: one notification, approval and review flow for all of them.

**The USP: Agent Roles.** A big task is split into sub-agents by role (Planner, Coder, Reviewer, Tester, Debugger, Writer/Docs, Researcher, and any custom role). The user decides which role does what and which model each role runs on, for example a strong coding model as the Coder, a cheap reasoning model as the Planner, and a fast model as the Writer. This gets better results per task and saves the user's credits, because expensive models are only used where they earn their cost. Every model-related feature should make this easier, cheaper or more visible.

**The feel:** simple, calm, cute and premium. The caterpillar is the brand. "The Crawl" (agent progress drawn as round body segments: done = filled lime, pending = ring, head ticks while working, coral head = needs you, red head = failed) is the signature motif; use it wherever agent progress is shown. Lime is the only accent. Coral means only "needs you". No new colours, no gradients, no gimmicks. Motion 150–250 ms, ease-out, honour reduced motion.

**Simplicity rule:** every new feature must work with zero configuration on first use. Sensible defaults first; advanced options sit behind an "Advanced" disclosure. A new user should never have to read docs to get a result.

## How to work

- Start building right away. For each feature, check the actual code first, silently. If it already works end to end, skip it. If it is partly built, finish only the missing parts. If it is missing, build it following the existing architecture and patterns. Do not narrate the audit.
- Do not ask for approval on design choices. Pick the best option yourself. Stop and ask only if something would remove or break an existing feature, change how API keys are stored, need a hosted backend or account system, or need a new non-Rust runtime.
- Work on a branch named `feat/<phase>` (for example `feat/5a-providers`). Commit after each feature once its tests pass, with a clear message. Never commit secrets.
- Work calmly and in small steps. If the context is getting long, finish and commit the current feature, write a short handoff note to `docs/roadmap/HANDOFF.md` (what is done, what is next, any open issue), and stop. The next session continues from that note.
- Test as you go and fix your own bugs. Before finishing a phase, all of these must be green: `pnpm lint`, `pnpm check-types`, `pnpm test`, and `cd src-tauri && cargo test --locked`, including the existing performance budget tests (`motionBudget`, `compositingBudget`, `eager-budget`, `dist-budget`, `.size-limit.json`). Add tests for new Rust logic and for new UI state.
- Do not write reports, audit tables or per-feature summaries. When the phase is done, reply with one short sentence, plus a bullet list of anything you could not verify (for example "native macOS menu not run on a Mac").

## Stack rules (these resolve conflicts in `changes.md`)

- **"Prefer Rust" means: all new logic goes in Rust.** Provider clients, streaming, retries, routing, registries, storage, git, SSH, scheduling, parsing and anything CPU-heavy live in `src-tauri/`. The UI stays in the existing React + TypeScript frontend, which is not a new runtime. Keep UI code thin: it renders state and calls Tauri commands; it does not hold business logic.
- Do not add Node, Python or any other runtime to Maurf itself. Commands the agent runs inside a user's project (npm, pip, cargo) are fine.
- Prefer well-maintained crates: `reqwest` + `eventsource-stream` or equivalent for streaming, `tokio`, `serde`, `rusqlite` (bundled) for local storage, `git2` or system git as the repo already does, `russh` for SSH, `tiktoken-rs` or a similar tokenizer for estimates. Reuse what is already in `Cargo.toml` before adding a crate.
- **Docked, no new windows.** Every new view is a docked tab in the editor area, a sidebar view or an AI panel view. Do not create new windows or popups. The existing Settings window and the existing floating AI mini window stay as they are, since removing them would remove a feature.
- **"Settings" for anything model-related means the AI panel › AI settings › Models & API Keys** (that is where models, keys and agents moved in the redesign). General app settings stay in the Settings window.
- The terminal panel stays closed by default at app startup.

## Speed: Maurf must feel as fast as a website

- Nothing new loads at startup. Every new view, settings page and dashboard is lazy-loaded (dynamic import) and must not grow the eager bundle; keep `eager-budget` and `.size-limit.json` green without raising their limits.
- Never block the UI thread. Network, disk, SQLite, tokenizing and git run on Rust async tasks or `spawn_blocking`. Streamed tokens are batched to the UI (one update per animation frame at most), never one IPC event per token.
- Long lists (models, history, usage rows, worktrees) are virtualised. Charts are native SVG drawn from pre-aggregated data computed in Rust.
- Targets: typing in the editor and the chat input never drops a frame; opening any new panel or view feels instant (under 100 ms to first paint); routing, budget checks and retries add no noticeable delay before a request is sent; several streams at once keep the UI at 60 fps.
- No polling faster than needed. Background checks (provider health, GitHub/Linear status, Ollama detection) back off and pause when the window is inactive.

## Safety and privacy

- Keys stay in the existing OS keychain storage (`secrets_*` commands). Never change how keys are stored. Keys never appear in logs, config files, exports, crash reports, CSVs or error messages. Redact anything that looks like a key or bearer token in every log path.
- Never log or store prompt or response content in usage, routing or telemetry records.
- Local models never fall back to a cloud provider unless the user explicitly allowed it.
- Never download a model, install software or make a paid request the user did not trigger.
- Anything that writes outside the open project (exports, CSVs) happens only when the user clicks.

## Design system

- Use only the existing design tokens (`--mf-*` variables) and the existing components (shadcn on Radix, Hugeicons at the repo's standard size and stroke). Respect the theme engine: all 16 built-in themes and user JSON themes must keep working in light and dark.
- Provider logos come from the provider logo folder and follow the existing theme-aware logo rules. A provider with no logo (Ollama, LM Studio, MLX, custom) gets a neutral monogram tile in the same size and style.
- Use the Crawl motif for agent and task progress, and coral only for "needs you".
- Every new control is keyboard reachable, has a visible focus ring, a label, and a command in the command palette with a rebindable shortcut where it makes sense.
