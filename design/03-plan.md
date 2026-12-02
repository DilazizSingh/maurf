# Maurf redesign · 03 · Plan for the welcome / AI panel / menus round

Decisions confirmed by the user (2026-12-03):
- Open Folder / Open File: Tauri dialog plugin (native pickers). Clone: small Rust `git_clone` command using system git, with progress events.
- Test Connection: one list-models request per provider with the saved key; keys stay in the OS keychain (no storage change).
- AI settings (providers, API keys, models, default model, custom agents, snippets, instructions) live **inside the AI panel**, opened from a gear-with-"AI" button in its header. On first launch the panel shows key setup inline. The Settings window no longer has Models or Agents tabs.
- Menus: Windows/Linux get a VS Code-style menu bar (Maurf logo + File, Edit, View, Go, Terminal, Help) in the title bar; macOS gets the same menus in the native menu bar.

Steps (one commit each):
1. Defaults: AI panel open on first launch (docked right, persisted), explorer closed on first launch, editor area no longer collapses when empty. Remove the title bar Settings button (activity bar gear stays).
2. Backend: dialog plugin + `git_clone` (progress, classified errors: bad URL, auth required, no network, destination exists).
3. Welcome screen in the empty editor area: logo, Start (Open Folder, Open File, Clone Repository with shortcuts), Recent (folders opened from Maurf + Space roots).
4. Status bar removed; every function relocated (list in 04-checklist.md). Composer moves into the AI panel; model switcher in the panel header.
5. AI panel: no-key onboarding state, disabled input, AI settings view with provider cards (masked key, show/hide, Save, Test, status badge, Get a key link), model list gated on a valid key, default model selector, custom agents/snippets/instructions. Settings window drops Models and Agents tabs.
6. Menus: in-app menu bar (Win/Linux) and native macOS menus, both dispatching the existing shortcut handlers.
7. Checklist of removed / moved items and feature-parity confirmation.
