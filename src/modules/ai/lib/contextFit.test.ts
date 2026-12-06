import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { applyFit, type ContextFit } from "./contextFit";

const cuts = (edits: ContextFit["edits"], drops: number[] = []) =>
  ({ edits, drops }) as unknown as ContextFit;

describe("applyFit", () => {
  const chat = [
    { role: "user", content: "old" },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "a", toolName: "grep", input: {} }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "grep", output: { type: "json", value: { big: 1 } } }] },
    { role: "user", content: [{ type: "image", image: "x" }] },
  ] as unknown as ModelMessage[];

  it("leaves a request that fits untouched", () => {
    expect(applyFit(chat, cuts([]))).toBe(chat);
  });

  it("replaces parts, adds a note to a message without text, then drops", () => {
    const out = applyFit(
      chat,
      cuts([{ message: 2, part: 0, text: "left out" }, { message: 3, part: null, text: "note" }], [0]),
    );
    expect(out).toHaveLength(3);
    expect(out[1].content).toEqual([
      { type: "tool-result", toolCallId: "a", toolName: "grep", output: { type: "text", value: "left out" } },
    ]);
    expect(out[2].content).toEqual([{ type: "text", text: "note" }, { type: "image", image: "x" }]);
    expect(applyFit(chat, cuts([{ message: 0, part: null, text: "short" }]))[0].content).toBe("short");
    expect(chat[0].content).toBe("old");
  });
});
