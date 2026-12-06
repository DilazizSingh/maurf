import { invoke } from "@tauri-apps/api/core";
import { asSchema, type ModelMessage, type ToolSet } from "ai";

/** Where the window goes, in the provider's tokens (`ai_budget.rs`). */
export type ContextUsage = {
  window: number;
  reply: number;
  system: number;
  tools: number;
  /** Code and memory picked for the prompt. */
  code: number;
  results: number;
  conversation: number;
  total: number;
};

export type ContextFit = {
  edits: { message: number; part: number | null; text: string }[];
  drops: number[];
  usage: ContextUsage;
  notice: string | null;
};

type Part = { type: string; text?: string; [k: string]: unknown };

/** Image and file bytes stay here; Rust only needs to know they exist. */
function withoutMedia(message: ModelMessage): unknown {
  if (typeof message.content === "string") return { role: message.role, content: message.content };
  return {
    role: message.role,
    content: (message.content as Part[]).map((p) => {
      if (p.type === "file" || p.type === "image") return { type: p.type };
      const { providerOptions: _drop, ...rest } = p;
      return rest;
    }),
  };
}

async function describeTools(tools: ToolSet): Promise<string> {
  const all = await Promise.all(
    Object.entries(tools).map(async ([name, t]) => ({
      name,
      description: t.description,
      schema: t.inputSchema ? await asSchema(t.inputSchema).jsonSchema : null,
    })),
  );
  return JSON.stringify(all);
}

export function applyFit(messages: ModelMessage[], fit: ContextFit): ModelMessage[] {
  if (!fit.edits.length && !fit.drops.length) return messages;
  const out = messages.slice();
  for (const { message, part, text } of fit.edits) {
    const m = out[message];
    let content: unknown = text;
    if (typeof m.content !== "string") {
      const parts = m.content as Part[];
      content =
        part === null
          ? [{ type: "text", text }, ...parts]
          : parts.map((p, i) => {
              if (i !== part) return p;
              return p.type === "tool-result"
                ? { ...p, output: { type: "text", value: text } }
                : { ...p, text };
            });
    }
    out[message] = { ...m, content } as ModelMessage;
  }
  const gone = new Set(fit.drops);
  return out.filter((_, i) => !gone.has(i));
}

/**
 * A `prepareStep` that keeps every step of a run inside the model's window.
 * Throws a message for the user when even the instructions do not fit.
 */
export function fitEveryStep(opts: {
  window: number;
  /** The output limit sent with the request, when there is one. */
  maxOutput?: number;
  provider: string;
  system: string;
  tools: ToolSet;
  onFit?: (fit: ContextFit) => void;
}) {
  let tools: Promise<string> | null = null;
  return async ({ messages }: { messages: ModelMessage[] }) => {
    tools ??= describeTools(opts.tools);
    const fit = await invoke<ContextFit>("ai_context_fit", {
      request: {
        window: opts.window,
        maxOutput: opts.maxOutput,
        provider: opts.provider,
        system: opts.system,
        tools: await tools,
        messages: messages.map(withoutMedia),
      },
    }).catch((e) => {
      throw e instanceof Error ? e : new Error(String(e));
    });
    opts.onFit?.(fit);
    return { messages: applyFit(messages, fit) };
  };
}
