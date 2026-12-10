# Keyword map

A working document: which search intent each page owns, which keywords support it, and what to write next. Update it every month (see `MONTHLY_CHECKLIST.md`).

## Data status

- **No search volumes, difficulty scores or rankings are in this file yet.** OpenSEO's tools were not connected when this map was made, and nothing here is guessed. Volume and difficulty columns say `—` until real data arrives.
- To fill them in, drop exports into `seo/inputs/` (see its README) or run OpenSEO's keyword research, then replace each `—` with the number and its source and date, e.g. `1.2k (OpenSEO, 2027-01)`.
- What the map is based on today: what Maurf actually does (read from the app's source and docs), the questions developers ask about agentic coding, and a light, qualitative look at what currently ranks for the seed terms (December 2026: mostly vendor blogs, "best agentic IDE" listicles and how-to guides on git worktrees and local models).

## Rules

1. **One primary intent per page.** If two pages could rank for the same query, the one listed below owns it and the other links to it.
2. **Product pages own commercial and navigational intent** ("multi-agent coding IDE", "download maurf"). **Blog posts own informational intent** ("what is multi-agent coding"). **Docs own how-to intent** ("how to use Ollama with an AI IDE").
3. Write for people first. A keyword goes in a title, h1, first paragraph or subheading only where it reads naturally. Never repeat it to hit a count.
4. Every claim must match the app. Unshipped features are "planned" (see `/about/#roadmap`), never implied as shipped.
5. Never name or compare against specific competing products in site copy. Compare with "a typical editor with a chat sidebar" or "a single-agent setup".

## Seed topics

AI coding agent IDE · agentic IDE · multi-agent coding · AI agents in parallel · bring your own API key (BYOK) · AI IDE built in Rust · desktop AI code editor · local models / Ollama · AI coding costs · CLI coding agents (Claude Code, Codex, Gemini CLI) · reviewing AI code · AI coding privacy.

## Clusters and page ownership

| # | Cluster | Intent | Owner page | Primary keyword | Secondary keywords | Volume | Difficulty |
|---|---|---|---|---|---|---|---|
| 1 | Brand | Navigational | `/` | maurf | maurf ide, maurf app, maurf ai | — | — |
| 2 | Product category | Commercial | `/` | AI coding agent IDE | multi-agent AI IDE, AI IDE built in Rust, desktop AI code editor, open source AI IDE | — | — |
| 3 | Agentic IDE (definition) | Informational | `/blog/what-is-an-agentic-ide/` | agentic IDE | what is an agentic IDE, agentic coding, AI agent IDE vs chat, agent mode IDE | — | — |
| 4 | Multi-agent (product) | Commercial | `/multi-agent/` | multi-agent coding | AI agent team for coding, run multiple AI coding agents, Mission Control, agents in isolated workspaces | — | — |
| 5 | Multi-agent (explainer) | Informational | `/blog/multi-agent-coding-explained/` | multi-agent coding explained | how multi-agent coding works, orchestrator agent, parallel AI agents, when to use multiple agents | — | — |
| 6 | BYOK | Informational | `/blog/bring-your-own-api-key/` | bring your own API key | BYOK AI, use your own OpenAI key in IDE, AI IDE without subscription | — | — |
| 7 | API keys (how-to) | How-to | `/docs/models-and-api-keys/` | how to get an API key for coding agents | OpenAI API key, Anthropic API key, Gemini API key, OpenRouter free models, NVIDIA NIM free | — | — |
| 8 | Local models | How-to | `/docs/local-models/` | AI IDE with Ollama | local LLM coding agent, LM Studio coding, MLX coding model, offline AI code editor | — | — |
| 9 | Rust | Informational | `/blog/why-we-built-maurf-in-rust/` | AI IDE built in Rust | Tauri IDE, Rust code editor, why Rust for desktop apps | — | — |
| 10 | Costs | Informational | `/blog/cut-ai-coding-costs-model-per-role/` | reduce AI coding costs | AI agent token costs, cheap model for planning, model per role, LLM cost per task | — | — |
| 11 | CLI agents | How-to | `/blog/run-claude-code-codex-gemini-cli-side-by-side/` | run multiple coding agents in parallel | git worktrees for AI agents, Claude Code and Codex together, parallel Claude Code sessions | — | — |
| 12 | CLI agents (product) | Commercial | `/docs/cli-agents/` | Claude Code Codex Gemini CLI in one app | terminal for AI coding agents, agent notifications | — | — |
| 13 | Features | Commercial | `/features/` | AI IDE features | AI diff review, agent approvals, code index for AI, 14 model providers | — | — |
| 14 | How it works | Informational / commercial | `/how-it-works/` | how an AI coding agent works | review AI code changes, AI agent approval workflow | — | — |
| 15 | Use cases | Commercial | `/use-cases/` | AI coding assistant for students | AI for solo developers, AI agent rules for teams, understand a new codebase with AI | — | — |
| 16 | Download | Transactional | `/download/` | download maurf | AI code editor for Linux (AppImage, deb, rpm), AI IDE for Windows, AI IDE for Mac | — | — |
| 17 | Demo | Commercial | `/demo/` | AI coding agent demo | try AI IDE online, agentic IDE demo | — | — |
| 18 | Privacy | Commercial / trust | `/security/` | AI coding agent privacy | does my code leave my machine, API key storage keychain, AI agent security | — | — |
| 19 | Getting started | How-to | `/docs/get-started/` | maurf setup | install maurf, first agent task | — | — |
| 20 | FAQ | Mixed | `/faq/` | maurf FAQ | is maurf free, which models does maurf support | — | — |

### Cannibalization watch

- **#4 vs #5:** `/multi-agent/` is "how Maurf does it" (product). The blog post is "what it is and when to use it" (concept). Each links to the other with descriptive anchors.
- **#6 vs #7:** the BYOK post explains the concept; the docs page is the step-by-step with key links. The post links to the docs for "where to get keys".
- **#11 vs #12:** the blog post is the generic git-worktree method for any terminal; the docs page is Maurf's launcher.
- **#2 vs #13:** the home page owns the category term; `/features/` owns "features" queries and long-tail feature names.

## Questions people ask (use as FAQ items and h2s)

- What is an agentic IDE? How is it different from autocomplete or a chat sidebar? → blog #3, FAQ
- Is it safe to let an AI agent run commands on my machine? → `/security/`, docs/agent-modes-and-approvals
- Does my code leave my machine when I use an AI IDE? → `/security/`, FAQ
- Can I use my own OpenAI / Anthropic key? Do I need a subscription? → blog #6, FAQ
- Can I use a local model with Ollama for coding agents? → docs/local-models
- How do I run Claude Code and Codex at the same time without conflicts? → blog #11
- Which model should I use for coding vs planning? → docs/models-and-api-keys, blog #10
- How much does an AI coding agent cost per task? → blog #10 (no invented figures; explain how to measure)
- Is multi-agent coding better than one agent? → blog #5, `/multi-agent/` FAQ

## Content gaps, ranked

Value = fit with what people search plus how directly it leads to a download. Difficulty = how crowded the results looked in a quick qualitative check (update with real KD once available).

| Rank | Topic | Type | Target page | Value | Difficulty | Status |
|---|---|---|---|---|---|---|
| 1 | Cutting AI coding costs with a model per role | Blog | `/blog/cut-ai-coding-costs-model-per-role/` | High (core USP) | Medium | **Published 2026-12-09** |
| 2 | Running Claude Code, Codex and Gemini CLI side by side | Blog | `/blog/run-claude-code-codex-gemini-cli-side-by-side/` | High | Medium-high (many worktree guides) | **Published 2026-12-09** |
| 3 | Local models setup (Ollama, LM Studio, MLX) | Docs | `/docs/local-models/` | High | High (crowded) | **Published 2026-12-09** |
| 4 | How to review AI-written code before it lands | Blog | `/blog/review-ai-code/` | High | Medium | To do |
| 5 | AGENTS.md: project instructions for AI agents | Blog | `/blog/agents-md/` | Medium-high | Low-medium | To do |
| 6 | Free models for coding agents (OpenRouter, NVIDIA NIM, local) | Blog | `/blog/free-models-for-coding-agents/` | High | Medium | To do (needs a dated, checked list; free tiers change often) |
| 7 | Git worktrees for AI agents, deeper guide | Blog | `/blog/git-worktrees-for-ai-agents/` | Medium | High | To do (link from #2, avoid overlap: focus on cleanup, ports, dependencies) |
| 8 | Keeping secrets away from AI coding agents | Blog | `/blog/keep-secrets-from-ai-agents/` | Medium | Low | To do |
| 9 | Choosing a model for each agent role (by task type) | Docs | `/docs/models-and-api-keys/#choose-a-model` | Medium | Medium | Partly covered; expand when the scoreboard data story is ready |
| 10 | AI coding agent for Linux users | Landing section | `/download/#linux` | Medium | Low | Covered in download and requirements; revisit with GSC data |

## Internal linking plan

- Every blog post links to the matching product page and one docs page with descriptive anchors (not "click here").
- Product pages link to the explainer post for their concept and to the relevant docs.
- The home page links to `/features/`, `/multi-agent/`, `/how-it-works/`, `/demo/`, `/download/`, `/security/` and the API key docs.
- The footer links every key page; the audit (`npm run audit`) fails on orphan pages and warns on pages with fewer than five internal links.

## Change log

| Date | Change |
|---|---|
| 2026-12-09 | First version: 20 clusters mapped, 3 gap pieces published, 7 queued. No volume data yet. |
