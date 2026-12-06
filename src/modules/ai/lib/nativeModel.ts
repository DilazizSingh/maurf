import { APICallError, type LanguageModel } from "ai";
import type { ModelTarget } from "./modelTarget";
import { nativeResponse } from "./proxyFetch";

type Model = Extract<LanguageModel, { specificationVersion: "v3" }>;
type CallOptions = Parameters<Model["doStream"]>[0];
type Generated = Awaited<ReturnType<Model["doGenerate"]>>;
type StreamPart =
  Awaited<ReturnType<Model["doStream"]>>["stream"] extends ReadableStream<infer P>
    ? P
    : never;

type Failure = { error?: { message?: string }; retryable?: boolean };

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** JSON has no bytes; everything else in the prompt is plain data already. */
function encodeFiles(prompt: CallOptions["prompt"]): unknown {
  return prompt.map((m) =>
    m.role === "user" && m.content.some((p) => p.type === "file")
      ? {
          ...m,
          content: m.content.map((p) =>
            p.type === "file" && p.data instanceof Uint8Array
              ? { ...p, data: toBase64(p.data) }
              : p,
          ),
        }
      : m,
  );
}

/** One JSON stream part per line. */
function parseLines(): TransformStream<string, StreamPart> {
  let rest = "";
  return new TransformStream({
    transform(chunk, controller) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) if (line) controller.enqueue(JSON.parse(line));
    },
  });
}

/**
 * A model for the AI SDK whose requests are built, sent and decoded by the
 * Rust provider layer (src-tauri/src/modules/ai_providers), the same way for
 * every provider.
 */
export function nativeModel(target: ModelTarget): Model {
  const failed = (failure: Failure, res?: Response) =>
    new APICallError({
      message: failure.error?.message ?? `${target.label} returned an error.`,
      url: target.provider,
      requestBodyValues: {},
      statusCode: res?.status,
      responseHeaders: res && Object.fromEntries(res.headers),
      isRetryable: failure.retryable ?? false,
      data: failure,
    });

  const doStream = async ({ abortSignal, prompt, ...call }: CallOptions) => {
    const body = JSON.stringify({
      target,
      call: { ...call, prompt: encodeFiles(prompt) },
    });
    const res = await nativeResponse(
      "ai_model_stream",
      {},
      new TextEncoder().encode(body),
      abortSignal,
    );
    if (!res.ok || !res.body) throw failed(await res.json().catch(() => ({})), res);
    const text = res.body.pipeThrough(
      new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>,
    );
    return { stream: text.pipeThrough(parseLines()) };
  };

  return {
    specificationVersion: "v3",
    provider: target.provider,
    modelId: target.model,
    supportedUrls: {},
    doStream,
    async doGenerate(options) {
      const reader = (await doStream(options)).stream.getReader();
      const content: Generated["content"] = [];
      let finish: Pick<Generated, "finishReason" | "usage"> | undefined;
      for (;;) {
        const { done, value: part } = await reader.read();
        if (done) break;
        const last = content[content.length - 1];
        switch (part.type) {
          case "text-start":
            content.push({ type: "text", text: "" });
            break;
          case "reasoning-start":
            content.push({ type: "reasoning", text: "" });
            break;
          // Blocks never overlap, so a delta belongs to the newest one.
          case "text-delta":
          case "reasoning-delta":
            if (last.type === "text" || last.type === "reasoning") last.text += part.delta;
            break;
          case "text-end":
          case "reasoning-end":
            if (part.providerMetadata) last.providerMetadata = part.providerMetadata;
            break;
          case "tool-call":
            content.push(part);
            break;
          case "error":
            throw failed({ error: part.error as Failure["error"] });
          case "finish":
            finish = { finishReason: part.finishReason, usage: part.usage };
            break;
        }
      }
      if (!finish) throw failed({});
      return { content, warnings: [], ...finish };
    },
  };
}
