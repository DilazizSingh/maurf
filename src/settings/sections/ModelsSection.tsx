import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  type CustomEndpoint,
  compatModelIdForEndpoint,
  DEFAULT_MODEL_ID,
  getAutocompleteEligibleModels,
  getCompatModelInfo,
  getModel,
  getProvider,
  isCompatModelId,
  MODELS,
  type ModelId,
  PROVIDERS,
  type ProviderId,
  type ProviderInfo,
  providerNeedsKey,
  STT_PROVIDER_LABELS,
  type SttProvider,
  WHISPERCPP_DEFAULT_BASE_URL,
} from "@/modules/ai/config";
import {
  type CustomEndpointKeys,
  clearCustomEndpointKey,
  clearKey,
  getAllCustomEndpointKeys,
  getAllKeys,
  headersSlot,
  parseHeaders,
  setCustomEndpointKey,
  setKey,
} from "@/modules/ai/lib/keyring";
import { checkAccess } from "@/modules/ai/hooks/useModelAccess";
import { CHECKED_PROVIDERS, useAccessStore } from "@/modules/ai/lib/modelAccess";
import { useCapsStore } from "@/modules/ai/lib/modelCaps";
import { checkModel, endpointTarget } from "@/modules/ai/lib/modelTarget";
import {
  listProviderModels,
  type RemoteModel,
  type RemoteProvider,
} from "@/modules/ai/lib/providerModels";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  type AutocompleteTrigger,
  emitKeysChanged,
  setAutocompleteEnabled,
  setAutocompleteModelId,
  setAutocompleteProvider,
  setAutocompleteTrigger,
  setCustomEndpoints,
  setDefaultModel,
  setFavoriteModelIds,
  setGroqSttModel,
  setLmstudioBaseURL,
  setLmstudioModelId,
  setMlxBaseURL,
  setMlxModelId,
  setNvidiaModelId,
  setOllamaBaseURL,
  setOllamaModelId,
  setOpenaiCompatibleBaseURL,
  setOpenaiCompatibleContextLimit,
  setOpenaiCompatibleModelId,
  setOpenrouterModelId,
  setRecentModelIds,
  setSttProvider,
  setWhispercppBaseURL,
} from "@/modules/settings/store";
import { getBindingTokens, SHORTCUTS } from "@/modules/shortcuts/shortcuts";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Mic01Icon,
  Search01Icon,
  Tick01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { CustomModelCard } from "../components/CustomModelCard";
import { ProviderIcon } from "../components/ProviderIcon";
import { ProviderKeyCard } from "../components/ProviderKeyCard";
import { ProviderLogo } from "../components/ProviderLogo";
import { SectionHeader } from "../components/SectionHeader";
import { SettingRow } from "../components/SettingRow";
import { ModelAdaptersBlock, ModelCapabilitiesBlock } from "./ModelTuningBlocks";
import { RoutingBlock } from "./RoutingBlock";

type KeysMap = Record<ProviderId, string | null>;

const isLocalProvider = (id: ProviderId): boolean => !providerNeedsKey(id);

type LocalMeta = {
  urlPlaceholder: string;
  modelPlaceholder: string;
  description: string;
  modelHint: React.ReactNode;
};

const LOCAL_META: Partial<Record<ProviderId, LocalMeta>> = {
  lmstudio: {
    urlPlaceholder: "http://localhost:1234/v1",
    modelPlaceholder: "qwen2.5-coder-7b-instruct",
    description:
      "Run GGUF models via LM Studio's HTTP server (Developer tab → enable).",
    modelHint: (
      <>
        The model id loaded in LM Studio — see the server's{" "}
        <span className="font-mono">/v1/models</span> page.
      </>
    ),
  },
  mlx: {
    urlPlaceholder: "http://127.0.0.1:8080/v1",
    modelPlaceholder: "mlx-community/Qwen2.5-Coder-7B-Instruct-4bit",
    description:
      "Apple-silicon inference via mlx_lm.server (pip install mlx-lm).",
    modelHint: <>The Hugging Face repo path you launched mlx_lm.server with.</>,
  },
  ollama: {
    urlPlaceholder: "http://localhost:11434/v1",
    modelPlaceholder: "qwen2.5-coder:7b",
    description: "Local models via Ollama's built-in OpenAI-compatible API.",
    modelHint: <>The model name from `ollama list` / `ollama pull`.</>,
  },
  "openai-compatible": {
    urlPlaceholder: "https://api.example.com/v1",
    modelPlaceholder: "gpt-4o, qwen3-max, glm-4.6, …",
    description: "Any OpenAI-compatible endpoint — vLLM, Z.AI, Fireworks, etc.",
    modelHint: null,
  },
};

function reportCredentialRemovalError(error: unknown): void {
  toast.error("Could not remove credential", { description: String(error) });
}

function reportPartialRemovalError(error: unknown): void {
  toast.error("Credential removed; settings may be incomplete", {
    description: String(error),
  });
}

/** Gateways whose model is picked from a live list once the key is saved. */
const isRemoteProvider = (id: ProviderId): id is RemoteProvider =>
  id === "openrouter" || id === "nvidia";

/** Free models, and a key in a minute: shown first. */
const START_FREE: readonly ProviderId[] = ["nvidia", "openrouter"];

/** What a row says about price, under its name. */
const ROW_NOTE: Partial<Record<ProviderId, { badge: string; blurb?: string }>> = {
  nvidia: { badge: "Free models", blurb: "Free models with generous limits. Takes a minute to set up." },
  openrouter: { badge: "Free models", blurb: "Free models with generous limits. Takes a minute to set up." },
  google: { badge: "Free tier" },
  lmstudio: { badge: "Free, runs on your computer" },
  mlx: { badge: "Free, runs on your computer" },
  ollama: { badge: "Free, runs on your computer" },
};

