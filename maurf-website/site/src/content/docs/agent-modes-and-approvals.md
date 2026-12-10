---
title: "Agent modes and approvals: Ask, Plan, Agent, Debug"
h1: "Agent modes and approvals"
description: "How Maurf's Ask, Plan, Agent and Debug modes work, which agent actions need your approval, how strict approvals are, and how checkpoints let you undo any step."
section: "Agents"
order: 20
summary: "Ask, Plan, Agent and Debug modes, what counts as risky, and how to set how often the agent asks you."
updated: 2026-12-11
---

## The four modes

Pick a mode in the prompt bar of the AI panel. Maurf remembers your choice.

- **Ask** answers from your code. It is read-only: it never edits a file or runs a command. Use it to understand a codebase, find where something happens, or get a second opinion.
- **Plan** explores read-only and writes a step-by-step plan for you to approve. Use it before a change you want to think through.
- **Agent** edits files and runs commands to finish a task. Reads outside the project, and the actions your approval setting covers, ask first.
- **Debug** is for something that is broken. It reproduces the problem, finds the root cause from logs and output, then makes the smallest fix and checks that it worked. It asks for approval the same way Agent does. In a [firmware project](/docs/firmware/) it can read the Serial Monitor too.

You can attach screenshots to any prompt: paste, drop or attach up to 10 images per message. If the selected model can't read images, Maurf tells you before sending.

To ask about a piece of code without leaving the editor, select it and press <kbd>⌘</kbd>+<kbd>J</kbd> (macOS) or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> (Windows, Linux).

## Approvals

Open AI settings and choose how strict approvals are:

| Setting | What waits for you |
|---|---|
| **Ask every time** | Every file change and every command. |
| **Ask for risky actions only** (default) | Deleting or moving files, writes outside the project, system changes, installs, downloads run in a shell, elevated rights and git history rewrites. |
| **Never ask inside the project folder** | Only actions that reach outside the project: outside writes, system changes, global installs, sudo, downloads run in a shell. |

Whether an action needs approval is decided in Maurf's code from the action itself, never by the model. The command check deliberately errs on the side of asking. For anything it can't see into, such as what a script will do, "Ask every time" is the strict choice.

When the agent asks, you see the diff or the command and choose:

- **Approve** for this one action.
- **Approve for this task** to stop asking about that kind of action until the task ends.
- **Deny** to refuse; the agent is told and can try another way.

## Files the agent can never read

Secret files are off limits in every mode, whatever the setting: `.env` files, private keys and certificates, credential files, and folders like `~/.ssh` and `~/.aws`. See [security and privacy](/security/#files) for the full list. Private terminals are hidden from AI too.

## Checkpoints

Before an agent changes a file, Maurf saves its original content (or notes that it did not exist). Every step of a task gets a checkpoint, and you can restore any of them from the checkpoint timeline, even in a folder that is not a git repository. Very large files and protected files are noted but not copied.

## Todos, stop and background tasks

- The agent keeps a **todo list** you can watch as it works.
- **Stop** cancels the running task at any time.
- Tasks can keep running in the **background** while you work elsewhere. A notification, with a sound if you like, tells you when an agent is done or needs you.

You can also limit how many agents run at once per project in AI settings.
