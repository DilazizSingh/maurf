# Maurf redesign · 01 · Feature inventory and UI audit

This is the feature baseline. Every item below must exist after the redesign; the final checklist (05) maps each one to where it lives.

## Detected stack

| Layer | What it is |
|---|---|
| Shell | Tauri 2 (Rust): windowing, PTY, git, LSP, control protocol, CLI (`src-tauri/`) |
| UI | **React 19 + TypeScript in the Tauri webview**, Vite 8, React Compiler |
| Styling | Tailwind v4, shadcn (`radix-luma` style) on Radix primitives, CSS variables in `src/styles/globals.css` |
| Theme engine | `src/modules/theme`: 16 built-in themes + user JSON themes, light/dark/system, vibrancy/Mica, background image |
| Editor | CodeMirror 6 (+ vim, LSP client, merge view) |
| Terminal | Ghostty core compiled to WASM, WebGPU renderer (`packages/ghostty-core`) |
| Icons | Hugeicons (one set, mostly 1.75 stroke) |
| Fonts | Inter Variable (UI), JetBrains Mono 400/700 (code) |

The Rust side is backend only. **The redesign happens in React/CSS.** No Rust UI toolkit is involved.

Guard rails already in the repo that the redesign must keep green: `styles/motionBudget.test.ts` (infinite animations must use `steps()`, pause when window inactive), `styles/compositingBudget.test.ts` (no `will-change`/3D/backdrop-filter/blur outside an allowlist), `app/eager-budget.test.ts`, `app/dist-budget.test.ts`, `.size-limit.json`.

## Brand assets found

| File | Use |
|---|---|
| `logos/dark_icon.WEBP` | Caterpillar mark, lime on black |
| `logos/Light_icon.PNG` | Caterpillar mark, black on white with lime eye |
| `logos/Dark_long.PNG`, `logos/Light_long.PNG` | Wordmark "MAURf" |
| `maurf-logo/*` | Same set, older filenames |

Sampled brand colors: **lime `#C1FF71`** (body), **coral `#F28583`** (antenna tip). The current UI uses neither: it is pure grayscale.

Not wired in yet: `src-tauri/icons/*` still ship the **old grey "A" ribbon icon**, and `index.html` + `settings.html` reference `/logo.png`, which was **deleted** in `37f4d4e` (broken favicon).

## Screens and surfaces

### Main window
1. **Title bar / Header** (`modules/header/Header.tsx`): sidebar toggle, command palette button, notification bell, Space switcher, tab bar, inline find, settings button, custom window controls (Linux/Windows). Compacts under 720 px.
2. **Space switcher** (`modules/spaces/SpaceSwitcher.tsx`): spaces (workspaces) with avatars, new space, rename, delete, reorder spaces, expand to list tabs per space, move/reorder tabs between spaces, close tab, new tab in space.
3. **Tab bar** (`modules/tabs/TabBar.tsx`): drag-to-reorder, pin preview tab, rename, close, close to the right, close others, language override (auto-detect + list) on editor tabs.
4. **New tab menu** (`NewTabMenu.tsx`): Terminal, Blocks, Agents (launcher), Privacy (private terminal), Editor, Preview, Git Graph.
5. **Agent launcher** (`agents/components/AgentLauncherPanel.tsx`): launch N instances of Claude, Codex, Gemini, Pi, OpenCode, Grok with an editable command, reset to default.
6. **Sidebar** (resizable 0 to max, collapsible, width persisted):
   - **Files** (`explorer/FileExplorer.tsx`): virtualised tree, git decorations, inline create/rename, drag paths into terminal, filename search (`ExplorerSearch.tsx`). Context menu: Open, Open in Terminal, Open in Source Control, Open Git History, Reveal in Finder, New File, New Folder, Paste, Copy Path, Copy Relative Path, Attach to Agent, Refresh, delete.
   - **Git** (`source-control/SourceControlPanel.tsx`): repository picker, Follow Active Context, local branches checkout, worktrees, stage/unstage, discard, commit, per-file menu (Open Diff, Open File, Stage/Unstage, Discard Changes, Copy Relative/Absolute Path, Reveal).
   - **Rail** (`sidebar/SidebarRail.tsx`): Files / Git switch with changed-count badge, at the *bottom* of the sidebar.