export function ModelsSection() {
  const [keys, setKeys] = useState<KeysMap | null>(null);
  const [epKeys, setEpKeys] = useState<CustomEndpointKeys>({});
  // The one expanded row: a provider id, or "ep:<endpoint id>".
  const [open, setOpen] = useState<string | null>(null);
  // The chat asked for a provider's card (first run, the free-provider tip).
  const asked = useChatStore((s) => s.settingsProvider);
  useEffect(() => {
    if (!asked) return;
    setOpen(asked);
    useChatStore.setState({ settingsProvider: null });
    requestAnimationFrame(() =>
      document.getElementById(`provider-row-${asked}`)?.scrollIntoView({ block: "nearest" }),
    );
  }, [asked]);

  const defaultModel = usePreferencesStore((s) => s.defaultModelId);
  const lmstudioBaseURL = usePreferencesStore((s) => s.lmstudioBaseURL);
  const lmstudioModelId = usePreferencesStore((s) => s.lmstudioModelId);
  const mlxBaseURL = usePreferencesStore((s) => s.mlxBaseURL);
  const mlxModelId = usePreferencesStore((s) => s.mlxModelId);
  const ollamaBaseURL = usePreferencesStore((s) => s.ollamaBaseURL);
  const ollamaModelId = usePreferencesStore((s) => s.ollamaModelId);
  const compatBaseURL = usePreferencesStore((s) => s.openaiCompatibleBaseURL);
  const compatModelId = usePreferencesStore((s) => s.openaiCompatibleModelId);
  const compatContextLimit = usePreferencesStore(
    (s) => s.openaiCompatibleContextLimit,
  );
  const openrouterModelId = usePreferencesStore((s) => s.openrouterModelId);
  const nvidiaModelId = usePreferencesStore((s) => s.nvidiaModelId);
  const customEndpoints = usePreferencesStore((s) => s.customEndpoints);
  const invalidProviders = useChatStore((s) => s.invalidProviders);

  const remoteModel = (id: RemoteProvider) =>
    id === "openrouter"
      ? { value: openrouterModelId, set: setOpenrouterModelId }
      : { value: nvidiaModelId, set: setNvidiaModelId };

  useEffect(() => {
    void getAllKeys().then(setKeys);
  }, []);

  useEffect(() => {
    void getAllCustomEndpointKeys(customEndpoints).then(setEpKeys);
  }, [customEndpoints]);

  const onSaveKey = async (provider: ProviderId, value: string) => {
    await setKey(provider, value);
    setKeys((prev) => (prev ? { ...prev, [provider]: value } : prev));
    await emitKeysChanged();
  };

  const onClearKey = async (provider: ProviderId) => {
    await clearKey(provider);
    setKeys((prev) => (prev ? { ...prev, [provider]: null } : prev));
    await emitKeysChanged().catch(reportPartialRemovalError);
  };

  // `slot`: an endpoint's id for its key, `headersSlot(id)` for its headers.
  const saveEndpointSecret = async (slot: string, value: string | null) => {
    if (value) await setCustomEndpointKey(slot, value);
    else await clearCustomEndpointKey(slot);
    setEpKeys((prev) => ({ ...prev, [slot]: value }));
    const told = emitKeysChanged();
    await (value ? told : told.catch(reportPartialRemovalError));
  };

  // Applied at once, so a click right after an edit already sees the edit; the
  // saved value comes back through the prefs event.
  const saveEndpoints = (
    change: (all: CustomEndpoint[]) => CustomEndpoint[],
  ) => {
    const next = change(usePreferencesStore.getState().customEndpoints);
    usePreferencesStore.setState({ customEndpoints: next });
    return setCustomEndpoints(next);
  };

  const addCustomEndpoint = async () => {
    const ep: CustomEndpoint = {
      id: crypto.randomUUID().slice(0, 8),
      name: "",
      baseURL: "",
      modelId: "",
      contextLimit: 128_000,
    };
    await saveEndpoints((all) => [...all, ep]);
    setOpen(`ep:${ep.id}`);
  };

  const updateCustomEndpoint = (id: string, patch: Partial<CustomEndpoint>) =>
    saveEndpoints((all) =>
      all.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    );

  const duplicateCustomEndpoint = async (ep: CustomEndpoint) => {
    const copy: CustomEndpoint = {
      ...ep,
      id: crypto.randomUUID().slice(0, 8),
      name: `${ep.name || ep.modelId || "Custom model"} copy`,
    };
    // Secrets first: the copy must not show up before its key does.
    for (const slot of [(id: string) => id, headersSlot]) {
      const secret = epKeys[slot(ep.id)];
      if (secret) await saveEndpointSecret(slot(copy.id), secret);
    }
    await saveEndpoints((all) =>
      all.flatMap((e) => (e.id === ep.id ? [e, copy] : [e])),
    );
    await emitKeysChanged();
    setOpen(`ep:${copy.id}`);
  };

  const removeCustomEndpoint = async (id: string) => {
    await clearCustomEndpointKey(id);
    await clearCustomEndpointKey(headersSlot(id));
    setEpKeys((prev) => {
      const next = { ...prev };
      delete next[id];
      delete next[headersSlot(id)];
      return next;
    });

    try {
      // Finish history cleanup before resetting the selection, which can add
      // to recents. A failed write must not prevent removal of the endpoint.
      const deadModelId = compatModelIdForEndpoint(id);
      const { favoriteModelIds, recentModelIds } =
        usePreferencesStore.getState();
      const history = await Promise.allSettled([
        ...(favoriteModelIds.includes(deadModelId)
          ? [
              setFavoriteModelIds(
                favoriteModelIds.filter((m) => m !== deadModelId),
              ),
            ]
          : []),
        ...(recentModelIds.includes(deadModelId)
          ? [setRecentModelIds(recentModelIds.filter((m) => m !== deadModelId))]
          : []),
      ]);
      const remaining = customEndpoints.filter((e) => e.id !== id);
      const { selectedModelId, setSelectedModelId } = useChatStore.getState();
      if (selectedModelId === deadModelId) {
        setSelectedModelId(
          remaining[0]
            ? compatModelIdForEndpoint(remaining[0].id)
            : DEFAULT_MODEL_ID,
        );
      }
      const cleanup = await Promise.allSettled([
        setCustomEndpoints(remaining),
        emitKeysChanged(),
      ]);
      const failed = [...history, ...cleanup].find(
        (result) => result.status === "rejected",
      );
      if (failed) throw failed.reason;
    } catch (error) {
      reportPartialRemovalError(error);
    }
  };

  const localConfig = (id: ProviderId): LocalConfig | null => {
    switch (id) {
      case "lmstudio":
        return {
          baseURL: lmstudioBaseURL,
          modelId: lmstudioModelId,
          setBaseURL: setLmstudioBaseURL,
          setModelId: setLmstudioModelId,
        };
      case "mlx":
        return {
          baseURL: mlxBaseURL,
          modelId: mlxModelId,
          setBaseURL: setMlxBaseURL,
          setModelId: setMlxModelId,
        };
      case "ollama":
        return {
          baseURL: ollamaBaseURL,
          modelId: ollamaModelId,
          setBaseURL: setOllamaBaseURL,
          setModelId: setOllamaModelId,
        };
      case "openai-compatible":
        return {
          baseURL: compatBaseURL,
          modelId: compatModelId,
          setBaseURL: setOpenaiCompatibleBaseURL,
          setModelId: setOpenaiCompatibleModelId,
          contextLimit: compatContextLimit,
          setContextLimit: setOpenaiCompatibleContextLimit,
        };
      default:
        return null;
    }
  };

  const isConfigured = (id: ProviderId): boolean => {
    if (isRemoteProvider(id))
      return !!keys?.[id] && !!remoteModel(id).value.trim();
    if (!isLocalProvider(id)) return !!keys?.[id];
    const cfg = localConfig(id);
    if (!cfg) return false;
    if (id === "openai-compatible")
      return !!cfg.baseURL.trim() && !!cfg.modelId.trim();
    return !!cfg.modelId.trim();
  };

  if (!keys) {
    return <div className="text-[12px] text-muted-foreground">Loading…</div>;
  }
  const configuredIds = new Set(
    PROVIDERS.filter((p) => isConfigured(p.id)).map((p) => p.id),
  );
  const startFree = PROVIDERS.filter((p) => START_FREE.includes(p.id));
  const moreProviders = PROVIDERS.filter(
    (p) => !START_FREE.includes(p.id) && p.id !== "openai-compatible",
  );

  const removeProvider = async (id: ProviderId) => {
    await onClearKey(id);
    try {
      if (isRemoteProvider(id)) {
        await remoteModel(id).set("");
      } else if (isLocalProvider(id)) {
        const cfg = localConfig(id);
        if (cfg) {
          await cfg.setModelId("");
          if (id === "openai-compatible") await cfg.setBaseURL("");
        }
      }
    } catch (error) {
      reportPartialRemovalError(error);
    }
  };

  const toggle = (rowId: string) =>
    setOpen((cur) => (cur === rowId ? null : rowId));

  const rowStatus = (id: ProviderId): RowStatus =>
    keys[id] && invalidProviders.includes(id)
      ? "invalid"
      : configuredIds.has(id)
      ? "ready"
      : isRemoteProvider(id) && keys[id]
        ? "partial"
        : "none";

  const providerBody = (p: ProviderInfo) => {
    if (isLocalProvider(p.id)) {
      return (
        <LocalProviderCard
          provider={p}
          configured={configuredIds.has(p.id)}
          config={localConfig(p.id)!}
          meta={LOCAL_META[p.id]!}
          onRemove={() =>
            removeProvider(p.id).catch(reportCredentialRemovalError)
          }
        />
      );
    }
    const remoteId = isRemoteProvider(p.id) ? p.id : null;
    return (
      <>
        <ProviderKeyCard
          embedded
          provider={p}
          currentKey={keys[p.id]}
          onSave={(v) => onSaveKey(p.id, v)}
          onClear={() => onClearKey(p.id).catch(reportCredentialRemovalError)}
          onRemove={
            remoteId
              ? () => removeProvider(p.id).catch(reportCredentialRemovalError)
              : undefined
          }
        />
        {keys[p.id] && CHECKED_PROVIDERS.includes(p.id) ? (
          <ModelAccessRow provider={p.id} />
        ) : null}
        {remoteId && keys[remoteId] ? (
          <RemoteModelPicker
            provider={remoteId}
            label={p.label}
            active={open === remoteId}
            value={remoteModel(remoteId).value}
            onChange={remoteModel(remoteId).set}
          />
        ) : null}
      </>
    );
  };

  const providerRow = (p: ProviderInfo) => (
    <ProviderRow
      key={p.id}
      id={`provider-row-${p.id}`}
      note={ROW_NOTE[p.id]}
      title={p.label}
      subtitle={
        isRemoteProvider(p.id)
          ? remoteModel(p.id).value
          : localConfig(p.id)?.modelId
      }
      logo={<ProviderLogo provider={p.id} />}
      status={rowStatus(p.id)}
      open={open === p.id}
      onToggle={() => toggle(p.id)}
    >
      {providerBody(p)}
    </ProviderRow>
  );

  return (
    <div className="flex flex-col gap-7">
      <SectionHeader
        title="Models & API Keys"
        description="Add your API key to unlock models and start prompting. Keys stay in your OS keychain and are used only by Maurf."
      />

      <div className="flex flex-col gap-2">
        <Label>Start free</Label>
        <div className="flex flex-col gap-1.5">
          {startFree.map(providerRow)}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label>More providers</Label>
        <div className="flex flex-col gap-1.5">
          {moreProviders.map(providerRow)}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <Label>Custom models</Label>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void addCustomEndpoint()}
            className="h-7 gap-1.5 px-2.5 text-[11px]"
          >
            <HugeiconsIcon icon={Add01Icon} size={12} strokeWidth={2} />
            Add custom model
          </Button>
        </div>
        <div className="flex flex-col gap-1.5">
          {customEndpoints.map((ep) => (
            <ProviderRow
              key={ep.id}
              title={ep.name || "Custom model"}
              subtitle={ep.modelId}
              logo={<ProviderLogo provider="openai-compatible" />}
              status={
                ep.baseURL.trim() && ep.modelId.trim() ? "ready" : "none"
              }
              open={open === `ep:${ep.id}`}
              onToggle={() => toggle(`ep:${ep.id}`)}
            >
              <CustomModelCard
                endpoint={ep}
                endpointKey={epKeys[ep.id] ?? null}
                headers={parseHeaders(epKeys[headersSlot(ep.id)])}
                onSaveKey={(v) => saveEndpointSecret(ep.id, v)}
                onClearKey={() =>
                  saveEndpointSecret(ep.id, null).catch(
                    reportCredentialRemovalError,
                  )
                }
                onSaveHeaders={(h) =>
                  saveEndpointSecret(
                    headersSlot(ep.id),
                    Object.keys(h).length > 0 ? JSON.stringify(h) : null,
                  )
                }
                onUpdate={(patch) => updateCustomEndpoint(ep.id, patch)}
                onTest={() =>
                  checkModel(
                    endpointTarget(ep, epKeys, keys["openai-compatible"]),
                  )
                }
                onDuplicate={() => duplicateCustomEndpoint(ep)}
                onRemove={() =>
                  removeCustomEndpoint(ep.id).catch(
                    reportCredentialRemovalError,
                  )
                }
              />
            </ProviderRow>
          ))}
        </div>
      </div>

      <AvailableModels configuredIds={configuredIds} />

      <DefaultsBlock
        defaultModel={defaultModel}
        configuredIds={configuredIds}
        keys={keys}
        customEndpoints={customEndpoints}
      />

      <RoutingBlock />
      <SettingRow
        title="Model scoreboard"
        description="Wins, ratings, speed and cost of the models you compared, and how their agent tasks went."
      >
        <Button
          size="sm"
          variant="outline"
          onClick={() => useChatStore.getState().openScores()}
        >
          Open
        </Button>
      </SettingRow>
      <SettingRow
        title="Usage and costs"
        description="Tokens and cost per model, project and task, budgets with alerts, and the prices Maurf uses."
      >
        <Button
          size="sm"
          variant="outline"
          onClick={() => useChatStore.getState().openUsage()}
        >
          Open
        </Button>
      </SettingRow>
      <ModelCapabilitiesBlock />

      <ModelAdaptersBlock />

      <VoiceBlock />
    </div>
  );
}

