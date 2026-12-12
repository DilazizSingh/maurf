import type { UIMessage } from "@ai-sdk/react";
import type { ToolSet } from "ai";
import {
  getTask,
  isTaskActive,
  type TaskRun,
  type TaskState,
  useTaskStore,
} from "../store/taskStore";
import { boardOfChild } from "../store/boardStore";
import { useTodosStore } from "../store/todoStore";
import { embeddedAgent } from "@/modules/embedded/native";
import { useEmbeddedStore } from "@/modules/embedded/store";
import { track } from "@/modules/telemetry";
import { usePlanStore } from "../store/planStore";
import { toolLabel } from "./agent";
import { native } from "./native";

/**
 * Records `paths` in the task's current checkpoint before the agent changes
 * them. The first write of a task, and the first write of each new plan step,
 * opens a new checkpoint. Throws when the copy fails, so the write does not
 * happen without a way back.
 */
export async function checkpointBeforeWrite(
  sessionId: string | null,
  paths: string[],
  signal?: AbortSignal,
): Promise<void> {
  const task = getTask(sessionId);
  if (!task || paths.length === 0) return;
  await waitForFiles(task, paths, signal);
  // Others in the plan see who edits what; overlap comes back with the tool's result.
  if (task.root && inPlan(task.sessionId)) await native.busClaim(task.sessionId, task.root, paths).catch(() => {});
  const todos = useTodosStore.getState().bySession[task.sessionId] ?? [];
  const step = todos.find((t) => t.status === "in_progress");
  const key = `${task.id}:${step?.id ?? ""}`;
  let id = task.checkpointId;
  if (!id || task.checkpointKey !== key) {
    id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    useTaskStore.getState().patch(task.sessionId, {
      checkpointId: id,
      checkpointKey: key,
      checkpoints: [...task.checkpoints, id],
    });
  }
  await native.checkpointRecord({
    session: task.sessionId,
    checkpoint: id,
    task: task.id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120) || "task",
    label: step?.title || task.goal.slice(0, 120) || "Agent task",
    paths,
  });
}

const inPlan = (sessionId: string) => boardOfChild(sessionId)?.subtask.state === "running";

/** Adds what a plan's other agents sent meanwhile to a running subtask's tool result. */
async function withTeamNews(sessionId: string | null, result: unknown): Promise<unknown> {
  if (!sessionId || !inPlan(sessionId) || Object.prototype.toString.call(result) !== "[object Object]") return result;
  const news = await native.busInbox(sessionId, false).catch(() => null);
  return news ? { ...(result as object), team_update: news } : result;
}

const MAX_TOOL_RUNS = 200;

/** Tools whose successful result names a file the agent wrote. */
const FILE_WRITE_TOOLS = new Set(["write_file", "edit", "multi_edit"]);

const CONTEXT_BLOCK_RE = /<(selection|file|snippet|env)\b[\s\S]*?<\/\1>/g;

/** The prompt text of a user message, without attached context blocks. */
export function promptText(m: UIMessage | undefined): string {
  if (!m) return "";
  return m.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n")
    .replace(CONTEXT_BLOCK_RE, "")
    .trim()
    .slice(0, 400);
}

/** True when the last assistant message waits on a tool approval. */
export function hasPendingApproval(messages: UIMessage[]): boolean {
  const last = messages[messages.length - 1];
  if (last?.role !== "assistant") return false;
  return last.parts.some(
    (p) => (p as { state?: string }).state === "approval-requested",
  );
}

/**
 * Called at the start of every model request. A request that ends on a user
 * message starts a new task; any other (approval answered, tool result) is the
 * same task continuing.
 */
