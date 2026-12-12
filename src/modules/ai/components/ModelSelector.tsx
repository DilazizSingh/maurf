import {
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  LayoutThreeColumnIcon,
  LockIcon,
  MagicWand01Icon,
  Search01Icon,
  StarIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Command as CommandPrimitive } from "cmdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { getModel, getProvider, isKnownModelId } from "../config";
import { checkAccess } from "../hooks/useModelAccess";
import {
  pickModel,
  useModelGroups,
  useModelPrefs,
} from "../hooks/useModelOptions";
import { isLocked, lockedLine } from "../lib/modelAccess";
import { loadCaps, refKey, useCapsStore } from "../lib/modelCaps";
import {
  type ModelGroup,
  type ModelOption,
  modelLabel,
  optionRef,
  providerOfModel,
  type RemoteLists,
  readRecentKeys,
  selectedOptionKey,
} from "../lib/modelOptions";
import { toggleFavoriteModel } from "../lib/modelPrefs";
import { listProviderModels, type RemoteProvider } from "../lib/providerModels";
import { useChatStore } from "../store/chatStore";

/** The search field shows from this many models (it is always there to type into). */
const SEARCH_FROM = 8;
/** Rows per gateway list (hundreds of models); search reaches the rest. */
const ROW_CAP = 50;

const triggerClass =
  "flex h-7 min-w-0 max-w-44 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[11.5px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground";
const groupClass =
  "p-1 **:[[cmdk-group-heading]]:flex **:[[cmdk-group-heading]]:items-center **:[[cmdk-group-heading]]:gap-1.5 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-[11px]";
const badgeClass = "shrink-0 rounded-full px-1.5 text-[10.5px] font-medium";
const TOP = "__top";
const rowClass = "gap-2 rounded-md px-2 py-1.5 text-[12px] font-normal";
const sectionClass =
  "px-3 pt-2 pb-0.5 text-[10.5px] font-medium tracking-wide text-muted-foreground/80 uppercase";

const usable = (o: ModelOption) => !isLocked(o.access);
/** Recent ones come first; then these, each grouped by provider. */
const SECTIONS = [
  { id: "free", label: "Free", has: (o: ModelOption) => usable(o) && o.free },
  { id: "paid", label: "Paid", has: (o: ModelOption) => !o.free && o.access === "paid" },
  {
    id: "more",
    label: "More models",
    has: (o: ModelOption) => usable(o) && !o.free && o.access !== "paid",
  },
] as const;
const newest = (a: ModelOption, b: ModelOption) => (b.created ?? 0) - (a.created ?? 0);

export function AccessBadge({ option }: { option: ModelOption }) {
  if (option.free)
    return <span className={cn(badgeClass, "bg-success/12 text-success")}>Free</span>;
  if (option.access === "paid")
    return <span className={cn(badgeClass, "bg-muted text-muted-foreground")}>Paid</span>;
  if (option.access === "checking")
    return (
      <span title="Checking whether your key can use it" className="shrink-0">
        <Spinner className="size-3 text-muted-foreground" />
      </span>
    );
  return null;
}

export function CodingBadge() {
  return (
    <span
      title="Built for code"
      className={cn(badgeClass, "bg-brand-strong/12 text-brand-strong")}
    >
      Code
    </span>
  );
}

/** A choice above the models that isn't one. */
export type TopChoice = {
  label: string;
  detail: string;
  checked: boolean;
  onPick: () => void;
};

/**
 * A menu of the connected models. `anchorRef` is the composer row: the menu
 * opens above it at its width, so it stays inside the panel.
 */
