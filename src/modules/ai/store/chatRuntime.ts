import { Chat, type UIMessage } from "@ai-sdk/react";
import {
  type ChatTransport,
  type ToolSet,
  getToolName,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
} from "ai";
import {
  getModel,
  isCompatModelId,
  isKnownModelId,
  providerNeedsKey,
} from "../config";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Preferences } from "@/modules/settings/store";
import { BUILTIN_AGENTS, ROLE_PREFIX } from "../lib/agents";
import type { AgentRole } from "../lib/native";
import { boardOfChild } from "./boardStore";
import { accessOf, isLocked, useAccessStore } from "../lib/modelAccess";
import { isCategory, type ModelCategory, refKey, useCapsStore } from "../lib/modelCaps";
import {
  buildModelGroups,
  choiceOf,
  describeModel,
  type ModelChoice,
  type ModelRef,
  modelRef,
  optionRef,
  providerOfModel,
} from "../lib/modelOptions";
import { contextForRequest } from "../lib/promptContext";
import { routeChat, routeNextStep, routeOf, targetOf } from "../lib/routing";
import { delegates, useAgentsStore } from "./agentsStore";
import { useContextStore } from "./contextStore";
import { type AgentMode, canAct, usePlanStore } from "./planStore";
import { createContextAwareTransport, type LiveSnapshot } from "../lib/transport";
import { native } from "../lib/native";
import { setBudgetHold } from "../lib/nativeModel";
import { buildTeamTools, TEAM_TOOLS } from "../tools/team";
import { embeddedAgent } from "@/modules/embedded/native";
import { useEmbeddedStore } from "@/modules/embedded/store";
import { projectInstructions } from "../lib/teamSetup";
import type { ToolContext } from "../tools/tools";
import {
  budgetOverridden,
  finishRequest,
  holdForBudget,
  cancelResuming,
  markResuming,
  markTaskFailed,
  markTaskStopped,
  releasePause,
  setQueuedListener,
  setSessionDescriber,
  startRequest,
} from "../lib/taskRuntime";
import {
  notifyIfBackground,
  notifyQueued,
  notifyStopped,
  sessionTitle,
} from "../lib/backgroundTasks";
import type { FileDrift } from "../lib/native";
import { RESUMABLE, resumePrompt } from "../lib/taskResume";
import { getTask, isTaskActive, useTaskStore } from "./taskStore";
import { useTodosStore } from "./todoStore";
import {
  chats,
  flushPersist,
  getChat,
  getActiveProviderKey,
  seedMessages,
  touchChat,
  useChatStore,
} from "./chatStore";

/** Sessions whose Stop is closing tool calls: no auto-continue meanwhile. */
const holdAutoSend = new Set<string>();

setSessionDescriber(sessionTitle);
setQueuedListener(notifyQueued);
setBudgetHold(holdForBudget);

/** Chats started by `delegate_tasks`: the specialist role each one runs as. */
export const childRoles = new Map<string, string>();
/** ...and the isolated working copy each one works in, instead of the project. */
export const childRoots = new Map<string, string>();
/** ...and the model (an option key) the user gave that subtask alone. */
export const childModels = new Map<string, string>();

/** What the user chose for a run started from Mission Control, by its coordinator chat. */
export type MissionRun = {
  /** Agent ids the plan may use; empty for all. */
  agents: string[];
  /** An option key, for the orchestrator and every subtask; null for Auto. */
  model: string | null;
  /** Dollars for the whole run; null for the setting. */
  budget: number | null;
};
export const missionRuns = new Map<string, MissionRun>();

/** Test runs from the agent library: the agent each chat tries, read-only. */
export const trialRuns = new Map<string, string>();

const runsSubtask = (sessionId: string) => boardOfChild(sessionId)?.subtask.state === "running";

/** Adds the coordinator's tools to chats that are not themselves subtasks. */
let coordinatorTools: ((sessionId: string, ctx: ToolContext) => ToolSet) | null = null;
export function setCoordinatorTools(fn: (sessionId: string, ctx: ToolContext) => ToolSet): void {
  coordinatorTools = fn;
}

function findRole(id: string | null | undefined): AgentRole | undefined {
  return id ? delegates(useAgentsStore.getState()).find((r) => r.id === id) : undefined;
}

/** The role a new task in `sessionId` starts with: a delegated chat's, else the picked specialist. */
export function roleForNewTask(sessionId: string): string | null {
  const child = childRoles.get(sessionId);
  if (child) return child;
  // The orchestrator of a Mission Control run plans with every tool, not as a specialist.
  if (missionRuns.has(sessionId)) return null;
  const trial = trialRuns.get(sessionId);
  if (trial) return trial;
  const active = useAgentsStore.getState().activeId;
  return active.startsWith(ROLE_PREFIX) ? active.slice(ROLE_PREFIX.length) : null;
}

