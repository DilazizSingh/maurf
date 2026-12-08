import { type ToolExecutionOptions, tool } from "ai";
import { z } from "zod";
import { type LiveRunOutput, native } from "../lib/native";
import { checkShellCommand } from "../lib/security";
import { requestRunConfirm } from "../store/runConfirmStore";
import { useRunOutputStore } from "../store/runOutputStore";
import type { ToolContext } from "./context";
import { approvalHook, checkpointShellTargets } from "./approval";
import { currentWorkspaceEnv, workspaceScopeKey } from "@/modules/workspace";

/**
 * Per-session lazy shell-session id. The agent gets one persistent shell per
 * chat session, so cwd survives across tool calls (cd, mkdir+cd, etc).
 */
const sessionShells = new Map<string, Promise<number>>();
/** Each session shell's cwd after its last run, shown while the next one runs. */
const sessionCwds = new Map<string, string>();

async function getSessionShell(
  sessionId: string,
  cwd: string | null,
): Promise<number> {
  let p = sessionShells.get(sessionId);
  if (!p) {
    p = native.shellSessionOpen(cwd);
    sessionShells.set(sessionId, p);
  }
  return p;
}

function workspaceSessionKey(sessionId: string): string {
  return `${sessionId}:${workspaceScopeKey(currentWorkspaceEnv())}`;
}

/** Checkpoints what a delete/move command targets; an error result if that
 *  failed, or if the command may not run. */
async function saveShellTargets(
  ctx: ToolContext,
  tool: string,
  command: string,
  cwd: string | null,
): Promise<{ error: string } | null> {
  try {
    const refused = await checkpointShellTargets(ctx, tool, command, cwd);
    return refused ? { error: refused } : null;
  } catch (e) {
    return { error: `Not run: could not save a checkpoint of the files it changes (${String(e)}).` };
  }
}

/** Where the agent's persistent shell is now, so relative paths are judged there. */
function agentShellCwd(ctx: ToolContext): string | null {
  const sid = ctx.getSessionId();
  return (sid && sessionCwds.get(workspaceSessionKey(sid))) || ctx.getCwd();
}

/** Test commands the user confirmed, per test shell; they run without asking again. */
const confirmedTests = new Set<string>();

/** What the agent should do with the errors in a run (the fix loop's guard rail). */
function nextStep(r: LiveRunOutput): string | undefined {
  if (r.fix_limit_reached) {
    return "STOP. The same error has come back 3 runs in a row. Do not try another fix. Tell the user what you tried, what is still failing (file, line, message), and ask how they want to proceed.";
  }
  if (r.fix_attempt > 0) {
    return `Fix the listed problems / test failures with small, targeted edits (the user reviews each diff), then run this same command again to confirm. This is attempt ${r.fix_attempt} of 3 for the most persistent error.`;
  }
  return undefined;
}

/**
 * Runs `command` in the persistent shell `key`, streaming output to the chat
 * card. Stopping the chat (or the card's Cancel) kills the whole process tree.
 */
async function runLive(
  key: string,
  command: string,
  cwd: string | null,
  timeoutSecs: number | undefined,
  { toolCallId, abortSignal }: ToolExecutionOptions,
) {
  const safety = checkShellCommand(command);
  if (!safety.ok) return { error: safety.reason };
  if (abortSignal?.aborted) return { error: "cancelled before start" };
  const runs = useRunOutputStore.getState();
  const cancel = () => void native.shellRunCancel(toolCallId);
  try {
    const shellId = await getSessionShell(key, cwd);
    runs.start(toolCallId, sessionCwds.get(key) ?? cwd);
    abortSignal?.addEventListener("abort", cancel, { once: true });
    const r = await native.shellSessionRunLive(
      shellId,
      command,
      cwd,
      timeoutSecs,
      toolCallId,
      (chunk) => runs.append(toolCallId, chunk),
    );
    sessionCwds.set(key, r.cwd_after);
    return {
      command,
      stdout: r.stdout,
      stderr: r.stderr,
      exit_code: r.exit_code,
      timed_out: r.timed_out,
      cancelled: r.cancelled,
      truncated: r.truncated,
      duration_ms: r.duration_ms,
      cwd: r.cwd,
      cwd_after: r.cwd_after,
      problems: r.problems,
      tests: r.tests,
      next_step: nextStep(r),
    };
  } catch (e) {
    return { error: String(e) };
  } finally {
    abortSignal?.removeEventListener("abort", cancel);
    runs.end(toolCallId);
  }
}

