import { NVIDIA_BASE_URL, OPENROUTER_BASE_URL } from "../config";
import { proxyFetch } from "./proxyFetch";

/** Hosted gateways whose model list is fetched live instead of hard-coded. */
export type RemoteProvider = "openrouter" | "nvidia";

export type RemoteModel = {
  id: string;
  name: string;
  free: boolean;
  /** Context window in tokens, where the list says. */
  context?: number;
  /** Unix seconds it was added, where the list says: newer ones go first. */
  created?: number;
};

const ids = (provider: RemoteProvider, list: string[]): RemoteModel[] =>
  list.map((id) => ({
    id,
    name: id,
    free: provider === "openrouter" && (id.endsWith(":free") || id === "openrouter/free"),
  }));

/** Shown only when the live list can't be fetched. Checked against both live
 *  lists on 2026-12-03; first entries are preferred for the NVIDIA key probe. */
export const FALLBACK_MODELS: Record<RemoteProvider, readonly RemoteModel[]> = {
  nvidia: ids("nvidia", [
    "nvidia/nemotron-3.5-lightning-30b-a3b",
    "nvidia/nemotron-3-ultra-550b-a55b",
    "moonshotai/kimi-k3.1-pro",
    "z-ai/glm-5.3-flash",
    "mistralai/mistral-large-4-1t-a52b",
    "google/gemma-3-12b-it",
  ]),
  openrouter: ids("openrouter", [
    "openrouter/free",
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "google/gemma-4-31b-it:free",
    "anthropic/claude-sonnet-5",
    "google/gemini-4-carbon",
    "deepseek/deepseek-v4-pro",
    "x-ai/grok-4.5",
    "openai/gpt-5.4-mini",
  ]),
};

// shortcut: NVIDIA's /v1/models has no capability field, so non-chat models
// (embeddings, guards, CLIP…) are dropped by name; switch if NVIDIA adds one.
const NVIDIA_NON_CHAT =
  /embed|rerank|retriev|clip|safety|guard|gliner|detector|reward|parse|ocr|starcoder/i;

export function parseNvidiaModels(data: readonly unknown[]): RemoteModel[] {
  return data
    .flatMap((raw) => {
      const m = raw as { id?: unknown; supported_endpoints?: unknown } | null;
      const id = m?.id;
      // Where the list names its endpoints, chat has to be one.
      const ends = m?.supported_endpoints;
      const chats = !Array.isArray(ends) || ends.some((e) => String(e).endsWith("/chat/completions"));
      return typeof id === "string" && chats && !NVIDIA_NON_CHAT.test(id)
        ? [{ id, name: id, free: false }]
        : [];
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function parseOpenRouterModels(data: readonly unknown[]): RemoteModel[] {
  return data.flatMap((raw) => {
    const m = raw as {
      id?: unknown;
      name?: unknown;
      context_length?: unknown;
      created?: unknown;
      pricing?: { prompt?: unknown; completion?: unknown };
    } | null;
    // :batch variants are for offline batch jobs, not interactive chat.
    if (typeof m?.id !== "string" || m.id.endsWith(":batch")) return [];
    const free =
      m.id.endsWith(":free") ||
      (m.pricing?.prompt === "0" && m.pricing?.completion === "0");
    return [
      {
        id: m.id,
        name: typeof m.name === "string" ? m.name : m.id,
        free,
        context:
          typeof m.context_length === "number" ? m.context_length : undefined,
        created: typeof m.created === "number" ? m.created : undefined,
      },
    ];
  });
}

// Both lists are public, so no key is sent. OpenRouter is asked only for models
// that accept tools, because the agent always sends them.
const SOURCES = {
  nvidia: {
    url: `${NVIDIA_BASE_URL}/models`,
    fetch: proxyFetch, // no CORS headers on NVIDIA's API
    parse: parseNvidiaModels,
  },
  openrouter: {
    url: `${OPENROUTER_BASE_URL}/models?supported_parameters=tools`,
    fetch: ((input, init) => fetch(input, init)) as typeof fetch,
    parse: parseOpenRouterModels,
  },
} satisfies Record<RemoteProvider, unknown>;

const cache = new Map<RemoteProvider, RemoteModel[]>();

/** The provider's live model list (cached for the session), or the fallback
 *  list with live=false when it can't be fetched. Never throws. */
export async function listProviderModels(
  provider: RemoteProvider,
): Promise<{ models: readonly RemoteModel[]; live: boolean }> {
  const hit = cache.get(provider);
  if (hit) return { models: hit, live: true };
  const source = SOURCES[provider];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await source.fetch(source.url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = ((await res.json()) as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) throw new Error("unexpected model list");
    const models = source.parse(data);
    if (models.length === 0) throw new Error("empty model list");
    cache.set(provider, models);
    return { models, live: true };
  } catch {
    return { models: FALLBACK_MODELS[provider], live: false };
  } finally {
    clearTimeout(timer);
  }
}

/** The live list as far as it was fetched; empty before that. */
export const knownModels = (provider: RemoteProvider): readonly RemoteModel[] =>
  cache.get(provider) ?? [];

/** A chat model that exists right now: NVIDIA's models list is public, so
 *  only a real completion can tell whether a key works. */
export async function nvidiaProbeModel(): Promise<string> {
  const { models } = await listProviderModels("nvidia");
  const preferred = FALLBACK_MODELS.nvidia.find((f) =>
    models.some((m) => m.id === f.id),
  );
  return (preferred ?? models[0] ?? FALLBACK_MODELS.nvidia[0]).id;
}