export function beginRequest(
  sessionId: string,
  messages: UIMessage[],
  info: { modelId: string; root: string | null; role?: string | null },
): TaskRun {
  const last = messages[messages.length - 1];
  const cur = getTask(sessionId);
  // A resume prompt is a user message that carries on the same task.
  const resuming = resumes.delete(sessionId) && !!cur;
  if ((last?.role === "user" && !resuming) || !cur) {
    let userMsg = last;
    for (let i = messages.length - 1; i >= 0 && userMsg?.role !== "user"; i--)
      userMsg = messages[i];
    const task: TaskRun = {
      id: userMsg?.id ?? `t-${Date.now().toString(36)}`,
      sessionId,
      goal: promptText(userMsg),
      root: info.root,
      modelId: info.modelId,
      startedAt: Date.now(),
      endedAt: null,
      state: "thinking",
      step: null,
      filesChanged: [],
      grants: [],
      error: null,
      waitingFor: null,
      checkpointId: null,
      checkpointKey: null,
      checkpoints: [],
      tools: [],
      role: info.role ?? null,
    };
    useTaskStore.getState().set(task);
    track("agent_run", { mode: usePlanStore.getState().mode, role: info.role ?? "none" });
    return task;
  }
  useTaskStore.getState().patch(sessionId, {
    state: pauseGates.has(sessionId) ? "paused" : "thinking",
    endedAt: null,
    error: null,
  });
  return getTask(sessionId) ?? cur;
}

/**
 * The transport's hook before each model request: tracks the task, queues a
 * new task while its project is at the concurrency limit, and holds a paused
 * one. Stop (the abort signal) ends any wait.
 */
export async function startRequest(
  sessionId: string,
  messages: UIMessage[],
  info: { modelId: string; root: string | null; maxActive: number; role?: string | null },
  signal?: AbortSignal,
): Promise<void> {
  const isNew = messages[messages.length - 1]?.role === "user" || !getTask(sessionId);
  const task = beginRequest(sessionId, messages, info);
  if (isNew) await acquireSlot(task, info.maxActive, signal);
  await waitIfPaused(sessionId, signal);
}

// ---- concurrency ------------------------------------------------------------

