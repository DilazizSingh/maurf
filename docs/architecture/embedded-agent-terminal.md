# Embedded agent terminal (AI panel CLI agents)

The AI panel can run agent CLIs (Claude Code, Codex, Gemini CLI, Pi, OpenCode, Grok)
as real interactive programs in real terminals, inside the panel. Nothing is simulated:
each session is the user's shell in a PTY, with the agent's start command typed into it,
drawn by Maurf's GPU terminal (Ghostty core, WebGPU with WebGL fallback).

Open it with the terminal button in the AI panel header, or **Open CLI agents in the AI
panel** in the command palette. An agent CLI typed into a plain terminal tab moves there
by itself, still running (see *Agents started in a terminal tab*).

## Design in one paragraph

Maurf already had every hard part: Rust PTYs with output streaming, backpressure and
resize (`modules/pty`), a full-screen-capable GPU terminal (`modules/terminal`), process-
and OSC-level agent detection in Rust (`pty/agent_detect.rs`), structured agent hooks
delivered over the local control socket (`maurf hook`, `agent_events.rs`), and a tested
frontend model that turns hooks and signals into agent states (`agents/model`). The
feature reuses all of it. What was missing, and is new, is a registry that knows which
terminal panes are AI panel sessions, follows their lifecycle, keeps the agent's
conversation id, and survives restarts (Rust, `modules/agent_terminal`), plus the panel
UI that hosts the terminals (`src/modules/agent-terminal`).

## Modules

| Where | Responsibility |
| --- | --- |
| `src-tauri/src/modules/agent_terminal/record.rs` | Session records and every lifecycle rule, as plain data with unit tests: create, relaunch, hook and signal observation, close, forget, restart reconciliation, pruning, the resume line. |
| `src-tauri/src/modules/agent_terminal/mod.rs` | Tauri glue: managed state (loaded on first use), commands, the change event, persistence off the caller's thread, the two observer entry points. |
| `src-tauri/src/modules/pty/agent_detect.rs` | (changed) The `exited` signal now carries the exit status from OSC 133 `D;<status>`, so a crashed agent shows as failed. |
| `src-tauri/src/modules/pty/session.rs` | (changed) Every process-level agent signal of a pane is also handed to `agent_terminal::observe_signal`. |
| `src-tauri/src/modules/agent_events.rs` | (changed) Every hook event is also handed to `agent_terminal::observe_hook`. |
| `src/modules/agent-terminal/lib/api.ts` | Typed bindings for the commands and the change event. |
| `src/modules/agent-terminal/lib/status.ts` | What the panel says about a session: live model state while it runs, the record once it ended. |
| `src/modules/agent-terminal/store.ts` | Session list (mirrors Rust), live activity registry (`reduceAgents`), pane id allocation, start / resume / stop / interrupt actions. |
| `src/modules/agent-terminal/AgentTerminalPanel.tsx` | The panel view: session strip, session bar, embedded `TerminalPane`s, agent picker with recent sessions, ended-session card. |
| `src/modules/ai/components/AiAgentPanel.tsx` | (changed) New `cli` view and header button. |
| `src/app/hooks/useAppCloseGuard.ts` | (changed) Quitting or updating warns about busy panel sessions, like busy tabs. |

The frontend module depends on `terminal`, `agents`, `control` and `settings`; only
`ai/components/AiAgentPanel.tsx` depends on it, so there is no cycle, and it loads with the
AI panel's lazy chunk (startup bundle unchanged).

## Rust backend

`AgentTerminalState` holds `Mutex<Option<Registry>>`. The registry is read from
`<app data>/agent-terminal-sessions.json` the first time a command needs it; observers
return immediately while it is not loaded, so a run that never opens the panel never
touches the file and pays one uncontended lock per signal.

Every change goes through `AgentTerminalState::update`, which broadcasts the whole list
(`maurf:agent-terminal`, at most 50 small records) and schedules a save. Saves run on the
blocking pool, never on a PTY reader or control-socket thread, take a file lock, and write
the *current* list with `fs::file::write_atomic` (temp file, fsync, rename), so saves that
finish out of order still leave the newest state.

### Record

```
id, agent, command, cwd, paneId, startedAt, endedAt, updatedAt,
status: starting | running | exited | failed | stopped | app-closed,
exitCode, agentSessionId, transcriptPath
```

