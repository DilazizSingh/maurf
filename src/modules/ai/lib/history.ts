import { getToolName, isToolUIPart, type UIMessage } from "ai";
import { chats } from "../store/chatStore";
import { getTask, type TaskRun, type TaskState, useTaskStore } from "../store/taskStore";
import type { ModelStamp } from "./modelOptions";
import { modelOf } from "./modelSwitch";
import type { HistoryEntryInput, HistoryEvent } from "./native";
import { native } from "./native";

/** States worth a history record; a later one for the same task replaces it. */
const RECORDED: ReadonlySet<TaskState> = new Set([
  "done",
  "failed",
  "stopped",
  "awaiting-approval",
]);
const EDITS: ReadonlySet<string> = new Set(["edit", "multi_edit", "write_file"]);
const MAX_STRING = 300;
const MAX_JSON = 1500;

/** JSON with every long string cut, so a file read is not kept whole. */
function compactJson(value: unknown): string {
  if (value === undefined) return "";
  try {
    const s = JSON.stringify(value, (_k, v) =>
      typeof v === "string" && v.length > MAX_STRING
        ? `${v.slice(0, MAX_STRING)}…(${v.length} chars)`
        : v,
    );
    return s.length > MAX_JSON ? `${s.slice(0, MAX_JSON)}…` : s;
  } catch {
    return "";
  }
}

export function historyId(t: TaskRun): string {
  return `${t.sessionId}_${t.id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 200);
}

/**
 * The task's log from its chat: what the agent wrote and every tool call
 * (input, result, approval, exit code, duration), from the message that
 * started the task to the end. Rust redacts and caps it before writing.
 */
export function buildHistoryEntry(t: TaskRun, messages: UIMessage[]): HistoryEntryInput {
  const start = messages.findIndex((m) => m.id === t.id);
  const timing = new Map(t.tools.filter((r) => r.callId).map((r) => [r.callId, r]));
  const events: HistoryEvent[] = [];
  let outcome: string | null = null;
  let changedBy: ModelStamp | null = null;
  for (const m of start === -1 ? [] : messages.slice(start + 1)) {
    if (m.role !== "assistant") continue;
    let model = modelOf(m);
    for (const p of m.parts) {
      if (p.type === "data-model") model = p.data as ModelStamp;
      if (p.type === "text") {
        if (!p.text.trim()) continue;
        events.push({ kind: "text", text: p.text });
        outcome = p.text;
        continue;
      }
      if (!isToolUIPart(p)) continue;
      const out = p.state === "output-available" ? (p.output as Record<string, unknown> | null) : null;
      const failed = !!out && typeof out === "object" && !!out.error;
      if (out && !failed && EDITS.has(getToolName(p))) changedBy = model;
      const approved = (p.approval as { approved?: boolean } | undefined)?.approved;
      const exit = out && typeof out === "object" ? out.exit_code : undefined;
      events.push({
        kind: "tool",
        name: getToolName(p),
        args: compactJson(p.input),
        result:
          p.state === "output-error"
            ? p.errorText
            : p.state === "output-denied"
              ? "Rejected by the user"
              : p.state === "approval-requested"
                ? "Waiting for approval"
                : compactJson(out ?? undefined),
        ok: p.state === "output-available" && !failed,
        ms: timing.get(p.toolCallId)?.ms,
        approval: approved === undefined ? undefined : approved ? "approved" : "rejected",
        exit_code: typeof exit === "number" ? exit : undefined,
      });
    }
  }
  return {
    id: historyId(t),
    session: t.sessionId,
    goal: t.goal,
    model_id: t.modelId,
    role: t.role ?? null,
    root: t.root,
    started_at: t.startedAt,
    ended_at: t.endedAt,
    state: t.state,
    error: t.error,
    outcome,
    events,
    files_changed: t.filesChanged,
    checkpoints: t.checkpoints,
    changed_by: changedBy,
  };
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function record(sessionId: string): void {
  const t = getTask(sessionId);
  const chat = chats.get(sessionId);
  if (!t || !chat || !RECORDED.has(t.state)) return;
  void native.historySave(buildHistoryEntry(t, chat.messages)).catch(() => {});
}

let watching = false;

/** Writes a history record each time a task settles (or stops to ask). */
export function watchHistory(): void {
  if (watching) return;
  watching = true;
  let prev = useTaskStore.getState().bySession;
  useTaskStore.subscribe((s) => {
    for (const [id, t] of Object.entries(s.bySession)) {
      const before = prev[id];
      // No `before`: loaded from disk, already recorded when it ran.
      if (!before || t === before || !RECORDED.has(t.state)) continue;
      if (before?.state === t.state && before.id === t.id) continue;
      // Let the stream's last message land in the chat first.
      clearTimeout(timers.get(id));
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          record(id);
        }, 500),
      );
    }
    prev = s.bySession;
  });
}
