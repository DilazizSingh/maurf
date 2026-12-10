---
title: "Troubleshooting Maurf: fixes for first-run problems"
h1: "Troubleshooting"
description: "Fixes for common Maurf problems: SmartScreen and Gatekeeper warnings, AppImage won't start, blank window, invalid key, local model unreachable."
section: "Help"
order: 41
summary: "Fixes for install warnings, a blank window, key errors, local model connections and more."
updated: 2026-12-09
---

## "Windows protected your PC"

The current Windows installer is not code-signed yet, so SmartScreen warns on first run. Click **More info**, then **Run anyway**. To check the file is genuine, compare its SHA-256 checksum with the one on the [download page](/download/#all):

```powershell
Get-FileHash .\Maurf_*_x64-setup.exe -Algorithm SHA256
```

## macOS says it can't verify the developer

The current Mac builds are not notarized yet. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to the message about Maurf. You only need to do this once; updates installed from inside Maurf don't ask again.

## The window is blank on Windows

Maurf draws its interface with Microsoft Edge WebView2. It ships with Windows 11 and current Windows 10, and the installer fetches it when it is missing, but an old or locked-down Windows 10 may still lack it. Install the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) and start Maurf again.

## The AppImage won't start

- Make it executable: `chmod +x Maurf_*.AppImage`.
- AppImages need FUSE 2. On Ubuntu 22.04 and Debian install `libfuse2` (`sudo apt install libfuse2`); on Ubuntu 24.04 the package is `libfuse2t64`.
- Prefer a package? Use the `.deb` or `.rpm` instead; they install their own dependencies.

## "Invalid key"

- Copy the key again, in full, without spaces at either end.
- Check you chose the right provider: an OpenAI key won't work as an OpenRouter key.
- Many providers need a payment method or prepaid credit before their API works, separate from any chat subscription.
- Some keys need a few minutes after creation before they work.

## "Can't reach" a cloud provider

A firewall, VPN or proxy may block the connection. Check that you can reach the provider's site from the same computer, and try again on another network if you can.

## A local model can't be reached

- Make sure the server is running: Ollama runs in the background after you install it; LM Studio's server must be started inside LM Studio; MLX needs its server command running.
- Check the address in Maurf matches the server: Ollama `http://localhost:11434/v1`, LM Studio `http://localhost:1234/v1`, MLX `http://127.0.0.1:8080/v1`.
- Check the model id: for Ollama, run `ollama list` and copy the name exactly.
- If the model answers in Ask mode but fails in Agent mode, it probably doesn't support tool calling. Try a model built for coding.

## A model disappeared from the picker

Saved keys are tested at launch. If a provider rejects a key, its models are hidden and Maurf switches to another connected model and says why. Fix or replace the key in **AI → Models & API Keys**.

## The agent can't open a file

Maurf never lets AI read secret files such as `.env`, private keys or credential files, or folders like `~/.ssh`. That is on purpose and can't be turned off. Paste the part the agent needs into the chat yourself if it is safe to share.

## Where are the logs?

**Settings → About → Open logs folder.** Keys and tokens are masked in logs, so you can attach them to a bug report. See [updates](/docs/updates/#your-data-across-versions) for the folder on each system.

## Still stuck?

Email Dhaval Gupta ([work.dhavalgupta@gmail.com](mailto:work.dhavalgupta@gmail.com?subject=Maurf%20bug)) and Dilaziz Singh ([dilaziz.singh181207@gmail.com](mailto:dilaziz.singh181207@gmail.com?subject=Maurf%20bug)), or [both at once](mailto:work.dhavalgupta@gmail.com,dilaziz.singh181207@gmail.com?subject=Maurf%20bug), with your OS, Maurf version (**Settings → About**), what you did and what happened.
