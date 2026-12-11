import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  Add01Icon,
  AiBookIcon,
  AppleIcon,
  ArrowDown01Icon,
  ArrowUpIcon,
  BrainIcon,
  ChatGptIcon,
  ClaudeIcon,
  Clock01Icon,
  CodeIcon,
  CoinsDollarIcon,
  ComputerIcon,
  CpuIcon,
  DeepseekIcon,
  FavouriteIcon,
  FlashIcon,
  GlobeIcon,
  GoogleGeminiIcon,
  GpuIcon,
  Grok02Icon,
  LockIcon,
  MagicWand01Icon,
  MistralIcon,
  Mic01Icon,
  PlugIcon,
  ServerStack01Icon,
  Search01Icon,
  Settings01Icon,
  StarIcon,
  StopCircleIcon,
  Tick01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  compatModelIdForEndpoint,
  getCompatModelInfo,
  getModel,
  getProvider,
  isCompatModelId,
  MODELS,
  providerNeedsKey,
  PROVIDERS,
  STT_PROVIDER_LABELS,
  type ModelCapabilities,
  type ModelId,
  type ModelInfo,
  type ProviderId,
} from "../config";
import { checkAccess } from "../hooks/useModelAccess";
import { useModelPrefs } from "../hooks/useModelOptions";
import { type Access, accessOf, isLocked, lockedLine, useAccessStore } from "../lib/modelAccess";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ATTACH_EXTENSIONS, useComposer } from "../lib/composer";
import { loadCaps, refKey, useCapsStore } from "../lib/modelCaps";
import { modelLabel, modelRef } from "../lib/modelOptions";
import { toggleFavoriteModel } from "../lib/modelPrefs";
import { useChatStore } from "../store/chatStore";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { ModeSwitcher, RunStatus } from "./AgentModeControls";
import { AUTO_DETAIL, CodingBadge, ModelSelector } from "./ModelSelector";
import { ReasoningEffort } from "./ReasoningEffort";

const PROVIDER_ICON = {
  openai: ChatGptIcon,
  anthropic: ClaudeIcon,
  google: GoogleGeminiIcon,
  xai: Grok02Icon,
  cerebras: CpuIcon,
  groq: FlashIcon,
  deepseek: DeepseekIcon,
  mistral: MistralIcon,
  openrouter: GlobeIcon,
  nvidia: GpuIcon,
  "openai-compatible": PlugIcon,
  lmstudio: ComputerIcon,
  mlx: AppleIcon,
  ollama: ServerStack01Icon,
} as const satisfies Record<ProviderId, typeof ChatGptIcon>;

/** Gateways list their models only once a key is saved; other providers stay
 *  visible but muted, with a "Configure" prompt. */
const KEY_GATED: ReadonlySet<ProviderId> = new Set(["openrouter", "nvidia"]);



