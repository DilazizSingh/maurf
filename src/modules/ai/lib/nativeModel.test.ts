import { APICallError, generateText, streamText } from "ai";
import { beforeEach, expect, it, vi } from "vitest";

const nativeResponse = vi.hoisted(() => vi.fn());
vi.mock("./proxyFetch", () => ({ nativeResponse }));

import { formatAiError } from "./errors";
import { nativeModel, setBudgetHold } from "./nativeModel";
import { addStep, costLabel } from "./usage";

const model = nativeModel({ provider: "openai", model: "m", label: "OpenAI", apiKey: "sk-x" });
const usage = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const PARTS = [
  { type: "stream-start", warnings: [] },
  { type: "reasoning-start", id: "0" },
  { type: "reasoning-delta", id: "0", delta: "hm" },
  { type: "reasoning-end", id: "0", providerMetadata: { maurf: { model: "m" } } },
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: "héllo " },
  { type: "text-delta", id: "1", delta: "wörld" },
  { type: "text-end", id: "1" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
];

/** The reply cut into 7-byte pieces, so lines and letters are split. */
function reply(parts: unknown[]): Response {
  const bytes = new TextEncoder().encode(parts.map((p) => `${JSON.stringify(p)}\n`).join(""));
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }),
  );
}
const sent = () => JSON.parse(new TextDecoder().decode(nativeResponse.mock.lastCall?.[2]));

beforeEach(() => nativeResponse.mockReset());

it("streams the native reply and sends the key only in the body", async () => {
  nativeResponse.mockResolvedValue(reply(PARTS));
  const result = streamText({ model, prompt: "hi" });
  expect(await result.text).toBe("héllo wörld");
  expect(await result.reasoningText).toBe("hm");
  expect((await result.usage).inputTokens).toBe(5);
  expect(nativeResponse.mock.lastCall?.slice(0, 2)).toEqual(["ai_model_stream", {}]);
  expect(sent().target).toEqual({ provider: "openai", model: "m", label: "OpenAI", apiKey: "sk-x" });
});

it("collects a whole reply, tool calls and metadata included", async () => {
  const call = { type: "tool-call", toolCallId: "c", toolName: "t", input: "{}" };
  nativeResponse.mockResolvedValue(reply([...PARTS.slice(0, -1), call, PARTS[PARTS.length - 1]]));
  const { content } = await model.doGenerate({ prompt: [] });
  expect(content).toEqual([
    { type: "reasoning", text: "hm", providerMetadata: { maurf: { model: "m" } } },
    { type: "text", text: "héllo wörld" },
    call,
  ]);
});

it("sends images as base64", async () => {
  nativeResponse.mockResolvedValue(reply(PARTS));
  await generateText({
    model,
    messages: [{ role: "user", content: [{ type: "image", image: new Uint8Array([137, 80, 78, 71]), mediaType: "image/png" }] }],
  });
  expect(sent().call.prompt[0].content[0]).toMatchObject({ type: "file", mediaType: "image/png", data: "iVBORw==" });
});

it("reports the provider's own explanation, and whether to try again", async () => {
  const error = { code: "invalid_api_key", message: "OpenAI didn't accept the API key." };
  nativeResponse.mockResolvedValue(Response.json({ error, retryable: false }, { status: 401 }));
  const failure = await model.doStream({ prompt: [] }).then(
    () => null,
    (e) => e,
  );
  expect(APICallError.isInstance(failure)).toBe(true);
  expect(failure).toMatchObject({ statusCode: 401, isRetryable: false });
  // chatRuntime hides the provider until its key changes when it sees this.
  expect(formatAiError(failure)).toMatch(/^Authentication failed.*didn't accept the API key/);
});

it("fails a whole reply that breaks off", async () => {
  nativeResponse.mockResolvedValue(reply([...PARTS.slice(0, 6), { type: "error", error: { message: "The connection dropped." } }]));
  await expect(model.doGenerate({ prompt: [] })).rejects.toThrow("The connection dropped.");
});

it("tells Rust who the request is for, and holds a task at a hard budget limit", async () => {
  const refused = () =>
    Response.json({ error: { code: "budget_exceeded", message: "Budget reached" }, retryable: false }, { status: 402 });
  const decisions = [false, true];
  const hold = vi.fn(async () => decisions.shift() ?? null);
  setBudgetHold(hold);
  nativeResponse
    .mockResolvedValueOnce(refused())
    .mockResolvedValueOnce(refused())
    .mockResolvedValueOnce(reply(PARTS));
  const result = streamText({
    model,
    prompt: "hi",
    providerOptions: { maurf: { usage: { session: "s1", task: "t1", mode: "agent" } } },
  });
  expect(await result.text).toBe("héllo wörld");
  // Resumed as is, then overridden for the task.
  expect(hold).toHaveBeenCalledTimes(2);
  expect(hold).toHaveBeenLastCalledWith("s1", "Budget reached", undefined);
  expect(sent().call.providerOptions.maurf.usage).toMatchObject({ session: "s1", task: "t1", mode: "agent", override: true });
});

it("fails a request at a hard budget limit when no task can wait", async () => {
  setBudgetHold(async () => null);
  nativeResponse.mockResolvedValue(
    Response.json({ error: { code: "budget_exceeded", message: "Budget reached" }, retryable: false }, { status: 402 }),
  );
  const failure = await model.doStream({ prompt: [] }).then(
    () => null,
    (e) => e,
  );
  expect(failure?.message).toBe("Budget reached");
});

it("adds up a reply's steps and says when a price is unknown", () => {
  const step = { inputTokens: 100, outputTokens: 20, totalTokens: 120, inputTokenDetails: { cacheReadTokens: 40 } };
  const one = addStep(undefined, step as never, { maurf: { usage: { cost: 0.01, estimated: false } } });
  const two = addStep(one, step as never, { maurf: { usage: { cost: null, estimated: true } } });
  expect(two).toMatchObject({ input: 200, output: 40, cached: 80, cost: 0.01, unpriced: true, estimated: true });
  expect(costLabel(two.cost, two.unpriced)).toBe("$0.010 + price unknown");
  expect(costLabel(0, true)).toBe("price unknown");
});
