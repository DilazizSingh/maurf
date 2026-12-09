---
title: "Updating Maurf: automatic updates, channels and data"
h1: "Updates"
description: "How Maurf updates itself: when it checks, how updates are verified with a signature and checksum, Stable and Beta channels, and where data lives."
section: "Help"
order: 40
summary: "How updates are checked, verified and installed, plus channels and where your data lives."
updated: 2026-12-09
---

Installed copies of Maurf keep themselves up to date. You never have to download a new installer by hand.

## How it works

- Maurf checks for a new version about **20 seconds after launch**, then **every 6 hours**.
- When one is found, a small notice appears in the bottom-right corner. It never blocks your work.
- **Nothing installs until you click** **Update now** or **Restart to update**. If an agent is running or a file is unsaved, Maurf warns you and offers **Restart when done** or **Restart now**.
- After the restart your open files, layout and chats come back.

The notice also has **What's new** (the release notes), **Skip this version** and **Later**.

## How updates are verified

Before installing, Maurf checks that the update:

1. is signed with the Maurf release key (the public key is built into the app),
2. matches the SHA-256 checksum published with the release,
3. was downloaded over HTTPS, and
4. is newer than the version you have.

Anything that fails a check is refused.

## Settings

In **Settings → General → Updates** you can:

- turn automatic checks or automatic downloads on or off,
- choose the **Stable** or **Beta** channel (Stable is the default),
- press **Check for updates** at any time.

Checks need an internet connection. Automatic checks stay quiet when you're offline; a manual check tells you clearly.

## Linux packages

A copy updates from the same kind of package it was installed from: AppImage, `.deb` or `.rpm`. Updating a `.deb` or `.rpm` install asks for your password, because those install system-wide. A copy installed some other way, for example from a community package, is told to update through its package manager.

## Your data across versions

When a new version first starts, Maurf backs up your settings, chats, agent and task state, history and memory (it keeps the last five backups) and migrates them if their format changed. If a migration fails, the backup is restored. Caches and the code index rebuild themselves.

| | Settings and data | Logs |
|---|---|---|
| macOS | `~/Library/Application Support/app.maurf.editor` | `~/Library/Logs/app.maurf.editor` |
| Windows | `%APPDATA%\app.maurf.editor` | `%LOCALAPPDATA%\app.maurf.editor\logs` |
| Linux | `~/.local/share/app.maurf.editor` and `~/.config/app.maurf.editor` | `~/.local/share/app.maurf.editor/logs` |

Logs keep five files of 5 MB each, and keys and tokens are masked before anything is written. **Settings → About → Open logs folder** takes you there.
