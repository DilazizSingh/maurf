import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolContext } from "./context";

const { canonicalize, assessAction, firmwareAssess } = vi.hoisted(() => ({
  canonicalize: vi.fn(async (p: string) => p),
  assessAction: vi.fn(),
  firmwareAssess: vi.fn(),
}));
vi.mock("../lib/native", () => ({ native: { canonicalize, assessAction } }));
vi.mock("@/modules/embedded/native", async (original) => ({
  ...(await original<typeof import("@/modules/embedded/native")>()),
  embeddedAgent: { assess: firmwareAssess },
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: { getState: () => ({ approvalStrictness: "never_in_project" }) },
}));

import { useEmbeddedStore } from "@/modules/embedded/store";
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

  it("an upload, a serial write or a library install asks Rust, by task", async () => {
    firmwareAssess.mockResolvedValue(verdict(true));
    for (const name of ["upload", "write_serial", "install_library"]) {
      expect(await approvalHook(ctx, name)({ text: "on" }, { toolCallId: name })).toBe(true);
      expect(firmwareAssess).toHaveBeenLastCalledWith(name, { text: "on" }, "u");
    }
    expect(assessAction).not.toHaveBeenCalled();
  });

  it("firmware tools come only with the open firmware project, and Ask mode only reads", () => {
    const sketch = { kind: "arduino" as const, root: "/w", sketch: "/w/w.ino", sketchYaml: false };
    useEmbeddedStore.setState({ project: null });
    expect(buildTools(ctx, "agent").compile).toBeUndefined();
    useEmbeddedStore.setState({ project: { ...sketch, root: "/other" } });
    expect(buildTools(ctx, "agent").compile).toBeUndefined();
    useEmbeddedStore.setState({ project: sketch });
    const agent = buildTools(ctx, "debug");
    for (const name of ["list_boards_and_ports", "compile", "upload", "read_serial", "write_serial", "search_library", "install_library"])
      expect(agent[name], name).toBeDefined();
    for (const name of ["upload", "write_serial", "install_library"])
      expect(typeof agent[name].needsApproval, name).toBe("function");
    const ask = buildTools(ctx, "ask");
    expect(Object.keys(ask).filter((n) => agent[n] && ["compile", "upload", "write_serial", "install_library"].includes(n))).toEqual([]);
    expect(ask.read_serial).toBeDefined();
    useEmbeddedStore.setState({ project: null });
  });
});
