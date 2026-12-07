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
  LayoutThreeColumnIcon,
  MagicWand01Icon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Command as CommandPrimitive } from "cmdk";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  pickModel,
  useModelGroups,
  useModelPrefs,
} from "../hooks/useModelOptions";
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
}) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<RemoteLists>({});
  const groups = useModelGroups(lists);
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
 * The prompt input's model picker. It reads and writes the same selection as
 * the header's model dropdown (chatStore.selectedModelId and autoModel), and
 * lists only models from connected providers.
 */
export function ModelSelector({
  anchorRef,
  onCompare,
}: {
  anchorRef?: React.RefObject<HTMLElement | null>;
  onCompare?: () => void;
}) {
  const connected = useModelGroups().length > 0;
  const prefs = useModelPrefs();
  const selected = useChatStore((s) => s.selectedModelId);
  const auto = useChatStore((s) => s.autoModel);
  const label = auto ? "Auto" : modelLabel(selected, prefs);
  const provider = providerOfModel(selected);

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
      trigger={
        <button
          type="button"
          title={auto ? `Model: Auto. ${AUTO_DETAIL}` : `Model: ${label}`}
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
  const pinned = q
    ? []
    : readRecentKeys().flatMap((k) =>
        all.filter((o) => o.key === k && matches(o)),
      );
  const shown = groups.map((g) => ({ ...g, hits: g.options.filter(matches) }));
  const searchable = all.length > SEARCH_FROM || !!query || codingOnly;
  const nothing = shown.every((g) => g.hits.length === 0) && (q || codingOnly);

  const row = (o: ModelOption, value: string, logo = false) => (
    <CommandItem
      key={value}
      value={value}
      onSelect={() => onPick(o)}
      data-checked={o.key === selectedKey}
      title={o.detail}
      className={rowClass}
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
      {o.free ? (
        <span className={cn(badgeClass, "bg-success/12 text-success")}>
          Free
        </span>
      ) : null}
    </CommandItem>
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
        {pinned.length > 0 ? (
          <CommandGroup heading="Recent" className={groupClass}>
            {pinned.map((o) => row(o, `recent:${o.key}`, true))}
          </CommandGroup>
        ) : null}
        {shown.map((g) => {
          const loading = !!g.remote && !loaded[g.remote];
          if (g.hits.length === 0 && !(loading && !q)) return null;
          return (
            <CommandGroup
              key={g.provider}
              heading={
                <>
                  <ProviderLogo
                    provider={g.provider}
                    size={14}
                    className="rounded-[4px]"
                  />
                  {g.label}
                </>
              }
              className={groupClass}
            >
              {g.hits.slice(0, ROW_CAP).map((o) => row(o, o.key))}
              {g.hits.length > ROW_CAP ? (
                <p className="px-2 py-1 text-[11px] text-muted-foreground">
                  {g.hits.length - ROW_CAP} more. Search to narrow the list.
                </p>
              ) : null}
              {loading ? (
                <p className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-muted-foreground">
                  <Spinner className="size-3" /> Loading models…
                </p>
              ) : null}
            </CommandGroup>
          );
        })}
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
