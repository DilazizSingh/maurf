import { describe, expect, it, vi } from "vitest";

// No native side in tests: the NVIDIA model list falls back to its defaults.
vi.mock("./proxyFetch", () => ({
  proxyFetch: vi.fn(async () => {
    throw new Error("no native client in tests");
  }),
}));

import { canCheckKey, checkProviderKey } from "./keyCheck";

const respond = (status: number) =>
  vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch;

describe("checkProviderKey", () => {
  it("reports a working key as connected", async () => {
    const f = respond(200);
    expect(await checkProviderKey("openai", " sk-x ", f)).toEqual({ status: "connected" });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/models");
    expect(init.headers.Authorization).toBe("Bearer sk-x");
  });

  it("tells a rejected key apart from a network failure", async () => {
    expect(await checkProviderKey("anthropic", "k", respond(401))).toEqual({ status: "invalid", httpStatus: 401 });
    expect(await checkProviderKey("groq", "k", respond(403))).toEqual({ status: "invalid", httpStatus: 403 });
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await checkProviderKey("google", "k", offline)).toEqual({ status: "network" });
  });

  it("does not call a key invalid when the provider is down or rate limiting", async () => {
    expect(await checkProviderKey("openai", "k", respond(429))).toEqual({ status: "unavailable", httpStatus: 429 });
    expect(await checkProviderKey("openai", "k", respond(503))).toEqual({ status: "unavailable", httpStatus: 503 });
  });

  it("sends Google's key in a header, not the URL", async () => {
    const f = respond(200);
    await checkProviderKey("google", "AIza-secret", f);
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).not.toContain("AIza-secret");
    expect(init.headers["x-goog-api-key"]).toBe("AIza-secret");
  });

  it("proves an NVIDIA key with a one-token completion, since its model list is public", async () => {
    const f = respond(200);
    expect(await checkProviderKey("nvidia", "nvapi-x", f)).toEqual({ status: "connected" });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer nvapi-x");
    expect(JSON.parse(init.body)).toMatchObject({ max_tokens: 1, model: expect.any(String) });
    expect(await checkProviderKey("nvidia", "bad", respond(401))).toEqual({ status: "invalid", httpStatus: 401 });
    // A retired probe model must not be reported as a bad key.
    expect(await checkProviderKey("nvidia", "k", respond(410))).toEqual({ status: "unavailable", httpStatus: 410 });
  });

  it("skips providers without a probe", async () => {
    expect(canCheckKey("ollama")).toBe(false);
    expect(await checkProviderKey("ollama", "k", respond(200))).toEqual({ status: "unsupported" });
  });
});
