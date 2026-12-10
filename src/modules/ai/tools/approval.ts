import { embeddedAgent } from "@/modules/embedded/native";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { type ActionAssessment, native } from "../lib/native";
import { checkShellCommand, checkWritableCanonical } from "../lib/security";
import { getTask, useTaskStore } from "../store/taskStore";
import { checkpointBeforeWrite } from "../lib/taskRuntime";
import { resolvePath, type ToolContext } from "./context";

/** Firmware tools the user approves on a card; Rust runs them only with that approval (agent.rs). */
export const DEVICE_TOOLS: ReadonlySet<string> = new Set([
  "upload",
  "write_serial",
  "install_library",
]);

/** The task a firmware call counts toward, for its approvals and attempts. */
export function firmwareTask(sessionId: string | null): string {
  return getTask(sessionId)?.id ?? sessionId ?? "chat";
}

export type ApprovalWhere = {
  cwd: string | null;
  root: string | null;
  sessionId: string | null;
};

/**
 * Asks Rust (`agent_assess_action`) whether this tool call is risky and
 * whether the user must approve it under the current strictness and the
 * task's grants. Null when the call will be refused anyway (blocked command,
 * protected path), so there is nothing to approve.
 */
export async function assessToolCall(
  tool: string,
  input: Record<string, unknown>,
  where: ApprovalWhere,
): Promise<ActionAssessment | null> {
  if (DEVICE_TOOLS.has(tool))
    return embeddedAgent.assess(tool, input, firmwareTask(where.sessionId));
  const task = getTask(where.sessionId);
  const base = {
    tool,
    agent: task?.role ?? null,
    root: where.root,
    cwd: where.cwd,
    task_files: task?.filesChanged ?? [],
    strictness: usePreferencesStore.getState().approvalStrictness,
    granted: task?.grants ?? [],
  };
  if (typeof input.command === "string") {
    if (!checkShellCommand(input.command).ok) return null;
    const cwd = typeof input.cwd === "string" ? input.cwd : where.cwd;
    return native.assessAction({ ...base, cwd, command: input.command, paths: [] });
  }
  if (typeof input.path !== "string") return null;
  let abs: string;
  try {
    abs = resolvePath(input.path, where.cwd);
  } catch {
    return null;
  }
  const safety = await checkWritableCanonical(abs, native.canonicalize);
  if (!safety.ok) return null;
  return native.assessAction({ ...base, command: null, paths: [safety.canonical] });
}

/**
 * The `needsApproval` hook of every mutating tool. A failed check asks: the
 * user is never skipped because the guard could not run.
 */
export function approvalHook(
  ctx: ToolContext,
  tool: string,
  cwd: () => string | null = ctx.getCwd,
) {
  return async (
    input: unknown,
    options?: { toolCallId?: string },
  ): Promise<boolean> => {
    try {
      const a = await assessToolCall(tool, (input ?? {}) as Record<string, unknown>, {
        cwd: cwd(),
        root: ctx.getWorkspaceRoot(),
        sessionId: ctx.getSessionId(),
      });
      if (a?.ask && options?.toolCallId) rememberAssessment(options.toolCallId, a);
      return a?.ask ?? false;
    } catch {
      return true;
    }
  };
}

/**
 * Before a shell command that deletes or moves files, copies its targets into
 * the task's checkpoint. The project root itself is skipped (`git clean`):
 * copying the whole project is not a checkpoint. Returns why the command may
 * not run at all, if so.
 */
export async function checkpointShellTargets(
  ctx: ToolContext,
  tool: string,
  command: string,
  cwd: string | null,
): Promise<string | null> {
  const sessionId = ctx.getSessionId();
  if (!getTask(sessionId)) return null;
  const root = ctx.getWorkspaceRoot();
  const a = await assessToolCall(tool, { command }, { cwd, root, sessionId });
  if (a?.refused) return a.refused;
  if (!a?.risks.some((r) => r.kind === "delete_files" || r.kind === "move_files"))
    return null;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const paths = a.paths.filter((p) => !root || norm(p) !== norm(root));
  await checkpointBeforeWrite(sessionId, paths);
  return null;
}

/** What the guard said when it asked, for the approval card. */
const assessments = new Map<string, ActionAssessment>();

function rememberAssessment(toolCallId: string, a: ActionAssessment) {
  assessments.set(toolCallId, a);
  // shortcut: in-memory only; after a restart the card recomputes it.
  const oldest = assessments.keys().next().value;
  if (assessments.size > 200 && oldest !== undefined) assessments.delete(oldest);
}

export function recalledAssessment(toolCallId: string): ActionAssessment | undefined {
  return assessments.get(toolCallId);
}

/** "Approve for this task": stop asking for these risk kinds until the task ends. */
export function grantForTask(sessionId: string | null, keys: string[]): void {
  const task = getTask(sessionId);
  if (!task) return;
  const grants = [...new Set([...task.grants, ...keys])];
  useTaskStore.getState().patch(task.sessionId, { grants });
}
