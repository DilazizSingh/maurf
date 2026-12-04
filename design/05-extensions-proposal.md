# Extensions for Maurf: audit and design proposal

Status: **NEEDS DECISION**. Nothing here is built.

## Audit: MISSING

Maurf has no way for a user to install third-party code. What exists today:

| Thing | Where | Why it is not an extension system |
|---|---|---|
| CodeMirror "extensions" | `src/modules/editor/lib/extensions.ts` | Internal editor wiring, compiled in. |
| Custom themes | `src/modules/theme/customThemes.ts`, `validateTheme.ts` | User JSON, validated. Data only, no code. This is the pattern to copy for theme contributions. |
| Pi agent notification hook | `src-tauri/src/modules/agent.rs` (`PI_EXTENSION_DIR`) | Maurf writes a hook *into* the third-party Pi agent. Outbound only. |
| Control socket + `maurf` CLI | `src-tauri/crates/maurf-control-protocol`, `src-tauri/src/modules/control.rs` | Versioned JSON request/response over loopback, with a per-pane token. The CLI can only `ping`, `identify`, `open` and `hook`. It is the closest thing to a plugin channel. |
| AI tools | `src/modules/ai/tools/tools.ts` (`buildTools`) | Built-in tool set, with approval (`needsApproval`) and path guards (`lib/security.ts`). Extension tools would join this list. |

## Options

| | A. WASM plugins (wasmtime in Rust) | B. Process plugins over JSON-RPC (stdio) | C. VS Code extension subset |
|---|---|---|---|
| How it works | Plugin is a `.wasm` component. The host calls exports; the plugin calls only host functions we give it (WIT interface). | Plugin is any executable. Maurf spawns it and talks JSON-RPC on stdin/stdout, like LSP and MCP. | Run a Node extension host and shim the `vscode` API. |
| Security | Best. Nothing is reachable unless the host passes it in: no fs, net or process by default. Fuel and memory limits stop runaway plugins. | Weak by default: the process has the user's full rights. Only the protocol is mediated, unless we add an OS sandbox per platform. | Worst. Extensions expect full Node, fs and network access. |
| Performance | In-process, fast calls, small memory. Cold start in ms. | One process per plugin, IPC on each call. Fine for tools; too slow for per-keystroke hooks. | Heavy: a Node runtime plus the extension host. |
| Effort | Medium-high: embed wasmtime, define WIT, ship an SDK (Rust and JS through componentize). | Low-medium: we already have a JSON protocol crate, PTY/process code and an LSP client. | Very high, and it never ends: the `vscode` API is huge and most extensions assume a DOM and webviews. |
| Ecosystem | New; authors need our SDK. | Any language. **MCP servers already speak this shape**, so many agent tools exist today. | Large catalog, but only a thin slice would work. |
| New dependencies | `wasmtime` (large crate). | None for the core. | Node runtime bundled or required. |

## Recommendation

**B first, shaped as MCP: Maurf becomes an MCP client. Add A later for in-process hooks.**

- MCP is JSON-RPC over stdio, which is option B, and it is already the standard for agent tools. A user can add an existing server (git, database, browser, docs) with no new SDK.
- MCP tools go into `buildTools`. They get the agent loop, approval cards, mode enforcement (read-only in Ask and Plan) and the step limit for free.
- Themes and settings stay data, not code: a plugin manifest may contribute a theme JSON (run through `validateTheme`) and a settings schema rendered in the existing Settings sections.
- WASM (A) is the later answer for code that must run in-process or often, such as editor commands and output formatters. It needs `wasmtime`, so it needs your approval as a new dependency.
- Do not do C.

## Permission model

Each plugin has a manifest (`maurf-plugin.json`) that declares what it wants. You approve it once at install, and Maurf enforces it on every call.

- **Tools** it exposes, each marked `read` or `write` (writes and execution also count as `write`). `write` tools are hidden in Ask and Plan modes and always need approval in Agent mode. A plugin cannot mark itself trusted.
- **Filesystem**: `none` / `project` / `paths:[…]`. Paths Maurf passes to it go through the same `checkReadable`/`checkWritable` guards. Secret paths (`.env`, `.ssh`, …) are never readable.
- **Network**: `none` / `hosts:[…]`. Enforceable for WASM. For processes it is declared, shown at install, and honored only as far as the OS sandbox allows (see the risk below).
- **Secrets**: never shared. A plugin that needs a key gets its own named entry in the existing keyring and sees only that entry. Provider keys are never visible to plugins.
- **UI**: data contributions only (theme JSON, settings schema, slash-command names). No plugin HTML or webviews in v1, so nothing can spoof approval cards.
- A per-plugin on/off switch and a "disable all plugins" switch. Every plugin tool call shows in the chat with the plugin's name.

Main risk: a process plugin (B) runs with your OS user's rights. The manifest limits what Maurf *gives* it, not what it can *do*. Treat installing one like installing a CLI tool, until a per-OS sandbox ships (seatbelt on macOS, AppContainer or job objects on Windows, landlock on Linux).

## Phased plan

1. **v1, MCP tools (smallest useful version).** Settings → AI → "Tool servers": add a command and arguments, one server per project or global. Maurf spawns it, lists its tools, and adds them to `buildTools` with the `plugin:<name>/<tool>` prefix. All of them need approval, and all are hidden in Ask and Plan unless the user marks a tool read-only. Stdio only. Nothing installed from a registry.
2. **v2, manifests and contributions.** `maurf-plugin.json` with permissions, a theme contribution, a settings schema and slash commands. Install from a folder or git URL with a permission prompt.
3. **v3, WASM runtime** (needs approval for `wasmtime`) for in-process hooks such as editor commands, chat message renderers and terminal output matchers. Strict capabilities and fuel limits.
4. **v4, sandbox and distribution.** OS sandbox for process plugins, signed packages, an optional curated index.

## Decisions needed from you

1. Is "MCP client first" the right first step, or do you want a Maurf-specific protocol?
2. Should tool servers be set per project, globally, or both?
3. Do you approve `wasmtime` as a future dependency (phase 3), or should we stay with processes only?
