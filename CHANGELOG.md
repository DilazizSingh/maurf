# Changelog

Each version's section becomes its GitHub release notes and the in-app "What's new". `scripts/release/bump-version.sh` adds a new section on top.

## [0.12.0] - 2026-12-12

A calmer AI panel with tabs, and CLI agents right up front: start Claude Code, Codex, Gemini CLI, Aider or any other agent CLI in one click. Also new: anonymous usage data, sent only to Maurf's own server, that you can turn off.

### AI panel

- **Tabs** across the top: Chat, CLI Agents, Tasks, History and Memory. AI settings, pop-out and close sit at the right end.
- **CLI Agents** has a card for each CLI (Claude Code, Codex, Gemini CLI, Aider, OpenCode, Pi, Grok Build, or any command you type) that says whether it's installed and which version, with a link to its official install guide when it isn't. Maurf never installs a CLI or touches its sign-in. Open sessions get their own tabs with a status dot, keep running when you switch tabs, and the tab shows how many are running.
- Open it from the command palette with **CLI Agents: Open** (Ctrl+Shift+0, or Shift+Cmd+0 on macOS) or **CLI Agents: New Session**, or from the new card in an empty chat.
- **Chat header**: the chat's name (click to switch chats, pencil to rename), New chat, today's cost (hover for tokens and cost per model) and Add models. The model picker now lives only in the message box, with favorites.
- **Tasks** shows Maurf's agents at work in every chat, with Pause and Stop, plus plans, Mission Control and the specialist agents. **History** lists your past chats, searchable, next to the agent action history.
- A **status strip** shows a running task's state, its step and progress, time, cost and model, with Pause, Stop, the files it changed and its checkpoints. A finished task's strip fades after a few seconds; its files and checkpoints stay in History.
- The **message box** groups its controls: attach and voice; Ask, Plan, Agent and Debug, each in its own colour so you always know whether files can change; specialist, reasoning effort and model; context use and Send. The context ring turns amber at 70% and red at 90%. In a narrow panel the specialist and effort move into the model menu.
- An empty chat suggests "Explain this file" and "Fix problems in this file" next to the terminal ideas.

### Usage data

- Maurf now shares anonymous usage data with its makers, on our own server at maurf.com and nowhere else: app opens and time in use, the version and OS, how often features are used, and token counts per model. Never your code, prompts, file or project names, or keys. Turn it off any time in **Settings → General → Privacy**; Maurf tells you once, in the app. The privacy policy lists exactly what is sent.

### Website

- The privacy policy has a new "Anonymous usage data" section, so the download page asks you to agree again.
- Download buttons count downloads per release and file type. Nothing about you is stored with the count.

## [0.11.1] - 2026-12-11

Start Claude Code, Codex or another agent CLI in any terminal tab and it moves to the AI panel by itself, still running. Also new: Jump from anywhere, to any tab, workspace or agent, and Maurf now downloads and updates from maurf.com.

### Agents

- An agent CLI you start in a terminal tab (Claude Code, Codex, Gemini CLI and the others) moves to the AI panel on its own, still running, and the panel opens on it. Run tabs, private tabs and agents the AI itself drives stay where they are.
- **Jump from anywhere**: one palette to switch to any open tab, workspace, git worktree or agent session, wherever you are in Maurf. Cmd+Shift+J on macOS; on Windows and Linux, run "Jump to workspace, tab or agent" from the command palette, or give it a shortcut in Settings → Shortcuts.

### Downloads and updates

- Installers and updates now come straight from maurf.com. This version moves your copy over by itself; nothing to do.
- Updates still install only when their signature matches Maurf's update key, and Maurf now checks for them only over HTTPS.
- The download page reads the newest release from maurf.com, so its buttons, checksums and notes match the files on the server.

### Website

- Every page carries a strict Content Security Policy: only the site's own scripts can run, so nothing injected into a page can.
- HTTPS everywhere, with HSTS. Other sites can't show maurf.com inside a frame, and the server refuses uploads, hidden files and leftover files.
- Releases are uploaded over SSH with a key only the release workflow holds, and the server's identity is checked before every upload.
- The home page shows macOS, Windows and Linux as their icons under the download buttons, the same ones as on the download page.
- The privacy policy now says where downloads are served from.

## [0.11.0] - 2026-12-11

Agent CLIs now run inside the AI panel: Claude Code, Codex, Gemini CLI and more, in real terminals next to the chat. Also new: an Embedded mode switch for the firmware tools, and sorted model lists for free NVIDIA NIM and OpenRouter keys.

### Agents

- **CLI agents in the AI panel**: start Claude Code, Codex, Gemini CLI, Pi, OpenCode or Grok in a real terminal inside the panel, from the terminal button in the panel header or **Open CLI agents in the AI panel** in the command palette.
- Sessions keep running when you close the panel or switch views, and show whether each agent is working, needs you, finished or failed.
- After a restart, earlier sessions are listed under Recent sessions: **Resume** picks a Claude Code conversation back up, **Restart** starts the others again.
- Quitting or updating warns you about busy panel sessions, as it already did for busy terminal tabs.

### Firmware and boards

- The embedded toolbar now shows only when you turn on Embedded mode from the new chip icon, or open an Arduino or PlatformIO project.
- A new **Settings > Embedded** tab, and the board dropdown, install Arduino CLI and boards in place.

### Models

- Free NVIDIA NIM and OpenRouter keys get sorted model lists: Free and Paid models first, models that need credits behind a lock line, and the two free providers listed first in Settings.

## [0.10.0] - 2026-12-10

Maurf now builds, uploads and debugs firmware. Arduino, ESP32, ESP8266 and PlatformIO projects get a board toolbar, a Serial Monitor and an agent that knows your board. Also new: Debug mode, Run File, and images in the prompt sized for each provider.

### Firmware and boards

- Arduino sketches, PlatformIO projects and embedded Rust projects open as firmware projects, with a toolbar for board, port, **Verify**, **Upload** and the Serial Monitor.
- Boards and ports are found by USB id, clones with CH340, CP210x and FTDI chips included; when nothing is found, Maurf says why and links the right driver.
- Verify and Upload use the project's own toolchain (arduino-cli, PlatformIO or cargo) in the background; errors land in Problems.
- A Serial Monitor at any baud rate that reconnects after uploads and resets, a live Serial Plotter, and Save log.
- ESP32 and ESP8266 crash dumps are decoded into function, file and line.
- A library manager, an examples browser, and New Sketch and New PlatformIO Project templates.
- The agent knows your board, chip, memory and libraries, and can compile, upload, read serial output and install libraries. Uploads, serial writes and installs wait for your approval, enforced in Rust.
- **Ask AI** from the Serial Monitor about a line or a crash, with the board context attached.
- WiFi passwords and tokens in sketches reach the model as redacted markers and are put back when the agent writes the file.

### Agents

- **Debug** mode: reproduces a problem, finds the root cause in logs and output, makes the smallest fix and checks it.
- Images in the prompt are shrunk once, off the UI thread, to the size each provider takes, and Maurf warns before sending images to a model that can't read them. Click an image to preview it.

### Editor and terminal

- **Run File**: run the open file (Python with the project's venv, JavaScript, TypeScript, Rust, C, C++, Go, Java, C#, PHP, Ruby, Lua, shell and more) in its own terminal tab, with the exit code and time. Set your own command per file type.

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
