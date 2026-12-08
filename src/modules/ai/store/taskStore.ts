import { create } from "zustand";

/**
 * One agent task per chat session: the run a user prompt starts, through its
 * tool calls, approvals and automatic continuations, until it settles.
 */
export type TaskState =
  | "queued"
  | "thinking"
  | "tool"
  | "awaiting-approval"
  | "paused"
  | "failed"
  | "done"
  | "stopped"
  | "interrupted";

export type TaskRun = {
  /** Id of the user message that started the task. */
  id: string;
  sessionId: string;
  goal: string;
  /** Workspace root when the task started; the unit of the concurrency limit. */
  root: string | null;
  modelId: string;
  startedAt: number;
  endedAt: number | null;
  state: TaskState;
  /** Label of the tool running now (or the last one). */
  step: string | null;
  /** Files the agent's file tools wrote, in first-write order. */
  filesChanged: string[];
  /** Risk kinds the user approved for the rest of this task. */
  grants: string[];
  error: string | null;
  /** Why it is queued: the chat it waits for. */
  waitingFor: string | null;
  /** The checkpoint this step's writes are recorded into, and the step it is for. */
  checkpointId: string | null;
  checkpointKey: string | null;
  /** Every checkpoint this task recorded, oldest first. */
  checkpoints: string[];
  /** What ran, for the saved task state (no outputs). */
  tools: ToolRun[];
  /** Specialist role acting in this task (agent_roles.rs), if any. */
  role?: string | null;
  /** Why the task is paused at a hard budget limit (usage.rs). */
  budgetHold?: string | null;
  /** Its next request waits for the provider's limits: seconds, 0 for its turn. */
  providerWait?: { label: string; seconds: number } | null;
  /** What its model requests cost so far, as Rust priced them. */
  spent?: { cost: number; unpriced: boolean; tokens: number };
};

export type ToolRun = {
  name: string;
  label: string;
  ok: boolean;
  /** A command's exit code. */
  exit?: number | null;
  /** How long it ran, and which call it was (joins the chat's tool part). */
  ms?: number;
  callId?: string;
};

export const ACTIVE_STATES: ReadonlySet<TaskState> = new Set([
  "queued",
  "thinking",
  "tool",
  "awaiting-approval",
  "paused",
]);

export function isTaskActive(t: TaskRun | undefined | null): boolean {
  return !!t && ACTIVE_STATES.has(t.state);
}

type TaskStore = {
  bySession: Record<string, TaskRun>;
  set: (task: TaskRun) => void;
  patch: (sessionId: string, patch: Partial<TaskRun>) => void;
  remove: (sessionId: string) => void;
};

export const useTaskStore = create<TaskStore>((set) => ({
  bySession: {},
  set: (task) =>
    set((s) => ({ bySession: { ...s.bySession, [task.sessionId]: task } })),
  patch: (sessionId, patch) =>
    set((s) => {
      const cur = s.bySession[sessionId];
      if (!cur) return s;
      return { bySession: { ...s.bySession, [sessionId]: { ...cur, ...patch } } };
    }),
  remove: (sessionId) =>
    set((s) => {
      if (!s.bySession[sessionId]) return s;
      const next = { ...s.bySession };
      delete next[sessionId];
      return { bySession: next };
    }),
}));

export function getTask(sessionId: string | null): TaskRun | undefined {
  return sessionId ? useTaskStore.getState().bySession[sessionId] : undefined;
}

/** Ended tasks keep their end time; active ones count up to now. */
export function taskElapsedMs(t: TaskRun, now: number): number {
  return Math.max(0, (t.endedAt ?? now) - t.startedAt);
}
