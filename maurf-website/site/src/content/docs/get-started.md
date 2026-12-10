---
title: "Get started with Maurf: install and first task"
h1: "Get started with Maurf"
description: "Install Maurf on macOS, Windows or Linux, connect a model with your own API key or a local model, open a project and run your first agent task."
section: "Start here"
order: 1
summary: "Install the app, connect a model, open a project and run your first agent task. About ten minutes."
updated: 2026-12-09
---

Maurf is a desktop AI coding agent IDE. This guide takes you from download to your first accepted change. You need a computer running macOS 13 or later, Windows 10 or 11 (64-bit), or a recent 64-bit Linux, plus either an API key from an AI provider or a model running locally.

## 1. Install the app

1. Go to the [download page](/download/). It suggests the right installer for your system.
2. Install it:
   - **macOS:** open the `.dmg` and drag Maurf into Applications.
   - **Windows:** run the `…_x64-setup.exe`. It installs for your user only, so you don't need admin rights.
   - **Linux:** install the `.deb` (Debian, Ubuntu) or `.rpm` (Fedora, openSUSE), or make the AppImage executable and run it.
3. Open Maurf. The current builds aren't code-signed yet, so the first launch may show a warning. On Windows choose **More info → Run anyway**; on macOS open **System Settings → Privacy & Security** and choose **Open Anyway**.

On first launch you pick a theme. You can change it later in Settings.

## 2. Connect a model

Maurf's own agent needs at least one model. You have three options:

- **A cloud provider with your own API key.** OpenAI, Anthropic, Google Gemini, xAI, Cerebras, Groq, DeepSeek or Mistral. You pay the provider directly.
- **A gateway.** OpenRouter or NVIDIA NIM give you many models with one key, and their free models are marked with a **Free** badge in the model picker.
- **A local model.** Ollama, LM Studio or MLX running on your own computer. Free to use, and nothing leaves your machine.

To add a key:

1. Open the AI panel: <kbd>⌘</kbd>+<kbd>I</kbd> on macOS, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd> on Windows and Linux.
2. Choose **Add API Key** (or **AI → Models & API Keys**).
3. Paste the key and press **Test connection**.

The key is stored in your operating system's keychain, never in a file. The [models and API keys guide](/docs/models-and-api-keys/) links to the key page of every provider. For local models, see [local models](/docs/local-models/).

## 3. Open a project

The welcome screen has **Open Folder**, **Open File** and **Clone**. Pick a folder you are working on, or paste a Git URL to clone a repository. Maurf builds a local index of the code so the agent can find definitions and references quickly. The index stays on your computer.

## 4. Ask the agent

In the AI panel, pick a mode next to the prompt:

- **Ask** answers questions about your code. It never edits files or runs commands. A good first try: "How is this project organized?"
- **Plan** explores the code read-only and writes a step-by-step plan for you to approve.
- **Agent** edits files and runs commands to finish a task.

Pick a model in the selector next to **Send**, type your request, and press Enter. Type <kbd>@</kbd> to attach a file.

## 5. Review and accept

While the agent works, every file it reads, every search and every command appears in a timeline. When it reaches an action that needs your approval, it stops and shows you the diff or the command. By default Maurf asks for risky actions only; you can make it [ask for every edit](/docs/agent-modes-and-approvals/).

Each change opens as an **AI diff** tab where you accept or reject it. Maurf saves a checkpoint before every change, so you can also roll back later. When you are happy, commit from the source control panel. More in [reviewing changes](/docs/reviewing-changes/).

## Next steps

- Split bigger jobs across a team of agents with [Mission Control](/docs/mission-control/).
- Run Claude Code, Codex or Gemini CLI side by side with [CLI agents](/docs/cli-agents/).
- Learn the [keyboard shortcuts](/docs/keyboard-shortcuts/) worth knowing first.
- Something not working? See [troubleshooting](/docs/troubleshooting/).
