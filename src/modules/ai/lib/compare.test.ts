import { simulateReadableStream, type UIMessage } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  chat: { messages: [] as unknown[], status: "ready" },
  setUp: vi.fn(),
  prefs: {
    customEndpoints: [],
    compare: { models: [], judge: false, judgeModel: null as string | null },
  },
  focusInput: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke, Channel: class {} }));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: { getState: () => h.prefs },
}));
vi.mock("../store/chatStore", () => ({
  chats: new Map([["s", h.chat]]),
  useChatStore: {
    getState: () => ({
      activeSessionId: "s",
      sessions: [{ id: "s" }],
      apiKeys: {},
      customEndpointKeys: {},
      live: { getWorkspaceRoot: () => "/p", getContextSignals: () => ({}) },
      setAiView: () => {},
      focusInput: h.focusInput,
    }),
  },
}));
vi.mock("../store/chatRuntime", () => ({
  getOrCreateChat: () => h.chat,
  liveSnapshot: () => ({}),
  personaOf: () => null,
  roleForNewTask: () => null,
}));
vi.mock("./agent", () => ({ setUpModel: h.setUp }));
vi.mock("./backgroundTasks", () => ({ openSession: () => {} }));
vi.mock("./routing", () => ({ targetOf: () => ({ provider: "openai", model: "judge" }) }));
vi.mock("./promptContext", async (original) => ({
  ...(await original<typeof import("./promptContext")>()),
  pickContext: async () => ({ text: "<project_context>\ncode\n</project_context>" }),
}));
vi.mock("./transport", () => ({
  withContext: async (_live: unknown, messages: UIMessage[], picked: Promise<string>) => {
    const last = messages[messages.length - 1];
    const text = `${await picked}\n\n${(last.parts[0] as { text: string }).text}`;
    return {
      projectMemory: null,
      messages: [...messages.slice(0, -1), { ...last, parts: [{ type: "text", text }] }],
    };
  },
}));

import { EMPTY_DRAFT, useCompareStore } from "../store/compareStore";
import { chosenModels, costOf, pickBest, rate, runComparison, takeAnswer } from "./compare";
import type { ModelGroup } from "./modelOptions";

const usage = {
  inputTokens: { total: 1_000_000, noCache: 1_000_000, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 100_000, text: 100_000, reasoning: undefined },
};

function says(...words: string[]) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "1" },
          ...words.map((delta) => ({ type: "text-delta" as const, id: "1", delta })),
          { type: "text-end", id: "1" },
          { type: "finish", usage, finishReason: { unified: "stop", raw: "stop" } },
        ],
      }),
    }),
  });
}

const models: Record<string, MockLanguageModelV3> = {};
const run = () => {
  const { run } = useCompareStore.getState();
  if (!run) throw new Error("nothing ran");
  return run;
};
const saved = () =>
  h.invoke.mock.calls.filter(([c]) => c === "ai_scores_save").map(([, a]) => a.comparison);

beforeEach(() => {
  h.invoke.mockReset().mockImplementation(async (command: string) =>
    command === "ai_models_resolve" ? [{ contextWindow: 100_000, local: false }] : undefined,
  );
  h.prefs.compare = { models: [], judge: false, judgeModel: null };
  h.chat.messages = [
    { id: "u0", role: "user", parts: [{ type: "text", text: "hi" }] },
    { id: "a0", role: "assistant", parts: [{ type: "text", text: "hello" }] },
  ];
  h.chat.status = "ready";
  models["gpt-5.6"] = says("from ", "gpt");
  models["claude-sonnet-5"] = says("from claude");
  h.setUp.mockReset().mockImplementation(async (_opts: unknown, id: string) => ({
    model: models[id],
    caps: { local: false },
    prepare: () => ({ system: "rules" }),
    providerOptions: {},
    fit: async ({ messages }: { messages: unknown[] }) => ({ messages }),
  }));
  useCompareStore.setState({ draft: { ...EMPTY_DRAFT, text: "why?" }, run: null });
});

it("asks every model the same, without tools, and keeps its time, tokens and cost", async () => {
  await runComparison(["gpt-5.6", "claude-sonnet-5"]);
  expect(run().columns.map((c) => [c.state, c.text])).toEqual([
    ["done", "from gpt"],
    ["done", "from claude"],
  ]);
  const [a] = models["gpt-5.6"].doStreamCalls;
  const [b] = models["claude-sonnet-5"].doStreamCalls;
  expect(a.prompt).toEqual(b.prompt);
  expect(JSON.stringify(a.prompt)).toMatch(/hello.*project_context.*why\?/);
  expect(a.tools ?? []).toEqual([]);
  expect(run().columns[0]).toMatchObject({ inputTokens: 1_000_000, outputTokens: 100_000, cost: 8 });
  expect(run().columns[0].firstMs).toBeLessThanOrEqual(run().columns[0].totalMs ?? -1);
  expect(saved()).toHaveLength(1);
  expect(JSON.stringify(saved())).not.toMatch(/why|from gpt/);
});

