import type { Chat, UIMessage } from "@ai-sdk/react";
import { toast } from "sonner";
import { create } from "zustand";
import {
  DEFAULT_MODEL_ID,
  endpointIdFromCompatModel,
  getModel,
  isCompatModelId,
  isKnownModelId,
  type ModelId,
  type ProviderId,
} from "../config";
import type { ContextSignals } from "@/modules/codeintel/lib/native";
import { useTodosStore } from "./todoStore";
import { getTask, isTaskActive, useTaskStore } from "./taskStore";
import { native } from "../lib/native";
import type { AgentUsage } from "../lib/agent";
import { EMPTY_PROVIDER_KEYS, type ProviderKeys, type CustomEndpointKeys } from "../lib/keyring";
import {
  deleteSessionData,
  deriveTitle,
  loadAll,
  loadMessages,
  newSessionId,
  saveActiveId,
  saveMessages,
  saveSessionsList,
  type SessionMeta,
} from "../lib/sessions";
import { pushRecentModel } from "../lib/modelPrefs";
import { persistDelay } from "../lib/persistSchedule";

export type Live = {
  getCwd: () => string | null;
  getTerminalContext: () => string | null;
  isActiveTerminalPrivate: () => boolean;
  injectIntoActivePty: (text: string) => boolean;
  getWorkspaceRoot: () => string | null;
  getActiveFile: () => string | null;
  /** Open files, selection and recent terminal output, for picking context. */
  getContextSignals: () => ContextSignals;
  openPreview: (url: string) => boolean;
  /** Shows the Compare tab (compareStore). */
  openCompare: () => void;
  /** Shows the Mission Control tab: the plans' agents at work. */
  openMission: () => void;
  spawnManagedAgent: (
    prompt: string,
    sessionId: string,
  ) => { tabId: number; leafId: number } | null;
  readLeafBuffer: (leafId: number) => string | null;
  /** Opens `path` in the editor at `line` (1-based). */
  openFileAt: (path: string, line: number) => void;
  /** Opens a new terminal tab in `cwd` and runs `command` there once it starts. */
  openTerminalWith: (cwd: string | null, title: string, command: string) => boolean;
};

export type AgentRunStatus =
  | "idle"
  | "thinking"
  | "streaming"
  | "awaiting-approval"
  | "error";

export type AgentMeta = {
  status: AgentRunStatus;
  step: string | null;
  approvalsPending: number;
  error: string | null;
  tokens: AgentUsage;
  /** Of those tokens, in dollars; null once a model without a known price ran. */
  cost: number | null;
  lastInputTokens: number;
  lastCachedTokens: number;
  hitStepCap: boolean;
  /** What was shortened to fit the model's context window. */
  compactionNotice: string | null;
  /** How the last run ended, for the composer's run status; null before any run. */
  lastOutcome: "done" | "stopped" | null;
};

const ZERO_USAGE: AgentUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reasoningTokens: 0,
};

const IDLE_META: AgentMeta = {
  status: "idle",
  step: null,
  approvalsPending: 0,
  error: null,
  tokens: ZERO_USAGE,
  cost: 0,
  lastInputTokens: 0,
  lastCachedTokens: 0,
  hitStepCap: false,
  compactionNotice: null,
  lastOutcome: null,
};

type MiniState = {
  open: boolean;
};

/** Where an attached selection came from. */
export type SelectionSource = "terminal" | "editor" | "serial";

type PendingSelection = {
  id: string;
  text: string;
  source: SelectionSource;
};

type ApprovalResponder = (
  approvalId: string,
  approved: boolean,
) => void;

/** The AI panel's view: its tabs (chat, CLI agents, tasks, history, memory),
 *  and the model scoreboard, token usage and costs, or AI settings. */
export type AiView =
  | "chat"
  | "cli"
  | "tasks"
  | "history"
  | "memory"
  | "scores"
  | "usage"
  | "settings";