/** Attach, voice, model, send / stop: the composer's own actions, for the AI panel. */
export function ComposerActions() {
  const c = useComposer();
  // A run paused on approval is still a run: offer Stop, not Send.
  const awaiting = useChatStore(
    (s) => s.agentMeta.status === "awaiting-approval",
  );
  const rowRef = useRef<HTMLDivElement>(null);
  const attach = async () => {
    const picked = await openDialog({
      multiple: true,
      filters: [
        { name: "Images and text files", extensions: ATTACH_EXTENSIONS },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (picked) void c.attachPaths(picked);
  };
  return (
    <div ref={rowRef} className="@container flex items-center gap-0.5">
      <IconBtn
        title="Attach file or image"
        onClick={() => void attach()}
        disabled={c.isBusy}
      >
        <HugeiconsIcon icon={Add01Icon} size={14} strokeWidth={2} />
      </IconBtn>
      {c.voice.supported && (
        <IconBtn
          title={
            !c.voice.hasKey
              ? `Voice needs a ${STT_PROVIDER_LABELS[c.voice.sttProvider]} key`
              : c.voice.recording
                ? "Stop & transcribe"
                : c.voice.transcribing
                  ? "Transcribing…"
                  : "Voice input"
          }
          onClick={() =>
            c.voice.recording ? c.voice.stop() : void c.voice.start()
          }
          disabled={c.isBusy || c.voice.transcribing || !c.voice.hasKey}
          className={cn(
            c.voice.recording &&
              "bg-destructive/10 text-destructive hover:bg-destructive/15",
          )}
        >
          {c.voice.recording ? (
            <span className="size-2 maurf-blink rounded-full bg-destructive" />
          ) : c.voice.transcribing ? (
            <Spinner className="size-3" />
          ) : (
            <HugeiconsIcon icon={Mic01Icon} size={14} strokeWidth={1.75} />
          )}
        </IconBtn>
      )}
      <RunStatus />
      <span className="flex-1" />
      <ModeSwitcher />
      <ReasoningEffort />
      <ModelSelector anchorRef={rowRef} onCompare={c.compare} />
      {c.isBusy || awaiting ? (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={c.stop}
          className="size-7"
          aria-label="Stop"
          title="Stop"
        >
          <HugeiconsIcon icon={StopCircleIcon} size={15} strokeWidth={1.75} />
        </Button>
      ) : (
        <Button
          type="button"
          size="icon"
          onClick={() => c.submit()}
          disabled={!c.canSend}
          className="size-7 rounded-full"
          aria-label="Send"
          title="Send (Enter)"
        >
          <HugeiconsIcon icon={ArrowUpIcon} size={14} strokeWidth={2} />
        </Button>
      )}
    </div>
  );
}

type Tab = "all" | "favorites" | "recent" | "coding";

export function ModelDropdown() {
  const selected = useChatStore((s) => s.selectedModelId);
  const apiKeys = useChatStore((s) => s.apiKeys);
  const setSelected = useChatStore((s) => s.setSelectedModelId);
  const auto = useChatStore((s) => s.autoModel);
  const setAuto = useChatStore((s) => s.setAutoModel);
  const favoriteIds = usePreferencesStore((s) => s.favoriteModelIds);
  const recentIds = usePreferencesStore((s) => s.recentModelIds);
  const customEndpoints = usePreferencesStore((s) => s.customEndpoints);
  // Same name as the prompt input's selector (gateways show their model).
  const prefs = useModelPrefs();
  const currentLabel = auto ? "Auto" : modelLabel(selected, prefs);
  const current = isCompatModelId(selected)
    ? getCompatModelInfo(selected, customEndpoints)
    : getModel(selected as ModelId);
  const [search, setSearch] = useState("");
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [showLocked, setShowLocked] = useState(false);
  const [explained, setExplained] = useState<ModelInfo | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reports = useAccessStore((s) => s.reports);
  const accessFor = (id: string): Access | undefined => {
    if (isCompatModelId(id)) return undefined;
    const ref = modelRef(id, prefs);
    return accessOf(reports, ref.provider, ref.model);
  };
  const freeOf = (id: string) => {
    const ref = modelRef(id, prefs);
    return accessFor(id) === "free" || (ref.provider === "openrouter" && ref.model.endsWith(":free"));
  };
  const currentProviderHasKey = isCompatModelId(selected)
    ? true
    : providerNeedsKey(current.provider)
      ? !!apiKeys[current.provider]
      : true;

  const hasKeyFor = (id: ProviderId) =>
    providerNeedsKey(id) ? !!apiKeys[id] : true;

  const epModelInfos = useMemo(() => {
    return customEndpoints.map((ep) =>
      getCompatModelInfo(compatModelIdForEndpoint(ep.id), customEndpoints),
    );
  }, [customEndpoints]);

  const sortedProviders = useMemo(() => {
    const configured: (typeof PROVIDERS)[number][] = [];
    const unconfigured: (typeof PROVIDERS)[number][] = [];
    for (const p of PROVIDERS) {
      if (p.id === "openai-compatible") continue;
      if (KEY_GATED.has(p.id) && !hasKeyFor(p.id)) continue;
      (hasKeyFor(p.id) ? configured : unconfigured).push(p);
    }
    return { configured, unconfigured };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKeys]);

  const allModels = useMemo(
    () => [
      ...MODELS.filter((m) => !KEY_GATED.has(m.provider) || !!apiKeys[m.provider]),
      ...epModelInfos,
    ],
    [apiKeys, epModelInfos],
  );

  const caps = useCapsStore((s) => s.caps);
  useEffect(
    () => void loadCaps(allModels.map((m) => modelRef(m.id, prefs))),
    [allModels, prefs],
  );
  const codingIds = useMemo(
    () =>
      new Set(
        allModels
          .filter((m) => caps[refKey(modelRef(m.id, prefs))]?.category === "coding")
          .map((m) => m.id),
      ),
    [allModels, caps, prefs],
  );

  const COMPAT_PROVIDER_ID = "__compat__";

  // biome-ignore lint/correctness/useExhaustiveDependencies: accessFor and freeOf read reports and prefs
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let pool: readonly ModelInfo[] = allModels;
    if (tab === "favorites") {
      pool = pool.filter((m) => favoriteIds.includes(m.id));
    } else if (tab === "recent") {
      const order = new Map(recentIds.map((id, i) => [id, i]));
      pool = pool
        .filter((m) => order.has(m.id))
        .slice()
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    } else if (tab === "coding") {
      pool = pool.filter((m) => codingIds.has(m.id));
    }
    if (activeProvider === COMPAT_PROVIDER_ID) {
      pool = pool.filter((m) => isCompatModelId(m.id));
    } else if (activeProvider !== null) {
      pool = pool.filter((m) => m.provider === activeProvider);
    }
    if (q) {
      pool = pool.filter(
        (m) =>
          m.label.toLowerCase().includes(q) ||
          m.hint.toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q) ||
          m.provider.includes(q) ||
          (m.tags?.some((t) => t.includes(q)) ?? false),
      );
    }
    // Recent ones still usable, then free, then paid; the rest wait behind a line.
    const rank = (m: ModelInfo) => {
      const recent = recentIds.indexOf(m.id);
      if (tab === "all" && recent >= 0) return recent - recentIds.length;
      return freeOf(m.id) ? 0 : accessFor(m.id) === "paid" ? 1 : 2;
    };
    const ordered = pool.filter((m) => !isLocked(accessFor(m.id)));
    if (tab !== "recent") ordered.sort((a, b) => rank(a) - rank(b));
    return { usable: ordered, locked: pool.filter((m) => isLocked(accessFor(m.id))) };
  }, [activeProvider, allModels, codingIds, favoriteIds, recentIds, search, tab, reports, prefs]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "h-5.5 gap-1 rounded-md px-1.5 my-1 text-xs hover:bg-accent hover:text-foreground",
            currentProviderHasKey
              ? "text-muted-foreground"
              : "text-amber-600 dark:text-amber-400",
          )}
          title={
            currentProviderHasKey
              ? `Model: ${currentLabel}`
              : `${currentLabel} — no key configured`
          }
        >
          {currentLabel}
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={11}
            strokeWidth={2}
            className="opacity-70"
          />
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        className="w-[28rem] p-0 overflow-hidden rounded-xl border border-border/70 shadow-xl"
        onFocusCapture={(e) => {
          if (e.target !== inputRef.current) inputRef.current?.focus();
        }}
      >
        {/* Search */}
        <div className="flex items-center gap-2.5 border-b border-border/70 px-3 py-2.5">
          <HugeiconsIcon
            icon={Search01Icon}
            size={16}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground/70"
          />
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder="Search models, providers, capabilities…"
            className="w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground/60"
          />
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-0.5 border-b border-border/70 px-2 py-1.5">
          <TabButton
            label="All"
            icon={AiBookIcon}
            active={tab === "all"}
            onClick={() => setTab("all")}
          />
          <TabButton
            label="Favorites"
            icon={FavouriteIcon}
            active={tab === "favorites"}
            onClick={() => setTab("favorites")}
            count={favoriteIds.length || undefined}
          />
          <TabButton
            label="Recent"
            icon={Clock01Icon}
            active={tab === "recent"}
            onClick={() => setTab("recent")}
            count={recentIds.length || undefined}
          />
          <TabButton
            label="Coding"
            icon={CodeIcon}
            active={tab === "coding"}
            onClick={() => setTab("coding")}
          />
        </div>

        <div className="flex max-h-104 min-h-0">
          {/* Provider sidebar — configured first, unconfigured muted, no dividers. */}
          <div className="flex w-11 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/70 bg-muted/20 py-1.5">
            <ProviderPill
              icon={AiBookIcon}
              title="All providers"
              active={activeProvider === null}
              onClick={() => setActiveProvider(null)}
            />
            {[...sortedProviders.configured, ...sortedProviders.unconfigured].map(
              (p) => (
                <ProviderPill
                  key={p.id}
                  icon={PROVIDER_ICON[p.id]}
                  title={
                    hasKeyFor(p.id)
                      ? p.label
                      : `${p.label} — not configured`
                  }
                  active={activeProvider === p.id}
                  muted={!hasKeyFor(p.id)}
                  onClick={() => setActiveProvider(p.id)}
                />
              ),
            )}
            {customEndpoints.length > 0 && (
              <ProviderPill
                icon={PlugIcon}
                title="Custom models"
                active={activeProvider === COMPAT_PROVIDER_ID}
                onClick={() => setActiveProvider(COMPAT_PROVIDER_ID)}
              />
            )}
          </div>

          {/* Models list */}
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {activeProvider === COMPAT_PROVIDER_ID && (
              <div className="flex items-center gap-1.5 px-3 pt-1 pb-1.5 text-[11px] font-medium tracking-tight text-muted-foreground/90">
                <HugeiconsIcon icon={PlugIcon} size={13} strokeWidth={1.75} />
                <span>Custom models</span>
              </div>
            )}
            {activeProvider !== null &&
            activeProvider !== COMPAT_PROVIDER_ID ? (
              <ProviderHeader providerId={activeProvider as ProviderId} />
            ) : null}
            {activeProvider !== null &&
            activeProvider !== COMPAT_PROVIDER_ID &&
            !hasKeyFor(activeProvider as ProviderId) ? (
              <ProviderConfigureCTA providerId={activeProvider as ProviderId} />
            ) : null}
            {tab === "all" &&
            activeProvider === null &&
            "auto".includes(search.trim().toLowerCase()) ? (
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  setAuto(true);
                }}
                className={cn(
                  "mx-1 my-0.5 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5",
                  auto ? "bg-accent/60 text-foreground" : "text-foreground/85",
                )}
              >
                <HugeiconsIcon
                  icon={MagicWand01Icon}
                  size={14}
                  strokeWidth={1.75}
                  className="shrink-0"
                />
                <span className="text-[12px] font-medium leading-none">Auto</span>
                <span className="truncate text-[10.5px] leading-none text-muted-foreground">
                  {AUTO_DETAIL}
                </span>
              </DropdownMenuItem>
            ) : null}
            {filtered.usable.length === 0 && filtered.locked.length === 0 ? (
              <div className="flex items-center justify-center px-4 py-10 text-xs text-muted-foreground/70">
                {tab === "favorites"
                  ? "No favorites yet — star a model to pin it here."
                  : tab === "recent"
                    ? "No recently-used models."
                    : "No models match."}
              </div>
            ) : (
              filtered.usable.map((m) => (
                <ModelRow
                  key={m.id}
                  model={m}
                  access={accessFor(m.id)}
                  free={freeOf(m.id)}
                  selected={!auto && m.id === selected}
                  hasKey={
                    isCompatModelId(m.id) ||
                    hasKeyFor(m.provider)
                  }
                  favorite={favoriteIds.includes(m.id)}
                  coding={codingIds.has(m.id)}
                  showProviderIcon={activeProvider === null}
                  onPick={() => {
                    if (!isCompatModelId(m.id) && !hasKeyFor(m.provider)) {
                      useChatStore.getState().openAiSettings();
                      return;
                    }
                    setSelected(m.id);
                    setAuto(false);
                  }}
                  onToggleFavorite={() => void toggleFavoriteModel(m.id)}
                />
              ))
            )}
            {filtered.locked.length > 0 ? (
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  setShowLocked((v) => !v);
                }}
                className="mx-1 my-0.5 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] text-muted-foreground"
              >
                <HugeiconsIcon icon={LockIcon} size={12} strokeWidth={1.75} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {lockedLine(filtered.locked.map((m) => accessFor(m.id)))}
                </span>
                <span className="shrink-0 font-medium text-brand-strong">
                  {showLocked ? "Hide" : "Show"}
                </span>
              </DropdownMenuItem>
            ) : null}
            {showLocked
              ? filtered.locked.map((m) => (
                  <ModelRow
                    key={`locked:${m.id}`}
                    model={m}
                    access={accessFor(m.id)}
                    free={false}
                    selected={false}
                    hasKey
                    favorite={favoriteIds.includes(m.id)}
                    coding={codingIds.has(m.id)}
                    showProviderIcon={activeProvider === null}
                    onPick={() => setExplained((x) => (x?.id === m.id ? null : m))}
                    onToggleFavorite={() => void toggleFavoriteModel(m.id)}
                  />
                ))
              : null}
            {showLocked && explained ? <LockedNote model={explained} access={accessFor(explained.id)} /> : null}
          </div>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TabButton({
  label,
  icon,
  active,
  count,
  onClick,
}: {
  label: string;
  icon: typeof AiBookIcon;
  active: boolean;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition-colors",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/40 hover:text-foreground",
      )}
    >
      <HugeiconsIcon icon={icon} size={12} strokeWidth={1.75} />
      {label}
      {count != null ? (
        <span className="rounded-full bg-muted/60 px-1.5 text-[9.5px] tabular-nums text-muted-foreground">
          {count}
        </span>
      ) : null}
    </button>
  );
}

