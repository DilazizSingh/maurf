import type { Subtask, SubtaskState } from "../../lib/native";
import type { TaskRun } from "../../store/taskStore";

/** What an agent is doing, in the words of Mission Control. */
export type AgentStatus =
  | "idle"
  | "working"
  | "approval"
  | "paused"
  | "blocked"
  | "failed"
  | "done";

/** Text in these tokens passes WCAG AA on every surface (design/contrast.mjs);
 *  the label always goes with the color. */
export const STATUS: Record<
  AgentStatus,
  { label: string; text: string; dot: string }
> = {
  idle: {
    label: "Idle",
    text: "text-muted-foreground",
    dot: "bg-muted-foreground/60",
  },
  working: { label: "Working", text: "text-info", dot: "bg-info" },
  approval: {
    label: "Waiting for approval",
    text: "text-attention",
    dot: "bg-attention maurf-attention-pulse",
  },
  paused: { label: "Paused", text: "text-warning", dot: "bg-warning" },
  blocked: { label: "Blocked", text: "text-warning", dot: "bg-warning" },
  failed: { label: "Failed", text: "text-destructive", dot: "bg-destructive" },
  done: { label: "Done", text: "text-success", dot: "bg-success" },
};

/** A subtask's agent: the plan says where it is, its chat's task what it does now. */
export function subtaskStatus(
  s: Pick<Subtask, "state">,
  task: Pick<TaskRun, "state"> | undefined,
): AgentStatus {
  switch (s.state) {
    case "running":
      if (task?.state === "awaiting-approval") return "approval";
      if (task?.state === "paused") return "paused";
      return "working";
    case "blocked":
      return "blocked";
    case "failed":
    case "cancelled":
      return "failed";
    case "done":
    case "skipped":
      return "done";
    default:
      return "idle";
  }
}

/** The orchestrator: its chat's task alone. Done or stopped, it waits for the user. */
export function chatStatus(
  task: Pick<TaskRun, "state"> | undefined,
): AgentStatus {
  switch (task?.state) {
    case "awaiting-approval":
      return "approval";
    case "paused":
      return "paused";
    case "queued":
    case "thinking":
    case "tool":
      return "working";
    case "failed":
    case "interrupted":
      return "failed";
    default:
      return "idle";
  }
}

/** Where a subtask's state differs from its column's name. */
const OWN_LABEL: Partial<Record<SubtaskState, string>> = {
  proposed: "Needs your OK",
  pending: "Queued",
  skipped: "Skipped",
  cancelled: "Stopped",
};

export const subtaskLabel = (s: Pick<Subtask, "state">, status: AgentStatus) =>
  status === "idle" || status === "done" || status === "failed"
    ? (OWN_LABEL[s.state] ?? STATUS[status].label)
    : STATUS[status].label;

export type Column = "queued" | "running" | "blocked" | "done" | "failed";

export const COLUMNS: { id: Column; label: string; empty: string }[] = [
  { id: "queued", label: "Queued", empty: "Nothing waiting" },
  { id: "running", label: "Running", empty: "No agent at work" },
  { id: "blocked", label: "Blocked", empty: "Nothing blocked" },
  { id: "done", label: "Done", empty: "Nothing finished yet" },
  { id: "failed", label: "Failed", empty: "No failures" },
];

export const COLUMN_OF: Record<SubtaskState, Column> = {
  proposed: "queued",
  pending: "queued",
  running: "running",
  blocked: "blocked",
  done: "done",
  skipped: "done",
  failed: "failed",
  cancelled: "failed",
};
