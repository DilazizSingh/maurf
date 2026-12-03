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
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Command as CommandPrimitive } from "cmdk";
import { useEffect, useRef, useState } from "react";
import {
  pickModel,
  useModelGroups,
  useModelPrefs,
} from "../hooks/useModelOptions";
import {
  type ModelGroup,
  type ModelOption,
  modelLabel,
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
const rowClass = "gap-2 rounded-md px-2 py-1.5 text-[12px] font-normal";

/**
 * The prompt input's model picker. It reads and writes the same selection as
 * the header's model dropdown (chatStore.selectedModelId), and lists only
 * models from connected providers. `anchorRef` is the composer row: the menu
 * opens above it at its width, so it stays inside the panel.
 */
export function ModelSelector({
  anchorRef,
}: {
  anchorRef?: React.RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<RemoteLists>({});
  const groups = useModelGroups(lists);
  const prefs = useModelPrefs();
  const selected = useChatStore((s) => s.selectedModelId);
  const label = modelLabel(selected, prefs);
  const provider = providerOfModel(selected);
  const picked = useRef(false);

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

  if (groups.length === 0) {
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
    <Popover open={open} onOpenChange={setOpen}>
      {anchorRef ? <PopoverAnchor virtualRef={anchorRef} /> : null}
      <PopoverTrigger asChild>
        <button
          type="button"
          title={`Model: ${label}`}
          aria-label={`Model: ${label}. Change model`}
          className={triggerClass}
        >
          {provider ? (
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
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className={cn(
          "gap-0 overflow-hidden rounded-xl p-0",
          anchorRef ? "w-(--radix-popover-trigger-width)" : "w-80",
        )}
        onCloseAutoFocus={(e) => {
          if (!picked.current) return;
          picked.current = false;
          e.preventDefault();
          useChatStore.getState().focusInput();
        }}
      >
        <ModelMenu
          groups={groups}
          loaded={lists}
          selectedKey={selectedOptionKey(selected, prefs)}
          onPick={(o) => {
            pickModel(o);
            picked.current = true;
            setOpen(false);
          }}
          onAddModels={() => {
            setOpen(false);
            useChatStore.getState().openAiSettings();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function ModelMenu({
  groups,
  loaded,
  selectedKey,
  onPick,
  onAddModels,
}: {
  groups: ModelGroup[];
  loaded: RemoteLists;
  selectedKey: string;
  onPick: (o: ModelOption) => void;
  onAddModels: () => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const all = groups.flatMap((g) => g.options);
  const matches = (o: ModelOption) =>
    !q ||
    o.label.toLowerCase().includes(q) ||
    o.detail.toLowerCase().includes(q) ||
    o.provider.includes(q);
  const pinned = q
    ? []
    : readRecentKeys().flatMap((k) => all.filter((o) => o.key === k));
  const shown = groups.map((g) => ({ ...g, hits: g.options.filter(matches) }));
  const nothing = shown.every((g) => g.hits.length === 0) && q;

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
      {o.free ? (
        <span className="shrink-0 rounded-full bg-success/12 px-1.5 text-[10.5px] font-medium text-success">
          Free
        </span>
      ) : null}
    </CommandItem>
  );

  return (
    <CommandPrimitive
      shouldFilter={false}
      loop
      defaultValue={selectedKey}
      label="Models"
    >
      <div
        className={cn(
          "flex items-center gap-2 border-b border-border/70 px-3 py-2",
          all.length <= SEARCH_FROM && !query && "sr-only",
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
      </div>
      <CommandList className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height)-3rem))] py-1">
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
            No models match.
          </p>
        ) : null}
        <CommandSeparator className="my-1" />
        <CommandGroup className={groupClass}>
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