type StoreState = {
  live: Live;
  setLive: (live: Live) => void;

  /**
   * Set by AgentRunBridge each render. Lets surfaces outside the chat hook
   * tree (e.g. the AI diff tab in the editor area) resolve a pending tool
   * approval through the active session's `addToolApprovalResponse`.
   */
  approvalResponder: ApprovalResponder | null;
  setApprovalResponder: (fn: ApprovalResponder | null) => void;
  respondToApproval: (approvalId: string, approved: boolean) => void;

  apiKeys: ProviderKeys;
  setApiKeys: (keys: ProviderKeys) => void;
  setApiKey: (provider: ProviderId, key: string | null) => void;
  /** Providers whose saved key was rejected; an entry clears when that key changes. */
  invalidProviders: readonly ProviderId[];
  markProviderInvalid: (provider: ProviderId, invalid?: boolean) => void;

  customEndpointKeys: CustomEndpointKeys;
  setCustomEndpointKeys: (keys: CustomEndpointKeys) => void;

  selectedModelId: string;
  /** Maurf picks the model for each prompt; `selectedModelId` is what it falls
   *  back to. */
  autoModel: boolean;
  setAutoModel: (on: boolean) => void;
  setSelectedModelId: (id: string) => void;

  mini: MiniState;
  openMini: () => void;
  closeMini: () => void;
  toggleMini: () => void;

  panelOpen: boolean;
  /** What the AI panel shows: the conversation or AI settings. */
  aiView: AiView;
  setAiView: (view: AiView) => void;
  /** Opens the docked AI panel on Models & API Keys. */
  /** Opens AI settings, with a provider's card expanded when one is named. */
  openAiSettings: (provider?: ProviderId) => void;
  /** The card to expand when settings open next; taken by Models & API Keys. */
  settingsProvider: ProviderId | null;
  openMemory: () => void;
  openScores: () => void;
  openUsage: () => void;
  /** Opens the docked AI panel on its CLI Agents tab. */
  openCliAgents: () => void;
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;

  focusSignal: number;
  pendingPrefill: string | null;
  focusInput: (prefill?: string | null) => void;
  consumePrefill: () => string | null;

  pendingSelections: PendingSelection[];
  attachSelection: (text: string, source: SelectionSource) => void;
  consumeSelections: () => PendingSelection[];

  agentMeta: AgentMeta;
  patchAgentMeta: (patch: Partial<AgentMeta>) => void;
  resetAgentMeta: () => void;

  /** The user prompt open for inline editing in the chat, if any. */
  editingMessageId: string | null;
  setEditingMessageId: (id: string | null) => void;

  // Sessions
  sessionsHydrated: boolean;
  sessions: SessionMeta[];
  activeSessionId: string | null;
  hydrateSessions: () => Promise<void>;
  newSession: () => string;
  /** A chat for a delegated agent: listed, but the open chat stays open. */
  addBackgroundSession: (title: string) => string;
  switchSession: (id: string) => void;
  deleteSession: (id: string) => void;
  renameSession: (id: string, title: string) => void;
  /** Persist messages of a session and bump its updatedAt + auto-title. */
  persistMessages: (id: string, messages: UIMessage[]) => void;
};

const NOOP_LIVE: Live = {
  getCwd: () => null,
  getTerminalContext: () => null,
  isActiveTerminalPrivate: () => false,
  injectIntoActivePty: () => false,
  getWorkspaceRoot: () => null,
  getActiveFile: () => null,
  getContextSignals: () => ({ active: null, open: [], selection: null, terminal: null, cwd: null }),
  openPreview: () => false,
  openCompare: () => {},
  openMission: () => {},
  spawnManagedAgent: () => null,
  readLeafBuffer: () => null,
  openFileAt: () => {},
  openTerminalWith: () => false,
};

const CHATS_LRU_CAP = 8;
export const chats = new Map<string, Chat<UIMessage>>();

export function touchChat(id: string, c: Chat<UIMessage>) {
  if (chats.has(id)) chats.delete(id);
  chats.set(id, c);
  while (chats.size > CHATS_LRU_CAP) {
    // Oldest first, but never the open chat or one whose task still runs.
    const active = useChatStore.getState().activeSessionId;
    let oldest: string | undefined;
    for (const k of chats.keys()) {
      if (k !== id && k !== active && !isTaskActive(getTask(k))) {
        oldest = k;
        break;
      }
    }
    if (!oldest) break;
    flushPersistEntry(oldest);
    void chats.get(oldest)?.stop();
    chats.delete(oldest);
  }
}
// Initial messages for a session, populated at hydration time and consumed
// when the matching Chat is constructed.
export const seedMessages = new Map<string, UIMessage[]>();

