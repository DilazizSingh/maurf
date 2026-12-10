# Maurf redesign · 04 · Checklist: welcome screen, AI panel, menus

Commits on `redesign/foundations`: `eda6d38` (defaults), `06b48b6` (dialogs + clone backend), `99a49fe` (welcome screen), `34125b6` (AI panel, status bar removal), `a67b981` (menus).

## Removed (as requested)

| What | Detail |
|---|---|
| Duplicate Settings button | The **title bar** gear was removed. The **activity bar** gear stays. Both called `openSettingsWindow()` with no tab, so they opened the same Settings window. Also reachable from File › Settings… (Win/Linux), Maurf › Settings… ⌘, (macOS), Cmd/Ctrl+, and the command palette. |
| Bottom footer / status bar | Deleted (`modules/statusbar/StatusBar.tsx`). The editor and terminal panel now reach the window edge. Every function is relocated below. |
| Separate Agents section | The **Agents** tab (and the **Models** tab) were removed from the Settings window. Their full content now lives in the AI panel's AI settings view. |
| "Open AI agent" status bar button | Redundant: the activity bar AI button, the title bar panel toggle and Cmd/Ctrl+Shift+I do the same. |

## Moved: every former status bar function

| Function | Now |
|---|---|
| "Home" + folder breadcrumb (cd the terminal to a parent or subfolder) | Terminal panel header, same component |
| Windows/WSL workspace environment selector (Windows only) | Title bar, after the Space switcher |
| Language server status / install pill | Editor tab strip, right end |
| Diagnostics badge | Editor tab strip, right end |
| "Private: hidden from AI" pill | Terminal panel header |
| Agent status pill (opens the floating chat) | Title bar, before the notification bell |
| Model / provider picker ("OpenAI…") | AI panel header, compact model switcher |
| Attach file / voice / send / stop | AI panel composer |
| Close AI panel chip | AI panel header × (and the toggles that existed) |
| Open/close floating AI chat window | AI panel header "Pop out"; floating window has "Dock to the side" |

## Moved: settings

| Setting | Before | Now |
|---|---|---|
| Provider API keys, local and custom endpoints, default model, autocomplete model, voice | Settings › Models | AI panel › AI settings (gear with "AI") › Models & API Keys |
| Custom agents, snippets, custom instructions | Settings › Agents | AI panel › AI settings, below Models & API Keys |
| Links that opened Settings › Models / Agents (Connect provider, Manage agents…, provider CTAs) | Settings window | Open the AI panel on AI settings |
| Settings window | General has a new "Open AI settings" card that focuses the main window on the AI panel |

Key storage is unchanged: OS keychain through the existing `secrets_*` commands.

## Added

- First launch: AI panel open on the right, explorer closed; both remembered afterwards, as are panel sizes.
- Welcome screen in the empty editor area: Open Folder, Open File, Clone Repository, Recent (folders opened from Maurf, then Space roots).
- Native open dialogs (Tauri dialog plugin) and `git_clone` (system git, progress, no prompts).
- AI panel first-run state, disabled input with the requested placeholder, inline key cards; unlocks without a restart when a key is saved.
- Test connection per provider; Connected / Invalid key / Can't reach / Not checked badges.
- Model list gated on keys; default model picker limited to configured providers.
- Menus: File, Edit, View, Go, Terminal, Help (Win/Linux in the title bar with the logo; macOS native).
- Shortcuts: Open File ⌘O and Open Folder ⌥⌘O on macOS; unbound on Windows/Linux (rebindable in Settings › Shortcuts).

## Edge cases

| Case | Handling |
|---|---|
| Invalid / expired key | "Invalid key" badge, red field, "<Provider> didn't accept this key…" and **Get a new key**. The key is not saved. Verified against the real OpenAI API. |
| Network failure during the key test | "Can't reach" (amber, not red) with **Try again** and **Save anyway**. |
| Provider down / rate limited | "Not checked" with the HTTP status; never reported as an invalid key. |
| Several providers | Model switcher in the AI panel header lists models from every configured provider. |
| Clone: bad URL / not found / sign-in needed / no network / folder exists / git missing | Classified in Rust, plain-language title and message, **Try again**. Classifier checked against real git output. |
| Keyboard and contrast | All new controls are buttons with labels and visible focus rings; menus use Radix Menubar keyboard navigation; colours come from the AA-checked tokens. |

## No other feature was lost

Everything in `01-inventory-and-audit.md` is still reachable: the full test suite (4662 tests) passes, and every relocated control was checked in the running frontend. Not verified here: the native macOS menu bar (built on Linux, type-checked and tested; needs a Mac run) and the native file/folder dialogs and clone inside the Tauri window (browser harness only).