7. **Workspace surface** (`app/components/WorkspaceSurface.tsx`), tab kinds:
   - Terminal (pane tree: split right/down, focus next/prev, swap 4 ways), Block terminal (Warp-style blocks, prev/next block, shell input), Private terminal (hidden from AI)
   - Editor (CodeMirror, LSP, vim, AI completion, code completion, format/auto save), New editor dialog
   - Markdown (preview / source toggle)
   - Web preview (address bar, ports menu)
   - Media preview
   - Git diff, Git commit file diff, Git history (graph rail, search)
   - AI diff (accept / reject an agent edit)
8. **Workspace input bar** (`app/components/WorkspaceInputBar.tsx`): docked bottom composer, shell/AI mode toggle on block tabs, chips (cwd, branch, OS, shell), `#` snippets/commands, `@` files.
9. **Status bar** (`statusbar/StatusBar.tsx`): workspace environment (Local / WSL distros + refresh), cwd breadcrumb (cd via menu), LSP status pill, diagnostics badge, private-terminal pill, agent status pill, AI controls (model picker with search, providers, favourites, capability ratings; attach file/image; stop; send; open/close mini chat; close panel) or "Open AI agent".
10. **AI mini window** (`ai/components/AiMiniWindow.tsx`): floating chat, sessions (new, switch, delete), plan mode, token / cache / cost / context-window stats, conversation with reasoning, tool calls, code, todos (`TodoStrip`), tool approval (`AiToolApproval`), plan diff review (`PlanDiffReview`).
11. **Selection Ask AI** popup, **Tab switcher HUD** (Ctrl+Tab), **Agent toasts** + notification bell (agent needs you / done), notification sound.
12. **Command palette** (`command-palette/CommandPalette.tsx`): commands, files (`Cmd/Ctrl+P`), content search, command history, spaces, tabs.
13. **Dialogs**: unsaved changes, kill running process, delete open files, close many tabs, quit app, updater.

### Settings window (separate window, `src/settings/`)
- **General**: terminal font family/size/weight/letter spacing, cursor style + blinking, scrollback, scroll speed, terminal renderer, integrated shell, Option as Alt, screen reader support, confirm before killing a process, git decorations, show hidden files, launch at login, restore window position & size, workspace environment, coding agent notifications, notification sound.
- **Editor**: font size, word wrap, wrap column, vim mode, auto save + delay, format on save, formatter, custom command, language overrides, LSP servers (install dialog).
- **Themes**: theme gallery (16 built-in + custom JSON, live preview), light/dark/system, editor theme, background image + blur, window vibrancy / Mica.
- **Shortcuts**: rebind, clear, reset to default.
- **Models**: providers (Anthropic, OpenAI, Google, Groq, Cerebras, xAI, OpenAI-compatible), API keys, base URL, custom endpoints, chat model, autocomplete model + trigger, context.
- **Agents**: custom agents (name, handle, icon, description, instructions), snippets, custom instructions.
- **About**: version, build, bundle ID, license, website, source code, updates.

## Keyboard shortcuts (defaults, macOS · Windows/Linux)

