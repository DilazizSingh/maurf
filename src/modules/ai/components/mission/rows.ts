import type { UIMessage } from "@ai-sdk/react";
import {
  type DynamicToolUIPart,
  getToolName,
  isToolUIPart,
  type ToolUIPart,
} from "ai";

/** The newest steps an agent's activity shows; its chat has all of them. */
export const MAX_ROWS = 300;

export type Row =
  | { key: string; kind: "prompt"; text: string }
  | { key: string; kind: "text"; text: string }
  | {
      key: string;
      kind: "tool";
      part: ToolUIPart | DynamicToolUIPart;
      name: string;
    };

/** An agent's conversation as rows: what it was told, said and ran, newest last. */
export function toRows(
  messages: UIMessage[],
  max = MAX_ROWS,
): { rows: Row[]; hidden: number } {
  const rows: Row[] = [];
  for (const m of messages)
    m.parts.forEach((p, i) => {
      const key = `${m.id}-${i}`;
      if (p.type === "text" && p.text.trim())
        rows.push({
          key,
          kind: m.role === "user" ? "prompt" : "text",
          text: p.text,
        } as Row);
      else if (isToolUIPart(p))
        rows.push({ key, kind: "tool", part: p, name: getToolName(p) });
    });
  const hidden = Math.max(0, rows.length - max);
  return { rows: hidden ? rows.slice(hidden) : rows, hidden };
}