function ProviderPill({
  icon,
  title,
  active,
  muted,
  onClick,
}: {
  icon: typeof AiBookIcon;
  title: string;
  active: boolean;
  muted?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        "relative mx-auto flex size-8 items-center justify-center rounded-md transition-colors",
        active
          ? "bg-accent text-foreground after:absolute after:right-0 after:top-1.5 after:bottom-1.5 after:w-[2px] after:rounded-full after:bg-primary after:content-['']"
          : muted
            ? "text-muted-foreground/50 hover:bg-accent/40 hover:text-foreground"
            : "text-muted-foreground hover:bg-accent/40 hover:text-foreground",
      )}
    >
      <HugeiconsIcon icon={icon} size={16} strokeWidth={1.5} />
    </button>
  );
}

function ProviderHeader({ providerId }: { providerId: ProviderId }) {
  const p = PROVIDERS.find((x) => x.id === providerId);
  if (!p) return null;
  return (
    <div className="flex items-center gap-1.5 px-3 pt-1 pb-1.5 text-[11px] font-medium tracking-tight text-muted-foreground/90">
      <HugeiconsIcon
        icon={PROVIDER_ICON[p.id]}
        size={13}
        strokeWidth={1.75}
      />
      <span>{p.label}</span>
    </div>
  );
}

