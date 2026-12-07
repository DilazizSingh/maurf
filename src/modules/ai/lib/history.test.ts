import type { UIMessage } from "@ai-sdk/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("./native", () => ({ native: { historySave: vi.fn(async () => undefined) } }));
vi.mock("../store/chatStore", () => ({ chats: new Map() }));

import type { TaskRun } from "../store/taskStore";
import { buildHistoryEntry, historyId } from "./history";

const task: TaskRun = {
  id: "u1",
  sessionId: "s-1",
  goal: "fix the bug",
  root: "/p",
  modelId: "m",
  startedAt: 1,
  endedAt: 5,
  state: "done",
  step: null,
  filesChanged: ["/p/a.ts"],
  grants: [],
  error: null,
  waitingFor: null,
  checkpointId: null,
  checkpointKey: null,
  checkpoints: ["c1"],
  tools: [{ name: "bash_run", label: "Running ls", ok: true, ms: 42, callId: "t2" }],
  role: "backend",
};

const messages = [
  { id: "old", role: "user", parts: [{ type: "text", text: "earlier task" }] },
  { id: "a0", role: "assistant", parts: [{ type: "text", text: "not this task" }] },
  { id: "u1", role: "user", parts: [{ type: "text", text: "fix the bug" }] },
  {
    id: "a1",
    role: "assistant",
    parts: [
      { type: "text", text: "Looking." },
      { type: "tool-read_file", toolCallId: "t1", state: "output-available", input: { path: "a.ts" }, output: { content: "x".repeat(5000) } },
      {
        type: "tool-bash_run",
        toolCallId: "t2",
        state: "output-available",
        input: { command: "ls" },
        output: { stdout: "a.ts", exit_code: 0 },
        approval: { id: "ap1", approved: true },
      },
      { type: "tool-write_file", toolCallId: "t3", state: "output-denied", input: { path: "b.ts" }, approval: { id: "ap2", approved: false } },
      { type: "tool-edit", toolCallId: "t4", state: "output-error", input: { path: "c.ts" }, errorText: "boom" },
      { type: "text", text: "Fixed it." },
    ],
  },
] as unknown as UIMessage[];

describe("buildHistoryEntry", () => {
  it("logs this task's text and tool calls with approvals, exit codes and timings", () => {
    const e = buildHistoryEntry(task, messages);
    expect(e.id).toBe("s-1_u1");
    expect(e.role).toBe("backend");
    expect(e.outcome).toBe("Fixed it.");
    expect(e.files_changed).toEqual(["/p/a.ts"]);
    expect(e.checkpoints).toEqual(["c1"]);
    expect(e.events.map((v) => v.kind === "text" ? v.text : v.name)).toEqual([
      "Looking.",
      "read_file",
      "bash_run",
      "write_file",
      "edit",
      "Fixed it.",
    ]);
    const [, read, bash, write, edit] = e.events;
    expect(read.result?.length).toBeLessThan(400);
    expect(bash).toMatchObject({ ok: true, ms: 42, approval: "approved", exit_code: 0 });
    expect(write).toMatchObject({ ok: false, approval: "rejected", result: "Rejected by the user" });
    expect(edit).toMatchObject({ ok: false, result: "boom" });
  });

  it("names the model that made the last change, not the one that ended the task", () => {
    const stamp = (id: string) => ({ id, label: id, provider: "openai" });
    const edit = (state: string) => ({ type: "tool-edit", toolCallId: state, state, input: {}, output: {} });
    const reply = {
      id: "a1",
      role: "assistant",
      metadata: { model: stamp("planner") },
      parts: [
        { type: "data-model", data: stamp("coder") },
        edit("output-available"),
        { type: "data-model", data: stamp("checker") },
        edit("output-error"),
      ],
    };
    const prompt = { id: "u1", role: "user", parts: [] };
    const by = (parts: unknown[]) =>
      buildHistoryEntry(task, [prompt, { ...reply, parts }] as unknown as UIMessage[]).changed_by;
    expect(by(reply.parts)?.id).toBe("coder");
    expect(by([edit("output-available")])?.id).toBe("planner");
    expect(by([edit("output-denied")])).toBeNull();
  });

  it("makes ids safe for the Rust store", () => {
    expect(historyId({ ...task, sessionId: "s/../x", id: "a b" })).toBe("s____x_a_b");
  });
});
