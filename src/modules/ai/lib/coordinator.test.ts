import { beforeEach, describe, expect, it, vi } from "vitest";

// A tiny in-memory stand-in for agent_board.rs: deps gate starts.
const board = vi.hoisted(() => {
  type S = { id: string; title: string; role: string; prompt: string; deps: string[]; state: string; child: string | null; workspace: string | null; result: string | null; files: string[]; steps: number };
  const st = { b: null as null | { session: string; goal: string; state: string; steps: number; subtasks: S[]; limits: Record<string, number> } };
  const clone = () => JSON.parse(JSON.stringify(st.b));
  const cur = () => {
    if (!st.b) throw new Error("no board");
    return st.b;
  };
  return {
    st,
    native: {
      boardPlan: vi.fn(async (session: string, goal: string, subtasks: Array<{ id: string; title: string; role: string; prompt: string; depends_on?: string[] }>) => {
        st.b = {
          session, goal, state: "running", steps: 0,
          limits: { max_subtasks: 8, max_running: 3, max_total_steps: 150, max_subtask_steps: 40 },
          subtasks: subtasks.map((s) => ({ ...s, deps: s.depends_on ?? [], state: "pending", child: null, workspace: null, result: null, files: [], steps: 0 })),
        };
        return clone();
      }),
      boardStart: vi.fn(async () => {
        const b = cur();
        const starts = b.subtasks
          .filter((s) => s.state === "pending" && s.deps.every((d) => b.subtasks.find((x) => x.id === d)?.state === "done"))
          .map((s) => {
            s.state = "running";
            const deps = b.subtasks.filter((d) => s.deps.includes(d.id));
            return { id: s.id, title: s.title, role: s.role, prompt: `${s.prompt}|${deps.map((d) => d.result).join(",")}`, overlays: deps.map((d) => d.workspace) };
          });
        if (b.subtasks.every((s) => s.state !== "pending" && s.state !== "running")) b.state = "done";
        return [clone(), starts];
      }),
      boardAttach: vi.fn(async (_p: string, id: string, child: string, ws: string) => {
        const s = cur().subtasks.find((x) => x.id === id);
        if (s) Object.assign(s, { child, workspace: ws });
        return clone();
      }),
      boardFinish: vi.fn(async (_p: string, id: string, ok: boolean, result: string, files: string[], steps: number) => {
        const s = cur().subtasks.find((x) => x.id === id);
        if (s?.state === "running") Object.assign(s, { state: ok ? "done" : "failed", result, files, steps });
        if (cur().subtasks.every((x) => x.state !== "pending" && x.state !== "running")) cur().state = "done";
        return clone();
      }),
      boardCancel: vi.fn(async () => {
        for (const s of cur().subtasks) if (s.state === "pending" || s.state === "running") s.state = "cancelled";
        cur().state = "cancelled";
        return clone();
      }),
      boardGet: vi.fn(async () => clone()),
      workspaceIsGit: vi.fn(async () => false),
      workspaceCreate: vi.fn(async (_root: string, id: string, _git: boolean, session: string, overlays: string[]) => ({ id, path: `/ws/${id}`, root: "/p", mode: "copy", branch: null, created_ms: 0, files: 1, session, overlays })),
      workspaceChanges: vi.fn(async () => [{ rel: "src/x.ts", kind: "modified", conflict: false }]),
      workspaceList: vi.fn(async () => []),
    },
  };
});
vi.mock("./native", () => ({ native: board.native }));
vi.mock("@/modules/agents/components/AgentToast", () => ({ showAgentToast: vi.fn() }));
vi.mock("./backgroundTasks", () => ({ openSession: vi.fn() }));
vi.mock("./agents", () => ({ loadGitWorktreeChoice: vi.fn(async () => null), saveGitWorktreeChoice: vi.fn() }));
vi.mock("../store/agentsStore", () => ({
  useAgentsStore: { getState: () => ({ roles: [{ id: "backend", name: "Backend" }, { id: "frontend", name: "Frontend" }] }) },
}));

const runtime = vi.hoisted(() => ({
  sent: [] as Array<{ session: string; text: string }>,
  /** How each child chat ends. */
  outcome: (_s: string): "done" | "hang" => "done",
}));
vi.mock("../store/chatRuntime", async () => {
  const { useTaskStore } = await import("../store/taskStore");
  const finish = (session: string, state: string) =>
    useTaskStore.getState().set({ id: "u", sessionId: session, state, tools: [], filesChanged: [] } as never);
  return {
    childRoles: new Map(),
    childRoots: new Map(),
    setCoordinatorTools: vi.fn(),
    stopRun: vi.fn(async (session: string) => finish(session, "stopped")),
    getOrCreateChat: (session: string) => ({
      messages: [{ id: "a", role: "assistant", parts: [{ type: "text", text: `report from ${session}` }] }],
      sendMessage: ({ text }: { text: string }) => {
        runtime.sent.push({ session, text });
        finish(session, "thinking");
        if (runtime.outcome(session) === "done") setTimeout(() => finish(session, "done"), 0);
      },
    }),
  };
});
let sessions = 0;
vi.mock("../store/chatStore", () => ({
  useChatStore: {
    getState: () => ({
      live: { getWorkspaceRoot: () => "/p" },
      addBackgroundSession: () => `child-${++sessions}`,
    }),
  },
}));

import { childRoles, childRoots, stopRun } from "../store/chatRuntime";
import { useBoardStore } from "../store/boardStore";
import { runBoard } from "./coordinator";

beforeEach(() => {
  runtime.sent.length = 0;
  runtime.outcome = () => "done";
  sessions = 0;
});

describe("runBoard", () => {
  it("runs subtasks in dependency order, each in its own workspace and role, and returns every report", async () => {
    const out = await runBoard("parent", "Ship login", [
      { id: "api", title: "API", role: "backend", prompt: "build api" },
      { id: "ui", title: "UI", role: "frontend", prompt: "build ui", depends_on: ["api"] },
    ]);
    expect(runtime.sent.map((m) => m.session)).toEqual(["child-1", "child-2"]);
    // The UI agent's prompt carries the API agent's report; its workspace starts from the API's.
    expect(runtime.sent[1].text).toContain("report from child-1");
    expect(board.native.workspaceCreate.mock.calls[1][4]).toEqual([board.native.workspaceCreate.mock.calls[0][1]]);
    expect(childRoles.get("child-2")).toBe("frontend");
    expect(childRoots.get("child-1")).toMatch(/^\/ws\//);
    expect(out).toMatchObject({
      state: "done",
      subtasks: [
        { id: "api", state: "done", files: ["src/x.ts"] },
        { id: "ui", state: "done" },
      ],
    });
    expect(useBoardStore.getState().bySession.parent.state).toBe("done");
  });

  it("Stop cancels the plan and stops running subtasks", async () => {
    runtime.outcome = () => "hang";
    const ac = new AbortController();
    const run = runBoard("parent", "g", [{ id: "a", title: "A", role: "backend", prompt: "p" }], ac.signal);
    await vi.waitFor(() => expect(runtime.sent).toHaveLength(1));
    ac.abort();
    await expect(run).rejects.toThrow();
    expect(stopRun).toHaveBeenCalledWith("child-1");
    expect(board.st.b?.state).toBe("cancelled");
  });

  it("refuses without an open project or with a bad plan", async () => {
    board.native.boardPlan.mockRejectedValueOnce("unknown role");
    expect(await runBoard("parent", "g", [{ id: "a", title: "A", role: "x", prompt: "p" }])).toEqual({ error: "unknown role" });
  });
});