`paneId` is the terminal binding: set while the session's terminal is open, cleared when
it closes. `status` is the agent process: an agent can exit while its shell (and pane)
stays, and starting the agent again in that shell revives the record.

### Lifecycle sources

| Source | Effect |
| --- | --- |
| Hook event for the pane (any kind but `session-end`) | `running`; keeps the newest valid `session_id` and `transcript_path`. `session-end` is ignored on purpose: `/clear` ends a session inside a live process. |
| `started`, `working`, `attention`, `finished` signal | `running` |
| `exited` signal (OSC 133 `D`, or the PTY closing while armed) | `exited`, or `failed` when the status is non-zero |
| `agent_terminal_close(stopped)` | `stopped` (if it was live), pane released |
| `agent_terminal_close(code)` (the shell itself exited) | `exited` / `failed` by code, pane released |
| Load after a restart | live records become `app-closed`; every pane binding is dropped |

## PTY lifecycle

1. **Start.** The panel allocates a pane id from a reserved range (`0x40000000` and up,
   far above tab ids) and calls `agent_terminal_create`. The record is bound to the pane,
   the panel mounts a `TerminalPane` for it, and the ordinary terminal path opens the PTY
   (`pty_open` with that `paneId`), which also gives the shell the pane's control
   credential so the agent's hooks can report.
2. **Launch.** Hooks are installed for hook-capable agents (`agent_enable_hooks`, the same
   call the tab launcher makes), then the launch line is typed once the session is ready
   (input written early is buffered by the terminal writer).
3. **Run.** Output streams through the existing PTY hub; resize, scrollback, selection,
   copy and paste, links, mouse and full-screen TUIs are the terminal's own features.
4. **Detach / reattach.** Closing the AI panel, switching panel views or popping the chat
   out unmounts the view only. Terminal sessions live in a module-level registry keyed by
   pane id (`useGhosttyTerminalSession`), so the PTY and screen keep running and reattach
   on the next mount. Hidden sessions inside the panel stay mounted with `visible=false`,
   like background tabs.
5. **Interrupt.** Esc for Claude Code (its documented interrupt; a second Ctrl-C with
   nothing running would quit it), Ctrl-C for other CLIs.
6. **Stop.** `agent_terminal_close(stopped)` then `disposeSession`, which closes the PTY;
   the kernel hangs up the session and its process group, exactly like closing a tab.
   Stopping a running agent asks for a second click.
7. **Restart / resume.** A fresh pane, `agent_terminal_relaunch` (which rebinds the record
   and returns the line), dispose of the old terminal, type the line.
8. **App restart.** PTYs die with the app. Records survive as `app-closed`; the panel lists
   them under Recent sessions with Resume (Claude Code) or Restart. Nothing claims a process
   survived.
9. **Page reload** (dev reload, renderer recovery). The backend closes the old page's PTYs;
   the reloaded panel closes records bound to panes it did not open.

## Agents started in a terminal tab

Typing `claude`, `codex`, ... in a terminal tab moves that terminal, live, to the AI panel:

1. Rust's detector (`pty/agent_detect.rs`) sends `started` for the pane, as before.
2. `AgentNotificationsBridge` (always loaded) skips Run, block and private tabs and agents
   the AI drives (`managedAgentsStore`, which read their tab); otherwise it loads the
   panel store and calls `adoptAgentSession`.
3. `agent_terminal_adopt` records a running session bound to the tab's pane id.
4. `handOffSession` (terminal module) marks the session handed off and tells its tab it
   left, the same path as a shell exit, so the tab drops the pane (or closes). Disposal
   skips handed-off sessions, so the PTY and screen keep running; the panel mounts the
   same pane id and its terminal reattaches. The panel ends it with
   `disposeSession(id, true)`.
5. The AI panel opens on the CLI view with that session selected.

If any step fails the agent stays in its tab, tracked as before.

## Tauri commands and events

| Command | Purpose |
| --- | --- |
| `agent_terminal_list() -> SessionRecord[]` | All sessions, newest first. |
| `agent_terminal_create(agent, command, cwd?, paneId) -> Launch` | Validates and records a session bound to `paneId`; `Launch = { record, line, resumed }`. |
| `agent_terminal_adopt(agent, command, cwd?, paneId) -> SessionRecord` | Records the agent already running in a tab's pane as a running session; nothing is typed. Idempotent per live pane. |
| `agent_terminal_relaunch(id, paneId) -> Launch` | Rebinds to a new pane; the line resumes when possible. |
| `agent_terminal_close(id, stopped, code?)` | The session's terminal went away. |
| `agent_terminal_forget(id)` | Removes a record. |
| `agent_terminal_detect(programs[]) -> bool[]` | Which programs resolve on the login PATH (a hint in the picker, never a gate). |

