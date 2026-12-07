import type { UIMessage } from "ai";
import type { ModelStamp } from "./modelOptions";

/** The model that started a reply. Replies older than the stamp have none. */
export function modelOf(message: UIMessage): ModelStamp | null {
  return (message.metadata as { model?: ModelStamp } | undefined)?.model ?? null;
}

/** The model that wrote the end of a reply: it changes inside one when the user
 *  switches while the agent waits for an approval. */
export function lastModelOf(message: UIMessage): ModelStamp | null {
  const switched = message.parts.filter((p) => p.type === "data-model").pop();
  return switched ? ((switched as { data: unknown }).data as ModelStamp) : modelOf(message);
}

/**
 * Where the chat shows "Switched to <model>": message id -> the new model, shown
 * above that message, and `end` when `next` (the model picked now) has not
 * answered yet. Auto's choices are told on each reply instead, and `next` is null
 * while it is on.
 */
export function modelSwitches(
  messages: readonly UIMessage[],
  next: ModelStamp | null,
): { before: Map<string, ModelStamp>; end: ModelStamp | null } {
  const before = new Map<string, ModelStamp>();
  let current: ModelStamp | null = null;
  let prompt: string | null = null;
  for (const m of messages) {
    if (m.role === "user") {
      prompt ??= m.id;
      continue;
    }
    const model = modelOf(m);
    if (model && !model.reason && current && model.id !== current.id) before.set(prompt ?? m.id, model);
    current = lastModelOf(m) ?? current;
    prompt = null;
  }
  if (!current || !next || next.id === current.id) return { before, end: null };
  if (!prompt) return { before, end: next };
  before.set(prompt, next);
  return { before, end: null };
}
