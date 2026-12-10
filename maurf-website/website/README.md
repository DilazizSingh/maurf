# Maurf website kit

This folder holds everything needed to build the marketing website for **Maurf**: the product story, brand rules, design tokens, logos, real app screenshots and mockups. It was copied out of the Maurf source repo so it can be used on its own.

**If you are an AI building the site:** read this file first, then `context/PRODUCT.md` and `context/DESIGN_DIRECTION.md`. Use only the facts written here and in `context/`. Do not invent numbers, testimonials, logos of customers, pricing or download counts (see [Rules](#rules-read-before-writing-copy)).

---

## 1. Maurf in one breath

> **Maurf is an AI-native code editor and terminal workspace.** It puts terminals, an editor, git, previews and AI agents in one desktop window, so a developer can direct, watch and review agent work without switching apps.

Lines already used by the product (use them, or improve on them):

- "The workspace where agents crawl, and you decide." (design system headline)
- "The AI-native code editor + terminal workspace where your agents finally have a home." (repo README)
- "Code, terminals and agents in one place." (the app's welcome screen)
- "One workspace, every agent."

## 2. Who it is for

Developers who work with AI coding agents all day, in two ways at once:

1. **Supervising several external CLI agents** (Claude, Codex, Gemini, Pi, OpenCode, Grok) running side by side in terminals, and reacting when one of them needs a human.
2. **Working with Maurf's own agent** (chat, tool calls, AI diffs) while they edit and review code.

They sit in long, focused sessions, often on large or ultrawide monitors, sometimes on a laptop.

## 3. The problem and the answer

**Problem:** agent work is scattered. One agent runs in a terminal, another in a chat sidebar, a third in a separate app. You lose track of which one is working, which one is stuck waiting for you, and what each one changed.

**Answer:** Maurf treats external CLI agents and its own agent **as equals**: one notification, approval and review flow for all of them, on top of a fast GPU terminal and a real editor.

**What success looks like:** you always know which agent is doing what, which one needs you, and what it changed, and you can accept or reject that change in place.

**What it refuses to be:** "a grey VS Code clone with a blue accent and a chat sidebar bolted on" (from the design direction).

## 4. Product principles (good section material)

1. **The agent's state is always one glance away:** running, needs you, failed, done.
2. **Review before trust:** every agent change is visible as a diff and reversible before it lands.
3. **Keyboard first, mouse welcome:** every action has a command and a shortcut.
4. **Speed is a feature:** no visual change may cost frame time in the terminal, editor or streaming output. (Performance budgets are enforced by automated tests in the repo.)

## 5. Features

### Agents
- Launch CLI agents (Claude, Codex, Gemini, Pi, OpenCode, Grok) side by side, several instances each.
- Maurf's own agent with **Ask, Plan, Agent and Debug modes**.
- **Human approval** for agent actions, **plan review**, todos.
- **AI diff tabs:** see each agent edit as a diff, accept or reject it in place.
- **Agent checkpoints**, **background agents**, **task cancel**.
- **Parallel agent execution**, **specialist agents** (built-in roles: Frontend, Backend, Testing), **agent-to-agent coordination**, **isolated workspaces** per agent.
- **Agent action history.**
- Notification bell and toasts when an agent is done or needs you, with a sound.
- Token, cache, cost and context-window stats in the chat.

### Code intelligence
- Import tracking, call and type relationships, cross-file references.
- A docked References view, plus tools the agent can use to query all of this.
- **Incremental indexing** and **automatic context updates** so the agent's picture of the code stays current.

### Terminal
- GPU terminal built on the **Ghostty** core (compiled to WebAssembly, WebGPU renderer).
- Plain terminals, **block-based terminals** (Warp-style command blocks), and **private terminals that are hidden from AI**.
- Split panes, and **Spaces** that group tabs per project.

### Editor
- CodeMirror 6 with **LSP**, **vim mode**, AI completion.
- Markdown, web (with address bar and ports menu) and media previews.

### Git
- Source control panel, diffs, history graph, worktrees, clone from the welcome screen.

### Models: 14 providers
- **Cloud:** OpenAI, Anthropic, Google Gemini, xAI, Cerebras, Groq, DeepSeek, Mistral.
- **Gateways:** OpenRouter, NVIDIA NIM (free models get a "Free" badge).
- **Local:** LM Studio, MLX, Ollama.
- **Custom:** any OpenAI-compatible endpoint.
- **API keys stay on your machine:** macOS Keychain, Windows Credential Manager, or a user-only (`0600`) file on Linux. Keys are tested when you add them, with clear "Invalid key" / "Can't reach" states.

### Everything else
- Command palette, **fully rebindable shortcuts**, VS Code style menus on every platform.
- **16 built-in themes** (Maurf Default, Xcode, Claude, Kanagawa, Kanagawa Dragon, Tokyo Night, Catppuccin, Rosé Pine, Everforest, Nord, Gruvbox, Dracula, Solarized, Tide, Sage, Caffeine) plus your own JSON themes; light, dark, or follow the system.
- Native window chrome per OS: traffic lights and vibrancy on macOS, Mica on Windows, custom borderless chrome on Linux.
- Local and WSL workspaces.
- Screen reader mode in the terminal; WCAG 2.2 AA contrast target.

### Under the hood (for a "how it's built" section)
Tauri 2 + **Rust** backend (PTYs, file system, git, LSP, secrets, the agent runtime pieces), React 19 + TypeScript UI, a `maurf-cli` sidecar that talks to the app over a control protocol. Ships for **macOS, Windows and Linux** (`.dmg`/`.app`, `.msi`/NSIS, `.deb`/`.rpm`/AppImage).

## 6. Facts you can state

| Fact | Value |
|---|---|
| Name | **Maurf** (the wordmark draws it as "MAURf": the lowercase f is the caterpillar's antenna) |
| Version | 0.9.0 |
| Platforms | macOS 13+, Windows 10/11, Linux |
| License | Apache-2.0 (open source) |
| Source | https://github.com/DilazizSingh/maurf |
| App id | `app.maurf.editor` |
| Install from source | `git clone https://github.com/DilazizSingh/maurf.git && cd maurf && corepack enable && pnpm install && pnpm tauri dev` |

Full setup steps, shortcuts and troubleshooting are in `context/PROJECT_README.md`.

## 7. Rules (read before writing copy)

- **No invented evidence.** There are no testimonials, user counts, download numbers, benchmarks, customer logos or press quotes. Do not make any up. Leave a clearly marked placeholder if a layout needs one.
- **No pricing.** Nothing in the project defines pricing. The app is open source (Apache-2.0).
- **Do not use git history as Maurf's stats.** Maurf is built on an existing Apache-2.0 open-source codebase; most of the repo's commit and contributor history predates Maurf. Don't say "900+ commits" or "N contributors".
- **Download buttons:** no hosted release builds are confirmed. Link "Download" / "Get it" to the GitHub repo until real release URLs exist.
- **Provider logos are third-party trademarks.** Use them only in a "works with" strip, unaltered, at equal size, and never suggest a partnership or endorsement.
- **Screenshots vs mockups:** files in `assets/screenshots/` are real captures of the app UI. Files in `assets/design/mockup-*` are design-system mockups; on the site they are fine as illustrations, but don't caption them as live screenshots.

## 8. Brand

### Mark
A **caterpillar**. Round body segments, a big head with one eye, and an antenna (the "f") with a **coral tip**. The coral tip is the brand's single signal: in the app it lights up only when an agent is waiting for you.

### Colors
Exact values live in `tokens/maurf-theme.css` (copied from the app). Core:

| Role | Dark (default) | Light |
|---|---|---|
| **Lime**: the one accent (primary action, focus, selection, "running") | `#C1FF71` | primary `#214B0F`, strong `#356312` |
| **Coral**: means only "needs you" | `#F28583` | `#B63947` |
| Ink (text on lime) | `#151E09` | |
| Frame (page/canvas) | `#0D0F0C` | `#EAF5DE` |
| Pane (surface) | `#131411` | `#F5FDED` |
| Raised (cards) | `#1B1C19` | `#FAFEF6` |
| Border | `#2F312C` | `#CDD9C1` |
| Text | `#EFF1ED` | `#141B0C` |
| Muted text | `#B4B7B0` | `#4B5342` |
| Danger / warning / info | `#F96736` / `#FAC053` / `#77C5F2` | `#BC3E0D` / `#8F5800` / `#006DA3` |

Rules from the design direction:
- **Dark by default**, with a light theme, following the system setting.
- Neutrals are "ink" tinted slightly toward the lime (not pure grey).
- **Lime is the only accent.** Coral is reserved for "needs you". No rainbow gradients, no extra brand colors.
- **Premium, refined and confident. Never flashy or gimmicky.**

### Type
- **Inter** (variable) for everything readable, with tabular figures and the stylistic sets `cv05`, `cv11` (single-storey a, tailed l).
- **JetBrains Mono** with ligatures, only for code and terminal text.
- Fonts are not bundled here: get them from Google Fonts or Fontsource (`@fontsource-variable/inter`, `@fontsource/jetbrains-mono`). Both are under the SIL Open Font License.

### Shape, depth, motion
- Radii: 4 px (badges), 6 px (buttons, inputs), 8 px (cards, menus), 10 px (panes), 14 px (dialogs).
- 4 px spacing grid. Hairline borders first, shadows second.
- **Motion 150–250 ms**, ease-out. Loops only when they mean something. Honor `prefers-reduced-motion`.
- Icons in the app come from **Hugeicons** (free set, ~1.75 stroke). Use the same set on the site for consistency.

### Signature motif: "The Crawl"
The app draws agent progress as a **chain of round segments, like the caterpillar's body**:
- done steps are filled lime segments, pending steps are rings,
- the head is the current step; it ticks while the agent works,
- a waiting head turns **coral** ("needs approval or input"),
- a failed head turns orange-red; a finished crawl rests in lime.

See `assets/design/mockup-the-crawl.png`. This is the most ownable visual idea Maurf has. It is the natural thread for a distinctive site.

## 9. Ideas that come straight from the product (suggestions, not requirements)

- **Scroll as a crawl:** a caterpillar of segments that fills as the visitor scrolls, the head going coral at the main call to action.
- **"Needs you" as the only coral on the page:** keep the whole page lime/ink and use coral once, for the thing you want clicked.
- **Agents side by side:** a hero that shows several agent sessions with Crawl timelines in different states (working, needs approval, done, error), like the agent panel mockup.
- **Accept / Reject in place:** a small interactive diff card the visitor can approve, mirroring the app's core loop.
- **Theme strip:** the 16 themes from `onboarding-themes-*.png`, or a live light/dark toggle using the tokens.
- **Optional sound:** `assets/sound/agent-needs-you.mp3` is the app's real notification. Only ever play it after a user action, never on load.

## 10. Asset index

### `assets/logo/`
| File | What | Use |
|---|---|---|
| `mark.svg` | Caterpillar mark, vector, 1000×1000. Body uses `currentColor`, eye is a hole | Best choice for the site: recolor with CSS, any size |
| `wordmark-lime-transparent.png` | "MAURf" wordmark, lime, transparent background, 983×427 | Header logo on dark backgrounds |
| `wordmark-dark.png` | Wordmark, lime on black, 1672×941 | Dark social cards, hero |
| `wordmark-light.png` | Wordmark, black on white, lime eye, 1672×941 | Light backgrounds |
| `wordmark-on-lime.png` | Wordmark, black on lime, 1672×941 | Bold lime sections, OG image |
| `icon-dark.webp` | Mark, lime on black, 1024×1024 | Avatars, dark tiles |
| `icon-light.png` | Mark, black on lime, 1254×1254 | Light tiles |

### `assets/app-icon/`
| File | Use |
|---|---|
| `app-icon-1024.png` | The real app icon (rounded tile), for "download" sections and press |
| `app-icon-512/256/128/64.png` | Smaller sizes of the same |
| `favicon.ico`, `favicon-32.png` | Favicons |
| `ui-icon-dark-384.png`, `ui-icon-light-384.png` | The square icon the app shows on its welcome screen |

### `assets/screenshots/` (real app UI, 3200×2000, 2× retina)
| File | Shows |
|---|---|
| `workspace-dark.png` / `workspace-light.png` | Main window: menus, command center, activity bar, welcome screen (Open Folder / Open File / Clone), AI panel with Ask / Plan / Agent modes and model picker |
| `onboarding-themes-dark.png` / `-light.png` | First-launch theme picker with all 16 themes |

These were captured from the real frontend with the backend stubbed, so no project is open and no agents are running. For hero shots with live agents, take new screenshots from the running app.

### `assets/design/` (design-system mockups)
| File | Shows |
|---|---|
| `mockup-workspace-dark.png` | Full IDE with an agent mid-run: diff with "Approve edit", terminal with tests, agent panel listing 4 sessions (needs approval, working, done, error) and a Crawl timeline |
| `mockup-workspace-light.png` | The same in light mode |
| `mockup-the-crawl.png` | The Crawl motif and its five states |
| `design-system-sheet.png` | The whole design system on one tall sheet (4800×18956): layout, Crawl, colors, type, spacing, components, native chrome per OS |

### `assets/providers/`
Logos for OpenAI, Claude (Anthropic), Gemini, xAI, Cerebras, Groq, DeepSeek, Mistral, OpenRouter, NVIDIA. There are no logos for LM Studio, MLX, Ollama or custom endpoints; list those as text. See the trademark rule in section 7.

### `assets/sound/`
`agent-needs-you.mp3`: the app's notification sound.

### `tokens/maurf-theme.css`
The app's real design tokens (`--mf-*` CSS variables) for colors, type sizes, radii and shadows, light and dark. Import it, or copy values from it.

### `context/`
| File | What it is |
|---|---|
| `PRODUCT.md` | Product brief: users, purpose, positioning, brand commitments, principles |
| `DESIGN_DIRECTION.md` | Design thesis, color and type rules, the Crawl, first-viewport layout |
| `FEATURE_INVENTORY.md` | Exhaustive list of every screen and feature in the app |
| `REDESIGN_CHANGES.md` | What the latest UI redesign added, moved and removed |
| `PROJECT_README.md` | The repo's README: setup on each OS, first launch, shortcuts, build, architecture |

---

## Prompt to hand another AI

> Build a marketing website for Maurf, a desktop AI-native code editor and terminal workspace. Read `README.md` in this folder first, then `context/PRODUCT.md` and `context/DESIGN_DIRECTION.md`. Use the tokens in `tokens/maurf-theme.css` and the assets in `assets/`. Dark by default, one lime accent, coral only for "needs you", Inter + JetBrains Mono, motion 150–250 ms with reduced-motion support. Build the page around "The Crawl" motif. Use only facts from this folder: no invented metrics, testimonials or pricing. Download links point to the GitHub repo.
