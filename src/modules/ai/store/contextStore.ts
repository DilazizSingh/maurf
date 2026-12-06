import { create } from "zustand";
import type { BuiltContext } from "@/modules/codeintel/lib/native";
import type { ContextUsage } from "../lib/contextFit";

/** A removed item keeps its label so it can be offered back. */
export type RemovedItem = { id: string; label: string };

export type SessionContext = {
  /** Item ids always sent with this chat. */
  pinned: string[];
  removed: RemovedItem[];
  /** What went with the last prompt. */
  last: BuiltContext | null;
  usage: ContextUsage | null;
};

const EMPTY: SessionContext = { pinned: [], removed: [], last: null, usage: null };

type State = {
  sessions: Record<string, SessionContext>;
  patch: (sessionId: string, patch: Partial<SessionContext>) => void;
  togglePin: (sessionId: string, id: string) => void;
  remove: (sessionId: string, item: RemovedItem) => void;
  restore: (sessionId: string, id: string) => void;
};

export const contextOf = (s: State, sessionId: string): SessionContext =>
  s.sessions[sessionId] ?? EMPTY;

/** Context picked per chat. In memory only: pins and removals belong to the running chat. */
export const useContextStore = create<State>((set, get) => ({
  sessions: {},
  patch: (sessionId, patch) =>
    set((s) => ({
      sessions: { ...s.sessions, [sessionId]: { ...contextOf(s, sessionId), ...patch } },
    })),
  togglePin: (sessionId, id) => {
    const { pinned } = contextOf(get(), sessionId);
    get().patch(sessionId, {
      pinned: pinned.includes(id) ? pinned.filter((p) => p !== id) : [...pinned, id],
    });
  },
  remove: (sessionId, item) => {
    const { pinned, removed } = contextOf(get(), sessionId);
    get().patch(sessionId, {
      pinned: pinned.filter((p) => p !== item.id),
      removed: [...removed.filter((r) => r.id !== item.id), item],
    });
  },
  restore: (sessionId, id) =>
    get().patch(sessionId, {
      removed: contextOf(get(), sessionId).removed.filter((r) => r.id !== id),
    }),
}));