/** What the key may use, as checked, and the way to check again. */
function ModelAccessRow({ provider }: { provider: ProviderId }) {
  const report = useAccessStore((s) => s.reports[provider]);
  const [asked, setAsked] = useState(false);
  if (!report) return null;
  const count = (a: string) => Object.values(report.models).filter((m) => m === a).length;
  const parts = [
    [count("free"), "free"],
    [count("paid"), "paid"],
    [count("needs-credits"), count("needs-credits") === 1 ? "needs credits" : "need credits"],
    [count("unavailable"), "unavailable"],
  ].flatMap(([n, what]) => (n ? [`${n} ${what}`] : []));
  const checking = report.running || count("checking") > 0;
  const recheck = () => {
    setAsked(true);
    void checkAccess(provider, true).finally(() => setAsked(false));
  };
  return (
    <div className="flex flex-col items-start gap-1.5 text-[11.5px] text-muted-foreground">
      <span className="inline-flex items-center gap-1.5" aria-live="polite">
        {checking ? <Spinner className="size-3" /> : null}
        {checking
          ? "Checking which models your key can use…"
          : report.account === "no-credits"
            ? `No credits on this account. ${parts.join(" · ")}`
            : parts.length > 0
              ? `Models: ${parts.join(" · ")}`
              : "Models not checked yet."}
      </span>
      <span className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" disabled={checking || asked} onClick={recheck} className="h-7 px-2.5 text-[11.5px]">
          Re-check models
        </Button>
        {count("needs-credits") > 0 ? (
          <Button size="sm" variant="ghost" disabled={checking || asked} onClick={recheck} className="h-7 px-2 text-[11.5px]">
            I've added credits, check again
          </Button>
        ) : null}
      </span>
    </div>
  );
}