Event: `maurf:agent-terminal` with the full `SessionRecord[]` after any change.

Reused unchanged: `pty_open`, `pty_write`, `pty_resize`, `pty_close`, the `maurf-pty`
stream protocol, `agent_enable_hooks`, `maurf:agent-event`, `maurf:agent-signal`
(now with an optional `code` on `exited`).

## Agent adapters

An agent is described in two places, each with one job:

- `src/modules/agents/lib/launcher.ts` (`AGENT_LAUNCHERS`): id, label, default command,
  whether it supports Maurf hooks. Shared with the tab launcher; the user's start commands
  (`agentLaunchCommands` preference, edited in **New tab → Launch agents**) apply to both.
- `record.rs::resume_args`: the documented resume flag, only where verified
  (`claude --resume <session-id>`, from code.claude.com/docs/en/cli-reference).

Agent detection by name (OSC 133 command matching) and hook normalization live in the
existing `agent_detect.rs` and `maurf-control-protocol` crate. Adding an agent: a launcher
entry, an `AgentName` and adapter in the protocol crate if it has hooks, and a
`resume_args` arm if it has a documented resume flag.

## Status in the panel

While a session runs, the panel reads the existing `reduceAgents` model, fed with the hook
events and signals of panel panes only: Starting, Working, Running *tool*, Needs approval,
Waiting for input, Turn complete, Turn failed, Ready. Once the record has ended it wins
(Exited, Failed (exit N), Stopped, Ended when Maurf closed). Hooks are authoritative where
the agent has them (Claude Code, Codex, Gemini, Pi); OpenCode and Grok fall back to shell
and OSC signals. Terminal text is never parsed for status.

Permission prompts are answered in the agent's own interface, in the terminal. The panel
does not announce itself as a decision UI (`agent_decisions_ready`), because that flag is
per window and would make agents in terminal tabs wait for a decision nobody is shown.

## Security

- The launch line is typed into a shell, so everything in it is validated in Rust: the
  start command (trimmed, at most 256 characters, no control characters), the agent id
  (`[a-z][a-z0-9-]{0,31}`), and the resume id, which comes from the agent's hook payload
  and must match `[A-Za-z0-9_-]{1,128}` both when stored and when used.
- The working directory goes through the PTY's existing workspace authorization
  (`user_spawn_cwd_or_home`).
- Hook delivery keeps its existing protections: a per-pane credential bound to the PTY
  generation, rate limiting, and the `unknown_pane` rejection.
- The sessions file holds commands, folders, agent session ids and transcript paths; no
  keys or terminal output. Agents run with the user's own shell environment, as in a tab.

## Testing

Automated:

- `cargo test agent_terminal` (record rules: validation, injection-safe resume ids,
  resume only for documented agents, exit status, close, relaunch, one session per pane,
  restart reconciliation, pruning).
- `cargo test agent_detect` (exit status parsed from `D;<status>` and missing status).
- `vitest src/modules/agent-terminal` (status mapping).
- Full `cargo test --workspace`, `vitest run`, `tsc --noEmit`, `biome lint`.

Manual, in the running app (`pnpm tauri dev`): start Claude Code from the panel, send a
prompt, approve a permission prompt in the TUI, use an interactive prompt (`/model`),
resize the panel, switch to other views and panels and back, run several sessions, close
and reopen the panel, kill the agent from outside (`kill -9`) and restart it, quit Maurf
with a session running and resume it after relaunch, and check the chat and terminal tabs.

## Extension points

- **Git worktrees.** `cwd` is per session; creating a worktree first (the existing
  `git` worktree commands) and passing its path is all a worktree session needs.
- **Multi-agent orchestration.** The registry already holds many independent sessions with
  their own panes, processes and ids; an orchestrator can drive them through the same
  commands and read their state from the same event.
- **Structured chat view.** For agents with a structured protocol, a second presentation
  can read the same record (`agentSessionId`, `transcriptPath`) without starting another
  process; the record id stays the session identity.
- **Notifications.** Panel agents do not raise toasts yet; the live registry has what
  `routeAgentNotification` needs.