| Action | macOS | Win/Linux |
|---|---|---|
| Command palette | ⇧⌘P, ⌘K | Ctrl+Shift+P |
| Go to file | ⌘P | Ctrl+Shift+O |
| Find in files | ⇧⌘H | Ctrl+Shift+H |
| Settings | ⌘, | Ctrl+, |
| New terminal / block / private / editor / preview | ⌘T / ⇧⌘T / ⌘R / ⌘E / ⇧⌘O | Ctrl+Shift+T / Q / R / N / ` |
| Close tab or pane | ⌘W | Ctrl+Shift+W |
| Split right / down | ⌘D / ⇧⌘D | Ctrl+Shift+D / Ctrl+Shift+Enter |
| Focus next / prev pane | ⌘] / ⌘[ | Ctrl+Shift+PgDn / PgUp |
| Swap pane ←→↑↓ | ⌥⌘+Arrows | Ctrl+Alt+Arrows |
| Pane source (git) | ⌘G | Ctrl+Shift+; |
| Toggle shell input | ⌘U | Ctrl+Shift+Y |
| Prev / next block | ⌘↑ / ⌘↓ | Ctrl+Shift+↑ / ↓ |
| Next / prev tab | Ctrl+Tab / Ctrl+Shift+Tab | same |
| Jump to tab 1–9 | ⌘1–9 | Ctrl+Shift+1–9 |
| Next / prev space, overview | ⇧⌘] / ⇧⌘[ / ⇧⌘S | Ctrl+Alt+PgDn / PgUp / Ctrl+Shift+S |
| Search file names / find in tab | ⇧⌘F / ⌘F | Ctrl+Shift+/ / Ctrl+Shift+F |
| Toggle AI / mini chat / ask selection | ⌘I / ⇧⌘I / ⌘J | Ctrl+Shift+I / , / J |
| Focus agent needing attention | ⇧⌘A | Ctrl+Shift+A |
| Toggle sidebar / focus explorer / hidden files | ⌘B / ⇧⌘E / ⇧⌘. | Ctrl+Shift+B / X / . |
| Zoom in / out / reset | ⌘= / ⌘- / ⌘0 | Ctrl+= / Ctrl+Shift+- / Ctrl+0 |
| Zen mode | ⇧⌘' | Ctrl+Shift+' |
| Save / undo / redo | ⌘S / ⌘Z / ⌘Y | Ctrl+S / Z / Y |
| AI complete / code complete | ⌥\ / Ctrl+Space | same |
| Clear terminal | ⌘K | (unbound) |

All are user-rebindable in Settings › Shortcuts.

## Audit: what the current UI gets wrong

Measured with grep over `src/**/*.tsx`.

1. **No brand in the product.** Primary is near-black/near-white, focus ring is grey `#8a8a8a` at 50 % opacity. The lime and coral of the logo appear nowhere. Maurf looks like an unbranded shadcn template.
2. **Weak focus visibility.** The global outline is `ring/50` (grey at half opacity), below the 3:1 non-text contrast WCAG 2.2 asks for focus indicators on both themes.
3. **No type scale.** 481 arbitrary font sizes across **12 distinct values** (`8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 14, 18 px`). Hierarchy comes from guesswork, not a system.
4. **No icon grid.** 12 icon sizes (9 to 24 px) and **12 stroke widths** (1.4 to 2.5) inside one icon set.
5. **Colors bypass tokens.** 88 raw Tailwind palette colors (`amber-500`, `emerald-…`). No semantic status tokens (success / warning / info / agent running / waiting / failed), so every surface invents its own.
6. **Opacity soup for secondary text.** 17 different `text-muted-foreground/NN` steps (45 % to 95 %). Several fall below 4.5:1 on the dark theme.
7. **Tooltips are inconsistent.** 134 native `title=` tooltips (OS-styled, delayed, unthemed, no shortcut hint) against 7 Radix `<Tooltip>`s.
8. **Scrollbars are globally deleted.** Every native scrollbar is hidden; only regions that opted into `<ScrollArea>` show one. Long lists give no position or length cue.
9. **Agent states are scattered.** Running / waiting for approval / failed / done live in a status pill, a bell, a toast and a floating window, each styled differently. There is no single, glanceable state language.
10. **Sidebar navigation is hidden.** Files/Git switch sits at the bottom of the sidebar and disappears when the sidebar is collapsed.
11. **Broken and stale brand assets.** Missing favicon; app icon is the previous logo.

What is already good and must be kept: the motion and compositing budgets, stepped spinners, reduced-motion handling, window-inactive animation pause, the theme engine (custom themes keep working), the platform-aware shortcut design, virtualised tree, `content-visibility` on long chats.
