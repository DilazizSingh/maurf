<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="logos/Dark_long.PNG">
  <img src="logos/Light_long.PNG" alt="Maurf" width="460">
</picture>

### The AI-native code editor + terminal workspace where your agents finally have a home. 🐛

**Terminals · Editor · Git · Previews · AI agents** in one window.<br>
Direct them, watch them, review what they changed, and accept or reject it in place.

<br>

![Version](https://img.shields.io/badge/version-0.9.0-C1FF71?style=for-the-badge&labelColor=111111)
![License](https://img.shields.io/badge/license-Apache--2.0-F28583?style=for-the-badge&labelColor=111111)
![Tauri](https://img.shields.io/badge/Tauri-2-C1FF71?style=for-the-badge&logo=tauri&logoColor=C1FF71&labelColor=111111)
![Rust](https://img.shields.io/badge/Rust-stable-F28583?style=for-the-badge&logo=rust&logoColor=F28583&labelColor=111111)
![React](https://img.shields.io/badge/React-19-C1FF71?style=for-the-badge&logo=react&logoColor=C1FF71&labelColor=111111)
![Platforms](https://img.shields.io/badge/macOS%20·%20Windows%20·%20Linux-F28583?style=for-the-badge&labelColor=111111)

[⚡ Quick start](#-tldr-five-commands) ·
[🧰 Setup from scratch](#-start-from-absolute-zero) ·
[🤖 Connect a model](#-first-launch-connect-a-model) ·
[📦 Build installers](#-build-real-installers) ·
[🧯 Troubleshooting](#-troubleshooting)

</div>

```text
   ███╗   ███╗ █████╗ ██╗   ██╗██████╗ ███████╗
   ████╗ ████║██╔══██╗██║   ██║██╔══██╗██╔════╝
   ██╔████╔██║███████║██║   ██║██████╔╝█████╗
   ██║╚██╔╝██║██╔══██║██║   ██║██╔══██╗██╔══╝
   ██║ ╚═╝ ██║██║  ██║╚██████╔╝██║  ██║██║
   ╚═╝     ╚═╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═╝    🐛  one workspace, every agent
```

---

## ⚡ TL;DR: five commands

Already have **Git, Node 22+, Rust and your OS build tools**? Then this is all of it:

```bash
git clone https://github.com/DilazizSingh/maurf.git
cd maurf
corepack enable          # gives you the pinned pnpm 11.9.0
pnpm install
pnpm tauri dev           # compiles Rust, starts Vite, opens the app
```

> [!TIP]
> The **first** `pnpm tauri dev` compiles the whole Rust backend and takes a few minutes. Every run after that is incremental and quick.

Missing something? Follow the full setup below. ⬇️

---

## 🐛 What is Maurf?

Maurf is a desktop workspace for developers who work with AI coding agents all day. It runs **external CLI agents** (Claude, Codex, Gemini, Pi, OpenCode, Grok) and **its own multi-provider agent** as equals: one notification, approval and review flow for both, on top of a fast GPU terminal and a real editor.

| | |
|---|---|
| 🖥️ **Terminals** | Ghostty-core GPU terminal: plain, block-based and private (hidden from AI) terminals, split panes, Spaces per project |
| ✍️ **Editor** | CodeMirror with LSP, vim mode, AI completion, markdown / web / media previews |
| 🌿 **Git** | Source control panel, diffs, history graph, worktrees |
| 🤖 **Agents** | CLI agent launcher, notification bell, approvals, AI diff tabs with accept / reject, plan review, todos |
| 💬 **AI chat** | Edit, retry, regenerate, copy and delete messages; model picker right in the prompt bar |
| 🔌 **14 providers** | OpenAI, Anthropic, Google Gemini, xAI, Cerebras, Groq, DeepSeek, Mistral, OpenRouter, NVIDIA NIM, any OpenAI-compatible endpoint, LM Studio, MLX, Ollama |
| ⌨️ **Keyboard first** | Command palette and fully rebindable shortcuts |
| 🎨 **Themes** | 16 built-in themes plus your own JSON themes, dark and light |
| 🐧 **Environments** | Local and WSL workspaces |

---

## 🧰 What you need

| Tool | Version | Check it with |
|---|---|---|
| **Git** | any recent | `git --version` |
| **Node.js** | **22 or newer** | `node -v` |
| **pnpm** | **11.9.0** (pinned in `package.json`) | `pnpm -v` |
| **Rust** | stable, via `rustup` | `rustc -V` and `cargo -V` |
| **OS build tools** | see your OS below | — |

---

## 🚀 Start from absolute zero

### Step 1: install the tools for your OS

<details open>
<summary><b>🪟 Windows 10 / 11</b></summary>

<br>

Run in **PowerShell**:

```powershell
# Git and Node.js (LTS is 22+)
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e

# Microsoft C++ Build Tools ("Desktop development with C++"), needed to compile Rust
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

# Rust
winget install --id Rustlang.Rustup -e
```

**Close and reopen the terminal**, then:

```powershell
rustup default stable-msvc
```

> [!NOTE]
> **WebView2** ships with Windows 11 and current Windows 10. If the app window stays blank on an old Windows 10, install the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

</details>

<details>
<summary><b>🍎 macOS 13+</b></summary>

<br>

```bash
# Apple's compilers
xcode-select --install

# Git + Node.js (Homebrew shown; nvm / fnm work too)
brew install git node

# Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

</details>

<details>
<summary><b>🐧 Linux</b></summary>

<br>

**Debian / Ubuntu**

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev git
```

**Fedora**

```bash
sudo dnf check-update
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel git
sudo dnf group install "c-development"
```

**Arch**

```bash
sudo pacman -Syu
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl \
  appmenu-gtk-module libappindicator-gtk3 librsvg xdotool git
```

**Then Node.js 22+ and Rust** (any distro):

```bash
# Node via fnm (or use nvm / your package manager, as long as it's 22+)
curl -fsSL https://fnm.vercel.app/install | bash
fnm install 22 && fnm use 22

# Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

</details>

### Step 2: confirm everything is there

```bash
git --version
node -v        # v22.x or newer
rustc -V
cargo -V
```

### Step 3: get the code

```bash
git clone https://github.com/DilazizSingh/maurf.git
cd maurf
```

### Step 4: turn on the right pnpm

The project pins **pnpm 11.9.0**. Corepack picks it up from `package.json` automatically:

```bash
corepack enable
pnpm -v        # should print 11.9.0
```

> [!IMPORTANT]
> **Node 25 and newer no longer bundle Corepack.** If `corepack` isn't found, run `npm install -g corepack` first, or skip Corepack and run `npm install -g pnpm@11.9.0`.

### Step 5: install dependencies

```bash
pnpm install
```

### Step 6: launch 🚀

```bash
pnpm tauri dev
```

That single command:

1. builds the `maurf-cli` sidecar for your machine (`pnpm build:cli:dev`),
2. starts the Vite dev server on **http://localhost:1420**,
3. compiles the Rust backend and opens the **Maurf** window with hot reload.

Keep that terminal open. Frontend changes reload live, and Rust changes trigger a rebuild.

---

## 🤖 First launch: connect a model

Maurf's own agent needs at least one model. Your keys are stored **on your machine only**: the macOS Keychain, the Windows Credential Manager, or a user-only (`0600`) file in the app's data folder on Linux.

1. Open the **AI panel**: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd> (Windows / Linux) or <kbd>⌘</kbd>+<kbd>I</kbd> (macOS).
2. Click **Add API Key** (or **AI → Models & API Keys**).
3. Paste a key for any provider and hit **Test connection**.
4. Pick a model from the **model selector next to Send** and start prompting. ✨

| Kind | Providers | What you need |
|---|---|---|
| ☁️ Cloud | OpenAI · Anthropic · Google Gemini · xAI · Cerebras · Groq · DeepSeek · Mistral | an API key |
| 🌐 Gateways | OpenRouter · NVIDIA NIM | an API key (hundreds of models; free ones get a **Free** badge) |
| 🏠 Local | LM Studio · MLX · Ollama | the server running locally, plus a model id |
| 🔧 Custom | any OpenAI-compatible endpoint | base URL, model id, optional key |

> [!NOTE]
> Saved keys are tested once at launch. If a provider rejects a key, its models disappear from the picker and Maurf switches to another connected model and tells you why.

**CLI agents** (Claude, Codex, Gemini, Pi, OpenCode, Grok) are optional. Install them the usual way and Maurf's agent launcher runs them side by side in terminals.

---

## ⌨️ The shortcuts worth learning first

| Action | Windows / Linux | macOS |
|---|---|---|
| Toggle AI panel | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd> | <kbd>⌘</kbd>+<kbd>I</kbd> |
| Floating AI window | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>,</kbd> | <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>I</kbd> |
| Ask AI about the selection | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> | <kbd>⌘</kbd>+<kbd>J</kbd> |
| Command palette | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> | <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>P</kbd> or <kbd>⌘</kbd>+<kbd>K</kbd> |
| Go to file | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> | <kbd>⌘</kbd>+<kbd>P</kbd> |
| Search in files | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd> | <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>H</kbd> |
| New terminal | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | <kbd>⌘</kbd>+<kbd>T</kbd> |
| Settings | <kbd>Ctrl</kbd>+<kbd>,</kbd> | <kbd>⌘</kbd>+<kbd>,</kbd> |
| Edit your last prompt | <kbd>↑</kbd> in an empty chat input | <kbd>↑</kbd> in an empty chat input |

Every shortcut is rebindable in **Settings**.

---

## 📦 Build real installers

```bash
pnpm tauri build
```

This builds the release `maurf-cli` sidecar and the production frontend, then compiles an optimized app (fat LTO, so it takes a while). Output lands in `src-tauri/target/release/bundle/`:

| OS | You get |
|---|---|
| 🪟 Windows | `msi/` and `nsis/` installers |
| 🍎 macOS | `macos/Maurf.app` and `dmg/` |
| 🐧 Linux | `deb/`, `rpm/` and `appimage/` |

The bare executable is at `src-tauri/target/release/maurf` (`maurf.exe` on Windows).

---

## 🧪 Quality checks

Run these before you open a pull request:

```bash
pnpm lint            # Biome lint
pnpm check-types     # TypeScript
pnpm test            # Vitest
cd src-tauri && cargo test --locked && cd ..
```

---

## 📜 Script cheat sheet

| Command | What it does |
|---|---|
| `pnpm tauri dev` | 🚀 Full app in dev mode (the one you want) |
| `pnpm dev` | Frontend only, in a browser at `localhost:1420`. Native features (terminals, files, keys) don't work there. |
| `pnpm tauri build` | 📦 Release build + installers |
| `pnpm build` | Type-check and build the frontend into `dist/` |
| `pnpm build:cli:dev` / `pnpm build:cli` | Build the `maurf-cli` sidecar (debug / release) |
| `pnpm test` / `pnpm test:watch` | Run tests once / in watch mode |
| `pnpm lint` / `pnpm lint:fix` | Lint / lint and auto-fix |
| `pnpm format` / `pnpm format:check` | Format / check formatting |
| `pnpm check-types` | TypeScript, no output files |
| `pnpm knip` | Find unused files, exports and dependencies |
| `pnpm size` | Check bundle size budgets |
| `pnpm analyze:bundle` | Bundle visualizer |
| `pnpm analyze:eager` | What loads at startup |
| `pnpm check:dist` | Check the built bundle graph for duplicates |

---

## 🗺️ How it fits together

```mermaid
flowchart LR
    UI["⚛️ React 19 UI<br/>(Vite · Tailwind)"]
    AI["🤖 Agent runtime<br/>(AI SDK)"]
    RS["🦀 Rust backend<br/>(Tauri 2)"]
    CLI["🧩 maurf-cli<br/>sidecar"]
    P["☁️ Model providers<br/>and local servers"]
    OS["💻 PTYs · files · git<br/>keychain · notifications"]

    UI <--> AI
    AI <--> P
    UI <-- IPC --> RS
    RS <--> OS
    RS <-- control protocol --> CLI
```

```text
maurf/
├── src/                     ⚛️  React frontend
│   ├── app/                 the window shell and layout
│   ├── modules/             one folder per feature: ai, terminal, editor, git,
│   │                        agents, explorer, settings, shortcuts, theme, ...
│   ├── components/          UI kit and chat ("ai-elements") components
│   ├── settings/            the Settings window
│   └── styles/              global styles and performance budgets
├── src-tauri/               🦀  Rust backend (Tauri 2)
│   ├── src/                 commands: PTYs, file system, git, secrets, ...
│   └── crates/              maurf-cli + maurf-control-protocol
├── packages/ghostty-core/   🖥️  prebuilt Ghostty terminal core (WebAssembly)
├── scripts/                 🛠️  build, profiling and soak tools
├── provider_logos/          🏷️  model provider logos
└── logos/ · maurf-logo/     🐛  the caterpillar
```

---

## 🧯 Troubleshooting

<details>
<summary><b>"Port 1420 is already in use"</b></summary>

<br>

The dev server needs exactly port 1420. Find and stop whatever holds it:

```powershell
# Windows
netstat -ano | findstr :1420
taskkill /PID <the PID from above> /F
```

```bash
# macOS / Linux
lsof -i :1420
kill <PID>
```

</details>

<details>
<summary><b><code>pnpm</code> is the wrong version or not found</b></summary>

<br>

```bash
corepack enable
corepack prepare pnpm@11.9.0 --activate
pnpm -v
```

On Node 25+, run `npm install -g corepack` first.

</details>

<details>
<summary><b>Windows: <code>link.exe not found</code> or MSVC errors</b></summary>

<br>

The C++ Build Tools are missing. Install them with the **"Desktop development with C++"** workload (see Step 1), reopen the terminal, and make sure Rust uses MSVC:

```powershell
rustup default stable-msvc
```

</details>

<details>
<summary><b>Linux: <code>webkit2gtk-4.1</code> / <code>gtk</code> not found</b></summary>

<br>

The system libraries from Step 1 are missing. Install the list for your distro, then run `pnpm tauri dev` again.

</details>

<details>
<summary><b>"maurf-cli is missing or empty"</b></summary>

<br>

Build the sidecar by hand, then retry:

```bash
pnpm build:cli:dev
```

</details>

<details>
<summary><b>The window opened in a browser and nothing native works</b></summary>

<br>

You ran `pnpm dev`, which serves only the frontend. Use `pnpm tauri dev` for the real app.

</details>

<details>
<summary><b>Adding a dependency fails with a "minimum release age" error</b></summary>

<br>

On purpose: `pnpm-workspace.yaml` refuses package versions published less than 3 days ago (`minimumReleaseAge: 4320` minutes), as a supply-chain guard. Pick an older version or wait.

</details>

<details>
<summary><b>The first build is slow</b></summary>

<br>

Normal. Rust compiles every dependency once, then dev builds are incremental. Release builds use fat LTO and stay slower on purpose (smaller, faster app).

</details>

---

## 🤝 Contributing

- **Never remove a feature, setting, shortcut or workflow.** If something moves, document where it went.
- **Speed is a feature.** Performance budgets are enforced by tests (`src/styles/motionBudget.test.ts`, `src/styles/compositingBudget.test.ts`, `src/app/eager-budget.test.ts`, `src/app/dist-budget.test.ts`, `.size-limit.json`). Terminal, editor and streaming agent output must not slow down.
- **Accessibility:** WCAG 2.2 AA contrast, visible focus, sensible tab order, `prefers-reduced-motion`.
- Run the [quality checks](#-quality-checks) before you push.

---

<div align="center">

**Apache-2.0** · Copyright 2026 Maurf

Made for people who run more agents than they have monitors. 🐛💚

</div>
