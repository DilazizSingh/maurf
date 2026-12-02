# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Desktop app: a Tauri 2 webview (React 19) on macOS, Windows and Linux. Window chrome adapts per OS (traffic lights and vibrancy on macOS, custom window controls and Mica on Windows, borderless custom chrome on Linux).

## Users

Developers who work with AI coding agents all day, in two ways at once (confirmed: "both equally"):

- supervising several external CLI agents (Claude, Codex, Gemini, Pi, OpenCode, Grok) launched side by side in terminals, and reacting when one needs them;
- working with Maurf's own multi-provider agent (composer, chat, tool calls, AI diffs) while they edit and review code.

They sit in long focused sessions, often on large or ultrawide monitors, sometimes on a laptop screen.

## Product Purpose

Maurf is an AI-native code editor and terminal workspace. It puts terminals, an editor, git, previews and AI agents in one window so a developer can direct, watch and review agent work without switching apps. Success: the developer always knows which agent is doing what, which one needs them, and what it changed, and can accept or reject that change in place.

## Positioning

One workspace that treats external CLI agents and its own agent as equals: one notification, approval and review flow for both, on top of a fast GPU terminal (Ghostty core) and a real editor (CodeMirror with LSP).

## Operating Context

- Terminals (plain, block-based, private/hidden-from-AI), split panes, Spaces that group tabs per project.
- Editor tabs with LSP, vim mode, AI completion; markdown, web and media previews.
- Git: source control panel, diffs, history graph, worktrees.
- Agents: launcher for CLI agents, notification bell, approvals, AI diff tabs with accept/reject, plan review, todos.
- Command palette, fully rebindable keyboard shortcuts, separate Settings window.
- Local and WSL workspace environments.

## Capabilities and Constraints

- UI layer only for the redesign: agent logic, provider integrations, file handling, terminal/process management and Rust backend stay untouched.
- No feature, setting, shortcut or workflow may be removed. Moved items must be documented.
- Performance budgets are enforced by tests: `src/styles/motionBudget.test.ts`, `src/styles/compositingBudget.test.ts`, `src/app/eager-budget.test.ts`, `src/app/dist-budget.test.ts`, `.size-limit.json`. Editor, file tree and streaming agent output must not slow down.
- The theme engine supports 16 built-in themes and user JSON themes; the redesign must keep them working.
- Layout decision (confirmed): full IDE structure with activity bar, sidebar, editor area with tabs and splits, bottom panel (terminal, problems, output), and a dedicated agent panel.

## Brand Commitments

- Name: Maurf. Mark: the caterpillar (`logos/dark_icon.WEBP`, `logos/Light_icon.PNG`); wordmark (`logos/Dark_long.PNG`, `logos/Light_long.PNG`).
- Brand colors sampled from the mark: lime `#C1FF71`, coral `#F28583`.
- Binding from the brief: restrained palette with one accent derived from the logo; dark theme by default, plus light, following the system; premium, refined and confident, never flashy or gimmicky; motion 150–250 ms.
- The new mark replaces the old icon everywhere (app icon set and favicon), confirmed.

## Evidence on Hand

Logos in `logos/` and `maurf-logo/`. No screenshots, testimonials, metrics or user research exist in the repo; none may be invented.

## Product Principles

1. The agent's state is always one glance away: running, needs you, failed, done.
2. Review before trust: every agent change is visible as a diff and reversible before it lands.
3. Keyboard first, mouse welcome: every action has a command and a shortcut.
4. Speed is a feature: no visual change may cost frame time in the terminal, editor or streaming output.

## Accessibility & Inclusion

WCAG 2.2 AA contrast, visible focus indicators, sensible tab order, `prefers-reduced-motion` and screen reader support (the terminal already has a screen reader mode).
