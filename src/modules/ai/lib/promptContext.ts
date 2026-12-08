import type { UIMessage } from "@ai-sdk/react";
import { type BuiltContext, codeIntel, type ContextSignals } from "@/modules/codeintel/lib/native";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { formatProvider } from "../config";
import { contextOf, useContextStore } from "../store/contextStore";
import { fetchCaps } from "./modelCaps";
import { type ModelPrefs, modelRef } from "./modelOptions";

/** A prompt is sent without code rather than held up longer than this. */
const PATIENCE_MS = 1_000;

export const textOf = (message: UIMessage): string =>
  message.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");

type Request = {
  sessionId: string;
  root: string;
  modelId: string;
  /** Where a gateway's entry means another model than the saved one. */
  prefs?: ModelPrefs;
  /** Null for a subtask: it does not work on what is on screen. */
  signals: ContextSignals | null;
  /** Where a subtask works. */
  copy?: string | null;
  /** The prompt with its attachments, and the ones before it (oldest first). */
  prompt: string;
  earlier: string[];
  preview?: boolean;
};

/** Asks Rust for the code that goes with a prompt. Null when there is no project or it fails. */
export async function pickContext(r: Request): Promise<BuiltContext | null> {
  const prefs = usePreferencesStore.getState();
  const { pinned, removed, last, usage } = contextOf(useContextStore.getState(), r.sessionId);
  const late = new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null));
  const built = fetchCaps(modelRef(r.modelId, r.prefs ?? prefs))
    .then(({ contextWindow: window }) => codeIntel.buildContext(r.root, {
      ...(r.signals ?? { active: null, open: [], selection: null, terminal: null, cwd: null }),
      prompt: r.prompt,
      earlier: r.earlier.slice(-2).reverse(),
      pinned,
      removed: removed.map((i) => i.id),
      previous: (last?.items ?? []).filter((i) => i.origin !== "attached").map((i) => i.id),
      window,
      provider: formatProvider(r.modelId, prefs.customEndpoints),
      used: usage ? usage.conversation + usage.results : 0,
      preview: r.preview ?? false,
      shareMemory: prefs.memoryInProject,
      copy: r.copy ?? null,
    }))
    .catch(() => null);
  return r.preview ? built : Promise.race([built, late]);
}

/** The block sent with each chat's latest prompt, for the requests that continue it. */
const sent = new Map<string, { messageId: string; text: string | null }>();

export async function contextForRequest(
  r: Omit<Request, "prompt" | "earlier">,
  messages: UIMessage[],
): Promise<string | null> {
  const prompts = messages.filter((m) => m.role === "user");
  const prompt = prompts.pop();
  if (!prompt) return null;
  const before = sent.get(r.sessionId);
  // An approval or a tool result continues the same prompt: same code, same prompt cache.
  if (messages[messages.length - 1] !== prompt && before?.messageId === prompt.id) return before.text;
  const built = await pickContext({ ...r, prompt: textOf(prompt), earlier: prompts.slice(-2).map(textOf) });
  const text = built?.text ?? null;
  sent.set(r.sessionId, { messageId: prompt.id, text });
  useContextStore.getState().patch(r.sessionId, { last: built && { ...built, text: null } });
  return text;
}