// Per-token message persistence is scheduled, not debounced per token: see
// `persistSchedule.ts`. Streaming saves are plain atomic replaces; the flush
// functions below (turn end, switch, eviction, close) are durable.
const pendingPersist = new Map<
  string,
  { latest: UIMessage[]; timer: ReturnType<typeof setTimeout>; firstAt: number }
>();
const lastPersistedAt = new Map<string, number>();

function commitPersist(id: string, durable: boolean) {
  const entry = pendingPersist.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingPersist.delete(id);
  lastPersistedAt.set(id, Date.now());
  void saveMessages(id, entry.latest, { durable });
}

function schedulePersist(id: string, messages: UIMessage[]) {
  const now = Date.now();
  const existing = pendingPersist.get(id);
  if (existing) clearTimeout(existing.timer);
  const firstAt = existing?.firstAt ?? now;
  const timer = setTimeout(
    () => commitPersist(id, false),
    persistDelay(now, firstAt, lastPersistedAt.get(id) ?? null),
  );
  pendingPersist.set(id, { latest: messages, timer, firstAt });
}

function flushPersistEntry(id: string) {
  commitPersist(id, true);
}

export function flushPersist(id?: string): void {
  if (id) {
    flushPersistEntry(id);
    return;
  }
  for (const key of Array.from(pendingPersist.keys())) flushPersistEntry(key);
}

const PANEL_OPEN_KEY = "maurf.aiPanel.open";
const SELECTED_MODEL_KEY = "maurf.ai.selectedModel";
const AUTO_MODEL_KEY = "maurf.ai.autoModel";

function readAutoModel(): boolean {
  try {
    return localStorage.getItem(AUTO_MODEL_KEY) === "1";
  } catch {
    return false;
  }
}

/** The model last picked in chat, restored at launch (Settings' default is the fallback). */
export function readStoredModelId(): string | null {
  try {
    const id = localStorage.getItem(SELECTED_MODEL_KEY);
    return id && (isKnownModelId(id) || isCompatModelId(id)) ? id : null;
  } catch {
    return null;
  }
}

