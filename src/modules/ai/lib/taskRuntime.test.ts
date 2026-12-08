import type { UIMessage } from "@ai-sdk/react";
import type { ToolSet } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bus = vi.hoisted(() => ({
  busClaim: vi.fn(async () => undefined),
  busInbox: vi.fn(async (): Promise<string | null> => null),
}));
vi.mock("./native", () => ({ native: { checkpointRecord: vi.fn(async () => undefined), ...bus } }));
import { useBoardStore } from "../store/boardStore";
import { getTask, useTaskStore } from "../store/taskStore";
const run = (tools: ToolSet, name: string, input: unknown, options: unknown = {}) => {
  const execute = tools[name]?.execute;
  if (!execute) throw new Error(`${name} has no execute`);
  return execute(input as never, options as never);
};

import {
  beginRequest,
  checkpointBeforeWrite,
  finishRequest,
  markTaskStopped,
  pauseTask,
  promptText,
  resumeTask,
  startRequest,
  trackTools,
} from "./taskRuntime";

const user = (id: string, text: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});
const assistant = (parts: unknown[]): UIMessage =>
  ({ id: "a1", role: "assistant", parts }) as UIMessage;

const info = { modelId: "m", root: "/p" };

describe("task runtime", () => {
  beforeEach(() => useTaskStore.setState({ bySession: {} }));

  it("starts a task on a user message and continues it otherwise", () => {
    const t = beginRequest("s", [user("u1", "fix the bug")], info);
    expect(t).toMatchObject({ id: "u1", goal: "fix the bug", state: "thinking" });
    useTaskStore.getState().patch("s", { filesChanged: ["/p/a"] });
    const again = beginRequest("s", [user("u1", "x"), assistant([])], info);
    expect(again.filesChanged).toEqual(["/p/a"]);
    const next = beginRequest("s", [user("u2", "next")], info);
    expect(next).toMatchObject({ id: "u2", filesChanged: [] });
  });

  it("settles to awaiting-approval, done, stopped or failed", () => {
    beginRequest("s", [user("u1", "go")], info);
    const waiting = [
      user("u1", "go"),
      assistant([{ type: "tool-edit", state: "approval-requested" }]),
    ];
    finishRequest("s", waiting, { isAbort: false, isError: false });
    expect(getTask("s")).toMatchObject({ state: "awaiting-approval", endedAt: null });
    beginRequest("s", waiting, info);
    finishRequest("s", [user("u1", "go")], { isAbort: false, isError: false });
    expect(getTask("s")?.state).toBe("done");
    expect(getTask("s")?.endedAt).not.toBeNull();
    beginRequest("s", [user("u2", "go")], info);
    finishRequest("s", [], { isAbort: true, isError: false });
    expect(getTask("s")?.state).toBe("stopped");
  });

  it("strips attached context blocks from the goal", () => {
    expect(
      promptText(user("u", '<file name="a.ts">secret body</file>\nrefactor a')),
    ).toBe("refactor a");
  });

  it("tracks the running tool and the files written", async () => {
    beginRequest("s", [user("u1", "go")], info);
    let seen = "";
    const tools = trackTools(
      {
        edit: {
          execute: async () => {
            seen = getTask("s")?.state ?? "";
            return { ok: true, path: "/p/a.ts" };
          },
        },
        write_file: { execute: async () => ({ error: "nope", path: "/p/b" }) },
      } as unknown as ToolSet,
      () => "s",
    );
    await run(tools, "edit", { path: "a.ts" });
    await run(tools, "write_file", { path: "b" });
    expect(seen).toBe("tool");
    expect(getTask("s")).toMatchObject({ state: "thinking", filesChanged: ["/p/a.ts"] });
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("background tasks", () => {
  beforeEach(() => useTaskStore.setState({ bySession: {} }));

  it("queues a second task in the same project until the first settles", async () => {
    await startRequest("a", [user("ua", "first")], { ...info, maxActive: 1 });
    let started = false;
    const b = startRequest("b", [user("ub", "second")], { ...info, maxActive: 1 }).then(() => {
      started = true;
    });
    await tick();
    expect(getTask("b")).toMatchObject({ state: "queued", waitingFor: "a" });
    expect(started).toBe(false);
    // Another project is not blocked.
    await startRequest("c", [user("uc", "x")], { modelId: "m", root: "/other", maxActive: 1 });
    expect(getTask("c")?.state).toBe("thinking");
    finishRequest("a", [user("ua", "first")], { isAbort: false, isError: false });
    await b;
    expect(getTask("b")).toMatchObject({ state: "thinking", waitingFor: null });
  });

  it("stopping a queued task ends its wait", async () => {
    await startRequest("a", [user("ua", "first")], { ...info, maxActive: 1 });
    const b = startRequest("b", [user("ub", "second")], { ...info, maxActive: 1 });
    await tick();
    markTaskStopped("b");
    await expect(b).rejects.toThrow("Stopped");
  });

  it("with a higher limit, a write to a file another task changed waits for it", async () => {
    await startRequest("a", [user("ua", "first")], { ...info, maxActive: 2 });
    useTaskStore.getState().patch("a", { filesChanged: ["/p/x.ts"] });
    await startRequest("b", [user("ub", "second")], { ...info, maxActive: 2 });
    let wrote = false;
    const w = checkpointBeforeWrite("b", ["/p/X.ts"]).then(() => {
      wrote = true;
    });
    await tick();
    expect(wrote).toBe(false);
    expect(getTask("b")?.state).toBe("queued");
    await checkpointBeforeWrite("b", ["/p/other.ts"]).catch(() => {});
    finishRequest("a", [], { isAbort: false, isError: false });
    await w;
    expect(wrote).toBe(true);
  });

  it("an agent does not wait for the files of the chat that runs its plan", async () => {
    for (const s of ["a", "plan"]) await startRequest(s, [user(`u${s}`, s)], { ...info, maxActive: 9 });
    useTaskStore.getState().patch("plan", { filesChanged: ["/p/plan.ts"] });
    useBoardStore.setState({
      bySession: { plan: { session: "plan", subtasks: [{ child: "a", state: "running" }] } as never },
    });
    await checkpointBeforeWrite("a", ["/p/plan.ts"]);
    expect(getTask("a")?.state).toBe("thinking");
    useBoardStore.setState({ bySession: {} });
  });

  it("an agent of a plan announces its edits and gets the others' messages with tool results", async () => {
    await startRequest("a", [user("ua", "go")], { ...info, maxActive: 9 });
    const tools = trackTools(
      { read: { execute: async () => ({ content: "x" }) }, text: { execute: async () => "x" } } as unknown as ToolSet,
      () => "a",
    );
    bus.busClaim.mockClear();
    bus.busInbox.mockClear();
    await checkpointBeforeWrite("a", ["/p/x.ts"]);
    expect(await run(tools, "read", {})).toEqual({ content: "x" });
    expect([bus.busClaim.mock.calls, bus.busInbox.mock.calls]).toEqual([[], []]);
    useBoardStore.setState({
      bySession: { plan: { session: "plan", subtasks: [{ child: "a", state: "running" }] } as never },
    });
    await checkpointBeforeWrite("a", ["/p/x.ts"]);
    expect(bus.busClaim).toHaveBeenCalledWith("a", "/p", ["/p/x.ts"]);
    bus.busInbox.mockResolvedValueOnce("Question 1");
    // A result that can't carry messages leaves them for the next one.
    expect(await run(tools, "text", {})).toBe("x");
    expect(await run(tools, "read", {})).toEqual({ content: "x", team_update: "Question 1" });
    useBoardStore.setState({ bySession: {} });
  });

  it("pause holds the next tool call until resumed", async () => {
    await startRequest("a", [user("ua", "go")], { ...info, maxActive: 1 });
    let ran = false;
    const tools = trackTools(
      { read_file: { execute: async () => { ran = true; return {}; } } } as unknown as ToolSet,
      () => "a",
    );
    pauseTask("a");
    expect(getTask("a")?.state).toBe("paused");
    const call = run(tools, "read_file", {});
    await tick();
    expect(ran).toBe(false);
    resumeTask("a");
    await call;
    expect(ran).toBe(true);
  });

  it("a paused tool call aborts instead of running when stopped", async () => {
    await startRequest("a", [user("ua", "go")], { ...info, maxActive: 1 });
    const ctrl = new AbortController();
    let ran = false;
    const tools = trackTools(
      { read_file: { execute: async () => { ran = true; return {}; } } } as unknown as ToolSet,
      () => "a",
    );
    pauseTask("a");
    const call = run(tools, "read_file", {}, { abortSignal: ctrl.signal });
    ctrl.abort();
    await expect(call).rejects.toThrow("Stopped");
    expect(ran).toBe(false);
  });
});
