# Changelog

Each version's section becomes its GitHub release notes and the in-app "What's new". `scripts/release/bump-version.sh` adds a new section on top.

## [0.9.0] - 2026-12-09

The first public release of Maurf: a desktop AI coding agent IDE for macOS, Windows and Linux, with a Rust core on Tauri 2. Several agents plan, code, review and test one task, each on the model you choose, with your own API key or a local model.

### Agents and approvals

- Three modes: **Ask** answers from your code and never edits, **Plan** writes a step-by-step plan for you to approve, **Agent** edits files and runs commands.
- Approval levels decided in Rust from the action itself: ask every time, ask for risky actions only, or never ask inside the project folder.
- A checkpoint before every file change, so you can restore any step of a task, even without git.
- The agent's todo list, plan review, and a searchable history of past tasks.
- Background agents, with a notification and a sound when one finishes or needs you.
- Screenshots and images in the prompt.

### Multi-agent teamwork

- **Mission Control**: give a goal, pick the agents, a model and a budget, and approve the orchestrator's plan before anything starts.
- Ten built-in specialists (Architect, Frontend, Backend, Tester, Debugger, Code Reviewer, Security Reviewer, Documentation Writer, Refactorer, DevOps), plus agents you write yourself.
- Every agent works in its own isolated copy of the project (a git worktree or a plain copy), so parallel agents never overwrite each other.
- Agents ask each other questions and share decisions; finished work is merged, checked with your project's build and test commands, and reviewed file by file.

### Models and providers

- Fourteen providers: OpenAI, Anthropic, Google Gemini, xAI, Cerebras, Groq, DeepSeek, Mistral, OpenRouter and NVIDIA NIM, plus local Ollama, LM Studio, MLX and any OpenAI-compatible endpoint.
- Keys are tested the moment you paste them.
- A model per role, automatic model routing, and side-by-side model comparison with an optional blind AI judge.
- Token, cache and cost stats in every chat, a usage view, and budgets per run, day or month that warn or stop.
- Inline AI code completion on a model of its own.

### Codebase understanding

- A local tree-sitter symbol index for go to definition, references and callers, updated as you type.
- A map of the project's layers and modules, smart context packing, and project memory that carries over between chats.
- Team instructions from `AGENTS.md` and `.maurf/instructions.md`, read only after you trust them.

### Editor, terminal and git

- A CodeMirror editor with LSP, vim mode, format on save, Markdown and web previews, and a media viewer.
- A GPU terminal on the Ghostty core, with block terminals and private terminals hidden from AI.
- Claude Code, Codex, Gemini CLI, Pi, OpenCode and Grok side by side, with one notification and review flow.
- AI diff tabs, a source control panel that stages per file or per hunk, branches and worktrees, a commit history graph, and clone from the welcome screen.
- Spaces, split panes, a command palette, rebindable shortcuts, and WSL on Windows.

### Privacy and security

- API keys in the OS keychain: macOS Keychain, Windows Credential Manager, or a user-only file on Linux.
- `.env` files, private keys and cloud credentials are never sent to an agent, indexed or checkpointed.
- Anything that looks like a key or token is masked in logs, history and exports.
- No telemetry, no Maurf account and no Maurf server.

### Design and platforms

- Built-in light and dark themes (Tokyo Night, Catppuccin, Rosé Pine, Nord, Gruvbox, Dracula, Solarized and more), plus your own JSON themes.
- Native window chrome: vibrancy on macOS, Mica on Windows, borderless on Linux.
- Installers for macOS 13 and later (Apple Silicon and Intel), Windows 10 and 11 (x64), and Linux x64 (AppImage, .deb, .rpm).
- In-app updates on a Stable or Beta channel: checked in the background, verified against a signature and a checksum, and installed only when you click. Settings, chats and agent state are backed up before a new version first runs.
