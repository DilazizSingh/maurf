import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { getChat, useChatStore } from "../store/chatStore";

/** Project memory, stored and checked in Rust (`memory.rs`). */

export const MEMORY_KINDS = [
  "convention",
  "decision",
  "build",
  "pitfall",
  "preference",
  "note",
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  convention: "Convention",
  decision: "Decision",
  build: "Build and test",
  pitfall: "Pitfall",
  preference: "Preference",
  note: "Note",
};

export type MemoryEntry = {
  id: string;
  kind: MemoryKind;
  title: string;
  text: string;
  why: string;
  by: "user" | "agent";
  /** UTC, `2026-12-06 14:05`; empty when written by hand in the file. */
  added: string;
  updated: string;
  disabled: boolean;
};

export type MemoryListing = {
  entries: (MemoryEntry & { stale: string | null })[];
  total: number;
  max: number;
  path: string;
  shared: string | null;
};

export type MemoryChange =
  | { op: "add"; kind: MemoryKind; title: string; text: string; why?: string }
  | {
      op: "update";
      id: string;
      kind?: MemoryKind;
      title?: string;
      text?: string;
      why?: string;
      disabled?: boolean;
    }
  | { op: "delete"; ids: string[] }
  | { op: "clear" };

const share = () => usePreferencesStore.getState().memoryInProject;

/** Bumped on every change, so an open Memory view reloads. */
export const useMemoryVersion = create<{ version: number }>(() => ({ version: 0 }));

export const memory = {
  list: (root: string, query?: string) =>
    invoke<MemoryListing>("memory_list", {
      root,
      query: query ?? null,
      share: share(),
      workspace: currentWorkspaceEnv(),
    }),
  /** Says whether `change` could be made, without making it. */
  check: (root: string, change: MemoryChange) => send(root, change, "agent", true),
  change: async (root: string, change: MemoryChange, by: MemoryEntry["by"]) => {
    const entry = await send(root, change, by, false);
    useMemoryVersion.setState((s) => ({ version: s.version + 1 }));
    return entry;
  },
};

const send = (root: string, change: MemoryChange, by: MemoryEntry["by"], check: boolean) =>
  invoke<MemoryEntry | null>("memory_change", {
    root,
    change,
    by,
    share: share(),
    check,
    workspace: currentWorkspaceEnv(),
  });

// ---- suggestions -----------------------------------------------------------

export type MemoryStatus = "suggested" | "saved" | "dismissed";

/** What the memory tools return; the chat shows it as a card. */
export type MemorySuggestion = {
  status: MemoryStatus;
  root: string;
  change: MemoryChange;
  title: string;
  text?: string;
  kind?: MemoryKind;
  note: string;
};

export const isMemorySuggestion = (toolName: string, output: unknown): output is MemorySuggestion =>
  toolName.startsWith("memory_") && !!output && typeof output === "object" && "status" in output && "change" in output;

const NOTE: Record<MemoryStatus, string> = {
  suggested: "Shown to the user as a card; they decide. Do not ask about it or suggest it again.",
  saved: "Done.",
  dismissed: "The user declined this. Do not suggest it again.",
};

export const settled = (s: Omit<MemorySuggestion, "note">): MemorySuggestion => ({
  ...s,
  note: NOTE[s.status],
});

/** Decisions by tool call, shown at once; the chat itself is updated when it is idle. */
export const useMemoryDecisions = create<Record<string, MemoryStatus>>(() => ({}));

export async function decide(
  sessionId: string,
  toolCallId: string,
  suggestion: MemorySuggestion,
  accept: boolean,
): Promise<void> {
  if (accept) await memory.change(suggestion.root, suggestion.change, "agent");
  useMemoryDecisions.setState({ [toolCallId]: accept ? "saved" : "dismissed" });
  const chat = getChat(sessionId);
  if (!chat) return;
  const idle = () => chat.status !== "submitted" && chat.status !== "streaming";
  if (idle()) return record(sessionId);
  const stop = chat["~registerStatusCallback"](() => {
    if (!idle()) return;
    stop();
    record(sessionId);
  });
}

/** Writes decisions into the chat, so they are saved with it and the model learns of them. */
function record(sessionId: string) {
  const chat = getChat(sessionId);
  if (!chat) return;
  const decisions = useMemoryDecisions.getState();
  chat.messages = chat.messages.map((m) => {
    if (!m.parts.some((p) => "toolCallId" in p && decisions[p.toolCallId])) return m;
    const parts = m.parts.map((p) => {
      if (!("toolCallId" in p) || !("output" in p) || !decisions[p.toolCallId]) return p;
      const output = settled({ ...(p.output as MemorySuggestion), status: decisions[p.toolCallId] });
      return { ...p, output } as typeof p;
    });
    return { ...m, parts };
  });
  useChatStore.getState().persistMessages(sessionId, chat.messages);
}