/** Every built-in model; usable only once its provider has a key. */
function AvailableModels({ configuredIds }: { configuredIds: Set<ProviderId> }) {
  const anyKey = configuredIds.size > 0;
  return (
    <div className="flex flex-col gap-3">
      <Label>Models</Label>
      {!anyKey ? (
        <p className="text-[12px] text-muted-foreground">
          Add an API key above to enable models.
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
        {MODELS.map((m) => {
          const enabled = configuredIds.has(m.provider);
          return (
            <li
              key={m.id}
              aria-disabled={!enabled || undefined}
              className={cn("flex items-center gap-2 px-3 py-2", !enabled && "opacity-60")}
            >
              <ProviderIcon provider={m.provider} size={13} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium">{m.label}</span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {enabled ? m.description : "Add an API key to enable this model."}
                </span>
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {getProvider(m.provider).label}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type LocalConfig = {
  baseURL: string;
  modelId: string;
  setBaseURL: (v: string) => Promise<void>;
  setModelId: (v: string) => Promise<void>;
  contextLimit?: number;
  setContextLimit?: (v: number) => Promise<void>;
};

type RowStatus = "ready" | "partial" | "invalid" | "none";

const ROW_STATUS: Record<RowStatus, { text: string; dot: string }> = {
  ready: { text: "Configured", dot: "bg-success" },
  partial: { text: "Key saved: pick a model", dot: "bg-warning" },
  invalid: { text: "Invalid key", dot: "bg-destructive" },
  none: { text: "Not configured", dot: "border border-muted-foreground/60" },
};

/** One provider as a logo button that expands inline into its settings. Only
 *  the parent decides which row is open, so one is open at a time. */
function ProviderRow({
  id,
  note,
  title,
  subtitle,
  logo,
  status,
  open,
  onToggle,
  children,
}: {
  id?: string;
  /** A price badge, and a line under the name. */
  note?: { badge: string; blurb?: string };
  title: string;
  subtitle?: string;
  logo: React.ReactNode;
  status: RowStatus;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const panelId = useId();
  const s = ROW_STATUS[status];
  return (
    <div
      id={id}
      className={cn(
        "rounded-lg border bg-card transition-colors duration-[var(--dur-fast)]",
        open ? "border-border" : "border-border/60",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring",
          note?.blurb ? "min-h-10 py-2" : "h-10",
        )}
      >
        {logo}
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            <span className="shrink-0 text-[12.5px] font-medium">{title}</span>
            {note ? (
              <span className="truncate rounded-full bg-success/12 px-1.5 text-[10.5px] font-medium text-success">
                {note.badge}
              </span>
            ) : null}
          </span>
          {note?.blurb ? (
            <span className="text-[11px] leading-snug text-muted-foreground">{note.blurb}</span>
          ) : null}
        </span>
        <span className="min-w-0 flex-1 truncate text-right font-mono text-[10.5px] text-muted-foreground">
          {subtitle?.trim()}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className={cn("size-2 shrink-0 rounded-full", s.dot)} />
          </TooltipTrigger>
          <TooltipContent side="left">{s.text}</TooltipContent>
        </Tooltip>
        <span className="sr-only">{`, ${s.text}`}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={12}
          strokeWidth={2}
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-[var(--dur-base)] ease-[var(--ease-premium)]",
            open && "rotate-180",
          )}
        />
      </button>
      <section
        id={panelId}
        aria-label={`${title} settings`}
        inert={!open}
        className={cn(
          "grid transition-[grid-template-rows] duration-[var(--dur-base)] ease-[var(--ease-premium)]",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col gap-3 border-t border-border/60 px-3 py-3">
            {children}
          </div>
        </div>
      </section>
    </div>
  );
}

/** Live model list for a gateway, with search (lists run to hundreds), a
 *  Free filter where the provider has free models, and a custom id escape. */
function RemoteModelPicker({
  provider,
  label,
  active,
  value,
  onChange,
}: {
  provider: RemoteProvider;
  label: string;
  /** Fetch only once the row is first opened, not on every settings visit. */
  active: boolean;
  value: string;
  onChange: (id: string, context?: number) => Promise<void>;
}) {
  const searchId = useId();
  const [list, setList] = useState<{
    models: readonly RemoteModel[];
    live: boolean;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);

  // Retry clears the list, which runs this again; live lists come from cache.
  useEffect(() => {
    if (!active || list) return;
    let alive = true;
    void listProviderModels(provider).then((r) => {
      if (alive) setList(r);
    });
    return () => {
      alive = false;
    };
  }, [active, provider, list]);
  const loading = active && !list;

  const q = query.trim().toLowerCase();
  const all = list?.models ?? [];
  const hasFree = all.some((m) => m.free);
  const matches = all.filter(
    (m) =>
      (!freeOnly || m.free) &&
      (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)),
  );
  // Rendering hundreds of rows is slow to scan and to tab through.
  const shown = matches.slice(0, 60);
  const custom = query.trim();
  const canUseCustom = !!custom && !all.some((m) => m.id === custom);

  const pick = (id: string, context?: number) => {
    void onChange(id, context).catch((e) =>
      toast.error("Could not save the model", { description: String(e) }),
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          Default model
        </span>
        <span className="min-w-0 truncate font-mono text-[11px]">
          {value.trim() || (
            <span className="font-sans text-warning">None selected</span>
          )}
        </span>
      </div>

      <div className="flex gap-1.5">
        <div className="relative min-w-0 flex-1">
          <label htmlFor={searchId} className="sr-only">
            {`Search ${label} models`}
          </label>
          <HugeiconsIcon
            icon={Search01Icon}
            size={13}
            strokeWidth={1.75}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id={searchId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models or paste a model id"
            spellCheck={false}
            autoComplete="off"
            className="h-8 pl-8 text-[12px]"
          />
        </div>
        {hasFree ? (
          <Button
            size="sm"
            variant={freeOnly ? "secondary" : "outline"}
            aria-pressed={freeOnly}
            onClick={() => setFreeOnly((v) => !v)}
            className="h-8 px-2.5 text-[11.5px]"
          >
            Free
          </Button>
        ) : null}
      </div>

      <p aria-live="polite" className="text-[11px] text-muted-foreground">
        {loading ? (
          <span className="inline-flex items-center gap-1.5">
            <Spinner className="size-3" /> Loading models…
          </span>
        ) : !list ? null : !list.live ? (
          <span className="text-warning">
            Couldn't load {label}'s live list, so this is a short default list.{" "}
            <button
              type="button"
              onClick={() => setList(null)}
              className="rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              Retry
            </button>
          </span>
        ) : matches.length > shown.length ? (
          `Showing ${shown.length} of ${matches.length}. Search to narrow the list.`
        ) : (
          `${matches.length} model${matches.length === 1 ? "" : "s"}`
        )}
      </p>

      {canUseCustom ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => pick(custom)}
          className="h-8 justify-start gap-1.5 truncate px-2.5 font-normal text-[11.5px]"
        >
          Use <span className="truncate font-mono">{custom}</span>
        </Button>
      ) : null}

      {shown.length > 0 ? (
        <ul
          aria-label={`${label} models`}
          className="flex max-h-60 flex-col overflow-y-auto overscroll-contain rounded-md border border-border/60 p-1"
        >
          {shown.map((m) => {
            const selected = m.id === value;
            return (
              <li key={m.id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => pick(m.id, m.context)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                    selected && "bg-accent",
                  )}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[12px]">{m.name}</span>
                    {m.name !== m.id ? (
                      <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                        {m.id}
                      </span>
                    ) : null}
                  </span>
                  {m.free ? (
                    <span className="shrink-0 rounded-full bg-success/12 px-1.5 text-[10.5px] font-medium text-success">
                      Free
                    </span>
                  ) : null}
                  {selected ? (
                    <HugeiconsIcon
                      icon={Tick01Icon}
                      size={13}
                      strokeWidth={2}
                      className="shrink-0"
                    />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : list && !loading && !canUseCustom ? (
        <p className="text-[11px] text-muted-foreground">No models match.</p>
      ) : null}
    </div>
  );
}

function DefaultsBlock({
  defaultModel,
  configuredIds,
  keys,
  customEndpoints,
}: {
  defaultModel: ModelId;
  configuredIds: Set<ProviderId>;
  keys: KeysMap;
  customEndpoints: readonly CustomEndpoint[];
}) {
  return (
    <div className="flex flex-col gap-3">
      <Label>Defaults</Label>
      <div className="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
        <FieldRow label="Chat model">
          <DefaultModelPicker
            defaultModel={defaultModel}
            configuredIds={configuredIds}
          />
        </FieldRow>
        <AutocompleteRow
          keys={keys}
          configuredIds={configuredIds}
          customEndpoints={customEndpoints}
        />
      </div>
    </div>
  );
}

function DefaultModelPicker({
  defaultModel,
  configuredIds,
}: {
  defaultModel: ModelId;
  configuredIds: Set<ProviderId>;
}) {
  const m = getModel(defaultModel);
  const hasAny = configuredIds.size > 0;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          disabled={!hasAny}
          className="h-8 flex-1 justify-between gap-2 px-2.5 text-[11.5px]"
        >
          <span className="flex items-center gap-2 truncate">
            <ProviderIcon provider={m.provider} size={13} />
            <span className="truncate">{m.label}</span>
            <span className="text-muted-foreground">· {m.hint}</span>
          </span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={11}
            strokeWidth={2}
            className="opacity-70"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={6}
        collisionPadding={12}
        className="min-w-70 p-1"
      >
        <div className="max-h-72 overflow-y-auto overscroll-contain pr-1">
          {PROVIDERS.filter((p) => configuredIds.has(p.id)).map((p) => {
            const models = MODELS.filter((x) => x.provider === p.id);
            if (models.length === 0) return null;
            return (
              <div key={p.id} className="px-1 pt-1.5 first:pt-1">
                <div className="mb-0.5 flex items-center gap-1.5 px-2 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                  <ProviderIcon provider={p.id} size={11} />
                  <span>{p.label}</span>
                </div>
                {models.map((mod) => (
                  <DropdownMenuItem
                    key={mod.id}
                    onSelect={() => void setDefaultModel(mod.id as ModelId)}
                    className={cn(
                      "flex items-start gap-2 text-[12px]",
                      mod.id === defaultModel && "bg-accent/50",
                    )}
                  >
                    <span className="flex flex-1 flex-col">
                      <span>{mod.label}</span>
                      <span className="text-[10px] text-muted-foreground">
                        {mod.description}
                      </span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </div>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AutocompleteRow({
  keys,
  configuredIds,
  customEndpoints,
}: {
  keys: KeysMap;
  configuredIds: Set<ProviderId>;
  customEndpoints: readonly CustomEndpoint[];
}) {
  const enabled = usePreferencesStore((s) => s.autocompleteEnabled);
  const trigger = usePreferencesStore((s) => s.autocompleteTrigger);
  const provider = usePreferencesStore((s) => s.autocompleteProvider);
  const modelId = usePreferencesStore((s) => s.autocompleteModelId);
  const auto = useCapsStore((s) => s.autocomplete);
  const autoHint = auto
    ? `${auto.model} · ${getProvider(auto.provider).label}`
    : "no model connected";
  const eligible = useMemo(() => getAutocompleteEligibleModels(), []);
  const userShortcuts = usePreferencesStore((s) => s.shortcuts);
  const aiCompleteShortcut = useMemo(() => {
    const s = SHORTCUTS.find((x) => x.id === "editor.aiComplete");
    const bindings = userShortcuts["editor.aiComplete"] || s?.defaultBindings;
    if (!bindings || bindings.length === 0) return "";
    return getBindingTokens(bindings[0]).join("");
  }, [userShortcuts]);

  // One selectable model per fully-configured OpenAI-compatible endpoint.
  const compatItems = useMemo(
    () =>
      customEndpoints
        .filter((e) => e.baseURL.trim() && e.modelId.trim())
        .map((e) =>
          getCompatModelInfo(compatModelIdForEndpoint(e.id), customEndpoints),
        ),
    [customEndpoints],
  );

  // Fast cloud tiers + configured local providers + named compat endpoints.
  const items = useMemo(() => {
    const local = PROVIDERS.filter(
      (p) =>
        isLocalProvider(p.id) &&
        p.id !== "openai-compatible" &&
        configuredIds.has(p.id),
    ).flatMap((p) => {
      const m = MODELS.find((x) => x.provider === p.id);
      return m ? [m] : [];
    });
    return [...eligible, ...local, ...compatItems];
  }, [eligible, configuredIds, compatItems]);

  const currentModel = useMemo(() => {
    if (provider === "auto") return null;
    if (provider === "openai-compatible" && isCompatModelId(modelId)) {
      return getCompatModelInfo(modelId, customEndpoints);
    }
    if (isLocalProvider(provider)) {
      return MODELS.find((m) => m.provider === provider) ?? eligible[0];
    }
    return (
      MODELS.find((m) => m.provider === provider && m.id === modelId) ??
      MODELS.find((m) => m.id === modelId) ??
      eligible[0]
    );
  }, [eligible, provider, modelId, customEndpoints]);

  const setModel = (id: string, providerId: ProviderId) => {
    void setAutocompleteProvider(providerId);
    // Compat endpoints store their compat- id; other locals use their own field.
    const keep =
      providerId === "openai-compatible" || !isLocalProvider(providerId);
    void setAutocompleteModelId(keep ? id : "");
  };

  const grouped = useMemo(() => {
    const map = new Map<ProviderId, (typeof items)[number][]>();
    for (const m of items) {
      const arr = map.get(m.provider) ?? [];
      arr.push(m);
      map.set(m.provider, arr);
    }
    return map;
  }, [items]);

  const missing =
    provider !== "auto" && providerNeedsKey(provider) && !keys[provider]
      ? getProvider(provider).label
      : null;

  return (
    <>
      <FieldRow label="Autocomplete model">
        <div className="flex flex-1 items-center gap-2">
          <Switch
            aria-label="AI autocomplete"
            checked={enabled}
            onCheckedChange={(v) => void setAutocompleteEnabled(v)}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                disabled={!enabled}
                className="h-8 min-w-0 flex-1 justify-between gap-2 px-2.5 text-[11.5px]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  {currentModel ? (
                    <ProviderIcon provider={currentModel.provider} size={12} />
                  ) : null}
                  <span className="truncate">
                    {currentModel?.label ?? "Automatic"}
                  </span>
                  <span className="truncate text-muted-foreground">
                    · {currentModel?.hint ?? autoHint}
                  </span>
                </span>
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  size={11}
                  strokeWidth={2}
                  className="opacity-70"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              collisionPadding={12}
              className="max-h-72 min-w-70 overflow-y-auto"
            >
              <DropdownMenuItem
                onSelect={() => void setAutocompleteProvider("auto")}
                className={cn(
                  "mx-1 text-[11.5px]",
                  provider === "auto" && "bg-accent/50",
                )}
              >
                <span className="flex flex-col">
                  <span>Automatic</span>
                  <span className="text-[10px] text-muted-foreground">
                    The fastest connected model: {autoHint}
                  </span>
                </span>
              </DropdownMenuItem>
              {PROVIDERS.map((p) => {
                const list = grouped.get(p.id);
                if (!list || list.length === 0) return null;
                const pConfigured =
                  p.id === "openai-compatible" || configuredIds.has(p.id);
                return (
                  <div key={p.id} className="px-1 pt-1.5 first:pt-1">
                    <div className="mb-0.5 flex items-center gap-1.5 px-2 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      <ProviderIcon provider={p.id} size={11} />
                      <span>{p.label}</span>
                      {!pConfigured ? (
                        <span className="ml-auto text-[9.5px] normal-case tracking-normal text-muted-foreground/70">
                          not connected
                        </span>
                      ) : null}
                    </div>
                    {list.map((m) => (
                      <DropdownMenuItem
                        key={m.id}
                        disabled={!pConfigured}
                        onSelect={() => pConfigured && setModel(m.id, p.id)}
                        className={cn(
                          "text-[11.5px]",
                          m.id === currentModel?.id && "bg-accent/50",
                        )}
                      >
                        <span className="flex flex-col">
                          <span>{m.label}</span>
                          <span className="text-[10px] text-muted-foreground">
                            {m.description}
                          </span>
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </div>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </FieldRow>
      {enabled ? (
        <FieldRow label="Trigger">
          <Select
            value={trigger}
            onValueChange={(v) =>
              void setAutocompleteTrigger(v as AutocompleteTrigger)
            }
          >
            <SelectTrigger className="h-8 w-full text-[11.5px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Automatic (as you type)</SelectItem>
              <SelectItem value="manual">
                Manual ({aiCompleteShortcut || "shortcut"})
              </SelectItem>
            </SelectContent>
          </Select>
        </FieldRow>
      ) : null}
      {enabled && missing ? (
        <p className="pl-19 text-[10.5px] text-muted-foreground">
          {missing} isn't connected. Add its key above.
        </p>
      ) : null}
    </>
  );
}

/** A local server's settings, shown inside its ProviderRow. */
function LocalProviderCard({
  provider,
  configured,
  config,
  meta,
  onRemove,
}: {
  provider: ProviderInfo;
  configured: boolean;
  config: LocalConfig;
  meta: LocalMeta;
  onRemove: () => void;
}) {
  const {
    baseURL,
    modelId,
    setBaseURL,
    setModelId,
    contextLimit,
    setContextLimit,
  } = config;
  const [urlDraft, setUrlDraft] = useState(baseURL);
  const [modelDraft, setModelDraft] = useState(modelId);
  const [contextDraft, setContextDraft] = useState(String(contextLimit ?? ""));
  const [testStatus, setTestStatus] = useState<
    "idle" | "testing" | "ok" | "fail"
  >("idle");

  useEffect(() => setUrlDraft(baseURL), [baseURL]);
  useEffect(() => setModelDraft(modelId), [modelId]);
  useEffect(() => setContextDraft(String(contextLimit ?? "")), [contextLimit]);

  const test = async () => {
    setTestStatus("testing");
    try {
      const status = await invoke<number>("lm_ping", { baseUrl: urlDraft });
      setTestStatus(status > 0 ? "ok" : "fail");
    } catch {
      setTestStatus("fail");
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {configured ? (
          <Badge
            variant="outline"
            className="h-4 gap-1 border-border/60 bg-muted/40 px-1.5 text-[10px] font-normal text-muted-foreground"
          >
            <HugeiconsIcon
              icon={CheckmarkCircle02Icon}
              size={9}
              strokeWidth={2}
            />
            Connected
          </Badge>
        ) : null}
        <button
          type="button"
          onClick={() => void openUrl(provider.consoleUrl)}
          className="ml-auto inline-flex items-center gap-0.5 text-[10.5px] text-muted-foreground transition-colors hover:text-foreground"
        >
          Docs
          <HugeiconsIcon
            icon={ArrowUpRight01Icon}
            size={11}
            strokeWidth={1.75}
          />
        </button>
        <Button
          size="icon"
          variant="ghost"
          onClick={onRemove}
          title="Remove provider"
          aria-label={`Remove ${provider.label}`}
          className="size-7 text-muted-foreground hover:text-destructive"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.75} />
        </Button>
      </div>

      <span className="text-[10.5px] leading-relaxed text-muted-foreground">
        {meta.description}
      </span>

      <div className="mt-0.5 flex flex-col gap-2.5">
        <FieldRow label="Base URL">
          <div className="flex flex-1 gap-1.5">
            <Input
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              onBlur={() => {
                const v = urlDraft.trim();
                if (v !== baseURL) void setBaseURL(v);
              }}
              placeholder={meta.urlPlaceholder}
              spellCheck={false}
              className="h-8 flex-1 font-mono text-[11.5px]"
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => void test()}
              disabled={!urlDraft.trim()}
              className="h-8 px-3 text-[11px]"
            >
              Test
            </Button>
          </div>
        </FieldRow>

        <FieldRow label="Model ID">
          <Input
            value={modelDraft}
            onChange={(e) => setModelDraft(e.target.value)}
            onBlur={() => {
              const v = modelDraft.trim();
              if (v !== modelId) void setModelId(v);
            }}
            placeholder={meta.modelPlaceholder}
            spellCheck={false}
            className="h-8 font-mono text-[11.5px]"
          />
        </FieldRow>

        {setContextLimit ? (
          <FieldRow label="Context">
            <div className="flex flex-1 items-center gap-1.5">
              <Input
                value={contextDraft}
                onChange={(e) => setContextDraft(e.target.value)}
                onBlur={() => {
                  const v = parseInt(contextDraft);
                  if (Number.isFinite(v) && v >= 1000) void setContextLimit(v);
                  else setContextDraft(String(contextLimit ?? ""));
                }}
                placeholder="128000"
                spellCheck={false}
                className="h-8 w-28 font-mono text-[11.5px]"
              />
              <span className="text-[10.5px] text-muted-foreground">
                tokens
              </span>
            </div>
          </FieldRow>
        ) : null}

        <StatusLine status={testStatus} />

        {!modelId.trim() && meta.modelHint ? (
          <p className="text-[10.5px] leading-relaxed text-muted-foreground">
            {meta.modelHint}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function FieldRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-16 shrink-0 text-[11px] leading-tight tracking-tight text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-1 items-center">{children}</div>
    </div>
  );
}

function StatusLine({
  status,
}: {
  status: "idle" | "testing" | "ok" | "fail";
}) {
  if (status === "idle") return null;
  if (status === "testing") {
    return (
      <span className="text-[10.5px] text-muted-foreground">Testing…</span>
    );
  }
  if (status === "ok") {
    return (
      <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
        <HugeiconsIcon icon={CheckmarkCircle02Icon} size={11} strokeWidth={2} />
        Reachable — server responded.
      </span>
    );
  }
  return (
    <span className="text-[10.5px] text-destructive/80">
      Could not reach the server.
    </span>
  );
}

function VoiceBlock() {
  const sttProvider = usePreferencesStore((s) => s.sttProvider);
  const groqSttModel = usePreferencesStore((s) => s.groqSttModel);
  const whispercppBaseURL = usePreferencesStore((s) => s.whispercppBaseURL);
  const [urlDraft, setUrlDraft] = useState(whispercppBaseURL);
  const [groqModelDraft, setGroqModelDraft] = useState(groqSttModel);

  useEffect(() => setUrlDraft(whispercppBaseURL), [whispercppBaseURL]);
  useEffect(() => setGroqModelDraft(groqSttModel), [groqSttModel]);

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <HugeiconsIcon icon={Mic01Icon} size={15} strokeWidth={1.5} />
        <span className="text-[12.5px] font-medium">Voice input</span>
      </div>

      <FieldRow label="Provider">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              className="h-8 flex-1 justify-between gap-2 px-2.5 text-[11.5px]"
            >
              <span>{STT_PROVIDER_LABELS[sttProvider]}</span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                size={11}
                strokeWidth={2}
                className="opacity-70"
              />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-44 p-1">
            {(Object.keys(STT_PROVIDER_LABELS) as SttProvider[]).map((p) => (
              <DropdownMenuItem
                key={p}
                onSelect={() => void setSttProvider(p)}
                className={cn(
                  "flex items-center gap-2 text-[12px]",
                  p === sttProvider && "bg-accent/50",
                )}
              >
                <span>{STT_PROVIDER_LABELS[p]}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </FieldRow>

      <p className="text-[10.5px] leading-relaxed text-muted-foreground">
        {sttProvider === "openai" &&
          "Uses your official OpenAI API key and the Whisper model for transcription."}
        {sttProvider === "groq" &&
          "Uses your official Groq API key and Groq's Whisper endpoint for transcription."}
        {sttProvider === "whispercpp" &&
          "Connects to a local Whisper.cpp server for fully offline transcription."}
      </p>

      {sttProvider === "groq" && (
        <div className="flex flex-col gap-2.5">
          <FieldRow label="Model">
            <Input
              value={groqModelDraft}
              onChange={(e) => setGroqModelDraft(e.target.value)}
              onBlur={() => {
                const v = groqModelDraft.trim();
                if (v !== groqSttModel) void setGroqSttModel(v);
              }}
              placeholder="whisper-large-v3-turbo"
              spellCheck={false}
              className="h-8 font-mono text-[11.5px]"
            />
          </FieldRow>
        </div>
      )}

      {sttProvider === "whispercpp" && (
        <div className="flex flex-col gap-2.5">
          <FieldRow label="Base URL">
            <Input
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              onBlur={() => {
                const v = urlDraft.trim();
                if (v !== whispercppBaseURL) void setWhispercppBaseURL(v);
              }}
              placeholder={WHISPERCPP_DEFAULT_BASE_URL}
              spellCheck={false}
              className="h-8 font-mono text-[11.5px]"
            />
          </FieldRow>
        </div>
      )}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[11px] font-medium tracking-tight text-muted-foreground">
      {children}
    </span>
  );
}
