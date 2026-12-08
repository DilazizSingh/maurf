import type { UIMessage } from "@ai-sdk/react";
import { listen } from "@tauri-apps/api/event";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { showAgentToast } from "@/modules/agents/components/AgentToast";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { delegateName, delegates, useAgentsStore } from "../store/agentsStore";
import { useBoardStore } from "../store/boardStore";
import {
  childModels,
  childRoles,
  childRoots,
  getOrCreateChat,
  setCoordinatorTools,
  stopRun,
} from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import { getTask, isTaskActive, type TaskRun, useTaskStore } from "../store/taskStore";
import type { ToolContext } from "../tools/context";
import { loadGitWorktreeChoice, saveGitWorktreeChoice } from "./agents";
import { openSession, sessionTitle } from "./backgroundTasks";
import {
  type AgentWorkspace,
  type Board,
  type BoardAction,
  type BoardStart,
  type NewSubtask,
  native,
} from "./native";
import { resumeTask } from "./taskRuntime";

/**
 * The coordinator: the main agent's `delegate_tasks` tool. Rust
 * (agent_board.rs) validates the plan, decides what may start and enforces the
 * limits; each subtask runs as its own background chat with its agent's tools,
 * in its own isolated working copy (agent_workspace.rs). In the end Rust merges
 * their work and runs the project's checks on it (agent_merge.rs). Nothing
 * reaches the project until the user applies it from the plan board.
 *
 * The user works on the plan through `actOnPlan`; no tool leads there.
 */

function abortError(): Error {
  return new DOMException("Stopped by user", "AbortError");
}

function lastAssistantText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    const text = m.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("\n")
      .trim();
    if (text) return text;
  }
  return "";
}