/** A model of this kind that can run now, the selected one first. */
export function connectedModel(category: ModelCategory): string | null {
  const { apiKeys, invalidProviders: invalid, selectedModelId, autoModel } =
    useChatStore.getState();
  const prefs = usePreferencesStore.getState();
  const { caps } = useCapsStore.getState();
  const localOnly = autoModel && prefs.routing.localOnly;
  const fits = (r: ModelRef) => {
    const known = caps[refKey(r)];
    return known?.category === category && (known.local || !localOnly);
  };
  if (fits(modelRef(selectedModelId, prefs))) return selectedModelId;
  const options = buildModelGroups({ apiKeys, invalid, prefs }).flatMap((g) => g.options);
  return options.find((o) => fits(optionRef(o, prefs)))?.modelId ?? null;
}

/** A role's preferred model when it can run (known, with a key), else null.
 *  "coding", "reasoning" and "fast" stand for any connected model of that kind. */
export function roleModel(
  role: AgentRole | undefined,
  apiKeys = useChatStore.getState().apiKeys,
): string | null {
  const id = role?.model;
  if (!id) return null;
  if (isCompatModelId(id)) return id;
  if (isCategory(id)) return connectedModel(id);
  if (!isKnownModelId(id)) return null;
  const provider = getModel(id).provider;
  const refused = isLocked(accessOf(useAccessStore.getState().reports, provider, id));
  return refused || (providerNeedsKey(provider) && !apiKeys[provider]) ? null : id;
}

/** The model a chat's next request uses: its task's specialist may pin one, and
 *  Auto chooses one for each prompt. */
function modelForChat(sessionId: string): ModelChoice<Preferences> {
  const prefs = usePreferencesStore.getState();
  const own = childModels.get(sessionId);
  if (own) return choiceOf(own, prefs);
  const pinned = roleModel(findRole(getTask(sessionId)?.role));
  const route = routeOf(sessionId);
  if (pinned || !route)
    return { modelId: pinned ?? useChatStore.getState().selectedModelId, prefs };
  return choiceOf(route.key, prefs);
}

/** The same, for requests Rust makes on a chat's behalf. */
export const targetForChat = (sessionId: string) => targetOf(modelForChat(sessionId));

/** The instructions of a role, else of the agent picked in the composer. */
export function personaOf(roleId: string | null | undefined) {
  const role = findRole(roleId);
  if (role) return { name: `${role.name} specialist`, instructions: role.instructions };
  const { activeId, customAgents } = useAgentsStore.getState();
  const all = [...BUILTIN_AGENTS, ...customAgents];
  const a = all.find((x) => x.id === activeId) ?? BUILTIN_AGENTS[0];
  return { name: a.name, instructions: a.instructions };
}

/** What is on screen now, as requests tell it. */
export function liveSnapshot(): LiveSnapshot {
  const { live } = useChatStore.getState();
  return {
    cwd: live.getCwd(),
    terminalPrivate: live.isActiveTerminalPrivate(),
    workspaceRoot: live.getWorkspaceRoot(),
    activeFile: live.getActiveFile(),
  };
}

const modeOf = (sessionId: string): AgentMode =>
  // A subtask was approved to make changes: switching the panel's mode later does not stop it.
  // A Mission Control run needs delegate_tasks, which Ask and Plan modes leave out.
  // A test run of an agent is read-only, whatever its definition allows.
  trialRuns.has(sessionId)
    ? "ask"
    : childRoles.has(sessionId) || missionRuns.has(sessionId)
      ? "agent"
      : usePlanStore.getState().mode;

