import type { Preferences } from "@/modules/settings/store";
import {
  type CustomEndpoint,
  compatModelIdForEndpoint,
  customEndpointOf,
  getCompatModelInfo,
  getModel,
  isCompatModelId,
  isKnownModelId,
  MODEL_PRICING,
  MODELS,
  type ModelId,
  PROVIDERS,
  type ProviderId,
  providerNeedsKey,
  type TaskType,
} from "../config";
import type { ProviderKeys } from "./keyring";
import {
  type Access,
  type AccessReports,
  accessOf,
  isLocked,
  useAccessStore,
} from "./modelAccess";
import type { RemoteModel, RemoteProvider } from "./providerModels";

/** One pickable model in the prompt input's selector. */
export type ModelOption = {
  /** Unique; what the pinned list stores. */
  key: string;
  /** Becomes chatStore.selectedModelId when picked. */
  modelId: string;
  /** OpenRouter / NVIDIA model id, saved as that gateway's model when picked. */
  remoteId?: string;
  /** Context window, where a gateway's list says. */
  context?: number;
  provider: ProviderId;
  label: string;
  /** Full name or endpoint: searched, and shown as the tooltip. */
  detail: string;
  /** Costs nothing: by its price, or as checked for the user's key. */
  free: boolean;
  /** What the user's key may do with it; unset until checked. */
  access?: Access;
  /** Unix seconds it was added, where the provider says. */
  created?: number;
};

export type ModelGroup = {
  provider: ProviderId;
  label: string;
  /** Set for gateways whose list is fetched live. */
  remote?: RemoteProvider;
  options: ModelOption[];
};

export type ModelPrefs = Pick<
  Preferences,
  | "lmstudioBaseURL"
  | "lmstudioModelId"
  | "mlxBaseURL"
  | "mlxModelId"
  | "ollamaBaseURL"
  | "ollamaModelId"
  | "openaiCompatibleBaseURL"
  | "openaiCompatibleModelId"
  | "openrouterModelId"
  | "openrouterContextLimit"
  | "nvidiaModelId"
  | "customEndpoints"
> & { openaiCompatibleContextLimit?: number };

export type RemoteLists = Partial<
  Record<RemoteProvider, readonly RemoteModel[]>
>;

const REMOTE: Record<
  RemoteProvider,
  { modelId: ModelId; pref: "openrouterModelId" | "nvidiaModelId" }
> = {
  openrouter: { modelId: "openrouter-custom", pref: "openrouterModelId" },
  nvidia: { modelId: "nvidia-custom", pref: "nvidiaModelId" },
};

// Keyless providers: usable once a server URL and a model are set.
const LOCAL: Partial<
  Record<ProviderId, [ModelId, keyof ModelPrefs, keyof ModelPrefs]>
> = {
  lmstudio: ["lmstudio-local", "lmstudioBaseURL", "lmstudioModelId"],
  mlx: ["mlx-local", "mlxBaseURL", "mlxModelId"],
  ollama: ["ollama-local", "ollamaBaseURL", "ollamaModelId"],
  "openai-compatible": [
    "openai-compatible-custom",
    "openaiCompatibleBaseURL",
    "openaiCompatibleModelId",
  ],
};

const isRemote = (id: ProviderId): id is RemoteProvider => id in REMOTE;
const tail = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const str = (prefs: ModelPrefs, k: keyof ModelPrefs) =>
  String(prefs[k] ?? "").trim();

function remoteOption(provider: RemoteProvider, m: RemoteModel): ModelOption {
  return {
    key: `${provider}:${m.id}`,
    modelId: REMOTE[provider].modelId,
    remoteId: m.id,
    context: m.context,
    created: m.created,
    provider,
    label: tail(m.id),
    detail: m.name === m.id ? m.id : `${m.name} · ${m.id}`,
    free: m.free,
  };
}

/**
 * The models that can run now, grouped by provider in settings order: keyed
 * providers whose key is saved and not rejected, then configured local models
 * and custom endpoints. Providers without a usable setup are left out, and so
 * are models the key may not use unless `locked`.
 */
