import type { UIMessage } from "@ai-sdk/react";
import { listen } from "@tauri-apps/api/event";
import { generateId, tool, type ToolSet } from "ai";
import { toast } from "sonner";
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
  type MissionRun,
  missionRuns,
  setCoordinatorTools,
  stopRun,
  targetForChat,
} from "../store/chatRuntime";
import { getChat, useChatStore } from "../store/chatStore";
import { getTask, isTaskActive, type TaskRun, useTaskStore } from "../store/taskStore";
import { useTeamStore } from "../store/teamStore";
import type { ToolContext } from "../tools/context";
import { loadGitWorktreeChoice, saveGitWorktreeChoice } from "./agents";
import { openSession, sessionTitle } from "./backgroundTasks";
import {
  type AgentWorkspace,
  type Board,
  type BoardAction,
  type BoardStart,
  type BusChanges,
  type NewSubtask,
  native,
} from "./native";
import { loadMessages } from "./sessions";
import { teamDirective } from "./slashCommands";
import { teamRunBudget } from "./teamSetup";
import { resumeTask } from "./taskRuntime";
import { cleanUpPlan, setReviewedListener } from "./workspaceReview";

/**
 * The coordinator: the main agent's `delegate_tasks` tool. Rust
 * (agent_board.rs) validates the plan, decides what may start and enforces the
 * limits; each subtask runs as its own background chat with its agent's tools,
 * in its own isolated working copy (agent_workspace.rs). While they run they
 * message each other and share what they know (agent_bus.rs). In the end Rust merges
 * their work and runs the project's checks on it (agent_merge.rs). Nothing
 * reaches the project until the user accepts it from the plan board. Then the
 * checks run once more, in the project, and the chat hears how that went.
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

/** Resolves when the chat's task, the one after `before`, settles; an abort stops it. */
function settled(session: string, signal: AbortSignal, before?: string): Promise<TaskRun | undefined> {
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
      if ((!t && !seen) || (t && t.id === before)) return;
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

/** How often an agent that is done goes on for questions and work it was sent meanwhile. */
const MAX_FOLLOW_UPS = 3;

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
      const { sharePackages } = usePreferencesStore.getState().agentTeam;
      ws = await native.workspaceCreate(b.root, newId("w"), git, child, start.overlays, sharePackages);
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
    const reports: string[] = [];
    const changed = new Set<string>();
    let t: TaskRun | undefined;
    for (let turn = 0; ; turn++) {
      void chat.sendMessage({ text: prompt });
      t = await settled(child, signal, t?.id);
      const said = lastAssistantText(chat.messages);
      if (said && said !== reports[reports.length - 1]) reports.push(said);
      for (const f of t?.filesChanged ?? []) changed.add(f);
      if (t?.state !== "done" || signal.aborted || turn === MAX_FOLLOW_UPS) break;
      const open = await native.busInbox(child, true).catch(() => null);
      if (!open) break;
      prompt = `${open}\n\nBefore you finish: answer open questions with answer_agent, and do work that was handed over to you if it fits your subtask. Then report only what you added or changed since your last report.`;
    }
    const report = reports.join("\n\n");
    const inProject = [...changed].map((f) =>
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
  if (action.kind === "raise") release(b);
  wakes.get(session)?.();
}

/** Lets agents go on that waited for a limit of their plan. */
function release(b: Board) {
  for (const s of b.subtasks) if (s.state === "running" && s.child && getTask(s.child)?.budgetHold) resumeTask(s.child);
}

const strictness = () => usePreferencesStore.getState().approvalStrictness;

/** Has the chat's model propose how agents' overlapping changes go together. */
export async function resolveConflicts(session: string): Promise<void> {
  const { set } = useBoardStore.getState();
  set(await native.boardResolve(session, targetForChat(session), strictness()));
  wakes.get(session)?.();
}

/** Adds text to the end of the agent's last answer, once it is through. */
async function tell(session: string, text: string): Promise<void> {
  while (isTaskActive(getTask(session)))
    await new Promise<void>((resolve) => {
      const unsub = useTaskStore.subscribe(() => {
        unsub();
        resolve();
      });
    });
  const add = (messages: UIMessage[]): UIMessage[] => {
    const part = { type: "text" as const, text };
    const last = messages[messages.length - 1];
    return last?.role === "assistant"
      ? [...messages.slice(0, -1), { ...last, parts: [...last.parts, part] }]
      : [...messages, { id: generateId(), role: "assistant", parts: [part] }];
  };
  const chat = getChat(session);
  if (chat) {
    chat.messages = add(chat.messages);
    return;
  }
  const saved = await loadMessages(session);
  if (saved) useChatStore.getState().persistMessages(session, add(saved));
}

/** What the chat hears after the user accepted files. */
export function projectReport(files: string[], v: NonNullable<Board["verified"]>): string {
  const shown = files.slice(0, 20).map((f) => `\`${f}\``);
  if (files.length > shown.length) shown.push(`${files.length - shown.length} more`);
  const checks = v.checks.map((c) => {
    const took = c.ms ? ` (${(c.ms / 1000).toFixed(1)}s)` : "";
    const output = c.state === "failed" && c.output ? `\n\n\`\`\`\`text\n${c.output.slice(-3000)}\n\`\`\`\`\n` : "";
    return `- \`${c.command}\`: ${c.state}${took}${output}`;
  });
  const result = {
    passed: "The project's checks pass:",
    failed: "**The project's checks fail now:**",
    unchecked: "No build or test command was found, so nothing was run.",
    cancelled: "The checks were not run to the end:",
  }[v.state as string];
  return [`Applied to the project: ${shown.join(", ")}.`, result ?? `The checks could not run: ${v.error}`, checks.join("\n")]
    .filter(Boolean)
    .join("\n\n");
}

/** Plans whose checks run in the project; true when they must run again after. */
const verifying = new Map<string, boolean>();

/** Runs a plan's checks in the project and tells the chat. `allowed`: the user
 *  agreed to the commands just now. */
export async function checkProject(session: string, allowed: boolean): Promise<void> {
  if (verifying.has(session)) {
    verifying.set(session, true);
    return;
  }
  verifying.set(session, false);
  let b: Board;
  let again: boolean | undefined;
  try {
    b = await native.boardVerify(session, strictness(), allowed);
    useBoardStore.getState().set(b);
  } finally {
    again = verifying.get(session);
    verifying.delete(session);
  }
  if (again) return checkProject(session, allowed);
  if (b.verified?.state === "ask") return callUser(b, "Your project's checks need your OK before they run.");
  const files = Object.entries(useBoardStore.getState().reviews[b.merge?.workspace ?? ""]?.files ?? {});
  const accepted = files.filter(([, state]) => state === "accepted").map(([rel]) => rel);
  if (b.verified) await tell(session, projectReport(accepted, b.verified));
}

/** The user decided on every file of a plan's result. */
export async function afterReview(ws: string): Promise<void> {
  const { bySession, reviews } = useBoardStore.getState();
  let b = Object.values(bySession).find((x) => x.merge?.workspace === ws);
  // One agent's own copy stays until it is cleaned up.
  if (!b) return;
  if (b.state === "merging" && b.waiting) await actOnPlan(b.session, { kind: "finish" });
  b = useBoardStore.getState().bySession[b.session];
  if (!ended(b)) return;
  const decided = Object.values(reviews[ws]?.files ?? {});
  // What was rejected is nowhere else: the user removes those copies.
  if (decided.every((s) => s === "accepted")) await cleanUpPlan(b.session);
  if (decided.includes("accepted")) await checkProject(b.session, false);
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
  let merged: string | null | undefined;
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
        // Merging again replaces the copy: decisions were about the old one.
        if (merged) useBoardStore.getState().setReview(merged, { files: {}, list: [], conflicts: 0 });
        const done = await native.boardMerge(session, strictness());
        merged = done.merge?.workspace;
        set(done);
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
              : "The merged result is in its own working copy, not in the project: the user reviews and accepts it in the plan board's Changes tab, and then the checks run in the project. Do not apply the changes yourself."
          } Write the user a short summary: what was done, how verification went, and anything left to do.`,
  };
}

/** The agents a chat's plans may use: those picked for its Mission Control run, else all. */
function agentsFor(session: string) {
  const all = delegates(useAgentsStore.getState());
  const picked = missionRuns.get(session)?.agents ?? [];
  const some = all.filter((a) => picked.includes(a.id));
  return some.length ? some : all;
}

export async function runBoard(
  parent: string,
  goal: string,
  subtasks: NewSubtask[],
  signal?: AbortSignal,
): Promise<(ReturnType<typeof boardSummary> & { shared_context?: string }) | { error: string }> {
  const root = useChatStore.getState().live.getWorkspaceRoot();
  if (!root) return { error: "Open a project folder first: delegated agents work in isolated copies of it." };
  const team = usePreferencesStore.getState().agentTeam;
  const mission = missionRuns.get(parent);
  const { set, setDraft } = useBoardStore.getState();
  try {
    set(
      await native.boardPlan(
        parent,
        root,
        goal,
        subtasks.map((s) => ({ ...s, model: s.model ?? mission?.model ?? null })),
        agentsFor(parent),
        {
          max_running: team.maxRunning,
          max_agents: team.maxAgents,
          max_total_steps: team.maxSteps,
          max_subtask_steps: team.maxAgentSteps,
          max_tokens: team.maxTokens,
          max_cost: mission?.budget ?? teamRunBudget(team.maxCost),
          max_disk_gb: team.maxDiskGb,
        },
      ),
    );
    setDraft(parent, undefined);
  } catch (e) {
    return { error: String(e) };
  }
  // A run started from Mission Control always waits for the user's review.
  const summary = boardSummary(await drive(parent, team.autoRun && !mission, signal));
  const shared = await native.busDigest(parent).catch(() => null);
  return { ...summary, shared_context: shared ?? undefined };
}

/** Starts a run from Mission Control: a new chat whose main agent plans the goal
 *  with the picked agents. The plan waits for the user's review. */
export function startMission(goal: string, run: MissionRun): string {
  const root = useChatStore.getState().live.getWorkspaceRoot();
  if (!root) throw new Error("Open a project folder first: agents work in isolated copies of it.");
  const oneLine = goal.trim().replace(/\s+/g, " ");
  const session = useChatStore
    .getState()
    .addBackgroundSession(`Run · ${oneLine.length > 48 ? `${oneLine.slice(0, 48)}…` : oneLine}`);
  missionRuns.set(session, run);
  if (run.model) childModels.set(session, run.model);
  void getOrCreateChat(session).sendMessage({ text: teamDirective(goal.trim()) });
  return session;
}

export function buildCoordinatorTools(sessionId: string, _ctx: ToolContext): ToolSet {
  const agents = agentsFor(sessionId);
  if (agents.length === 0) return {};
  return {
    delegate_tasks: tool({
      description: `Split a goal that spans areas (for example UI + API + tests) into subtasks and hand each to an agent. Subtasks without dependencies run in parallel; one that depends on others starts from their finished work and reports. While they run, agents can ask each other, share interfaces and findings, and hand work over. Each works in a copy of the project of its own, so subtasks may change the same files: their work is merged line by line afterwards and checked with the project's build and tests, and you get every report and the result back to summarize.

Agents:
${agents.map((a) => `- ${a.id}: ${a.name}. ${a.description}`).join("\n")}

The user reviews and edits the plan before anything runs, approves risky actions, and applies the result to the project themselves. Use it for work that genuinely splits; do small single-area changes yourself. Look at the code first, so subtasks name real files. Two that would rewrite the same lines belong together, or one after the other. At most 12 subtasks.`,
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

/** Puts the agents' news on the plan board, and calls the user for what is theirs to decide. */
export function followBus(p: BusChanges): void {
  useTeamStore.getState().apply(p);
  const b = useBoardStore.getState().bySession[p.session];
  if (!b) return;
  for (const c of p.changes) {
    if (!("message" in c)) continue;
    const m = c.message;
    if (m.kind === "request" && m.to === "user") callUser(b, `An agent asks: ${m.text.slice(0, 200)}`);
    if (m.kind === "handoff" && b.subtasks.some((s) => s.id === m.to && s.state === "proposed"))
      callUser(b, "An agent wants to hand work over. It starts once you agree.");
  }
}

let installed = false;

/** Gives top-level chats the coordinator tool, and follows what Rust reports. */
export function installCoordinator(): void {
  if (installed) return;
  installed = true;
  setCoordinatorTools(buildCoordinatorTools);
  const { set, addWorkspace } = useBoardStore.getState();
  setReviewedListener((ws) => void afterReview(ws).catch((e) => toast.error("Not finished", { description: String(e) })));
  void listen<Board>("agent-board", ({ payload: b }) => {
    const held = useBoardStore.getState().bySession[b.session]?.hold;
    set(b);
    // There is room on the disk again.
    if (held && !b.hold) {
      release(b);
      wakes.get(b.session)?.();
    }
  });
  void listen<BusChanges>("agent-bus", ({ payload: p }) => followBus(p));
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
      return native.workspaceLeftovers();
    })
    .then((leftovers) => useBoardStore.setState({ leftovers }))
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
