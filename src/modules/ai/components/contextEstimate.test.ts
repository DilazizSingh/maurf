import type { UIMessage } from "@ai-sdk/react";
import { describe, expect, it } from "vitest";
import { estimateTokens } from "./contextEstimate";

const tool = (state: string, input: unknown, output?: unknown) =>
  ({
    type: "tool-readFile",
    toolCallId: "call-1",
    state,
    input,
    output,
  }) as never;

const msg = (id: string, parts: unknown[]): UIMessage =>
  ({ id, role: "assistant", parts }) as UIMessage;

describe("estimateTokens", () => {
  it("counts text, reasoning and serialized tool calls at 4 chars a token", () => {
    const input = { path: "a.ts" };
    const output = { content: "x".repeat(100) };
    const chars =
      8 + 4 + JSON.stringify(input).length + JSON.stringify(output).length;
    expect(
      estimateTokens([
        msg("m1", [
          { type: "text", text: "a".repeat(8) },
          { type: "reasoning", text: "b".repeat(4) },
          { type: "step-start" },
          tool("output-available", input, output),
        ]),
      ]),
    ).toBe(Math.ceil(chars / 4));
  });

  it("recounts a tool call while it streams and matches the uncached count once finished", () => {
    const streaming = estimateTokens([
      msg("m2", [tool("input-streaming", { path: "a" })]),
    ]);
    const longer = estimateTokens([
      msg("m2", [tool("input-streaming", { path: "a/b/c/d/e" })]),
    ]);
    expect(longer).toBeGreaterThan(streaming);

    const done = [
      msg("m2", [
        tool("output-available", { path: "a" }, { content: "y".repeat(400) }),
      ]),
    ];
    const first = estimateTokens(done);
    // The SDK deep-clones the streaming message on every chunk: same ids, new objects.
    expect(estimateTokens(structuredClone(done))).toBe(first);
    expect(first).toBe(
      Math.ceil(
        (JSON.stringify({ path: "a" }).length +
          JSON.stringify({ content: "y".repeat(400) }).length) /
          4,
      ),
    );
  });

  it("keeps calls with the same id in different messages apart", () => {
    const small = estimateTokens([
      msg("m3", [tool("output-available", {}, "s")]),
    ]);
    const big = estimateTokens([
      msg("m4", [tool("output-available", {}, "s".repeat(800))]),
    ]);
    expect(big).toBeGreaterThan(small);
  });
});
