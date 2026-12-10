import type { ToolSet } from "ai";
import { type AgentMode, canAct } from "../store/planStore";
import { buildManagedAgentTools } from "./agent";
import { buildCodeTools } from "./code";
import { confineTools } from "./context";
import { buildEditTools } from "./edit";
import { buildEmbeddedTools } from "./embedded";
import { buildFsTools } from "./fs";
import { buildMemoryTools } from "./memory";
import { buildSearchTools } from "./search";
import { buildShellTools } from "./shell";
import { buildSubagentTools } from "./subagent";
import { buildTerminalTools } from "./terminal";
import { buildTodoTools } from "./todo";
import { trackTools } from "../lib/taskRuntime";

export { resolvePath, type ToolContext } from "./context";

/**
 * AI tool definitions.
 *
 * Approval policy:
 *  - Read-only tools (`read_file`, `list_directory`, `grep`, `glob`)
 *    auto-execute inside the workspace and ask for approval outside it
 *    (`isOutsideProject`). All go through the security guard which refuses
 *    obvious secret paths (.env*, .ssh/, credentials, etc.).
 *  - Ask and Plan modes get only `READ_ONLY_TOOLS` (see `buildTools`).
 *  - Mutating tools (`write_file`, `edit`, `multi_edit`, `create_directory`,
 *    `run_command`) require explicit user approval — the AI SDK pauses on
 *    tool-call and surfaces a `tool-approval-request` part that the UI
 *    renders as a confirmation card.
 *  - `edit` / `multi_edit` additionally enforce a read-before-edit invariant
 *    (the model must have called read_file on the path earlier in the
 *    session).
 *
 * The model sees absolute paths only after they are resolved against the
 * active terminal's cwd (provided via `getCwd`); it should not invent paths
 * outside that.
 */
export function buildTools(
  ctx: import("./context").ToolContext,
  mode: AgentMode = "agent",
  /** A specialist role's tools: the model is given nothing else. */
  allowed?: readonly string[] | null,
): ToolSet {
  const every = {
    ...buildFsTools(ctx),
    ...buildEditTools(ctx),
    ...buildSearchTools(ctx),
    ...buildCodeTools(ctx),
    ...buildShellTools(ctx),
    ...buildSubagentTools(ctx),
    ...buildTerminalTools(ctx),
    ...buildTodoTools(ctx),
    ...buildMemoryTools(),
    ...buildManagedAgentTools(ctx),
    ...buildEmbeddedTools(ctx),
    ...(ctx.extraTools?.() ?? {}),
  } as ToolSet;
  const all = confineTools(
    allowed ? Object.fromEntries(Object.entries(every).filter(([name]) => allowed.includes(name))) : every,
    ctx,
  );
  if (canAct(mode)) return trackTools(all, ctx.getSessionId);
  // Ask and Plan: the model is never given a write or exec tool, so it cannot
  // call one even if it tries. An allow-list, so a new tool stays out by default.
  return trackTools(
    Object.fromEntries(
      Object.entries(all).filter(([name]) => READ_ONLY_TOOLS.has(name)),
    ),
    ctx.getSessionId,
  );
}

/** Tools that never write files, run commands or drive another agent. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "read_file",
  "list_directory",
  "grep",
  "glob",
  "find_definition",
  "find_references",
  "get_callers",
  "project_architecture",
  "project_graph",
  "memory_read",
  "get_terminal_output",
  "suggest_command", // renders a card; only the user's click inserts it, unexecuted
  "bash_logs",
  "bash_list",
  "read_agent_output",
  "run_subagent", // subagents only get read_file/list_directory/grep/glob
  "todo_write", // chat checklist, not a file
  // Firmware: what the board and libraries are, and what the board prints.
  "list_boards_and_ports",
  "search_library",
  "read_serial",
]);
