import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolContext } from "./context";

const { canonicalize, assessAction } = vi.hoisted(() => ({
  canonicalize: vi.fn(async (p: string) => p),
  assessAction: vi.fn(),
}));
vi.mock("../lib/native", () => ({ native: { canonicalize, assessAction } }));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: { getState: () => ({ approvalStrictness: "never_in_project" }) },
}));

import { useTaskStore } from "../store/taskStore";
import { approvalHook, grantForTask, recalledAssessment } from "./approval";
import { buildTools } from "./tools";

const ctx = {
  getCwd: () => "/w",
  getWorkspaceRoot: () => "/w",
  getSessionId: () => "s",
} as ToolContext;

const verdict = (ask: boolean) => ({ ask, risks: [], paths: [], grant_keys: [] });

describe("approval hook", () => {
  beforeEach(() => {
    assessAction.mockReset();
    useTaskStore.setState({
      bySession: {
        s: {
          id: "u",
          sessionId: "s",
          goal: "",
          root: "/w",
          modelId: "m",
          startedAt: 0,
          endedAt: null,
          state: "thinking",
          step: null,
          filesChanged: ["/w/a.sh"],
          grants: ["dependencies"],
          error: null,
          waitingFor: null,
          checkpointId: null,
          checkpointKey: null,
          checkpoints: [],
          tools: [],
        },
      },
    });
  });

  it("sends the call, setting and task grants to the Rust guard", async () => {
    assessAction.mockResolvedValue(verdict(true));
    const ask = await approvalHook(ctx, "edit")({ path: "src/a.ts" }, { toolCallId: "c1" });
    expect(ask).toBe(true);
    expect(assessAction).toHaveBeenCalledWith({
      tool: "edit",
      agent: null,
      root: "/w",
      cwd: "/w",
      command: null,
      paths: ["/w/src/a.ts"],
      task_files: ["/w/a.sh"],
      strictness: "never_in_project",
      granted: ["dependencies"],
    });
    expect(recalledAssessment("c1")).toEqual(verdict(true));
  });

  it("names the task's agent, so its definition's limits apply", async () => {
    useTaskStore.getState().patch("s", { role: "@fixer" });
    assessAction.mockResolvedValue({ ...verdict(false), refused: "Fixer may run only: cargo test*." });
    expect(await approvalHook(ctx, "bash_run")({ command: "rm x" })).toBe(false);
    expect(assessAction).toHaveBeenCalledWith(expect.objectContaining({ agent: "@fixer", command: "rm x" }));
  });

  it("does not ask for a command that is refused anyway", async () => {
    expect(await approvalHook(ctx, "bash_run")({ command: "rm -rf /" })).toBe(false);
    expect(assessAction).not.toHaveBeenCalled();
  });

  it("asks when the guard cannot run", async () => {
    assessAction.mockRejectedValue(new Error("ipc down"));
    expect(await approvalHook(ctx, "bash_run")({ command: "ls" })).toBe(true);
  });

  it("Approve for this task adds the keys once", () => {
    grantForTask("s", ["delete_files", "dependencies"]);
    expect(useTaskStore.getState().bySession.s.grants).toEqual([
      "dependencies",
      "delete_files",
    ]);
  });

  it("every file-writing or command tool goes through the guard", async () => {
    assessAction.mockResolvedValue(verdict(false));
    const tools = buildTools(ctx, "agent");
    for (const name of [
      "write_file",
      "edit",
      "multi_edit",
      "create_directory",
      "bash_run",
      "bash_background",
    ]) {
      const hook = tools[name].needsApproval;
      expect(typeof hook, name).toBe("function");
      await (hook as (i: unknown, o: unknown) => Promise<boolean>)(
        { path: "x", command: "ls" },
        { toolCallId: name, messages: [] },
      );
    }
    expect(assessAction).toHaveBeenCalledTimes(6);
  });
});