function makeChat(sessionId: string): Chat<UIMessage> {
  const isActive = () => useChatStore.getState().activeSessionId === sessionId;
  const readCache = new Map<string, { size: number; hash: number }>();
  const childRoot = () => childRoots.get(sessionId) ?? null;
  const toolContext: ToolContext = {
    getCwd: () => childRoot() ?? useChatStore.getState().live.getCwd(),
    getWorkspaceRoot: () => childRoot() ?? useChatStore.getState().live.getWorkspaceRoot(),
    getTerminalContext: () => useChatStore.getState().live.getTerminalContext(),
    isActiveTerminalPrivate: () =>
      useChatStore.getState().live.isActiveTerminalPrivate(),
    injectIntoActivePty: (text) =>
      useChatStore.getState().live.injectIntoActivePty(text),
    openPreview: (url) => useChatStore.getState().live.openPreview(url),
    spawnAgent: (prompt) =>
      useChatStore.getState().live.spawnManagedAgent(prompt, sessionId),
    readAgentOutput: (leafId) =>
      useChatStore.getState().live.readLeafBuffer(leafId),
    readCache,
    getSessionId: () => sessionId,
    isolated: () => childRoots.has(sessionId),
    getModel: () => modelForChat(sessionId),
    // One level of delegation: a subtask's chat never gets the coordinator's tools,
    // but ones to work with the plan's other agents.
    extraTools: () => {
      if (!childRoles.has(sessionId)) return coordinatorTools?.(sessionId, toolContext) ?? {};
      const plan = runsSubtask(sessionId) && boardOfChild(sessionId)?.board.session;
      return plan ? buildTeamTools(sessionId, () => targetForChat(plan)) : {};
    },
  };

  const transport = createContextAwareTransport({
    getKeys: () => useChatStore.getState().apiKeys,
    toolContext,
    getModelId: () => modelForChat(sessionId).modelId,
    describeModel: (id) => {
      const { task, reason } = routeOf(sessionId) ?? {};
      const stamp = describeModel(id, modelForChat(sessionId).prefs);
      return reason ? { ...stamp, task, reason } : stamp;
    },
    onNextStep: async (messages) =>
      canAct(modeOf(sessionId)) && routeNextStep(sessionId, messages),
    getCustomInstructions: () =>
      usePreferencesStore.getState().customInstructions,
    getProjectInstructions: projectInstructions,
    // An agent in a copy of the project gets no firmware tools, so no board either.
    getBoardContext: async () =>
      childRoot() || !useEmbeddedStore.getState().project
        ? null
        : embeddedAgent.context().catch(() => null),
    // A subtask whose agent was deleted since still gets no more than agents do.
    getAllowedTools: () => {
      const own =
        findRole(getTask(sessionId)?.role)?.tools ??
        (childRoles.has(sessionId) ? useAgentsStore.getState().delegatedTools : null);
      return own && runsSubtask(sessionId) ? [...own, ...TEAM_TOOLS] : own;
    },
    // Rust counts and limits a subtask's steps (agent_board.rs).
    // An agent file's own step limit holds in a chat too.
    getMaxSteps: () => (runsSubtask(sessionId) ? 1000 : (findRole(getTask(sessionId)?.role)?.max_steps ?? undefined)),
    // A task keeps the role it started with, whatever is picked later.
    getAgentPersona: () => personaOf(getTask(sessionId)?.role),
    getLive: () => {
      const root = childRoot();
      return root
        ? { cwd: root, terminalPrivate: false, workspaceRoot: root, activeFile: null }
        : liveSnapshot();
    },
    getMode: () => modeOf(sessionId),
    // A subtask's working copy is not a project of its own: its cost is the project's.
    getUsageTag: () => ({
      project: (childRoot() ? null : getTask(sessionId)?.root) ?? liveSnapshot().workspaceRoot ?? undefined,
      mode: childRoles.has(sessionId) ? "subtask" : modeOf(sessionId),
      task: getTask(sessionId)?.id,
      session: sessionId,
      override: budgetOverridden(sessionId),
    }),
    getLmstudioBaseURL: () => usePreferencesStore.getState().lmstudioBaseURL,
    getLmstudioModelId: () => usePreferencesStore.getState().lmstudioModelId,
    getMlxBaseURL: () => usePreferencesStore.getState().mlxBaseURL,
    getMlxModelId: () => usePreferencesStore.getState().mlxModelId,
    getOllamaBaseURL: () => usePreferencesStore.getState().ollamaBaseURL,
    getOllamaModelId: () => usePreferencesStore.getState().ollamaModelId,
    getOpenaiCompatibleBaseURL: () =>
      usePreferencesStore.getState().openaiCompatibleBaseURL,
    getOpenaiCompatibleModelId: () =>
      usePreferencesStore.getState().openaiCompatibleModelId,
    getOpenaiCompatibleContextLimit: () =>
      usePreferencesStore.getState().openaiCompatibleContextLimit,
    getOpenrouterModelId: () => modelForChat(sessionId).prefs.openrouterModelId,
    getOpenrouterContextLimit: () => modelForChat(sessionId).prefs.openrouterContextLimit,
    getNvidiaModelId: () => modelForChat(sessionId).prefs.nvidiaModelId,
    getCustomEndpoints: () => usePreferencesStore.getState().customEndpoints,
    getCustomEndpointKeys: () => useChatStore.getState().customEndpointKeys,
    onRequestStart: async (messages, abortSignal) => {
      const role = roleForNewTask(sessionId);
      await startRequest(
        sessionId,
        messages,
        {
          modelId:
            (childModels.has(sessionId) ? modelForChat(sessionId).modelId : roleModel(findRole(role))) ??
            useChatStore.getState().selectedModelId,
          root: childRoot() ?? useChatStore.getState().live.getWorkspaceRoot(),
          // The plan decides how many of its agents run, and its own chat holds the slot.
          maxActive: runsSubtask(sessionId) ? Infinity : usePreferencesStore.getState().maxActiveAgents,
          role,
        },
        abortSignal,
      );
      const pinned = childModels.has(sessionId) || roleModel(findRole(getTask(sessionId)?.role));
      await routeChat(sessionId, messages, modeOf(sessionId), !!pinned);
    },
    onStep: (step) => {
      if (step) useTaskStore.getState().patch(sessionId, { step });
      // agentMeta mirrors the visible chat only; a background chat keeps quiet.
      if (isActive()) useChatStore.getState().patchAgentMeta({ step });
    },
    getContext: async (messages) => {
      const { live } = useChatStore.getState();
      const root = live.getWorkspaceRoot();
      if (!root) return null;
      return contextForRequest(
        {
          sessionId,
          root,
          ...modelForChat(sessionId),
          signals: childRoot() ? null : live.getContextSignals(),
          copy: childRoot(),
        },
        messages,
      );
    },
    onFit: ({ usage, notice }) => {
      useContextStore.getState().patch(sessionId, { usage });
      if (notice && isActive()) useChatStore.getState().patchAgentMeta({ compactionNotice: notice });
    },
    onFinishMeta: (info) => {
      if (!isActive()) return;
      useChatStore.getState().patchAgentMeta({ hitStepCap: info.hitStepCap });
    },
    onUsage: (delta) => {
      const task = getTask(sessionId);
      if (task) {
        const spent = task.spent ?? { cost: 0, unpriced: false, tokens: 0 };
        useTaskStore.getState().patch(sessionId, {
          spent: {
            cost: spent.cost + (delta.cost ?? 0),
            unpriced: spent.unpriced || delta.cost === null,
            tokens: spent.tokens + delta.inputTokens + delta.outputTokens,
          },
        });
      }
      if (!isActive()) return;
      const { tokens: cur, cost } = useChatStore.getState().agentMeta;
      const added = delta.cost;
      useChatStore.getState().patchAgentMeta({
        cost: cost === null || added === null ? null : cost + added,
        tokens: {
          inputTokens: cur.inputTokens + delta.inputTokens,
          outputTokens: cur.outputTokens + delta.outputTokens,
          cachedInputTokens: cur.cachedInputTokens + delta.cachedInputTokens,
          reasoningTokens: cur.reasoningTokens + delta.reasoningTokens,
        },
        lastInputTokens: delta.lastInputTokens,
        lastCachedTokens: delta.lastCachedTokens,
      });
    },
  }) as unknown as ChatTransport<UIMessage>;

  const initialMessages = seedMessages.get(sessionId);
  seedMessages.delete(sessionId);

  const chat = new Chat<UIMessage>({
    id: sessionId,
    transport,
    messages: initialMessages,
    sendAutomaticallyWhen: (o) =>
      !holdAutoSend.has(sessionId) &&
      lastAssistantMessageIsCompleteWithApprovalResponses(o),
    onFinish: ({ messages, isAbort, isError }) => {
      finishRequest(sessionId, messages, { isAbort, isError });
      if (!isActive()) {
        // The visible chat is saved by AgentRunBridge; a background one here.
        useChatStore.getState().persistMessages(sessionId, messages);
        flushPersist(sessionId);
      }
      notifyIfBackground(sessionId);
    },
    onError: (e) => {
      const message = e instanceof Error ? e.message : String(e);
      const store = useChatStore.getState();
      markTaskFailed(sessionId, message);
      if (isActive()) store.patchAgentMeta({ status: "error", error: message });
      // formatAiError's prefix for 401 / invalid_api_key: hide that provider
      // until its key is saved again.
      if (message.startsWith("Authentication failed")) {
        const provider = providerOfModel(modelForChat(sessionId).modelId);
        if (provider && providerNeedsKey(provider))
          store.markProviderInvalid(provider);
      }
    },
  });
  // A chat running in the background still saves its progress (throttled),
  // so closing the app mid-task loses at most a second of it.
  chat["~registerMessagesCallback"](() => {
    if (!isActive()) useChatStore.getState().persistMessages(sessionId, chat.messages);
  }, 1000);
  return chat;
}

