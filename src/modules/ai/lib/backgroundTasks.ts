import { toast } from "sonner";
import { showAgentToast } from "@/modules/agents/components/AgentToast";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { boardOfChild } from "../store/boardStore";
import { useChatStore } from "../store/chatStore";
import { getTask, type TaskRun } from "../store/taskStore";

const AGENT = "Maurf";

export function sessionTitle(sessionId: string): string {
  const s = useChatStore.getState().sessions.find((x) => x.id === sessionId);
  return s?.title && s.title !== "New chat" ? s.title : "Agent task";
}

/** Shows `sessionId`'s conversation in the docked panel. */
export function openSession(sessionId: string): void {
  const store = useChatStore.getState();
  store.switchSession(sessionId);
  store.setAiView("chat");
  store.openPanel();
}

/**
 * In-app toast (never an OS notification or a window) when a chat the user
 * is not looking at finishes, fails or needs approval. The visible chat is
 * covered by its own status and `LocalAgentNotificationsBridge`.
 */
export function notifyIfBackground(sessionId: string): void {
  if (useChatStore.getState().activeSessionId === sessionId) return;
  if (!usePreferencesStore.getState().agentNotifications) return;
  const task = getTask(sessionId);
  if (!task) return;
  const what = SETTLED[task.state];
  if (!what) return;
  // The plan calls the user itself when it ends or can't go on.
  if (task.state !== "awaiting-approval" && boardOfChild(sessionId)?.subtask.state === "running") return;
  showAgentToast({
    agent: AGENT,
    title: `“${sessionTitle(sessionId)}” ${what}`,
    body: task.state === "failed" ? (task.error ?? undefined) : task.goal || undefined,
    onActivate: () => openSession(sessionId),
  });
}

const SETTLED: Partial<Record<TaskRun["state"], string>> = {
  done: "finished",
  failed: "failed",
  "awaiting-approval": "needs your approval",
};

export function notifyQueued(task: TaskRun, reason: string): void {
  showAgentToast({
    agent: AGENT,
    title: "Task queued",
    body: reason,
    onActivate: () => openSession(task.sessionId),
  });
}

/**
 * The note after Stop: what the task had changed, and the ways back. Files are
 * written whole (atomically), so none is left half-written.
 */
export function notifyStopped(sessionId: string): void {
  const task = getTask(sessionId);
  if (!task) return;
  const n = task.filesChanged.length;
  const names = task.filesChanged
    .slice(0, 3)
    .map((p) => p.split(/[\\/]/).pop())
    .join(", ");
  toast(`Stopped “${sessionTitle(sessionId)}”`, {
    id: `task-stopped:${sessionId}`,
    description:
      n === 0
        ? "No files were changed."
        : `Changed ${n} file${n === 1 ? "" : "s"} (${names}${n > 3 ? ", …" : ""}). Resume to continue, or restore a checkpoint to undo.`,
  });
}