/** The AI panel opens on first launch; afterwards it remembers the user's choice. */
function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(PANEL_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

export const useChatStore = create<StoreState>((set, get) => ({
  live: NOOP_LIVE,
  setLive: (live) => set({ live }),

  approvalResponder: null,
  setApprovalResponder: (fn) => set({ approvalResponder: fn }),
  respondToApproval: (approvalId, approved) => {
    const fn = get().approvalResponder;
    if (fn) fn(approvalId, approved);
  },

  apiKeys: { ...EMPTY_PROVIDER_KEYS },
  setApiKeys: (keys) =>
    set((s) => ({
      apiKeys: keys,
      invalidProviders: s.invalidProviders.filter((p) => keys[p] === s.apiKeys[p]),
    })),
  setApiKey: (provider, key) => {
    set((s) => ({
      apiKeys: { ...s.apiKeys, [provider]: key },
      invalidProviders: s.invalidProviders.filter((p) => p !== provider),
    }));
  },
  invalidProviders: [],
  markProviderInvalid: (provider, invalid = true) => {
    if (get().invalidProviders.includes(provider) === invalid) return;
    set((s) => ({
      invalidProviders: invalid
        ? [...s.invalidProviders, provider]
        : s.invalidProviders.filter((p) => p !== provider),
    }));
  },

  customEndpointKeys: {},
  setCustomEndpointKeys: (keys) => set({ customEndpointKeys: keys }),

  selectedModelId: readStoredModelId() ?? DEFAULT_MODEL_ID,
  setSelectedModelId: (id) => {
    set({ selectedModelId: id });
    void pushRecentModel(id);
    try {
      localStorage.setItem(SELECTED_MODEL_KEY, id);
    } catch {
      // storage may fail in private mode
    }
  },

  autoModel: readAutoModel(),
  setAutoModel: (on) => {
    set({ autoModel: on });
    try {
      localStorage.setItem(AUTO_MODEL_KEY, on ? "1" : "0");
    } catch {
      // storage may fail in private mode
    }
  },

  mini: { open: false },
  openMini: () => set({ mini: { open: true } }),
  closeMini: () => set({ mini: { open: false } }),
  toggleMini: () => set((s) => ({ mini: { open: !s.mini.open } })),

  panelOpen: readPanelOpen(),
  aiView: "chat",
  setAiView: (aiView) => set({ aiView }),
  openAiSettings: (provider) =>
    set({
      panelOpen: true,
      aiView: "settings",
      mini: { open: false },
      settingsProvider: provider ?? null,
    }),
  settingsProvider: null,
  openMemory: () =>
    set({ panelOpen: true, aiView: "memory", mini: { open: false } }),
  openScores: () =>
    set({ panelOpen: true, aiView: "scores", mini: { open: false } }),
  openUsage: () =>
    set({ panelOpen: true, aiView: "usage", mini: { open: false } }),
  openCliAgents: () =>
    set({ panelOpen: true, aiView: "cli", mini: { open: false } }),
  openPanel: () => set({ panelOpen: true }),
  closePanel: () => set({ panelOpen: false }),
  togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),

  focusSignal: 0,
  pendingPrefill: null,
  focusInput: (prefill = null) =>
    set((s) => ({
      panelOpen: true,
      // The chat input lives on the Chat tab.
      aiView: "chat",
      focusSignal: s.focusSignal + 1,
      pendingPrefill: prefill ?? null,
    })),
  consumePrefill: () => {
    const v = get().pendingPrefill;
    if (v != null) set({ pendingPrefill: null });
    return v;
  },

  pendingSelections: [],
  attachSelection: (text, source) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const id = `sel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    set((s) => ({
      panelOpen: true,
      focusSignal: s.focusSignal + 1,
      pendingSelections: [...s.pendingSelections, { id, text: trimmed, source }],
    }));
  },
  consumeSelections: () => {
    const v = get().pendingSelections;
    if (v.length > 0) set({ pendingSelections: [] });
    return v;
  },

  agentMeta: IDLE_META,
  patchAgentMeta: (patch) =>
    set((s) => ({ agentMeta: { ...s.agentMeta, ...patch } })),
  resetAgentMeta: () => set({ agentMeta: IDLE_META }),

  editingMessageId: null,
  setEditingMessageId: (editingMessageId) => set({ editingMessageId }),

  sessionsHydrated: false,
  sessions: [],
  activeSessionId: null,

  hydrateSessions: async () => {
    if (get().sessionsHydrated) return;
    const { sessions } = await loadAll();
    if (get().sessionsHydrated) return;

    // Reuse the most recent untitled "New chat" session if one exists from
    // the previous run — no point stacking empty placeholder sessions every
    // launch. Otherwise prepend a fresh one.
    const reusable = sessions[0]?.title === "New chat" ? sessions[0] : null;
    let nextSessions: SessionMeta[];
    let freshId: string;
    if (reusable) {
      nextSessions = sessions;
      freshId = reusable.id;
    } else {
      freshId = newSessionId();
      const fresh: SessionMeta = {
        id: freshId,
        title: "New chat",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      nextSessions = [fresh, ...sessions];
      void saveSessionsList(nextSessions);
    }
    void saveActiveId(freshId);

    set({
      sessions: nextSessions,
      activeSessionId: freshId,
      sessionsHydrated: true,
    });
  },

  newSession: () => {
    const id = newSessionId();
    const meta: SessionMeta = {
      id,
      title: "New chat",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const next = [meta, ...get().sessions];
    set({ sessions: next, activeSessionId: id, agentMeta: IDLE_META });
    void saveSessionsList(next);
    void saveActiveId(id);
    return id;
  },

  addBackgroundSession: (title) => {
    const id = newSessionId();
    const meta: SessionMeta = { id, title, createdAt: Date.now(), updatedAt: Date.now() };
    const next = [meta, ...get().sessions];
    set({ sessions: next });
    void saveSessionsList(next);
    return id;
  },

  switchSession: (id) => {
    if (get().activeSessionId === id) return;
    if (!get().sessions.some((s) => s.id === id)) return;

    // Lazily seed the chat with persisted messages the first time we open
    // this session. Subsequent switches reuse the cached Chat instance.
    const flip = () => {
      set({ activeSessionId: id, agentMeta: IDLE_META });
      void saveActiveId(id);
    };
    if (chats.has(id) || seedMessages.has(id)) {
      flip();
      return;
    }
    void loadMessages(id)
      .then((m) => {
        if (m && m.length > 0 && !chats.has(id)) seedMessages.set(id, m);
        flip();
      })
      .catch((error) => {
        // Stay on the current conversation: opening this one empty could later
        // overwrite a healthy file that was only momentarily unreadable.
        toast.error("Could not open conversation", {
          id: `conversation-open:${id}`,
          description: String(error),
        });
      });
  },

  deleteSession: (id) => {
    const remaining = get().sessions.filter((s) => s.id !== id);
    chats.get(id)?.stop();
    chats.delete(id);
    seedMessages.delete(id);
    const pend = pendingPersist.get(id);
    if (pend) {
      clearTimeout(pend.timer);
      pendingPersist.delete(id);
    }
    lastPersistedAt.delete(id);
    void deleteSessionData(id);
    void useTodosStore.getState().clearSession(id);
    useTaskStore.getState().remove(id);
    void native.checkpointDeleteSession(id).catch(() => {});
    void native.taskDelete(id).catch(() => {});
    void native.busDelete(id).catch(() => {});

    if (remaining.length === 0) {
      const fresh: SessionMeta = {
        id: newSessionId(),
        title: "New chat",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      set({ sessions: [fresh], activeSessionId: fresh.id });
      void saveSessionsList([fresh]);
      void saveActiveId(fresh.id);
      return;
    }

    const wasActive = get().activeSessionId === id;
    const nextActive = wasActive ? remaining[0].id : get().activeSessionId;
    set({ sessions: remaining, activeSessionId: nextActive });
    void saveSessionsList(remaining);
    if (wasActive) void saveActiveId(nextActive);
  },

  renameSession: (id, title) => {
    const next = get().sessions.map((s) =>
      s.id === id ? { ...s, title, updatedAt: Date.now() } : s,
    );
    set({ sessions: next });
    void saveSessionsList(next);
  },

  persistMessages: (id, messages) => {
    // Streaming fires this per token; the write itself is scheduled.
    schedulePersist(id, messages);

    // Update zustand session list only when the derived title actually
    // changes — otherwise we'd rewrite the sessions array (and trigger
    // re-renders + a store write) on every token.
    const sessions = get().sessions;
    const meta = sessions.find((s) => s.id === id);
    if (!meta) return;
    const isUntitled = !meta.title || meta.title === "New chat";
    if (!isUntitled) return;
    const nextTitle = deriveTitle(messages);
    if (nextTitle === meta.title) return;
    const next = sessions.map((s) =>
      s.id === id ? { ...s, title: nextTitle, updatedAt: Date.now() } : s,
    );
    set({ sessions: next });
    void saveSessionsList(next);
  },
}));

export function getActiveProviderKey(): string | null {
  const { selectedModelId, apiKeys, customEndpointKeys } = useChatStore.getState();
  if (isCompatModelId(selectedModelId)) {
    const eid = endpointIdFromCompatModel(selectedModelId);
    return customEndpointKeys[eid] ?? null;
  }
  return apiKeys[getModel(selectedModelId as ModelId).provider] ?? null;
}

export function getChat(sessionId?: string): Chat<UIMessage> | undefined {
  if (sessionId) return chats.get(sessionId);
  const id = useChatStore.getState().activeSessionId;
  return id ? chats.get(id) : undefined;
}

useChatStore.subscribe((state, prev) => {
  if (state.panelOpen === prev.panelOpen) return;
  try {
    localStorage.setItem(PANEL_OPEN_KEY, state.panelOpen ? "1" : "0");
  } catch {
    // storage may fail in private mode
  }
});