/**
 * Views re-render on message updates at most this often (~30 fps) instead of
 * once per stream chunk; fast providers send hundreds a second and each one
 * re-parses the streaming markdown. Status, callbacks and AgentRunBridge stay
 * unthrottled.
 */
export const CHAT_VIEW_THROTTLE_MS = 33;

export function getOrCreateChat(sessionId: string): Chat<UIMessage> {
  const existing = chats.get(sessionId);
  if (existing) {
    touchChat(sessionId, existing);
    return existing;
  }
  const c = makeChat(sessionId);
  touchChat(sessionId, c);
  return c;
}

/**
 * Stop the run at any point. A run paused on approval has no stream to abort,
 * so its unexecuted tool calls are closed as errors. That leaves every call
 * with a result, so the next message is valid for the provider.
 */
export async function stopRun(sessionId: string): Promise<void> {
  const c = getChat(sessionId);
  if (!c) return;
  useChatStore.getState().patchAgentMeta({ lastOutcome: "stopped" });
  markTaskStopped(sessionId);
  notifyStopped(sessionId);
  // Stopping the task also stops the apps and processes it started.
  void native.shellBgKillSession(sessionId).catch(() => {});
  const last = c.messages[c.messages.length - 1];
  const open =
    last?.role === "assistant"
      ? last.parts.filter(
          (p) =>
            isToolUIPart(p) &&
            (p.state === "approval-requested" ||
              p.state === "approval-responded"),
        )
      : [];
  holdAutoSend.add(sessionId);
  try {
    for (const p of open) {
      if (!isToolUIPart(p)) continue;
      await c.addToolOutput({
        tool: getToolName(p),
        toolCallId: p.toolCallId,
        state: "output-error",
        errorText: "Stopped by user before it ran.",
      });
    }
  } finally {
    holdAutoSend.delete(sessionId);
  }
  await c.stop();
  // After the abort, so a paused tool call wakes to a stopped run, not a go.
  releasePause(sessionId);
}