const projectKey = (root: string | null) =>
  (root ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** Tasks (other than `sessionId`'s) holding a slot in `root`'s project. */
function runningIn(root: string | null, sessionId: string): TaskRun[] {
  const key = projectKey(root);
  return Object.values(useTaskStore.getState().bySession).filter(
    (t) =>
      t.sessionId !== sessionId &&
      t.state !== "queued" &&
      isTaskActive(t) &&
      projectKey(t.root) === key,
  );
}

/** Resolves on the next task-store change, or rejects when `signal` aborts. */
function nextTaskChange(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const unsub = useTaskStore.subscribe(() => {
      unsub();
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
    const onAbort = () => {
      unsub();
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError(): Error {
  return new DOMException("Stopped by user", "AbortError");
}

/** Who a queued task waits for, by chat title (set by the chat runtime). */
let describeSession: (sessionId: string) => string = (id) => id;
export function setSessionDescriber(fn: (sessionId: string) => string): void {
  describeSession = fn;
}

/** Called once when a task starts waiting, so the user hears about it. */
let onQueued: (task: TaskRun, reason: string) => void = () => {};
export function setQueuedListener(fn: (task: TaskRun, reason: string) => void): void {
  onQueued = fn;
}

async function acquireSlot(task: TaskRun, maxActive: number, signal?: AbortSignal) {
  let announced = false;
  for (;;) {
    // Stop (or deleting the chat) ends the wait even without an abort signal.
    if (!isTaskActive(getTask(task.sessionId))) throw abortError();
    const others = runningIn(task.root, task.sessionId);
    if (others.length < Math.max(1, maxActive)) break;
    const waitingFor = describeSession(others[0].sessionId);
    if (getTask(task.sessionId)?.state !== "queued")
      useTaskStore.getState().patch(task.sessionId, { state: "queued", waitingFor });
    if (!announced) {
      announced = true;
      onQueued(task, `Another agent task is running in this project (“${waitingFor}”).`);
    }
    await nextTaskChange(signal);
  }
  // Same tick as the check, so two queued tasks cannot both take one slot.
  useTaskStore.getState().patch(task.sessionId, { state: "thinking", waitingFor: null });
}

/**
 * A running task owns the files it changed. Another task about to write one
 * of them waits until the owner settles (only possible with a limit above 1,
 * or between a plan's agents).
 */
async function waitForFiles(task: TaskRun, paths: string[], signal?: AbortSignal) {
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  const wanted = new Set(paths.map(norm));
  // The chat that runs the plan waits for its agents, so they don't wait for it.
  const parent = boardOfChild(task.sessionId)?.board.session;
  let announced = false;
  for (;;) {
    if (!isTaskActive(getTask(task.sessionId))) throw abortError();
    const owner = runningIn(task.root, task.sessionId).find(
      (t) => t.sessionId !== parent && t.filesChanged.some((f) => wanted.has(norm(f))),
    );
    if (!owner) break;
    const waitingFor = describeSession(owner.sessionId);
    const prev = getTask(task.sessionId)?.state ?? "tool";
    useTaskStore.getState().patch(task.sessionId, { state: "queued", waitingFor });
    if (!announced) {
      announced = true;
      onQueued(task, `“${waitingFor}” is changing the same files; this task waits until it finishes.`);
    }
    try {
      await nextTaskChange(signal);
    } finally {
      if (getTask(task.sessionId)?.state === "queued")
        useTaskStore.getState().patch(task.sessionId, { state: prev, waitingFor: null });
    }
  }
}

/** Another chat's task that changed `path` in this app session, if any. */
export function otherTaskChanged(sessionId: string | null, path: string): TaskRun | undefined {
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  const want = norm(path);
  return Object.values(useTaskStore.getState().bySession).find(
    (t) => t.sessionId !== sessionId && t.filesChanged.some((f) => norm(f) === want),
  );
}

// ---- pause ------------------------------------------------------------------

const pauseGates = new Map<string, { promise: Promise<void>; release: () => void }>();

/** Holds the task before its next tool call or model request. */
export function pauseTask(sessionId: string): void {
  const t = getTask(sessionId);
  if (!t || !isTaskActive(t) || pauseGates.has(sessionId)) return;
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  pauseGates.set(sessionId, { promise, release });
  useTaskStore.getState().patch(sessionId, { state: "paused" });
}

export function resumeTask(sessionId: string): void {
  const gate = pauseGates.get(sessionId);
  if (!gate) return;
  pauseGates.delete(sessionId);
  if (getTask(sessionId)?.state === "paused")
    useTaskStore.getState().patch(sessionId, { state: "thinking" });
  gate.release();
}

/** Lets waiters go without changing state; they see the abort and stop. */
export function releasePause(sessionId: string): void {
  pauseGates.get(sessionId)?.release();
  pauseGates.delete(sessionId);
}

export function isPaused(sessionId: string): boolean {
  return pauseGates.has(sessionId);
}

async function waitIfPaused(sessionId: string | null, signal?: AbortSignal) {
  const gate = sessionId ? pauseGates.get(sessionId) : undefined;
  if (gate) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(abortError());
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      void gate.promise.then(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      });
    });
  }
  if (signal?.aborted) throw abortError();
}

// ---- budget limits ---------------------------------------------------------

/** Tasks (by id) the user let go past a hard budget limit. */
const budgetOverrides = new Set<string>();

export function budgetOverridden(sessionId: string): boolean {
  const t = getTask(sessionId);
  return !!t && budgetOverrides.has(t.id);
}

/**
 * Pauses a task whose next model request a hard budget limit refused, until
 * the user resumes it (true: override the limit for this task; false: try
 * again as is). Null when there is no running task to hold. Stop rejects.
 */
export async function holdForBudget(
  sessionId: string,
  reason: string,
  signal?: AbortSignal,
): Promise<boolean | null> {
  const t = getTask(sessionId);
  if (!t || !isTaskActive(t)) return null;
  pauseTask(sessionId);
  useTaskStore.getState().patch(sessionId, { budgetHold: reason || "Budget limit reached." });
  try {
    await waitIfPaused(sessionId, signal);
  } finally {
    useTaskStore.getState().patch(sessionId, { budgetHold: null });
  }
  return budgetOverrides.has(t.id);
}

/** Lets this task go past hard budget limits, and resumes it. */
export function overrideBudget(sessionId: string): void {
  const t = getTask(sessionId);
  if (!t) return;
  budgetOverrides.add(t.id);
  resumeTask(sessionId);
}

const resumes = new Set<string>();

/** The next user message in `sessionId` resumes its task instead of starting one. */
export function markResuming(sessionId: string): void {
  resumes.add(sessionId);
}

export function cancelResuming(sessionId: string): void {
  resumes.delete(sessionId);
}

/** Called when a request's stream ends, however it ended. */
export function finishRequest(
  sessionId: string,
  messages: UIMessage[],
  how: { isAbort: boolean; isError: boolean; error?: string | null },
): void {
  const cur = getTask(sessionId);
  if (!cur || !isTaskActive(cur)) return;
  let state: TaskState;
  if (how.isAbort) state = "stopped";
  else if (how.isError) state = "failed";
  else if (hasPendingApproval(messages)) state = "awaiting-approval";
  else state = "done";
  const ended = state !== "awaiting-approval";
  if (ended) releasePause(sessionId);
  useTaskStore.getState().patch(sessionId, {
    state,
    endedAt: ended ? Date.now() : null,
    ...(how.isError ? { error: how.error ?? cur.error } : {}),
  });
}

export function markTaskFailed(sessionId: string, error: string): void {
  const cur = getTask(sessionId);
  if (!cur || !isTaskActive(cur)) return;
  releasePause(sessionId);
  useTaskStore
    .getState()
    .patch(sessionId, { state: "failed", error, endedAt: Date.now() });
}

export function markTaskStopped(sessionId: string): void {
  const cur = getTask(sessionId);
  if (!cur || !isTaskActive(cur)) return;
  useTaskStore
    .getState()
    .patch(sessionId, { state: "stopped", endedAt: Date.now() });
}

export function noteFileChanged(sessionId: string | null, path: string): void {
  const cur = getTask(sessionId);
  if (!cur || cur.filesChanged.includes(path)) return;
  useTaskStore
    .getState()
    .patch(cur.sessionId, { filesChanged: [...cur.filesChanged, path] });
}

/**
 * Wraps every tool's `execute` so the task shows which tool runs and records
 * the files written. Approval checks stay with the tool definitions.
 */
/** While a firmware project is open, WiFi passwords and tokens in a tool's result never reach the model. */
async function withoutSecrets(result: unknown): Promise<unknown> {
  if (!useEmbeddedStore.getState().project || result == null) return result;
  return embeddedAgent
    .redactModel(result)
    .catch(() => ({ error: "Withheld: the result could not be checked for secrets." }));
}

export function trackTools(tools: ToolSet, getSessionId: () => string | null): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    const execute = t.execute;
    if (!execute) {
      out[name] = t;
      continue;
    }
    out[name] = {
      ...t,
      execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
        const sid = getSessionId();
        const store = useTaskStore.getState();
        await waitIfPaused(sid, (options as { abortSignal?: AbortSignal } | undefined)?.abortSignal);
        const label = toolLabel(name, input);
        if (sid && isTaskActive(getTask(sid)))
          store.patch(sid, { state: "tool", step: label });
        let ok = false;
        let exit: number | null | undefined;
        const started = Date.now();
        const callId = (options as { toolCallId?: string } | undefined)?.toolCallId;
        try {
          const result = await (execute as (i: unknown, o: unknown) => unknown)(
            input,
            options,
          );
          const path = (result as { path?: unknown; error?: unknown } | null)
            ?.path;
          if (
            FILE_WRITE_TOOLS.has(name) &&
            typeof path === "string" &&
            !(result as { error?: unknown }).error &&
            !(result as { queued_for_plan_review?: unknown })
              .queued_for_plan_review
          )
            noteFileChanged(sid, path);
          ok = !(result as { error?: unknown } | null)?.error;
          exit = (result as { exit_code?: number | null } | null)?.exit_code;
          return await withTeamNews(sid, await withoutSecrets(result));
        } finally {
          const t = sid ? getTask(sid) : undefined;
          if (t && isTaskActive(t))
            store.patch(t.sessionId, {
              ...(t.state === "tool" ? { state: "thinking" as const } : {}),
              tools: [
                ...t.tools,
                { name, label, ok, exit, ms: Date.now() - started, callId },
              ].slice(-MAX_TOOL_RUNS),
            });
        }
      },
    } as typeof t;
  }
  return out;
}
