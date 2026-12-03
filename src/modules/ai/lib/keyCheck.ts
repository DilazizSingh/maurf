import { NVIDIA_BASE_URL, type ProviderId } from "../config";
import { nvidiaProbeModel } from "./providerModels";
import { proxyFetch } from "./proxyFetch";

/**
 * Test Connection: one list-models request per provider with the given key,
 * sent from the webview the same way the agent's provider clients call out.
 * The key is never logged; it only travels in the request to its provider.
 */
export type KeyCheckResult =
  | { status: "connected" }
  | { status: "invalid"; httpStatus: number }
  | { status: "network" }
  | { status: "unavailable"; httpStatus: number }
  | { status: "unsupported" };

/** A GET, or a POST when it carries a body. */
type Probe = { url: string; headers: Record<string, string>; body?: string };

const bearer = (url: string) => (key: string): Probe => ({
  url,
  headers: { Authorization: `Bearer ${key}` },
});

const PROBES: Partial<
  Record<ProviderId, (key: string) => Probe | Promise<Probe>>
> = {
  openai: bearer("https://api.openai.com/v1/models"),
  anthropic: (key) => ({
    url: "https://api.anthropic.com/v1/models?limit=1",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
  }),
  google: (key) => ({
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    headers: { "x-goog-api-key": key },
  }),
  xai: bearer("https://api.x.ai/v1/models"),
  cerebras: bearer("https://api.cerebras.ai/v1/models"),
  groq: bearer("https://api.groq.com/openai/v1/models"),
  deepseek: bearer("https://api.deepseek.com/models"),
  mistral: bearer("https://api.mistral.ai/v1/models"),
  openrouter: bearer("https://openrouter.ai/api/v1/key"),
  // NVIDIA's /v1/models answers without a key, so only a 1-token completion
  // proves one. It uses one request of the key's free allowance.
  nvidia: async (key) => ({
    url: `${NVIDIA_BASE_URL}/chat/completions`,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: await nvidiaProbeModel(),
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 1,
    }),
  }),
};

export function canCheckKey(provider: ProviderId): boolean {
  return provider in PROBES;
}

export async function checkProviderKey(
  provider: ProviderId,
  key: string,
  // NVIDIA sends no CORS headers, so its probe goes through the native client.
  fetchImpl: typeof fetch = provider === "nvidia" ? proxyFetch : fetch,
  timeoutMs = 10_000,
): Promise<KeyCheckResult> {
  const probe = await PROBES[provider]?.(key.trim());
  if (!probe) return { status: "unsupported" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(probe.url, {
      method: probe.body ? "POST" : "GET",
      headers: probe.headers,
      body: probe.body,
      signal: ctrl.signal,
    });
    if (res.ok) return { status: "connected" };
    if (res.status === 401 || res.status === 403) {
      return { status: "invalid", httpStatus: res.status };
    }
    return { status: "unavailable", httpStatus: res.status };
  } catch {
    // fetch only rejects when no HTTP response arrived (offline, DNS, timeout).
    return { status: "network" };
  } finally {
    clearTimeout(timer);
  }
}
