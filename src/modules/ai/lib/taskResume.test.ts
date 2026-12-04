import type { UIMessage } from "@ai-sdk/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nativeMock = vi.hoisted(() => ({
  taskSave: vi.fn(async (_s: string, _t: unknown) => undefined),
  taskLoad: vi.fn(async (_s: string): Promise<unknown> => null),
  taskCheck: vi.fn(async () => []),
}));
vi.mock("./native", () => ({ native: nativeMock }));

vi.mock("../store/chatStore", async () => {
  const { create } = await import("zustand");
  const useChatStore = create(() => ({
    activeSessionId: null as string | null,
    sessions: [{ id: "s" }, { id: "t" }],
  }));
  return { useChatStore };
});

import { useChatStore } from "../store/chatStore";
import { getTask, type TaskRun, useTaskStore } from "../store/taskStore";
import { useTodosStore } from "../store/todoStore";
import { beginRequest, finishRequest, markResuming } from "./taskRuntime";
import { fromRecord, resumePrompt, toRecord, watchTaskPersistence } from "./taskResume";

const user = (id: string, text: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});
const info = { modelId: "m", root: "/p" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function task(over: Partial<TaskRun> = {}): TaskRun {
  return {
    id: "u1",
    sessionId: "s",
    goal: "fix the bug",
    root: "/p",
    modelId: "m",
    startedAt: 1,
    endedAt: null,
    state: "tool",
    step: "Editing a.ts",
    filesChanged: ["/p/a.ts"],
    grants: ["delete_files"],
    error: null,
    waitingFor: null,
    checkpointId: "c2",
    checkpointKey: "u1:",
    checkpoints: ["c1", "c2"],
    tools: [{ name: "edit", label: "Editing a.ts", ok: true }],
    ...over,
  };
}

describe("saved task state", () => {
  it("a task running when the app closed comes back interrupted, without grants", () => {
    const back = fromRecord("s", toRecord(task(), []));
    expect(back).toMatchObject({
      state: "interrupted",
      grants: [],
      filesChanged: ["/p/a.ts"],
      checkpointId: "c2",
      checkpointKey: null,
    });
    expect(back.endedAt).not.toBeNull();
    expect(fromRecord("s", toRecord(task({ state: "awaiting-approval" }), [])).state).toBe(
      "awaiting-approval",
    );
    expect(fromRecord("s", toRecord(task({ state: "stopped", endedAt: 5 }), [])).endedAt).toBe(5);
  });

  it("the resume prompt names the goal, steps, files and outside changes", () => {
    const text = resumePrompt(
      task({ state: "stopped" }),
      [
        { id: "1", title: "Read code", status: "completed" },
        { id: "2", title: "Fix it", status: "in_progress" },
      ],
      [{ path: "/p/b.ts", change: "modified" }],
    );
    expect(text).toContain("was stopped");
    expect(text).toContain("Goal: fix the bug");
    expect(text).toMatch(/Completed steps:\n- Read code/);
    expect(text).toMatch(/Remaining steps:\n- Fix it/);
    expect(text).toContain("- /p/a.ts");
    expect(text).toContain("- /p/b.ts (modified)");
  });

  it("resuming carries on the same task instead of starting one", () => {
    useTaskStore.setState({ bySession: {} });
    beginRequest("t", [user("u1", "go")], info);
    useTaskStore.getState().patch("t", { filesChanged: ["/p/a.ts"], checkpoints: ["c1"] });
    finishRequest("t", [], { isAbort: true, isError: false });
    markResuming("t");
    const again = beginRequest("t", [user("u1", "go"), user("u2", "Resume the task")], info);
    expect(again).toMatchObject({ id: "u1", state: "thinking", filesChanged: ["/p/a.ts"], checkpoints: ["c1"] });
    // Only once: the next prompt is a new task.
    expect(beginRequest("t", [user("u3", "new")], info).id).toBe("u3");
  });
});

describe("persistence", () => {
  beforeEach(() => {
    useTaskStore.setState({ bySession: {} });
    useTodosStore.setState({ bySession: {} });
    nativeMock.taskSave.mockClear();
  });

  it("saves settled tasks at once and running ones throttled, and loads on open", async () => {
    watchTaskPersistence();
    useTaskStore.getState().set(task({ state: "stopped", endedAt: 9 }));
    await tick();
    expect(nativeMock.taskSave).toHaveBeenCalledTimes(1);
    expect(nativeMock.taskSave.mock.calls[0][1]).toMatchObject({ state: "stopped", files_changed: ["/p/a.ts"] });

    nativeMock.taskSave.mockClear();
    useTaskStore.getState().patch("s", { state: "thinking", endedAt: null });
    useTaskStore.getState().patch("s", { state: "tool" });
    await tick();
    expect(nativeMock.taskSave).not.toHaveBeenCalled();
    await tick(1050);
    expect(nativeMock.taskSave).toHaveBeenCalledTimes(1);

    // Opening a chat with a saved task brings it back, without re-saving it
    // (which would re-fingerprint files changed while it was stopped).
    nativeMock.taskSave.mockClear();
    nativeMock.taskLoad.mockResolvedValueOnce(toRecord(task({ sessionId: "t" }), []));
    (useChatStore as unknown as { setState: (p: object) => void }).setState({ activeSessionId: "t" });
    await tick();
    expect(getTask("t")?.state).toBe("interrupted");
    await tick();
    expect(nativeMock.taskSave).not.toHaveBeenCalled();
  });
});