export function buildModelGroups({
  apiKeys,
  invalid,
  prefs,
  remote = {},
  access = useAccessStore.getState().reports,
  locked = false,
}: {
  apiKeys: ProviderKeys;
  invalid: readonly ProviderId[];
  prefs: ModelPrefs;
  remote?: RemoteLists;
  access?: AccessReports;
  locked?: boolean;
}): ModelGroup[] {
  const groups: ModelGroup[] = [];
  for (const p of PROVIDERS) {
    const local = LOCAL[p.id];
    if (local) {
      const [modelId, urlKey, idKey] = local;
      if (!str(prefs, urlKey) || !str(prefs, idKey)) continue;
      groups.push({
        provider: p.id,
        label: p.label,
        options: [
          {
            key: modelId,
            modelId,
            provider: p.id,
            label: str(prefs, idKey),
            detail: `${p.label} · ${str(prefs, urlKey)}`,
            free: false,
          },
        ],
      });
      continue;
    }
    if (!providerNeedsKey(p.id) || !apiKeys[p.id] || invalid.includes(p.id))
      continue;
    if (isRemote(p.id)) {
      const current = str(prefs, REMOTE[p.id].pref);
      const list = remote[p.id] ?? [];
      // The saved model stays listed before (or without) the live list.
      const models =
        current && !list.some((m) => m.id === current)
          ? [
              {
                id: current,
                name: current,
                free: current.endsWith(":free"),
                context:
                  (p.id === "openrouter" && prefs.openrouterContextLimit) ||
                  undefined,
              },
              ...list,
            ]
          : list;
      groups.push({
        provider: p.id,
        label: p.label,
        remote: p.id,
        options: models.map((m) => remoteOption(p.id as RemoteProvider, m)),
      });
      continue;
    }
    groups.push({
      provider: p.id,
      label: p.label,
      options: MODELS.filter((m) => m.provider === p.id).map((m) => ({
        key: m.id,
        modelId: m.id,
        provider: p.id,
        label: m.label,
        detail: m.description,
        free: MODEL_PRICING[m.id]?.input === 0 && MODEL_PRICING[m.id].output === 0,
      })),
    });
  }

  const endpoints = prefs.customEndpoints.filter(
    (e) => e.baseURL.trim() && e.modelId.trim(),
  );
  if (endpoints.length > 0) {
    let compat = groups.find((g) => g.provider === "openai-compatible");
    if (!compat) {
      compat = { provider: "openai-compatible", label: "", options: [] };
      groups.push(compat);
    }
    compat.label = "Custom models";
    for (const e of endpoints) {
      const modelId = compatModelIdForEndpoint(e.id);
      const info = getCompatModelInfo(modelId, endpoints);
      compat.options.push({
        key: modelId,
        modelId,
        provider: "openai-compatible",
        label: info.label,
        detail: info.description,
        free: false,
      });
    }
  }
  for (const g of groups) {
    g.options = g.options.flatMap((o) => {
      const a = accessOf(access, o.provider, o.remoteId ?? o.modelId);
      if (isLocked(a) && !locked) return [];
      return [{ ...o, access: a, free: o.free || a === "free" }];
    });
  }
  return groups.filter((g) => g.options.length > 0 || g.remote);
}

/** The option key of the selected model (gateways add their saved model). */
export function selectedOptionKey(modelId: string, prefs: ModelPrefs): string {
  for (const [provider, r] of Object.entries(REMOTE)) {
    if (r.modelId === modelId) return `${provider}:${str(prefs, r.pref)}`;
  }
  return modelId;
}

/** A model to run: its entry, and the settings under which a gateway's one entry
 *  means the right model. */
export type ModelChoice<P extends ModelPrefs = ModelPrefs> = { modelId: string; prefs: P };

/** The model behind an option's key. */
export function choiceOf<P extends ModelPrefs>(key: string, prefs: P): ModelChoice<P> {
  for (const [provider, { modelId, pref }] of Object.entries(REMOTE)) {
    if (!key.startsWith(`${provider}:`)) continue;
    const model = key.slice(provider.length + 1);
    // The saved window belongs to the saved model.
    return str(prefs, pref) === model
      ? { modelId, prefs }
      : { modelId, prefs: { ...prefs, [pref]: model, openrouterContextLimit: 0 } };
  }
  return { modelId: key, prefs };
}

export function providerOfModel(modelId: string): ProviderId | null {
  if (isCompatModelId(modelId)) return "openai-compatible";
  return isKnownModelId(modelId) ? getModel(modelId).provider : null;
}

