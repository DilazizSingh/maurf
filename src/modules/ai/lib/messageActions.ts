import type { UIMessage } from "ai";

// The mutating file tools (see the approval policy in tools/tools.ts).
const FILE_CHANGE_TOOLS = new Set([
  "tool-write_file",
  "tool-edit",
  "tool-multi_edit",
  "tool-create_directory",
]);

/** The text a message shows, without tool calls or reasoning. */
export function messageText(m: UIMessage): string {
  return m.parts
    .flatMap((p) => (p.type === "text" ? [p.text] : []))
    .join("\n\n")
    .trim();
}

/** True when the agent already changed files in the messages from `from` on. */
export function hasFileChangesFrom(
  messages: readonly UIMessage[],
  from: number,
): boolean {
  return messages
    .slice(from)
    .some((m) =>
      m.parts.some(
        (p) =>
          FILE_CHANGE_TOOLS.has(p.type) &&
          (p as { state?: string }).state === "output-available",
      ),
    );
}

/** Where the turn a prompt starts ends (exclusive): its replies run up to the next prompt. */
export function turnEnd(messages: readonly UIMessage[], i: number): number {
  let j = i + 1;
  while (j < messages.length && messages[j].role !== "user") j += 1;
  return j;
}

/**
 * A prompt's raw text with its visible part replaced. The composer puts the
 * context blocks (command, snippets, selections, files) before the typed text,
 * so they are kept as they were.
 */
export function replaceVisibleText(
  raw: string,
  visible: string,
  next: string,
): string {
  const r = raw.trimEnd();
  if (!visible) return r ? `${r}\n\n${next}` : next;
  if (r.endsWith(visible)) return r.slice(0, r.length - visible.length) + next;
  return next;
}