function ProviderConfigureCTA({ providerId }: { providerId: ProviderId }) {
  const p = PROVIDERS.find((x) => x.id === providerId);
  if (!p) return null;
  return (
    <button
      type="button"
      onClick={() => useChatStore.getState().openAiSettings()}
      className="group mx-2 mb-1 flex w-[calc(100%-1rem)] items-center gap-2 rounded-md border border-dashed border-border/70 bg-muted/20 px-3 py-2 text-left text-[11px] text-muted-foreground transition-colors hover:border-border hover:bg-accent/40 hover:text-foreground"
    >
      <HugeiconsIcon icon={Settings01Icon} size={13} strokeWidth={1.75} />
      <span className="flex-1 truncate">
        Configure {p.label} to use these models.
      </span>
      <span className="shrink-0 text-[10px] underline-offset-2 group-hover:underline">
        Open
      </span>
    </button>
  );
}

/** Why a locked model can't be picked, and where to fix it. */
function LockedNote({ model, access }: { model: ModelInfo; access: Access | undefined }) {
  const provider = getProvider(model.provider);
  const credits = access === "needs-credits";
  return (
    <div className="mx-2 my-1 rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 text-[11px] leading-snug text-muted-foreground">
      {credits
        ? `${model.label} needs a paid plan or credits on ${provider.label}. Your key can't use it yet.`
        : `Your ${provider.label} key doesn't have access to ${model.label}.`}
      {credits ? (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
          <button
            type="button"
            onClick={() => void openUrl(provider.billingUrl ?? provider.consoleUrl)}
            className="cursor-pointer rounded text-brand-strong underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            Add credits
          </button>
          <button
            type="button"
            onClick={() => void checkAccess(model.provider, true)}
            className="cursor-pointer rounded text-brand-strong underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            I've added credits, check again
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ModelRow({
  model,
  access,
  free,
  selected,
  hasKey,
  favorite,
  coding,
  showProviderIcon,
  onPick,
  onToggleFavorite,
}: {
  model: ModelInfo;
  access: Access | undefined;
  free: boolean;
  selected: boolean;
  hasKey: boolean;
  favorite: boolean;
  coding: boolean;
  showProviderIcon: boolean;
  onPick: () => void;
  onToggleFavorite: () => void;
}) {
  return (
    <DropdownMenuItem
      onSelect={(e) => {
        e.preventDefault();
        onPick();
      }}
      className={cn(
        "group mx-1 my-0.5 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5",
        selected ? "bg-accent/60 text-foreground" : "text-foreground/85",
        !hasKey && "opacity-60",
      )}
    >
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onToggleFavorite();
        }}
        title={favorite ? "Unfavorite" : "Favorite"}
        className={cn(
          "shrink-0 rounded p-0.5 transition-colors",
          favorite
            ? "text-amber-500"
            : "text-muted-foreground/40 hover:text-amber-500",
        )}
      >
        <HugeiconsIcon
          icon={StarIcon}
          size={12}
          strokeWidth={favorite ? 2 : 1.75}
          className={favorite ? "fill-amber-500" : ""}
        />
      </button>

      {showProviderIcon ? (
        <HugeiconsIcon
          icon={PROVIDER_ICON[model.provider]}
          size={13}
          strokeWidth={1.5}
          className="shrink-0 text-muted-foreground/70"
        />
      ) : null}

      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="shrink-0 text-[12px] font-medium leading-none">
          {model.label}
        </span>
        <span className="truncate text-[10.5px] leading-none text-muted-foreground">
          {model.description}
        </span>
      </div>

      {coding ? <CodingBadge /> : null}
      {isLocked(access) ? (
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-warning/12 px-1.5 text-[10.5px] font-medium text-warning">
          <HugeiconsIcon icon={LockIcon} size={10} strokeWidth={2} />
          {access === "needs-credits" ? "Needs credits" : "Unavailable"}
        </span>
      ) : free ? (
        <span className="shrink-0 rounded-full bg-success/12 px-1.5 text-[10.5px] font-medium text-success">Free</span>
      ) : access === "paid" ? (
        <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10.5px] font-medium text-muted-foreground">Paid</span>
      ) : access === "checking" ? (
        <Spinner className="size-3 shrink-0 text-muted-foreground" />
      ) : null}
      <CapabilityBars caps={model.capabilities} />

      {selected ? (
        <HugeiconsIcon
          icon={Tick01Icon}
          size={13}
          strokeWidth={2}
          className="shrink-0 text-foreground"
        />
      ) : null}
    </DropdownMenuItem>
  );
}

function CapabilityBars({ caps }: { caps: ModelCapabilities }) {
  return (
    <div className="ml-auto flex items-center gap-1.5">
      <CapBar icon={BrainIcon} value={caps.intelligence} label="Intelligence" />
      <CapBar icon={FlashIcon} value={caps.speed} label="Speed" />
      <CapBar
        icon={CoinsDollarIcon}
        value={caps.cost}
        label="Affordability"
      />
    </div>
  );
}

function CapBar({
  icon,
  value,
  label,
}: {
  icon: typeof AiBookIcon;
  value: number;
  label: string;
}) {
  return (
    <span
      className="flex items-center gap-0.5"
      title={`${label}: ${value}/5`}
    >
      <HugeiconsIcon
        icon={icon}
        size={10}
        strokeWidth={1.75}
        className="text-muted-foreground/60"
      />
      <span className="flex items-center gap-px">
        {[1, 2, 3, 4, 5].map((i) => (
          <span
            key={i}
            className={cn(
              "h-2 w-[2px] rounded-full",
              i <= value ? "bg-foreground/70" : "bg-foreground/15",
            )}
          />
        ))}
      </span>
    </span>
  );
}

function IconBtn({
  title,
  onClick,
  disabled,
  className,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "size-6 rounded-md text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      {children}
    </Button>
  );
}