/** Asks once, docked in the plan board, before the first Git operation. */
async function chooseGitWorktrees(root: string, session: string, signal?: AbortSignal): Promise<boolean> {
  if (!(await native.workspaceIsGit(root).catch(() => false))) return false;
  const saved = await loadGitWorktreeChoice().catch(() => null);
  if (saved) return saved === "yes";
  showAgentToast({
    agent: "Maurf",
    title: "Agents need one answer",
    body: "Choose how delegated agents get their working copies.",
    onActivate: () => openSession(session),
  });
  const yes = await new Promise<boolean>((resolve, reject) => {
    const onAbort = () => {
      useBoardStore.setState({ gitQuestion: null });
      reject(abortError());
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    useBoardStore.setState({
      gitQuestion: {
        session,
        answer: (v) => {
          signal?.removeEventListener("abort", onAbort);
          useBoardStore.setState({ gitQuestion: null });
          resolve(v);
        },
      },
    });
  });
  await saveGitWorktreeChoice(yes ? "yes" : "no").catch(() => {});
  return yes;
}

/** Resolves when the chat's task settles; an abort stops it. */
function settled(session: string, signal: AbortSignal): Promise<TaskRun | undefined> {
  return new Promise((resolve) => {
    let seen = false;
    const end = (t: TaskRun | undefined) => {
      unsub();
      signal.removeEventListener("abort", stop);
      resolve(t);
    };
    const check = () => {
      const t = getTask(session);
      // Gone after it started: the chat was deleted.
      if (!t && !seen) return;
      seen = true;
      if (!t || !isTaskActive(t)) end(t);
    };
    // Also ends the wait for a chat that had no task yet.
    const stop = () => void stopRun(session).finally(() => end(getTask(session)));
    const unsub = useTaskStore.subscribe(check);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    check();
  });
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** One attempt at a subtask, from its working copy to its report. */
async function runSubtask(b: Board, git: boolean, start: BoardStart, signal: AbortSignal): Promise<void> {
  const { set, addWorkspace } = useBoardStore.getState();
  // Rust ignores the report when the subtask was stopped or reassigned meanwhile.
  const finish = async (ok: boolean, result: string, files: string[]) =>
    set(await native.boardFinish(b.session, start.id, start.attempt, ok, result, files));
  const chats = useChatStore.getState();
  const child = chats.addBackgroundSession(`${delegateName(useAgentsStore.getState(), start.role)} · ${start.title}`);
  let ws: AgentWorkspace | null = null;
  let prompt = start.prompt;
  try {
    if (!b.shared) {
      ws = await native.workspaceCreate(b.root, newId("w"), git, child, start.overlays);
      addWorkspace(ws);
      if (ws.conflicts.length)
        prompt += `\n\nEarlier agents changed the same lines, so these files hold conflict markers (<<<<<<< other agents). Resolve them as part of your subtask: ${ws.conflicts.join(", ")}`;
    }
    childRoots.set(child, ws?.path ?? b.root);
    childRoles.set(child, start.role);
    if (start.model) childModels.set(child, start.model);
    set(await native.boardAttach(b.session, start.id, start.attempt, child, ws?.id ?? null));
  } catch (e) {
    chats.deleteSession(child);
    if (ws) void native.workspaceDiscard(ws.id, false).catch(() => {});
    return finish(false, `The agent could not start: ${e}`, []);
  }
  try {
    if (signal.aborted) return;
    const chat = getOrCreateChat(child);
    void chat.sendMessage({ text: prompt });
    const t = await settled(child, signal);
    const report = lastAssistantText(chat.messages);
    const inProject = (t?.filesChanged ?? []).map((f) =>
      f.startsWith(b.root) ? f.slice(b.root.length).replace(/^[\\/]+/, "") : f,
    );
    const files = ws
      ? await native.workspaceChanges(ws.id).then((c) => c.map((x) => x.rel)).catch(() => inProject)
      : inProject;
    const ok = t?.state === "done";
    const why = t?.error || (t?.state === "stopped" ? "Stopped by the user." : `Ended: ${t?.state ?? "its chat was deleted"}.`);
    await finish(ok, ok ? report || "(no report)" : `${why}${report ? `\n${report}` : ""}`, files);
  } finally {
    // Dev servers and watchers it started end with it.
    void native.shellBgKillSession(child).catch(() => {});
  }
}

/** Wakes the loop of each plan in progress. */
const wakes = new Map<string, () => void>();

const ended = (b: Board) => b.state === "done" || b.state === "cancelled";

/** What the user does with a plan, from the plan board. */
export async function actOnPlan(session: string, action: BoardAction): Promise<void> {
  const { bySession, set } = useBoardStore.getState();
  const was = bySession[session]?.subtasks.filter((s) => s.state === "running" && s.child) ?? [];
  const b = await native.boardAct(session, action, delegates(useAgentsStore.getState()));
  set(b);
  const working = new Set(b.subtasks.filter((s) => s.state === "running").map((s) => s.child));
  // Before another agent takes over: without isolated copies they share files.
  await Promise.all(was.map((s) => s.child && !working.has(s.child) && stopRun(s.child)));
  if (action.kind === "raise")
    for (const child of working) if (child && getTask(child)?.budgetHold) resumeTask(child);
  wakes.get(session)?.();
}

/** Starts a drafted plan. `reviewed` is false when the auto-run setting does it. */
export async function runPlan(session: string, reviewed: boolean): Promise<void> {
  const b = useBoardStore.getState().bySession[session];
  if (!b) return;
  const shared = await native.workspaceUnsupported(b.root);
  await actOnPlan(session, { kind: "run", shared, reviewed });
}

/** Tells the user about a plan that waits for them. The plan board is docked in
 *  the AI panel, so that opens when this chat is the current one. */
function callUser(b: Board, body: string) {
  const chats = useChatStore.getState();
  if (chats.activeSessionId === b.session) return chats.openPanel();
  showAgentToast({
    agent: "Maurf",
    title: `“${sessionTitle(b.session)}” needs you`,
    body,
    onActivate: () => openSession(b.session),
  });
}

/** Runs a plan until it is done, stopped, or handed back for a new one. With
 *  `auto` it starts without the user's review. */
async function drive(session: string, auto: boolean, signal?: AbortSignal): Promise<Board> {
  const { set } = useBoardStore.getState();
  const halt = new AbortController();
  const running = new Set<Promise<void>>();
  let woken = false;
  let resolve = () => {};
  const wake = () => {
    woken = true;
    resolve();
  };
  const sleep = async () => {
    if (!woken)
      await new Promise<void>((r) => {
        resolve = r;
      });
    woken = false;
  };
  const cancel = () => native.boardAct(session, { kind: "cancel" }, []).then(set, () => {});
  const onAbort = () => {
    halt.abort();
    // Now, not after the check that may be running: this is what ends it.
    void cancel();
    wake();
  };
  wakes.set(session, wake);
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let git: boolean | null = null;
  let called = false;
  let last: Board | undefined;
  try {
    for (;;) {
      if (halt.signal.aborted) throw abortError();
      const now = useBoardStore.getState().bySession[session];
      if (now?.state === "draft" && auto) {
        auto = false;
        await runPlan(session, false);
        continue;
      }
      if (now?.state === "draft") {
        if (!called) callUser(now, "A plan is ready for you to review.");
        called = true;
        await sleep();
        continue;
      }
      git ??= !!now && !now.shared && (await chooseGitWorktrees(now.root, session, halt.signal));
      const [b, starts] = await native.boardStart(session);
      set(b);
      last = b;
      for (const st of starts) {
        const p: Promise<void> = runSubtask(b, git, st, halt.signal)
          .catch(async (e) => set(await native.boardFinish(session, st.id, st.attempt, false, String(e), [])))
          .finally(() => {
            running.delete(p);
            wake();
          });
        running.add(p);
      }
      if (b.state === "merging" && !b.merge) {
        set(await native.boardMerge(session, usePreferencesStore.getState().approvalStrictness));
        continue;
      }
      if (ended(b) || b.state === "replan") return b;
      if (b.waiting && !called) callUser(b, b.hold ?? "A subtask or check failed. Choose how the plan goes on.");
      called = b.waiting;
      await sleep();
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    wakes.delete(session);
    if (!last || !(ended(last) || last.state === "replan")) {
      // Stopped or broken: no agent goes on by itself.
      halt.abort();
      await cancel();
      await Promise.allSettled(running);
    }
  }
}

/** What the main agent gets back once the plan has settled. */
export function boardSummary(b: Board) {
  const m = b.merge;
  return {
    goal: b.goal,
    state: b.state === "replan" ? "new_plan_wanted" : b.state,
    subtasks: b.subtasks.map((s) => ({
      id: s.id,
      title: s.title,
      agent: s.role,
      state: s.state,
      report: s.result,
      files: s.files,
    })),
    verification: m && {
      result: m.state,
      files: m.files,
      overlapping_files: m.conflicts,
      error: m.error ?? undefined,
      checks: m.checks.map((c) => ({
        command: c.command,
        result: c.state,
        output: c.state === "failed" ? c.output : undefined,
      })),
    },
    note:
      b.state === "replan"
        ? "The user wants a new plan for what is left. Call delegate_tasks again with the same goal and only the remaining work: subtasks that are done stay, with their changes, and can be named in depends_on. Address why things failed. For overlapping_files, add a subtask that depends on the ones that changed them and resolves the conflicts."
        : `${
            b.shared
              ? "The agents worked in the project itself, so their changes are there already."
              : "The merged result is in its own working copy, not in the project: the user reviews and applies it from the plan board. Do not apply the changes yourself."
          } Write the user a short summary: what was done, how verification went, and anything left to do.`,
  };
}

export async function runBoard(
  parent: string,
  goal: string,
  subtasks: NewSubtask[],
  signal?: AbortSignal,
): Promise<ReturnType<typeof boardSummary> | { error: string }> {
  const root = useChatStore.getState().live.getWorkspaceRoot();
  if (!root) return { error: "Open a project folder first: delegated agents work in isolated copies of it." };
  const team = usePreferencesStore.getState().agentTeam;
  const { set, setDraft } = useBoardStore.getState();
  try {
    set(
      await native.boardPlan(parent, root, goal, subtasks, delegates(useAgentsStore.getState()), {
        max_running: team.maxRunning,
        max_agents: team.maxAgents,
        max_total_steps: team.maxSteps,
        max_subtask_steps: team.maxAgentSteps,
        max_tokens: team.maxTokens,
        max_cost: team.maxCost,
      }),
    );
    setDraft(parent, undefined);
  } catch (e) {
    return { error: String(e) };
  }
  return boardSummary(await drive(parent, team.autoRun, signal));
}

export function buildCoordinatorTools(sessionId: string, _ctx: ToolContext): ToolSet {
  const agents = delegates(useAgentsStore.getState());
  if (agents.length === 0) return {};
  return {
    delegate_tasks: tool({
      description: `Split a goal that spans areas (for example UI + API + tests) into subtasks and hand each to an agent. Subtasks without dependencies run in parallel; one that depends on others starts from their finished work and reports. Afterwards their work is merged and checked with the project's build and tests, and you get every report and the result back to summarize.

Agents:
${agents.map((a) => `- ${a.id}: ${a.name}. ${a.description}`).join("\n")}

The user reviews and edits the plan before anything runs, approves risky actions, and applies the result to the project themselves. Use it for work that genuinely splits; do small single-area changes yourself. Look at the code first, so subtasks name real files and two that run in parallel don't edit the same ones. At most 12 subtasks.`,
      inputSchema: z.object({
        goal: z.string().describe("The overall goal, one or two sentences."),
        subtasks: z
          .array(
            z.object({
              id: z.string().describe("Short id, letters/digits/-/_ (e.g. 'api')."),
              title: z.string().describe("One-line title shown on the plan board."),
              role: z.string().optional().describe("The agent's id. Left out, the best match is picked."),
              prompt: z
                .string()
                .describe("Self-contained instructions: the agent has no memory of this conversation."),
              expected_output: z.string().optional().describe("What must exist or be true when it is done."),
              files: z
                .array(z.string())
                .optional()
                .describe("Files it will likely create or change, relative to the project. Leave out if it only reads."),
              depends_on: z.array(z.string()).optional().describe("Ids of subtasks that must finish first."),
            }),
          )
          .min(1)
          .max(12),
      }),
      execute: ({ goal, subtasks }, options) =>
        runBoard(sessionId, goal, subtasks, (options as { abortSignal?: AbortSignal }).abortSignal),
    }),
  };
}

let installed = false;

/** Gives top-level chats the coordinator tool, and follows what Rust reports. */
export function installCoordinator(): void {
  if (installed) return;
  installed = true;
  setCoordinatorTools(buildCoordinatorTools);
  const { set, addWorkspace } = useBoardStore.getState();
  void listen<Board>("agent-board", (e) => set(e.payload));
  void listen<{ session: string; label: string; seconds: number | null }>("ai-provider-wait", ({ payload: p }) =>
    useTaskStore.getState().patch(p.session, {
      providerWait: p.seconds === null ? null : { label: p.label, seconds: p.seconds },
    }),
  );
  // The main agent was asked for a new plan and ended without one.
  useTaskStore.subscribe(() => {
    for (const b of Object.values(useBoardStore.getState().bySession)) {
      if (b.state !== "replan" || isTaskActive(getTask(b.session))) continue;
      set({ ...b, state: "cancelled" });
      void actOnPlan(b.session, { kind: "cancel" }).catch(() => {});
    }
  });
  // After a restart a subtask chat still works in its copy, never the project,
  // and keeps its agent's tools.
  void native
    .boardRestore()
    .then((children) => {
      for (const [chat, agent] of children) if (!childRoles.has(chat)) childRoles.set(chat, agent);
    })
    .catch(() => {});
  void native
    .workspaceList()
    .then((list) => {
      for (const ws of list) {
        addWorkspace(ws);
        if (ws.session && !childRoots.has(ws.session)) childRoots.set(ws.session, ws.path);
      }
    })
    .catch(() => {});
}