it("goes on when one model fails, and says why", async () => {
  models["gpt-5.6"] = new MockLanguageModelV3({
    doStream: async () => {
      throw new Error("no credit left");
    },
  });
  await runComparison(["gpt-5.6", "claude-sonnet-5"]);
  expect(run().columns[0]).toMatchObject({ state: "failed", error: "no credit left" });
  expect(run().columns[1].state).toBe("done");
});

it("saves ratings and the pick in the order they were made", async () => {
  await runComparison(["gpt-5.6", "claude-sonnet-5"]);
  rate(run().id, 0, { stars: 4 });
  rate(run().id, 0, { thumb: true });
  pickBest(run().id, 1);
  await vi.waitFor(() => expect(saved()).toHaveLength(4));
  const { answers } = saved()[3];
  expect(answers[0]).toMatchObject({ stars: 4, thumb: true, best: false, finished: true });
  expect(answers[1]).toMatchObject({ stars: null, thumb: null, best: true });
});

it("asks the judge only when it is on, and only about finished answers", async () => {
  const judged = () => h.invoke.mock.calls.filter(([c]) => c === "ai_judge").map(([, a]) => a);
  h.prefs.compare = { models: [], judge: false, judgeModel: "gpt-5.5" };
  await runComparison(["gpt-5.6", "claude-sonnet-5"]);
  expect(judged()).toEqual([]);

  h.prefs.compare.judge = true;
  models["gemini-3.5-flash"] = says();
  h.invoke.mockImplementation(async (command: string) => {
    if (command === "ai_models_resolve") return [{ contextWindow: 100_000, local: false }];
    if (command === "ai_judge")
      return { best: 1, scores: [3, 5], reason: "Clearer.", usage: null };
  });
  await runComparison(["gemini-3.5-flash", "gpt-5.6", "claude-sonnet-5"]);
  expect(run().columns[0].state).toBe("failed");
  expect(judged()[0].answers.map((a: { text: string }) => a.text)).toEqual(["from gpt", "from claude"]);
  expect(run().judge).toMatchObject({ state: "done", best: 2, reason: "Clearer." });
  expect(saved().pop().answers.map((a: { judgeBest: boolean }) => a.judgeBest)).toEqual([false, false, true]);
});

it("continues the chat with one answer, once, and not while the agent works", async () => {
  await runComparison(["gpt-5.6", "claude-sonnet-5"]);
  h.chat.status = "streaming";
  takeAnswer(1);
  expect(h.chat.messages).toHaveLength(2);

  h.chat.status = "ready";
  takeAnswer(1);
  takeAnswer(0);
  expect(h.chat.messages).toHaveLength(4);
  expect(h.chat.messages.slice(2)).toMatchObject([
    { role: "user", parts: [{ type: "text", text: "why?" }] },
    {
      role: "assistant",
      metadata: { model: { id: "claude-sonnet-5" } },
      parts: [{ type: "text", text: "from claude" }],
    },
  ]);
  expect(run().used).toBe(1);
  expect(h.focusInput).toHaveBeenCalledOnce();
});

it("starts with the models compared last, as far as they are connected", () => {
  const groups = [
    { options: [{ key: "a" }, { key: "b" }, { key: "c" }] },
    { remote: "openrouter", options: [] },
  ] as unknown as ModelGroup[];
  expect(chosenModels([], ["gone", "b", "b"], groups)).toEqual(["b", "a"]);
  expect(chosenModels(["c", "gone", "openrouter:x/y"], ["b"], groups)).toEqual(["c", "openrouter:x/y"]);
});

it("knows a price only where there is one", () => {
  const tokens = { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0 };
  expect(costOf({ provider: "openai", model: "gpt-5.6" }, false, tokens)).toBe(5);
  expect(costOf({ provider: "openrouter", model: "openai/gpt-5.6" }, false, tokens)).toBe(5);
  expect(costOf({ provider: "openrouter", model: "x/y:free" }, false, tokens)).toBe(0);
  expect(costOf({ provider: "ollama", model: "qwen3" }, true, tokens)).toBe(0);
  expect(costOf({ provider: "openai-compatible", model: "gpt-5.6" }, false, tokens)).toBeNull();
});
