import type { UIMessage } from "@ai-sdk/react";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { showAgentToast } from "@/modules/agents/components/AgentToast";
import { useAgentsStore } from "../store/agentsStore";
import { useBoardStore } from "../store/boardStore";
import {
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
import { openSession } from "./backgroundTasks";
import { type Board, type BoardStart, type NewSubtask, native } from "./native";

/**
 * The coordinator: the main agent's `delegate_tasks` tool. Rust
 * (agent_board.rs) validates the plan and decides what may start; each
 * subtask runs as its own background chat with its specialist role, in its
 * own isolated working copy (agent_workspace.rs). Nothing reaches the project
 * until the user reviews it from the plan board.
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

/** Resolves when the chat's task settles; stops it past its step budget or on abort. */
function settled(session: string, maxSteps: number, signal?: AbortSignal): Promise<TaskRun | undefined> {
  return new Promise((resolve) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      void stopRun(session);
    };
    let seen = false;
    const check = () => {
      const t = getTask(session);
      // Gone after it started: the chat was deleted.
      if (!t && !seen) return;
      seen = true;
      if (t && isTaskActive(t)) {
        if (t.tools.length > maxSteps) stop();
        return;
      }
      unsub();
      signal?.removeEventListener("abort", stop);
      resolve(t);
    };
    const unsub = useTaskStore.subscribe(check);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    check();
  });
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function runSubtask(
  parent: string,
  root: string,
  git: boolean,
  start: BoardStart,
  limits: Board["limits"],
  signal?: AbortSignal,
): Promise<void> {
  const { set } = useBoardStore.getState();
  const roleName = useAgentsStore.getState().roles.find((r) => r.id === start.role)?.name ?? start.role;
  const child = useChatStore.getState().addBackgroundSession(`${roleName} · ${start.title}`);
  let wsId: string;
  try {
    const ws = await native.workspaceCreate(root, newId("w"), git, child, start.overlays);
    wsId = ws.id;
    childRoots.set(child, ws.path);
    useBoardStore.getState().addWorkspace(ws);
  } catch (e) {
    set(await native.boardFinish(parent, start.id, false, `Could not create an isolated workspace: ${e}`, [], 0));
    return;
  }
  childRoles.set(child, start.role);
  set(await native.boardAttach(parent, start.id, child, wsId));
  if (signal?.aborted) return;
  const chat = getOrCreateChat(child);
  void chat.sendMessage({ text: start.prompt });
  const t = await settled(child, limits.max_subtask_steps, signal);
  const report = lastAssistantText(chat.messages);
  const files = await native
    .workspaceChanges(wsId)
    .then((c) => c.map((x) => x.rel))
    .catch(() => t?.filesChanged ?? []);
  const steps = t?.tools.length ?? 0;
  const ok = t?.state === "done";
  const why =
    t?.state === "stopped" && steps > limits.max_subtask_steps
      ? `Stopped: used more than ${limits.max_subtask_steps} tool calls.`
      : t?.error || `Ended: ${t?.state ?? "unknown"}.`;
  set(await native.boardFinish(parent, start.id, ok, ok ? report || "(no report)" : `${why}${report ? `\n${report}` : ""}`, files, steps));
}

/** What the coordinator model gets back once every subtask has settled. */
export function boardSummary(b: Board) {
  return {
    goal: b.goal,
    state: b.state,
    tool_calls: b.steps,
    subtasks: b.subtasks.map((s) => ({
      id: s.id,
      title: s.title,
      role: s.role,
      state: s.state,
      report: s.result,
      files: s.files,
    })),
    note: "Each subtask's changes are in its own isolated working copy, not in the project yet. The user reviews and merges them from the plan board. Summarize the outcome and anything left to do; do not re-apply the changes yourself.",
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
  const { set } = useBoardStore.getState();
  let board: Board;
  try {
    board = await native.boardPlan(parent, goal, subtasks, useAgentsStore.getState().roles.map((r) => r.id));
  } catch (e) {
    return { error: String(e) };
  }
  set(board);
  const onAbort = () => {
    void native.boardCancel(parent).then((b) => b && set(b));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const running = new Map<string, Promise<void>>();
  try {
    const git = await chooseGitWorktrees(root, parent, signal);
    for (;;) {
      if (signal?.aborted) throw abortError();
      const [b, starts] = await native.boardStart(parent);
      set(b);
      for (const st of starts) {
        const p = runSubtask(parent, root, git, st, b.limits, signal)
          .catch(async (e) => set(await native.boardFinish(parent, st.id, false, String(e), [], 0)))
          .finally(() => running.delete(st.id));
        running.set(st.id, p);
      }
      if (running.size === 0) break;
      await Promise.race(running.values());
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // Stop leaves no subtask running on its own.
    if (signal?.aborted) {
      onAbort();
      await Promise.allSettled(running.values());
    }
  }
  const final = (await native.boardGet(parent)) ?? board;
  set(final);
  return boardSummary(final);
}

export function buildCoordinatorTools(sessionId: string, _ctx: ToolContext): ToolSet {
  const roles = useAgentsStore.getState().roles;
  if (roles.length === 0) return {};
  const ids = roles.map((r) => r.id) as [string, ...string[]];
  return {
    delegate_tasks: tool({
      description: `Split a goal that spans areas (for example UI + API + tests) into subtasks and hand each to a specialist agent. Each specialist works in its own isolated copy of the project with only its role's tools; subtasks without dependencies run in parallel, and a subtask that depends on others starts from their finished work and reports. You get every subtask's report back. The user reviews and merges the changes, and approves risky actions, themselves.

Specialists:
${roles.map((r) => `- ${r.id}: ${r.description}`).join("\n")}

Use it for work that genuinely splits; do small single-area changes yourself. Limits: at most 8 subtasks, 3 running at once. Always asks the user before starting.`,
      inputSchema: z.object({
        goal: z.string().describe("The overall goal, one or two sentences."),
        subtasks: z
          .array(
            z.object({
              id: z.string().describe("Short id, letters/digits/-/_ (e.g. 'api')."),
              title: z.string().describe("One-line title shown on the plan board."),
              role: z.enum(ids),
              prompt: z
                .string()
                .describe("Self-contained instructions: the specialist has no memory of this conversation."),
              depends_on: z.array(z.string()).optional().describe("Ids of subtasks that must finish first."),
            }),
          )
          .min(1)
          .max(8),
      }),
      needsApproval: true,
      execute: ({ goal, subtasks }, options) =>
        runBoard(sessionId, goal, subtasks, (options as { abortSignal?: AbortSignal }).abortSignal),
    }),
  };
}

let installed = false;

/** Gives top-level chats the coordinator tool. */
export function installCoordinator(): void {
  if (installed) return;
  installed = true;
  setCoordinatorTools(buildCoordinatorTools);
  // After a restart a subtask chat still works in its copy, never the project.
  void native
    .workspaceList()
    .then((list) => {
      for (const ws of list) {
        useBoardStore.getState().addWorkspace(ws);
        if (ws.session && !childRoots.has(ws.session)) childRoots.set(ws.session, ws.path);
      }
    })
    .catch(() => {});
}
