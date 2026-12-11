import { describe, expect, it } from "vitest";
import type { Agent } from "@/modules/agents/model";
import type { AgentSessionRecord } from "./api";
import { sessionStatus } from "./status";

const record = (
  patch: Partial<AgentSessionRecord> = {},
): AgentSessionRecord => ({
  id: "s",
  agent: "claude",
  command: "claude",
  cwd: "/work",
  paneId: 1,
  startedAt: 0,
  endedAt: null,
  updatedAt: 0,
  status: "running",
  exitCode: null,
  agentSessionId: null,
  transcriptPath: null,
  ...patch,
});

const live = (patch: Partial<Agent>): Agent => ({
  ptyId: 3,
  paneId: 1,
  agent: "claude",
  state: "working",
  waitingReason: null,
  sessionId: null,
  transcriptPath: null,
  cwd: null,
  lastMessage: null,
  lastPrompt: null,
  currentTool: null,
  runningTools: {},
  subagents: {},
  pendingPermissions: [],
  turn: 1,
  provenance: "hook",
  startedAt: 0,
  updatedAt: 0,
  stateSince: 0,
  attentionSince: null,
  ...patch,
});

describe("sessionStatus", () => {
  it("names the tool a working agent runs", () => {
    const tool = { id: "t", name: "Bash", inputPreview: "ls", startedAt: 0 };
    expect(sessionStatus(record(), live({ currentTool: tool }))).toEqual({
      label: "Running Bash",
      tone: "busy",
      running: true,
    });
  });

  it("flags approvals and input as needing the user", () => {
    expect(
      sessionStatus(record(), live({ state: "needs-approval" })).tone,
    ).toBe("attention");
    expect(sessionStatus(record(), live({ state: "needs-input" })).label).toBe(
      "Waiting for input",
    );
  });

  it("lets the recorded end win over a stale live entry", () => {
    const failed = record({ status: "failed", exitCode: 137 });
    expect(sessionStatus(failed, live({ state: "working" }))).toEqual({
      label: "Failed (exit 137)",
      tone: "danger",
      running: false,
    });
    expect(
      sessionStatus(record({ status: "app-closed" }), undefined).label,
    ).toBe("Ended when Maurf closed");
  });

  it("falls back to the record before the agent reports in", () => {
    expect(sessionStatus(record({ status: "starting" }), undefined)).toEqual({
      label: "Starting",
      tone: "busy",
      running: false,
    });
  });
});