/** Short display name of a model or option key, also when its provider is not
 *  connected. */
export function modelLabel(key: string, saved: ModelPrefs): string {
  const { modelId, prefs } = choiceOf(key, saved);
  if (isCompatModelId(modelId))
    return getCompatModelInfo(modelId, prefs.customEndpoints).label;
  if (!isKnownModelId(modelId)) return modelId;
  const m = getModel(modelId);
  if (isRemote(m.provider))
    return tail(str(prefs, REMOTE[m.provider].pref)) || m.label;
  const local = LOCAL[m.provider];
  return (local && str(prefs, local[2])) || m.label;
}

/** The model behind a reply, saved with it: its name stays right after the
 *  model is renamed, replaced or deleted. */
export type ModelStamp = {
  id: string;
  label: string;
  provider: ProviderId;
  /** Set when Auto chose it: the kind of work, and why this model. */
  task?: TaskType;
  reason?: string;
};

export function describeModel(modelId: string, prefs: ModelPrefs): ModelStamp {
  const provider = providerOfModel(modelId) ?? "openai-compatible";
  const label = modelLabel(modelId, prefs);
  const key = selectedOptionKey(modelId, prefs);
  // A local server has one entry, whichever model it is set to.
  const oneEntry = LOCAL[provider] && !isCompatModelId(modelId);
  return { id: oneEntry ? `${key}:${label}` : key, label, provider };
}

/** A model as its server knows it (`ModelRef` in ai_models). */
export type ModelRef = {
  provider: ProviderId;
  model: string;
  /** Only for servers the user runs or picks. */
  baseUrl?: string;
  /** The window from the model's own settings. */
  contextWindow?: number;
};

type RefPrefs = Partial<Omit<ModelPrefs, "customEndpoints">> & {
  customEndpoints?: readonly CustomEndpoint[];
};

export function modelRef(modelId: string, prefs: RefPrefs): ModelRef {
  const text = (k: keyof RefPrefs) => String(prefs[k] ?? "").trim();
  const endpoint = customEndpointOf(modelId, prefs.customEndpoints);
  if (endpoint)
    return {
      provider: "openai-compatible",
      model: endpoint.modelId.trim(),
      baseUrl: endpoint.baseURL.trim(),
      contextWindow: endpoint.contextLimit,
    };
  const provider = providerOfModel(modelId) ?? "openai-compatible";
  if (isRemote(provider))
    return {
      provider,
      model: text(REMOTE[provider].pref),
      contextWindow: (provider === "openrouter" && prefs.openrouterContextLimit) || undefined,
    };
  const local = LOCAL[provider];
  if (!local) return { provider, model: modelId };
  return {
    provider,
    model: text(local[2]),
    baseUrl: text(local[1]),
    contextWindow:
      provider === "openai-compatible" ? prefs.openaiCompatibleContextLimit : undefined,
  };
}

export const optionRef = (o: ModelOption, prefs: ModelPrefs): ModelRef =>
  o.remoteId
    ? { provider: o.provider, model: o.remoteId, contextWindow: o.context }
    : modelRef(o.modelId, prefs);

const RECENT_KEY = "maurf.ai.recentModelKeys";
const RECENT_MAX = 5;

/** Option keys of the last picked models, newest first. */
export function readRecentKeys(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function pushRecentKey(key: string): void {
  try {
    const next = [key, ...readRecentKeys().filter((k) => k !== key)];
    localStorage.setItem(RECENT_KEY, JSON.stringify(next.slice(0, RECENT_MAX)));
  } catch {
    // storage may fail in private mode
  }
}

/** The model to move to: a recent one, else free, else paid, else any usable.
 *  `free` keeps to free models. */
export function fallbackOption(
  options: readonly ModelOption[],
  { exclude, free = false }: { exclude?: string; free?: boolean } = {},
): ModelOption | undefined {
  const pool = options.filter(
    (o) => o.key !== exclude && !isLocked(o.access) && (!free || o.free),
  );
  const recent = readRecentKeys()
    .map((k) => pool.find((o) => o.key === k))
    .find(Boolean);
  return (
    recent ??
    pool.find((o) => o.free) ??
    pool.find((o) => o.access === "paid") ??
    pool[0]
  );
}
