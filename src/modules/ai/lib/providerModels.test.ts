import { afterEach, describe, expect, it, vi } from "vitest";

const proxy = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("./proxyFetch", () => ({ proxyFetch: proxy.fetch }));

import {
  FALLBACK_MODELS,
  listProviderModels,
  nvidiaProbeModel,
  parseNvidiaModels,
  parseOpenRouterModels,
} from "./providerModels";

afterEach(() => vi.unstubAllGlobals());

describe("parseNvidiaModels", () => {
  it("keeps chat models and drops embeddings, guards and junk", () => {
    const out = parseNvidiaModels([
      { id: "z-ai/glm-5.3-flash" },
      { id: "nvidia/nemotron-3.5-embed-8b" },
      { id: "nvidia/llama-3.1-nemoguard-8b-topic-control" },
      { id: "nvidia/nvclip" },
      { id: "moonshotai/kimi-k3.1-pro" },
      { id: "perplexity-ai/pplx-decider-v1.3", supported_endpoints: ["/v1/decisions"] },
      { id: 42 },
      null,
    ]);
    expect(out.map((m) => m.id)).toEqual(["moonshotai/kimi-k3.1-pro", "z-ai/glm-5.3-flash"]);
  });
});

describe("parseOpenRouterModels", () => {
  it("marks free models and skips batch variants", () => {
    const out = parseOpenRouterModels([
      { id: "a/paid", name: "Paid", pricing: { prompt: "0.000001", completion: "0.000002" } },
      { id: "b/x:free", name: "X (free)", context_length: 32768, pricing: { prompt: "0", completion: "0" } },
      { id: "c/zero", name: "Zero", pricing: { prompt: "0", completion: "0" } },
      { id: "openrouter/auto", name: "Auto", pricing: { prompt: "-1", completion: "-1" } },
      { id: "a/paid:batch", name: "Paid batch" },
    ]);
    expect(out).toEqual([
      { id: "a/paid", name: "Paid", free: false },
      { id: "b/x:free", name: "X (free)", free: true, context: 32768 },
      { id: "c/zero", name: "Zero", free: true },
      { id: "openrouter/auto", name: "Auto", free: false },
    ]);
  });
});

describe("listProviderModels", () => {
  it("falls back to the default list when the fetch fails, and retries next time", async () => {
    proxy.fetch.mockRejectedValueOnce(new Error("offline"));
    expect(await listProviderModels("nvidia")).toEqual({
      models: FALLBACK_MODELS.nvidia,
      live: false,
    });
    proxy.fetch.mockResolvedValueOnce(
      Response.json({ data: [{ id: "z-ai/glm-5.3-flash" }] }),
    );
    expect(await listProviderModels("nvidia")).toEqual({
      models: [{ id: "z-ai/glm-5.3-flash", name: "z-ai/glm-5.3-flash", free: false }],
      live: true,
    });
    // Cached: no third request.
    await listProviderModels("nvidia");
    expect(proxy.fetch).toHaveBeenCalledTimes(2);
    expect(await nvidiaProbeModel()).toBe("z-ai/glm-5.3-flash");
  });

  it("asks OpenRouter for tool-capable models without sending a key", async () => {
    const f = vi.fn(async () => Response.json({ data: "nope" }));
    vi.stubGlobal("fetch", f);
    expect((await listProviderModels("openrouter")).live).toBe(false);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/models?supported_parameters=tools");
    expect(init.headers).toBeUndefined();
  });
});