export function ModelPicker({
  trigger,
  selectedKey,
  onPick,
  top,
  anchorRef,
  align = "end",
  onClosed,
  onCompare,
  extras,
}: {
  trigger: React.ReactElement;
  selectedKey: string | null;
  onPick: (o: ModelOption) => void;
  top?: TopChoice;
  anchorRef?: React.RefObject<HTMLElement | null>;
  align?: "start" | "end";
  /** Where the focus goes after a choice, instead of back to the trigger. */
  onClosed?: () => void;
  /** Sends the prompt to several models instead. */
  onCompare?: () => void;
  /** Controls shown above the list (the specialist and effort in a narrow panel). */
  extras?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<RemoteLists>({});
  const groups = useModelGroups(lists, true);
  const picked = useRef(false);
  const comparing = useRef(false);

  // Gateway lists load when the menu first opens and are cached for the session.
  const requested = useRef(new Set<RemoteProvider>());
  const remotes = groups.flatMap((g) => (g.remote ? [g.remote] : [])).join(",");
  useEffect(() => {
    if (!open || !remotes) return;
    for (const r of remotes.split(",") as RemoteProvider[]) {
      if (requested.current.has(r)) continue;
      requested.current.add(r);
      void listProviderModels(r).then(({ models }) =>
        setLists((l) => ({ ...l, [r]: models })),
      );
    }
  }, [open, remotes]);

  const close = (act: () => void) => {
    act();
    picked.current = true;
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {anchorRef ? <PopoverAnchor virtualRef={anchorRef} /> : null}
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side={anchorRef ? "top" : "bottom"}
        align={align}
        sideOffset={8}
        collisionPadding={8}
        className={cn(
          "gap-0 overflow-hidden rounded-xl p-0",
          anchorRef ? "w-(--radix-popover-trigger-width)" : "w-72",
        )}
        onCloseAutoFocus={(e) => {
          // The Compare tab has the focus then.
          if (comparing.current) {
            comparing.current = false;
            return e.preventDefault();
          }
          if (!picked.current || !onClosed) return;
          picked.current = false;
          e.preventDefault();
          onClosed();
        }}
      >
        {extras ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/70 px-2 py-1.5">
            {extras}
          </div>
        ) : null}
        <ModelMenu
          groups={groups}
          loaded={lists}
          selectedKey={selectedKey}
          top={top && { ...top, onPick: () => close(top.onPick) }}
          onPick={(o) => close(() => onPick(o))}
          onCompare={
            onCompare &&
            (() => {
              comparing.current = true;
              setOpen(false);
              onCompare();
            })
          }
          onAddModels={() => {
            setOpen(false);
            useChatStore.getState().openAiSettings();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

export const AUTO_DETAIL = "Chosen for each prompt";

/**
 * The panel's one model picker, in the composer's toolbar. It reads and
 * writes chatStore.selectedModelId and autoModel, and lists only models from
 * connected providers, favorites and recent ones first.
 */
export function ModelSelector({
  anchorRef,
  onCompare,
  extras,
}: {
  anchorRef?: React.RefObject<HTMLElement | null>;
  onCompare?: () => void;
  extras?: React.ReactNode;
}) {
  const connected = useModelGroups(undefined, true).length > 0;
  const prefs = useModelPrefs();
  const selected = useChatStore((s) => s.selectedModelId);
  const auto = useChatStore((s) => s.autoModel);
  const label = auto ? "Auto" : modelLabel(selected, prefs);
  const provider = providerOfModel(selected);
  // A gateway's short name drops its vendor: the tooltip keeps the full id.
  const key = selectedOptionKey(selected, prefs);
  const full = key !== selected && key.includes(":") ? key.slice(key.indexOf(":") + 1) : label;

  if (!connected) {
    return (
      <button
        type="button"
        onClick={() => useChatStore.getState().openAiSettings()}
        title="No model: add an API key in Models & API Keys"
        className={triggerClass}
      >
        <span className="truncate">No model</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={11}
          strokeWidth={2}
          className="shrink-0 opacity-70"
        />
      </button>
    );
  }

  return (
    <ModelPicker
      anchorRef={anchorRef}
      selectedKey={auto ? null : selectedOptionKey(selected, prefs)}
      onPick={pickModel}
      top={{
        label: "Auto",
        detail: AUTO_DETAIL,
        checked: auto,
        onPick: () => useChatStore.getState().setAutoModel(true),
      }}
      onClosed={() => useChatStore.getState().focusInput()}
      onCompare={onCompare}
      extras={extras}
      trigger={
        <button
          type="button"
          title={
            auto
              ? `Model: Auto. ${AUTO_DETAIL}`
              : `Model: ${full}${provider ? ` (${getProvider(provider).label})` : ""}`
          }
          aria-label={`Model: ${label}. Change model`}
          className={triggerClass}
        >
          {auto ? (
            <HugeiconsIcon icon={MagicWand01Icon} size={13} strokeWidth={1.75} className="shrink-0" />
          ) : provider ? (
            <ProviderLogo
              provider={provider}
              size={14}
              className="rounded-[4px]"
            />
          ) : null}
          <span className="truncate">{label}</span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={11}
            strokeWidth={2}
            className="shrink-0 opacity-70"
          />
        </button>
      }
    />
  );
}

function ModelMenu({
  groups,
  loaded,
  selectedKey,
  top,
  onPick,
  onCompare,
  onAddModels,
}: {
  groups: ModelGroup[];
  loaded: RemoteLists;
  selectedKey: string | null;
  top?: TopChoice;
  onPick: (o: ModelOption) => void;
  onCompare?: () => void;
  onAddModels: () => void;
}) {
  const [query, setQuery] = useState("");
  const [codingOnly, setCodingOnly] = useState(false);
  const [showLocked, setShowLocked] = useState(false);
  const [explained, setExplained] = useState<string | null>(null);
  const favorites = usePreferencesStore((s) => s.favoriteModelIds);
  const q = query.trim().toLowerCase();
  const all = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const prefs = useModelPrefs();
  const caps = useCapsStore((s) => s.caps);
  useEffect(
    () => void loadCaps(all.map((o) => optionRef(o, prefs))),
    [all, prefs],
  );
  const coding = useMemo(
    () =>
      new Set(
        all
          .filter(
            (o) => caps[refKey(optionRef(o, prefs))]?.category === "coding",
          )
          .map((o) => o.key),
      ),
    [all, caps, prefs],
  );
  const matches = (o: ModelOption) =>
    (!codingOnly || coding.has(o.key)) &&
    (!q ||
      o.label.toLowerCase().includes(q) ||
      o.detail.toLowerCase().includes(q) ||
      o.provider.includes(q));
  const starred = q ? [] : all.filter((o) => favorites.includes(o.key) && usable(o) && matches(o));
  const pinned = q
    ? []
    : readRecentKeys().flatMap((k) =>
        all.filter((o) => o.key === k && usable(o) && matches(o)),
      );
  const inSection = (has: (o: ModelOption) => boolean) =>
    groups
      .map((g) => ({ ...g, hits: g.options.filter((o) => has(o) && matches(o)).sort(newest) }))
      .filter((g) => g.hits.length > 0);
  const sections = SECTIONS.map((s) => ({ ...s, groups: inSection(s.has) }));
  const locked = inSection((o) => !usable(o));
  const lockedCount = locked.reduce((n, g) => n + g.hits.length, 0);
  const loading = groups.filter((g) => g.remote && !loaded[g.remote]);
  const searchable = all.length > SEARCH_FROM || !!query || codingOnly;
  const nothing =
    sections.every((s) => s.groups.length === 0) && lockedCount === 0 && (q || codingOnly);

  const row = (o: ModelOption, value: string, logo = false) => (
    <CommandItem
      key={value}
      value={value}
      onSelect={() => onPick(o)}
      data-checked={o.key === selectedKey}
      title={detailOf(o)}
      className={cn(rowClass, "group/row")}
    >
      {logo ? (
        <ProviderLogo
          provider={o.provider}
          size={14}
          className="rounded-[4px]"
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{o.label}</span>
      {coding.has(o.key) ? <CodingBadge /> : null}
      <AccessBadge option={o} />
      <FavoriteToggle option={o} on={favorites.includes(o.key)} />
    </CommandItem>
  );

  // A model the key can't use explains why instead of failing in the chat.
  const lockedRow = (o: ModelOption) => {
    const credits = o.access === "needs-credits";
    const provider = getProvider(o.provider);
    return [
      <CommandItem
        key={`locked:${o.key}`}
        value={`locked:${o.key}`}
        onSelect={() => setExplained((k) => (k === o.key ? null : o.key))}
        title={o.detail}
        aria-expanded={explained === o.key}
        className={cn(rowClass, "text-muted-foreground")}
      >
        <HugeiconsIcon icon={LockIcon} size={12} strokeWidth={1.75} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{o.label}</span>
        <span className={cn(badgeClass, "bg-warning/12 text-warning")}>
          {credits ? "Needs credits" : "Unavailable"}
        </span>
      </CommandItem>,
      explained === o.key ? (
        <div
          key={`why:${o.key}`}
          className="mx-2 mb-1 rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 text-[11px] leading-snug text-muted-foreground"
        >
          {credits
            ? `${o.label} needs a paid plan or credits on ${provider.label}. Your key can't use it yet.`
            : `Your ${provider.label} key doesn't have access to ${o.label}.`}
          {credits ? (
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
              <button
                type="button"
                onClick={() => void openUrl(provider.billingUrl ?? provider.consoleUrl)}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded text-brand-strong underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                Add credits
                <HugeiconsIcon icon={ArrowUpRight01Icon} size={11} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() => void checkAccess(o.provider, true)}
                className="cursor-pointer rounded text-brand-strong underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                I've added credits, check again
              </button>
            </div>
          ) : null}
        </div>
      ) : null,
    ];
  };

  const providerGroup = (
    g: ModelGroup & { hits: ModelOption[] },
    key: string,
    rows: (o: ModelOption) => React.ReactNode,
  ) => (
    <CommandGroup
      key={key}
      heading={
        <>
          <ProviderLogo provider={g.provider} size={14} className="rounded-[4px]" />
          {g.label}
        </>
      }
      className={groupClass}
    >
      {g.hits.slice(0, ROW_CAP).map(rows)}
      {g.hits.length > ROW_CAP ? (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">
          {g.hits.length - ROW_CAP} more. Search to narrow the list.
        </p>
      ) : null}
    </CommandGroup>
  );

  return (
    <CommandPrimitive
      shouldFilter={false}
      loop
      defaultValue={top?.checked || !selectedKey ? TOP : selectedKey}
      label="Models"
    >
      <div
        className={cn(
          "flex items-center gap-2 border-b border-border/70 px-3 py-2",
          !searchable && "sr-only",
        )}
      >
        <HugeiconsIcon
          icon={Search01Icon}
          size={14}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <CommandPrimitive.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Search models"
          aria-label="Search models"
          className="w-full bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
        />
        {searchable ? (
          <button
            type="button"
            aria-pressed={codingOnly}
            title="Show only models built for code"
            onClick={() => setCodingOnly((v) => !v)}
            // The list would take Enter as picking its highlighted model.
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") e.stopPropagation();
            }}
            className={cn(
              "h-5.5 shrink-0 cursor-pointer rounded-md px-1.5 text-[11px] font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
              codingOnly
                ? "bg-brand-strong/15 text-brand-strong"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            Coding
          </button>
        ) : null}
      </div>
      <CommandList className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height)-3rem))] py-1">
        {top && !codingOnly && top.label.toLowerCase().includes(q) ? (
          <CommandGroup className={groupClass}>
            <CommandItem
              value={TOP}
              onSelect={top.onPick}
              data-checked={top.checked}
              className={rowClass}
            >
              <HugeiconsIcon icon={MagicWand01Icon} size={14} strokeWidth={1.75} />
              <span className="shrink-0">{top.label}</span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                {top.detail}
              </span>
            </CommandItem>
          </CommandGroup>
        ) : null}
        {starred.length > 0 ? (
          <CommandGroup heading="Favorites" className={groupClass}>
            {starred.map((o) => row(o, `fav:${o.key}`, true))}
          </CommandGroup>
        ) : null}
        {pinned.length > 0 ? (
          <CommandGroup heading="Recent" className={groupClass}>
            {pinned.map((o) => row(o, `recent:${o.key}`, true))}
          </CommandGroup>
        ) : null}
        {sections.map((s) =>
          s.groups.length === 0 ? null : (
            <div key={s.id}>
              <p className={sectionClass}>{s.label}</p>
              {s.groups.map((g) => providerGroup(g, `${s.id}:${g.provider}`, (o) => row(o, o.key)))}
            </div>
          ),
        )}
        {!q
          ? loading.map((g) => (
              <p
                key={`loading:${g.provider}`}
                className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] text-muted-foreground"
              >
                <Spinner className="size-3" /> Loading {g.label} models…
              </p>
            ))
          : null}
        {lockedCount > 0 ? (
          <CommandGroup className={groupClass}>
            <CommandItem
              value="__locked"
              onSelect={() => setShowLocked((v) => !v)}
              aria-expanded={showLocked}
              className={cn(rowClass, "text-[11.5px] text-muted-foreground")}
            >
              <HugeiconsIcon icon={LockIcon} size={12} strokeWidth={1.75} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {lockedLine(locked.flatMap((g) => g.hits.map((o) => o.access)))}
              </span>
              <span className="shrink-0 font-medium text-brand-strong">
                {showLocked ? "Hide" : "Show"}
              </span>
            </CommandItem>
          </CommandGroup>
        ) : null}
        {showLocked
          ? locked.map((g) => providerGroup(g, `locked:${g.provider}`, lockedRow))
          : null}
        {nothing ? (
          <p className="px-3 py-5 text-center text-[12px] text-muted-foreground">
            {codingOnly && coding.size === 0
              ? "None of the connected models is built for code."
              : "No models match."}
          </p>
        ) : null}
        <CommandSeparator className="my-1" />
        <CommandGroup className={groupClass}>
          {onCompare ? (
            <CommandItem value="__compare" onSelect={onCompare} className={rowClass}>
              <HugeiconsIcon icon={LayoutThreeColumnIcon} size={13} strokeWidth={1.75} />
              <span className="shrink-0">Compare models</span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                Answers side by side
              </span>
            </CommandItem>
          ) : null}
          <CommandItem
            value="__add-models"
            onSelect={onAddModels}
            className={rowClass}
          >
            <HugeiconsIcon icon={Add01Icon} size={13} strokeWidth={2} />
            Add more models
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandPrimitive>
  );
}

/** The full name, and a known model's ratings out of 5. */
function detailOf(o: ModelOption): string {
  if (o.remoteId || !isKnownModelId(o.modelId)) return o.detail;
  const c = getModel(o.modelId).capabilities;
  return `${o.detail}\nIntelligence ${c.intelligence}/5 · Speed ${c.speed}/5 · Affordability ${c.cost}/5`;
}

/** Stars a model: favorites list first in this menu. */
function FavoriteToggle({ option, on }: { option: ModelOption; on: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? `Remove ${option.label} from favorites` : `Add ${option.label} to favorites`}
      title={on ? "Unfavorite" : "Favorite"}
      // The row would take the click as picking the model.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void toggleFavoriteModel(option.key);
      }}
      className={cn(
        "-my-0.5 shrink-0 cursor-pointer rounded p-0.5 outline-none transition-opacity duration-[var(--dur-fast)] hover:text-state-waiting focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
        on ? "text-state-waiting" : "text-muted-foreground opacity-0 group-hover/row:opacity-100 group-data-[selected=true]/row:opacity-100",
      )}
    >
      <HugeiconsIcon icon={StarIcon} size={12} strokeWidth={on ? 2 : 1.75} className={on ? "fill-current" : ""} />
    </button>
  );
}
