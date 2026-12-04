import { useChatStore } from "../store/chatStore";
import {
  ACTIVE_STATES,
  getTask,
  isTaskActive,
  type TaskRun,
  type TaskState,
  useTaskStore,
} from "../store/taskStore";
import { useTodosStore } from "../store/todoStore";
import { type FileDrift, native, type TaskRecord } from "./native";
import type { Todo } from "./todos";

/** States a task can be resumed from. */
export const RESUMABLE: ReadonlySet<TaskState> = new Set([
  "stopped",
  "failed",
  "interrupted",
]);

const KNOWN: ReadonlySet<string> = new Set([
  ...ACTIVE_STATES,
  "failed",
  "done",
  "stopped",
  "interrupted",
]);

export function toRecord(t: TaskRun, plan: Todo[]): TaskRecord {
  return {
    id: t.id,
    goal: t.goal,
    root: t.root,
    model_id: t.modelId,
    started_at: t.startedAt,
    // While it runs, "last seen": an interrupted task's elapsed time ends there.
    ended_at: t.endedAt ?? Date.now(),
    state: t.state,
    step: t.step,
    error: t.error,
    files_changed: t.filesChanged,
    checkpoints: t.checkpoints,
    plan: plan.map(({ title, status }) => ({ title, status })),
    tools: t.tools,
  };
}

/** A saved task, as loaded in a new app session: nothing runs any more. */
export function fromRecord(sessionId: string, r: TaskRecord): TaskRun {
  const saved = (KNOWN.has(r.state) ? r.state : "interrupted") as TaskState;
  // A task waiting on approval still waits (its card is in the chat).
  const state: TaskState =
    saved === "awaiting-approval"
      ? saved
      : ACTIVE_STATES.has(saved)
        ? "interrupted"
        : saved;
  return {
    id: r.id,
    sessionId,
    goal: r.goal,
    root: r.root,
    modelId: r.model_id,
    startedAt: r.started_at,
    endedAt: state === "awaiting-approval" ? null : (r.ended_at ?? r.started_at),
    state,
    step: r.step,
    filesChanged: r.files_changed,
    grants: [],
    error: r.error,
    waitingFor: null,
    checkpointId: r.checkpoints[r.checkpoints.length - 1] ?? null,
    // The next write opens a fresh checkpoint.
    checkpointKey: null,
    checkpoints: r.checkpoints,
    tools: r.tools,
  };
}

// ---- saving -----------------------------------------------------------------

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const chains = new Map<string, Promise<void>>();
/** Sessions whose next store change is a load from disk, not news to save. */
const loaded = new Set<string>();
const loading = new Set<string>();

/** Saves run in order per chat, so an older one never lands last. */
function enqueueSave(sessionId: string): Promise<void> {
  const next = (chains.get(sessionId) ?? Promise.resolve())
    .then(() => {
      const t = getTask(sessionId);
      if (!t) return;
      const plan = useTodosStore.getState().bySession[sessionId] ?? [];
      return native.taskSave(sessionId, toRecord(t, plan));
    })
    .catch(() => {});
  chains.set(sessionId, next);
  return next;
}

/** Running tasks save at most once a second; settled ones at once. */
function scheduleSave(sessionId: string, delay: number): void {
  const pending = timers.get(sessionId);
  if (pending && delay > 0) return;
  if (pending) clearTimeout(pending);
  timers.set(
    sessionId,
    setTimeout(() => {
      timers.delete(sessionId);
      void enqueueSave(sessionId);
    }, delay),
  );
}

/** Loads the open chat's saved task if this app session has none for it. */
async function hydrateTask(sessionId: string): Promise<void> {
  if (getTask(sessionId) || loading.has(sessionId)) return;
  loading.add(sessionId);
  try {
    const rec = await Promise.resolve()
      .then(() => native.taskLoad(sessionId))
      .catch(() => null);
    if (!rec || getTask(sessionId)) return;
    if (!useChatStore.getState().sessions.some((s) => s.id === sessionId)) return;
    loaded.add(sessionId);
    useTaskStore.getState().set(fromRecord(sessionId, rec));
  } finally {
    loading.delete(sessionId);
  }
}

let watching = false;

/** Keeps every task's state on disk, and brings it back when its chat opens. */
export function watchTaskPersistence(): void {
  if (watching) return;
  watching = true;
  let prev = useTaskStore.getState().bySession;
  useTaskStore.subscribe((s) => {
    for (const [id, t] of Object.entries(s.bySession)) {
      if (t === prev[id]) continue;
      // Saving a just-loaded task would re-fingerprint its files and hide
      // changes made while it was stopped.
      if (loaded.delete(id)) continue;
      scheduleSave(id, isTaskActive(t) && t.state !== "awaiting-approval" ? 1000 : 0);
    }
    prev = s.bySession;
  });
  const open = (id: string | null) => {
    if (id) void hydrateTask(id);
  };
  open(useChatStore.getState().activeSessionId);
  useChatStore.subscribe((s, p) => {
    if (s.activeSessionId !== p.activeSessionId) open(s.activeSessionId);
  });
}

// ---- resuming -----------------------------------------------------------------

/** Files changed by someone else since the task last saved (after the stop). */
export async function checkBeforeResume(sessionId: string): Promise<FileDrift[]> {
  await chains.get(sessionId);
  return native.taskCheck(sessionId);
}

const MAX_LISTED = 30;

function bullets(items: string[]): string {
  const shown = items.slice(0, MAX_LISTED).map((s) => `- ${s}`);
  if (items.length > MAX_LISTED) shown.push(`- …and ${items.length - MAX_LISTED} more`);
  return shown.join("\n");
}

/** The message that carries a task on from its last completed step. */
export function resumePrompt(t: TaskRun, plan: Todo[], drift: FileDrift[]): string {
  const how =
    t.state === "failed"
      ? `failed${t.error ? ` (${t.error})` : ""}`
      : t.state === "stopped"
        ? "was stopped"
        : "was interrupted (the app closed)";
  const out = [`Resume the task that ${how}.`];
  if (t.goal) out.push(`Goal: ${t.goal}`);
  const done = plan.filter((s) => s.status === "completed").map((s) => s.title);
  const left = plan.filter((s) => s.status !== "completed").map((s) => s.title);
  if (done.length) out.push(`Completed steps:\n${bullets(done)}`);
  if (left.length) out.push(`Remaining steps:\n${bullets(left)}`);
  if (t.filesChanged.length)
    out.push(`Files this task already changed:\n${bullets(t.filesChanged)}`);
  const recent = t.tools.slice(-5).map((r) => `${r.label}${r.ok ? "" : " (failed)"}`);
  if (recent.length) out.push(`Last actions:\n${bullets(recent)}`);
  if (drift.length)
    out.push(
      `Changed outside this task since it stopped. Re-read them and keep those changes:\n${bullets(
        drift.map((d) => `${d.path} (${d.change})`),
      )}`,
    );
  out.push(
    "Continue from the last completed step. Do not redo finished work, and re-read a file before editing it.",
  );
  return out.join("\n\n");
}
