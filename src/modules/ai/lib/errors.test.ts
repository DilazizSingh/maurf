import { streamText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";
import { formatAiError, withFriendlyHttpErrors } from "./errors";

describe("formatAiError", () => {
  it("surfaces nested provider model errors", () => {
    expect(
      formatAiError({
        type: "error",
        sequence_number: 2,
        error: {
          code: "model_not_found",
          message:
            "The model `gpt-5.6-luna` is in limited preview and is not available on this account.",
          type: "invalid_request_error",
        },
      }),
    ).toBe(
      "Model unavailable: The model `gpt-5.6-luna` is in limited preview and is not available on this account.",
    );
  });

  it("extracts structured response bodies from SDK errors", () => {
    expect(
      formatAiError({
        message: "Bad Request",
        responseBody: JSON.stringify({
          error: {
            code: "rate_limit_exceeded",
            message: "Please retry after 10 seconds.",
          },
        }),
      }),
    ).toBe("Rate limit reached: Please retry after 10 seconds.");
  });

  it("preserves useful local errors", () => {
    expect(formatAiError(new Error("No API key configured for OpenAI."))).toBe(
      "No API key configured for OpenAI.",
    );
  });

  it("redacts credential-like values", () => {
    expect(
      formatAiError(
        new Error(
          "Authorization Bearer secret-token-value and key sk-ant-abcdefghijklmnop were rejected.",
        ),
      ),
    ).toBe("Authorization Bearer [redacted] and key [redacted] were rejected.");
  });

  it("uses an actionable fallback for unknown error shapes", () => {
    expect(formatAiError({ unexpected: true })).toBe(
      "The AI provider rejected the request. Check the selected model and provider settings, then try again.",
    );
  });

  it("preserves provider details through the AI SDK UI stream", async () => {
    const providerError = {
      type: "error",
      sequence_number: 2,
      error: {
        type: "invalid_request_error",
        code: "model_not_found",
        message:
          "The model `gpt-5.6-luna` is in limited preview and is not available on this account.",
      },
    };
    const model = new MockLanguageModelV3({
      doStream: {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "error", error: providerError });
            controller.close();
          },
        }),
      },
    });
    const result = streamText({
      model,
      prompt: "hello",
      onError: () => {},
    });
    const chunks = [];
    for await (const chunk of result.toUIMessageStream({
      onError: formatAiError,
    })) {
      chunks.push(chunk);
    }

    expect(chunks).toContainEqual({
      type: "error",
      errorText:
        "Model unavailable: The model `gpt-5.6-luna` is in limited preview and is not available on this account.",
    });
  });
});

describe("withFriendlyHttpErrors", () => {
  const reply = (status: number, body: string) =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;

  it("turns NVIDIA's 401 into a clear key error through the real SDK path", async () => {
    const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible");
    const model = createOpenAICompatible({
      name: "nvidia",
      baseURL: "https://integrate.api.nvidia.com/v1",
      apiKey: "nvapi-secretsecret",
      fetch: withFriendlyHttpErrors(
        reply(401, '{"status":401,"title":"Unauthorized","detail":"Invalid JWT"}'),
        "NVIDIA NIM",
      ),
    })("z-ai/glm-5.3-flash");
    let caught: unknown;
    const result = streamText({ model, prompt: "hi", onError: ({ error }) => void (caught = error) });
    await result.consumeStream();
    expect(formatAiError(caught)).toBe(
      "Authentication failed: NVIDIA NIM rejected the API key. Paste a new one in AI settings → Models & API Keys.",
    );
  });

  it("names rate limits, retired models and unknown failures", async () => {
    const body = async (f: typeof fetch) => (await (await f("u")).json()).error;
    expect(await body(withFriendlyHttpErrors(reply(429, '{"error":{"message":"free-models-per-min"}}'), "OpenRouter"))).toEqual({
      code: "rate_limit_exceeded",
      message: "OpenRouter is limiting requests. Wait a moment and try again. (free-models-per-min)",
    });
    expect((await body(withFriendlyHttpErrors(reply(410, '{"detail":"The model x has reached its end of life."}'), "NVIDIA NIM"))).code).toBe("model_not_found");
    expect(await body(withFriendlyHttpErrors(reply(503, "<html>down</html>"), "NVIDIA NIM"))).toEqual({
      message: "NVIDIA NIM returned error 503.",
    });
  });

  it("reports a network failure plainly but lets aborts through", async () => {
    const offline = withFriendlyHttpErrors((async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch, "NVIDIA NIM");
    await expect(offline("u")).rejects.toThrow("Network error: couldn't reach NVIDIA NIM.");
    const abort = new DOMException("Request aborted", "AbortError");
    const aborted = withFriendlyHttpErrors((async () => {
      throw abort;
    }) as unknown as typeof fetch, "NVIDIA NIM");
    await expect(aborted("u")).rejects.toBe(abort);
  });

  it("redacts NVIDIA keys from messages", () => {
    expect(formatAiError("bad key nvapi-abcdefghijklmnop")).toBe("bad key [redacted]");
  });
});
