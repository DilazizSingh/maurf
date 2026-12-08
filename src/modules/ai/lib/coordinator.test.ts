import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Board, BoardAction, BoardStart, NewSubtask, Subtask } from "./native";

// A small in-memory stand-in for agent_board.rs: deps gate starts, the user's
// actions move the plan on. Its rules are tested in Rust.
const rust = vi.hoisted(() => {
  const st = { b: null as Board | null, merge: "passed" as "passed" | "failed", verify: "passed" as "passed" | "failed" | "ask" };
  const cur = () => {
    if (!st.b) throw new Error("no plan for this chat");
    return st.b;
  };
  const find = (id: string) => cur().subtasks.find((s) => s.id === id) as Subtask;
  const reply = (): Board => {
    const b = cur();
    b.rev++;
    const state = (s: string) => b.subtasks.filter((x) => x.state === s).length;
    if (b.state === "running" && b.subtasks.every((s) => s.state === "done" || s.state === "skipped")) b.state = "merging";
    b.waiting = (b.state === "running" && !state("running") && !state("pending")) || (b.state === "merging" && b.merge?.state === "failed");
    return structuredClone(b);
  };
  return {
    st,
    native: {
      boardPlan: vi.fn(async (session: string, root: string, goal: string, subtasks: NewSubtask[]) => {
        const kept = st.b?.state === "replan" ? st.b.subtasks.filter((s) => s.state === "done") : [];
        const fresh = subtasks.map((s) => ({ ...s, deps: s.depends_on ?? [], state: "pending", child: null, workspace: null, result: null, files: [], attempts: 0, model: s.model ?? null }));
        st.b = { session, root, goal, state: "draft", rev: st.b?.rev ?? 0, shared: null, merge: null, hold: null, waiting: false, subtasks: [...kept, ...fresh] } as unknown as Board;
        return reply();
      }),
      boardAct: vi.fn(async (_s: string, a: BoardAction) => {
        const b = cur();
        if (b.state === "done" || b.state === "cancelled") throw new Error("this plan has ended");
        if (a.kind === "run") Object.assign(b, { state: "running", shared: a.shared });
        if (a.kind === "retry") find(a.id).state = "pending";
        if (a.kind === "skip") find(a.id).state = "skipped";
        if (a.kind === "assign") Object.assign(find(a.id), { state: "pending", role: a.role, model: a.model, child: null });
        if (a.kind === "replan" || a.kind === "finish") b.state = a.kind === "finish" ? "done" : "replan";
        if (a.kind === "cancel") {
          b.state = "cancelled";
          for (const s of b.subtasks) if (s.state !== "done") s.state = "cancelled";
        }
        return reply();
      }),
      boardStart: vi.fn(async () => {
        const b = cur();
        const ok = (d: string) => ["done", "skipped"].includes(find(d).state);
        const ready = b.state === "running" ? b.subtasks.filter((s) => s.state === "pending" && s.deps.every(ok)) : [];
        const starts = ready.map((s) => {
          s.state = "running";
          s.attempts++;
          const deps = b.subtasks.filter((d) => s.deps.includes(d.id));
          return { id: s.id, title: s.title, role: s.role, model: s.model, attempt: s.attempts, prompt: `${s.prompt}|${deps.map((d) => d.result).join(",")}`, overlays: deps.map((d) => d.workspace) } as BoardStart;
        });
        return [reply(), starts] as [Board, BoardStart[]];
      }),
      boardAttach: vi.fn(async (_p: string, id: string, attempt: number, child: string, workspace: string | null) => {
        const s = find(id);
        if (s.state !== "running" || s.attempts !== attempt) throw new Error("this subtask no longer runs");
        Object.assign(s, { child, workspace });
        return reply();
      }),
      boardFinish: vi.fn(async (_p: string, id: string, attempt: number, ok: boolean, result: string, files: string[]) => {
        const s = find(id);
        if (s.state === "running" && s.attempts === attempt) Object.assign(s, { state: ok ? "done" : "failed", result, files });
        return reply();
      }),
      boardMerge: vi.fn(async () => {
        const b = cur();
        b.merge = { state: st.merge, workspace: "m", files: ["src/x.ts"], conflicts: [], resolved: [], error: null, checks: [{ command: "pnpm test", state: st.merge, output: "1 failed", ms: 5 }] };
        if (st.merge === "passed") b.state = "done";
        return reply();
      }),
      boardVerify: vi.fn(async (_s: string, _strictness: string, allowed: boolean) => {
        const b = cur();
        const state = st.verify === "ask" && allowed ? "passed" : st.verify;
        b.verified = { ...(b.merge as NonNullable<Board["merge"]>), state, checks: [{ command: "pnpm test", state: state === "ask" ? "waiting" : state, output: "1 failed", ms: 5 }] };
        return reply();
      }),
      workspaceDiscardPlan: vi.fn(async () => ["m"]),
      workspaceUnsupported: vi.fn(async (): Promise<string | null> => null),
      workspaceIsGit: vi.fn(async () => false),
      workspaceCreate: vi.fn(async (_root: string, id: string, _git: boolean, _session: string, overlays: string[]) => ({ id, path: `/ws/${id}`, conflicts: overlays.length > 1 ? ["src/both.ts"] : [] })),
      workspaceChanges: vi.fn(async () => [{ rel: "src/x.ts", kind: "modified", conflict: false }]),
      workspaceDiscard: vi.fn(async () => {}),
      shellBgKillSession: vi.fn(async () => {}),
      busInbox: vi.fn(async (_chat: string, _last: boolean): Promise<string | null> => null),
      busDigest: vi.fn(async () => "Contract: Login API"),
    },
  };
});
vi.mock("./native", () => ({ native: rust.native }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/modules/agents/components/AgentToast", () => ({ showAgentToast: toast }));
vi.mock("./backgroundTasks", () => ({ openSession: vi.fn(), sessionTitle: (s: string) => s }));
vi.mock("./agents", () => ({ loadGitWorktreeChoice: vi.fn(async () => null), saveGitWorktreeChoice: vi.fn() }));
const prefs = vi.hoisted(() => ({ approvalStrictness: "risky_only", agentTeam: { autoRun: false } }));
vi.mock("@/modules/settings/preferences", () => ({ usePreferencesStore: { getState: () => prefs } }));
const held = vi.hoisted(() => ({ resumeTask: vi.fn() }));
vi.mock("./taskRuntime", () => held);
vi.mock("../store/agentsStore", () => ({
  useAgentsStore: { getState: () => ({}) },
  delegates: () => [{ id: "backend" }, { id: "frontend" }],
  delegateName: (_s: unknown, id: string) => id,
}));

const runtime = vi.hoisted(() => ({
  sent: [] as Array<{ session: string; text: string }>,
  /** How each child chat ends. */
  outcome: (_s: string): "done" | "failed" | "hang" => "done",
}));
vi.mock("../store/chatRuntime", async () => {
  const { useTaskStore } = await import("../store/taskStore");
  // A new message is a new task, as in taskRuntime.
  const settle = (session: string, state: string) =>
    useTaskStore.getState().set({ id: `u${runtime.sent.length}`, sessionId: session, state, tools: [], filesChanged: [`/p/src/y${runtime.sent.length}.ts`], error: state === "failed" ? "boom" : null } as never);
  return {
    childRoles: new Map(),
    childRoots: new Map(),
    childModels: new Map(),
    missionRuns: new Map(),
    setCoordinatorTools: vi.fn(),
    stopRun: vi.fn(async (session: string) => settle(session, "stopped")),
    getOrCreateChat: (session: string) => ({
      messages: [{ id: "a", role: "assistant", parts: [{ type: "text", text: `report from ${session}` }] }],
      sendMessage: ({ text }: { text: string }) => {
        runtime.sent.push({ session, text });
        settle(session, "thinking");
        const end = runtime.outcome(session);
        if (end !== "hang") setTimeout(() => settle(session, end), 0);
      },
    }),
  };
});
const chats = vi.hoisted(() => ({ parent: { messages: [] as unknown[] }, n: 0, active: "parent", openPanel: vi.fn(), deleteSession: vi.fn() }));
vi.mock("../store/chatStore", () => ({
  getChat: () => chats.parent,
  useChatStore: {
    getState: () => ({
      live: { getWorkspaceRoot: () => "/p" },
      activeSessionId: chats.active,
      openPanel: chats.openPanel,
      deleteSession: chats.deleteSession,
      addBackgroundSession: () => `child-${++chats.n}`,
    }),
  },
}));

import { useBoardStore } from "../store/boardStore";
import { childModels, childRoles, childRoots, missionRuns, stopRun } from "../store/chatRuntime";
import { useTaskStore } from "../store/taskStore";
import { useTeamStore } from "../store/teamStore";
import { actOnPlan, afterReview, checkProject, followBus, runBoard, runPlan, startMission } from "./coordinator";
import type { BusMessage, SharedItem } from "./native";

const API: NewSubtask = { id: "api", title: "API", role: "backend", prompt: "build api" };
const UI: NewSubtask = { id: "ui", title: "UI", role: "frontend", prompt: "build ui", depends_on: ["api"] };
const board = () => useBoardStore.getState().bySession.parent;

beforeEach(() => {
  vi.clearAllMocks();
  rust.st.b = null;
  rust.st.merge = "passed";
  rust.st.verify = "passed";
  chats.parent.messages = [{ id: "a", role: "assistant", parts: [{ type: "text", text: "All done." }] }];
  runtime.sent.length = 0;
  runtime.outcome = () => "done";
  chats.n = 0;
  chats.active = "parent";
  prefs.agentTeam.autoRun = false;
  useBoardStore.setState({ bySession: {}, reviews: {} });
  useTaskStore.setState({ bySession: {} });
});

/** Starts a plan and runs it like the user's click on "Run plan". */
async function start(subtasks: NewSubtask[], signal?: AbortSignal) {
  const run = runBoard("parent", "Ship login", subtasks, signal);
  run.catch(() => {});
  await vi.waitFor(() => expect(board()?.state).toBe("draft"));
  await runPlan("parent", true);
  return run;
}

describe("a plan of several agents", () => {
  it("waits for the user, then runs in dependency order and merges", async () => {
    const run = runBoard("parent", "Ship login", [API, UI]);
    await vi.waitFor(() => expect(chats.openPanel).toHaveBeenCalled());
    expect(rust.native.boardStart).not.toHaveBeenCalled();
    await runPlan("parent", true);
    const out = await run;
    expect(runtime.sent.map((m) => m.session)).toEqual(["child-1", "child-2"]);
    // The UI agent's prompt carries the API agent's report; its workspace starts from the API's.
    expect(runtime.sent[1].text).toContain("report from child-1");
    expect(rust.native.workspaceCreate.mock.calls[1][4]).toEqual([rust.native.workspaceCreate.mock.calls[0][1]]);
    expect(childRoles.get("child-2")).toBe("frontend");
    expect(childRoots.get("child-1")).toMatch(/^\/ws\//);
    expect(rust.native.shellBgKillSession).toHaveBeenCalledWith("child-1");
    expect(out).toMatchObject({
      state: "done",
      subtasks: [{ id: "api", state: "done", files: ["src/x.ts"] }, { id: "ui", state: "done" }],
      verification: { result: "passed", checks: [{ command: "pnpm test", result: "passed" }] },
      shared_context: "Contract: Login API",
    });
  });

  it("gives an agent that is done the questions and work it was sent meanwhile", async () => {
    rust.native.workspaceUnsupported.mockResolvedValueOnce("WSL");
    rust.native.busInbox.mockResolvedValueOnce("Question 4 from ui");
    await start([API]);
    expect(runtime.sent).toHaveLength(2);
    expect(runtime.sent[1].text).toContain("Question 4 from ui");
    expect(rust.native.boardFinish).toHaveBeenCalledTimes(1);
    // Files of both turns count.
    expect(rust.native.boardFinish.mock.calls[0][5]).toEqual(["src/y1.ts", "src/y2.ts"]);
  });

  it("ends an agent that is always asked for more", async () => {
    rust.native.busInbox.mockResolvedValue("Question 1 from ui");
    await start([API]);
    rust.native.busInbox.mockResolvedValue(null);
    expect(runtime.sent).toHaveLength(4);
  });

  it("plans a Mission Control run with the picked agents, model and budget, and waits for review", async () => {
    prefs.agentTeam.autoRun = true;
    const session = startMission("  Ship login  ", { agents: ["frontend"], model: "m", budget: 2 });
    expect(runtime.sent).toEqual([{ session, text: expect.stringContaining("<goal>\nShip login\n</goal>") }]);
    expect(childModels.get(session)).toBe("m");
    const run = runBoard(session, "Ship login", [API]);
    await vi.waitFor(() => expect(useBoardStore.getState().bySession[session]?.state).toBe("draft"));
    const [, , , subtasks, agents, limits] = rust.native.boardPlan.mock.calls[0] as unknown[];
    expect(subtasks).toEqual([expect.objectContaining({ id: "api", model: "m" })]);
    expect(agents).toEqual([{ id: "frontend" }]);
    expect(limits).toMatchObject({ max_cost: 2 });
    // Auto-run is on, and still nothing runs before the user's review.
    expect(rust.native.boardAct).not.toHaveBeenCalled();
    await actOnPlan(session, { kind: "cancel" });
    expect(await run).toMatchObject({ state: "cancelled" });
    missionRuns.delete(session);
    childModels.delete(session);
  });

  it("starts by itself only with auto-run, and never as reviewed", async () => {
    prefs.agentTeam.autoRun = true;
    await runBoard("parent", "g", [API]);
    expect(rust.native.boardAct.mock.calls[0][1]).toEqual({ kind: "run", shared: null, reviewed: false });
  });

  it("calls the user about a failure, and goes on with a retry on another model", async () => {
    chats.active = "elsewhere";
    runtime.outcome = (s) => (s === "child-1" ? "failed" : "done");
    const run = start([API, UI]);
    await vi.waitFor(() => expect(board()?.subtasks[0].state).toBe("failed"));
    expect(board().subtasks[0].result).toContain("boom");
    await actOnPlan("parent", { kind: "assign", id: "api", role: "frontend", model: "m" });
    expect(await run).toMatchObject({ state: "done" });
    expect(childModels.get("child-2")).toBe("m");
    expect(toast.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("stops a running agent before its subtask goes to another", async () => {
    runtime.outcome = (s) => (s === "child-1" ? "hang" : "done");
    const run = start([API]);
    await vi.waitFor(() => expect(runtime.sent).toHaveLength(1));
    await actOnPlan("parent", { kind: "assign", id: "api", role: "frontend", model: null });
    expect(stopRun).toHaveBeenCalledWith("child-1");
    const out = await run;
    expect(runtime.sent.map((m) => m.session)).toEqual(["child-1", "child-2"]);
    expect(out).toMatchObject({ subtasks: [{ state: "done", report: "report from child-2" }] });
  });

  it("hands failed checks back for a new plan that keeps what is done", async () => {
    rust.st.merge = "failed";
    const run = start([API]);
    await vi.waitFor(() => expect(board()?.waiting).toBe(true));
    await actOnPlan("parent", { kind: "replan" });
    expect(await run).toMatchObject({
      state: "new_plan_wanted",
      verification: { result: "failed", checks: [{ output: "1 failed" }] },
    });
    rust.st.merge = "passed";
    const out = await start([{ ...UI, id: "fix" }]);
    expect(out).toMatchObject({ state: "done", subtasks: [{ id: "api" }, { id: "fix" }] });
  });

  it("lets agents held at a limit go on once it is raised", async () => {
    runtime.outcome = () => "hang";
    const ac = new AbortController();
    void start([API], ac.signal).catch(() => {});
    await vi.waitFor(() => expect(runtime.sent).toHaveLength(1));
    useTaskStore.getState().patch("child-1", { state: "paused", budgetHold: "The plan used its steps." });
    await actOnPlan("parent", { kind: "raise" });
    expect(held.resumeTask).toHaveBeenCalledWith("child-1");
    ac.abort();
  });

  it("works in the project itself when there can be no copies", async () => {
    rust.native.workspaceUnsupported.mockResolvedValueOnce("WSL");
    const out = await start([API]);
    expect(rust.native.workspaceCreate).not.toHaveBeenCalled();
    expect(childRoots.get("child-1")).toBe("/p");
    expect(out).toMatchObject({ subtasks: [{ files: ["src/y1.ts"] }], note: expect.stringContaining("project itself") });
  });

  it("tells an agent about overlaps it starts from", async () => {
    await start([API, { ...API, id: "db" }, { ...UI, depends_on: ["api", "db"] }]);
    expect(runtime.sent[2].text).toContain("src/both.ts");
  });

  it("Stop cancels the plan at once and stops running agents", async () => {
    runtime.outcome = () => "hang";
    const ac = new AbortController();
    const run = start([API], ac.signal);
    await vi.waitFor(() => expect(runtime.sent).toHaveLength(1));
    ac.abort();
    await expect(run).rejects.toThrow();
    expect(stopRun).toHaveBeenCalledWith("child-1");
    expect(rust.st.b?.state).toBe("cancelled");
  });

  it("Stop ends a check that is running", async () => {
    let fail = (_: unknown) => {};
    rust.native.boardMerge.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const ac = new AbortController();
    const run = start([API], ac.signal);
    await vi.waitFor(() => expect(rust.native.boardMerge).toHaveBeenCalled());
    ac.abort();
    await vi.waitFor(() => expect(rust.st.b?.state).toBe("cancelled"));
    fail("the plan was stopped");
    await expect(run).rejects.toBeTruthy();
  });

  it("reports a bad plan to the model", async () => {
    rust.native.boardPlan.mockRejectedValueOnce("the dependencies form a cycle");
    expect(await runBoard("parent", "g", [API])).toEqual({ error: "the dependencies form a cycle" });
  });
});

describe("after the user decided on every file", () => {
  const decide = (files: Record<string, "accepted" | "rejected">) => useBoardStore.getState().setReview("m", { files });
  const told = () => JSON.stringify(chats.parent.messages);

  it("removes the copies, checks the project and tells the chat", async () => {
    await start([API]);
    rust.st.verify = "failed";
    decide({ "src/x.ts": "accepted" });
    await afterReview("m");
    expect(rust.native.workspaceDiscardPlan).toHaveBeenCalledWith("parent");
    expect(useBoardStore.getState().reviews.m.closed).toBe(true);
    expect(chats.parent.messages).toHaveLength(1);
    expect(told()).toContain("src/x.ts");
    expect(told()).toContain("1 failed");
  });

  it("ends a plan that waited because its checks failed", async () => {
    rust.st.merge = "failed";
    const run = start([API]);
    await vi.waitFor(() => expect(board()?.waiting).toBe(true));
    decide({ "src/x.ts": "accepted" });
    await afterReview("m");
    expect(await run).toMatchObject({ state: "done" });
    expect(rust.native.boardVerify).toHaveBeenCalledTimes(1);
  });

  it("keeps the copies of rejected work, and has nothing to check", async () => {
    await start([API]);
    decide({ "src/x.ts": "rejected" });
    await afterReview("m");
    expect(rust.native.workspaceDiscardPlan).not.toHaveBeenCalled();
    expect(rust.native.boardVerify).not.toHaveBeenCalled();
  });

  it("asks before it runs checks that need the user's OK", async () => {
    await start([API]);
    rust.st.verify = "ask";
    decide({ "src/x.ts": "accepted" });
    await afterReview("m");
    expect(rust.native.boardVerify).toHaveBeenLastCalledWith("parent", "risky_only", false);
    expect(told()).not.toContain("pnpm test");
    await checkProject("parent", true);
    expect(told()).toContain("pnpm test");
  });
});

describe("news from the agents", () => {
  const message = (m: Partial<BusMessage>) => ({ message: { id: 1, kind: "question", from: "api", to: "ui", stage: "agent", text: "Which port?", ...m } as BusMessage });
  const item = (version: number) => ({ item: { id: "c1", version } as SharedItem });
  const team = () => useTeamStore.getState().bySession.parent;

  beforeEach(() => {
    useTeamStore.setState({ bySession: {} });
    useBoardStore.setState({ bySession: { parent: { session: "parent", rev: 1, subtasks: [{ id: "handoff-1", state: "proposed" }] } as unknown as Board } });
  });

  it("calls the user only for what is theirs to decide", () => {
    followBus({ session: "parent", run: 1, changes: [message({}), message({ id: 2, kind: "handoff", to: "ui" })] });
    expect(chats.openPanel).not.toHaveBeenCalled();
    followBus({ session: "parent", run: 1, changes: [message({ id: 3, kind: "request", from: "orchestrator", to: "user" })] });
    followBus({ session: "parent", run: 1, changes: [message({ id: 4, kind: "handoff", to: "handoff-1" })] });
    expect(chats.openPanel).toHaveBeenCalledTimes(2);
  });

  it("keeps the newest state when loading and events cross", () => {
    followBus({ session: "parent", run: 5, changes: [message({ id: 2, stage: "answered" }), item(2)] });
    useTeamStore.getState().load("parent", { run: 5, messages: [message({}).message, message({ id: 2 }).message], items: [item(1).item], claims: [] });
    expect(Object.values(team().messages).map((m) => [m.id, m.stage])).toEqual([[1, "agent"], [2, "answered"]]);
    expect(team().items.c1.version).toBe(2);
    // An older plan of this chat does not come back, a newer one starts empty.
    followBus({ session: "parent", run: 4, changes: [message({ id: 9 })] });
    expect(team().run).toBe(5);
    followBus({ session: "parent", run: 6, changes: [message({})] });
    expect([Object.keys(team().messages), team().items]).toEqual([["1"], {}]);
  });
});