export function buildShellTools(ctx: ToolContext) {
  return {
    bash_run: tool({
      description:
        "Run a foreground shell command in this session's persistent agent shell. cwd persists across calls (so `cd foo` then `bash_run pwd` works). Use for short-lived commands (lint, test, search, build). For long-running or daemon processes (dev servers, watch tasks), use `bash_background`. NEVER invoke interactive tools (vim, less, top) — they will hang. Asks for user approval.",
      inputSchema: z.object({
        command: z.string(),
        timeout_secs: z.number().int().min(1).max(300).optional(),
      }),
      needsApproval: approvalHook(ctx, "bash_run", () => agentShellCwd(ctx)),
      execute: async ({ command, timeout_secs }, options) => {
        const sid = ctx.getSessionId();
        if (!sid) return { error: "no active chat session" };
        const blocked = await saveShellTargets(ctx, "bash_run", command, agentShellCwd(ctx));
        if (blocked) return blocked;
        return runLive(
          workspaceSessionKey(sid),
          command,
          ctx.getCwd(),
          timeout_secs,
          options,
        );
      },
    }),

    run_tests: tool({
      description:
        "Run the project's tests and get a parsed summary: total, passed, failed, skipped, duration, and each failure with file, line and message. The command is detected from the project (cargo test, pytest, npm/pnpm/yarn test, go test, make test); the user confirms it the first time in a chat, after which the same command runs right away. Call it after you change code, to verify the change, and whenever the user asks. To run only the relevant tests, pass `command` with a filter (e.g. `cargo test parser::`, `pnpm test src/foo.test.ts`). When failures come back, follow `next_step`.",
      inputSchema: z.object({
        command: z
          .string()
          .optional()
          .describe("Override the detected test command, e.g. to filter."),
        cwd: z
          .string()
          .nullable()
          .optional()
          .describe("Project folder; defaults to the workspace root."),
        timeout_secs: z.number().int().min(1).max(300).optional(),
      }),
      execute: async ({ command, cwd, timeout_secs }, options) => {
        const sid = ctx.getSessionId();
        if (!sid) return { error: "no active chat session" };
        const root = cwd ?? ctx.getWorkspaceRoot() ?? ctx.getCwd();
        const detected = root
          ? await native.projectDetectCommands(root).catch(() => null)
          : null;
        const candidates = [
          ...(command ? [{ command, source: "agent" }] : []),
          ...(detected?.test ?? []).filter((c) => c.command !== command),
        ];
        // A test-only shell per project folder: it never cd's, so runs stay in root.
        const key = `${workspaceSessionKey(sid)}:tests:${root ?? ""}`;
        let chosen: string | null = candidates[0]?.command ?? null;
        if (!chosen || !confirmedTests.has(`${key}\n${chosen}`)) {
          const confirmed = await requestRunConfirm(
            options.toolCallId,
            { kind: "tests", candidates, cwd: root },
            options.abortSignal,
          );
          if (!confirmed) {
            return { error: "The user chose not to run the tests." };
          }
          confirmedTests.add(`${key}\n${confirmed}`);
          chosen = confirmed;
        }
        // The agent's definition may not allow this command (agent_defs.rs).
        const blocked = await saveShellTargets(ctx, "run_tests", chosen, root);
        if (blocked) return blocked;
        return runLive(key, chosen, root, timeout_secs ?? 300, options);
      },
    }),

    bash_background: tool({
      description:
        "Spawn a long-running background process (e.g. `pnpm dev`, `cargo watch`, log tailers). Returns a handle; use `bash_logs` to read its output and `bash_kill` to stop it. Output is captured into a 4MB ring buffer. Asks for user approval.",
      inputSchema: z.object({
        command: z.string(),
        cwd: z.string().nullable().optional(),
      }),
      needsApproval: approvalHook(ctx, "bash_background"),
      execute: async ({ command, cwd }) => {
        const safety = checkShellCommand(command);
        if (!safety.ok) return { error: safety.reason };
        const effectiveCwd = cwd ?? ctx.getCwd();
        const blocked = await saveShellTargets(ctx, "bash_background", command, effectiveCwd);
        if (blocked) return blocked;
        try {
          const handle = await native.shellBgSpawn(
            command,
            effectiveCwd,
            ctx.getSessionId(),
          );
          return { handle, command, cwd: effectiveCwd, ok: true };
        } catch (e) {
          return { error: String(e) };
        }
      },
    }),

    run_app: tool({
      description:
        "Start the project's app (dev server, main binary) as a long-running background process. The run command is detected from the project files (package.json, Cargo.toml, pyproject.toml, manage.py, go.mod, Makefile) and shown to the user, who confirms or edits it before it starts. Prefer this over `bash_background` for starting the app, and call `bash_list` first to avoid a duplicate. Returns a handle for `bash_logs` / `bash_kill`, plus the status and any local URLs the app printed (pass one to `open_preview`).",
      inputSchema: z.object({
        command: z
          .string()
          .optional()
          .describe("Your suggested command; omit to offer the detected one."),
        cwd: z
          .string()
          .nullable()
          .optional()
          .describe("Project folder; defaults to the workspace root."),
      }),
      execute: async ({ command, cwd }, { toolCallId, abortSignal }) => {
        const root = cwd ?? ctx.getWorkspaceRoot() ?? ctx.getCwd();
        const detected = root
          ? await native.projectDetectCommands(root).catch(() => null)
          : null;
        const candidates = [
          ...(command ? [{ command, source: "agent" }] : []),
          ...(detected?.run ?? []).filter((c) => c.command !== command),
        ];
        const chosen = await requestRunConfirm(
          toolCallId,
          { kind: "app", candidates, cwd: root },
          abortSignal,
        );
        if (!chosen) return { error: "The user chose not to start the app." };
        const safety = checkShellCommand(chosen);
        if (!safety.ok) return { error: safety.reason };
        const blocked = await saveShellTargets(ctx, "run_app", chosen, root);
        if (blocked) return blocked;
        try {
          const handle = await native.shellBgSpawn(
            chosen,
            root,
            ctx.getSessionId(),
          );
          // Give it a moment so the result can say whether it came up.
          await new Promise((r) => setTimeout(r, 1500));
          const logs = await native.shellBgLogs(handle).catch(() => null);
          return {
            handle,
            command: chosen,
            cwd: root,
            status: logs?.status ?? "starting",
            urls: logs?.urls ?? [],
            exit_code: logs?.exit_code ?? null,
            ok: true,
          };
        } catch (e) {
          return { error: String(e) };
        }
      },
    }),

    bash_logs: tool({
      description:
        "Read accumulated logs from a `bash_background` process. Pass `since_offset` from the previous response's `next_offset` to tail incrementally. `dropped` reports bytes evicted by the ring buffer.",
      inputSchema: z.object({
        handle: z.number().int(),
        since_offset: z.number().int().optional(),
      }),
      execute: async ({ handle, since_offset }) => {
        try {
          const r = await native.shellBgLogs(handle, since_offset);
          return r;
        } catch (e) {
          return { error: String(e) };
        }
      },
    }),

    bash_list: tool({
      description:
        "List all background processes spawned by `bash_background` in this app — running and exited. **Always call this BEFORE spawning a new long-running process** (especially dev servers like `pnpm dev`, `next dev`, `vite`) to avoid duplicates. If a matching process is already running, reuse it (call `open_preview` again instead of respawning). Auto-executes.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const list = await native.shellBgList();
          return { processes: list };
        } catch (e) {
          return { error: String(e) };
        }
      },
    }),

    bash_kill: tool({
      description:
        "Terminate a `bash_background` process by handle. Idempotent — kills nothing if the handle is unknown or already exited.",
      inputSchema: z.object({ handle: z.number().int() }),
      execute: async ({ handle }) => {
        try {
          await native.shellBgKill(handle);
          return { handle, ok: true };
        } catch (e) {
          return { error: String(e) };
        }
      },
    }),
  } as const;
}