/** Stops every agent in every chat, with the plans and processes they run. */
export async function stopAllRuns(): Promise<void> {
  const active = Object.values(useTaskStore.getState().bySession).filter(isTaskActive);
  await Promise.all(active.map((t) => stopRun(t.sessionId)));
}

/** Tool calls the stopped run left without a result. */
const UNFINISHED = new Set(["input-available", "approval-requested", "approval-responded"]);

/**
 * Gives every tool call the last run left open a result, so the next request
 * is valid. A call whose input never finished streaming never ran: dropped.
 */
async function closeUnfinishedToolCalls(sessionId: string, c: Chat<UIMessage>) {
  const last = c.messages[c.messages.length - 1];
  if (last?.role !== "assistant") return;
  const parts = last.parts.filter(
    (p) => !(isToolUIPart(p) && p.state === "input-streaming"),
  );
  if (parts.length !== last.parts.length)
    c.messages = [...c.messages.slice(0, -1), { ...last, parts }];
  holdAutoSend.add(sessionId);
  try {
    for (const p of parts) {
      if (!isToolUIPart(p) || !UNFINISHED.has(p.state)) continue;
      await c.addToolOutput({
        tool: getToolName(p),
        toolCallId: p.toolCallId,
        state: "output-error",
        errorText:
          "Interrupted before it finished. Check what it did before running it again.",
      });
    }
  } finally {
    holdAutoSend.delete(sessionId);
  }
}

/**
 * Carries a stopped, failed or interrupted task on from its last completed
 * step, as the same task (its files, checkpoints and plan). `drift` lists the
 * files changed outside the task meanwhile; the user has already seen them.
 */
export async function resumeRun(sessionId: string, drift: FileDrift[]): Promise<boolean> {
  const t = getTask(sessionId);
  if (!t || !RESUMABLE.has(t.state)) return false;
  if (useChatStore.getState().activeSessionId !== sessionId) return false;
  const c = getOrCreateChat(sessionId);
  if (c.status === "submitted" || c.status === "streaming") return false;
  await closeUnfinishedToolCalls(sessionId, c);
  const plan = useTodosStore.getState().bySession[sessionId] ?? [];
  markResuming(sessionId);
  const sent = await sendMessage(resumePrompt(t, plan, drift));
  if (!sent) cancelResuming(sessionId);
  return sent;
}

export async function sendMessage(text: string): Promise<boolean> {
  const { activeSessionId: sessionId, selectedModelId } = useChatStore.getState();
  if (!sessionId) return false;
  const provider = providerOfModel(selectedModelId);
  if (provider && providerNeedsKey(provider) && !getActiveProviderKey())
    return false;
  const c = getOrCreateChat(sessionId);
  await c.sendMessage({ text });
  return true;
}
