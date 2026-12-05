import type { UIMessage } from "@ai-sdk/react";

type ToolPart = {
  toolCallId?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
};

/**
 * Serialized size of finished tool calls, keyed by message and call id. The
 * estimate reruns on every streamed update, and an agent run keeps all its
 * steps in one assistant message the SDK deep-clones per chunk, so without
 * this every update re-serialized every tool output of the run.
 */
const finishedToolChars = new Map<string, number>();
// shortcut: cleared wholesale past this size (only recomputed, never wrong); upgrade to an LRU if it ever churns.
const MAX_CACHED_TOOL_CALLS = 4096;

function toolChars(messageId: string, p: ToolPart): number {
  const key =
    p.toolCallId &&
    (p.state === "output-available" || p.state === "output-error")
      ? `${messageId}:${p.toolCallId}`
      : null;
  if (key) {
    const hit = finishedToolChars.get(key);
    if (hit !== undefined) return hit;
  }
  let n = 0;
  if (p.input) n += JSON.stringify(p.input).length;
  if (p.output) n += JSON.stringify(p.output).length;
  if (key) {
    if (finishedToolChars.size >= MAX_CACHED_TOOL_CALLS)
      finishedToolChars.clear();
    finishedToolChars.set(key, n);
  }
  return n;
}

/** Rough context size of a conversation: characters / 4. */
export function estimateTokens(messages: UIMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.type === "text") {
        chars += (p as { text?: string }).text?.length ?? 0;
      } else if (p.type === "reasoning") {
        chars += (p as { text?: string }).text?.length ?? 0;
      } else if (typeof p.type === "string" && p.type.startsWith("tool-")) {
        chars += toolChars(m.id, p as unknown as ToolPart);
      }
    }
  }
  return Math.ceil(chars / 4);
}
