import type { Agent } from "@/modules/agents/model";
import type { AgentSessionRecord } from "./api";

export type StatusTone = "busy" | "attention" | "ok" | "danger" | "muted";

export type SessionStatusView = {
  label: string;
  tone: StatusTone;
  /** The agent process runs, so Interrupt means something. */
  running: boolean;
};

/**
 * What the panel says about a session: the live agent model (hooks and shell
 * signals) while it runs, the backend's record once it ended.
 */
export function sessionStatus(
  record: AgentSessionRecord,
  live: Agent | undefined,
): SessionStatusView {
  switch (record.status) {
    case "exited":
      return { label: "Exited", tone: "muted", running: false };
    case "failed":
      return {
        label:
          record.exitCode === null
            ? "Failed"
            : `Failed (exit ${record.exitCode})`,
        tone: "danger",
        running: false,
      };
    case "stopped":
      return { label: "Stopped", tone: "muted", running: false };
    case "app-closed":
      return {
        label: "Ended when Maurf closed",
        tone: "muted",
        running: false,
      };
    case "starting":
    case "running":
      break;
  }
  if (!live || live.state === "exited") {
    return record.status === "starting"
      ? { label: "Starting", tone: "busy", running: false }
      : { label: "Running", tone: "busy", running: true };
  }
  switch (live.state) {
    case "starting":
      return { label: "Starting", tone: "busy", running: true };
    case "working":
      return {
        label: live.currentTool
          ? `Running ${live.currentTool.name}`
          : "Working",
        tone: "busy",
        running: true,
      };
    case "needs-approval":
      return { label: "Needs approval", tone: "attention", running: true };
    case "needs-input":
      return { label: "Waiting for input", tone: "attention", running: true };
    case "done":
      return { label: "Turn complete", tone: "ok", running: true };
    case "error":
      return { label: "Turn failed", tone: "danger", running: true };
    case "idle":
      return { label: "Ready", tone: "ok", running: true };
  }
}
