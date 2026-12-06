import {
  ArrowRight01Icon,
  BrainIcon,
  Cancel01Icon,
  Layers01Icon,
  PinIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import type { BuiltContext, ContextItem } from "@/modules/codeintel/lib/native";
import { FileIcon } from "@/modules/explorer/FileIcon";
import { draftPrompt, useComposer } from "../lib/composer";
import { pickContext, textOf } from "../lib/promptContext";
import { getChat, useChatStore } from "../store/chatStore";
import { contextOf, useContextStore } from "../store/contextStore";

const PREVIEW_DELAY_MS = 300;

/** What would go with the prompt being typed; null when nothing is typed. */
function useDraftContext(sessionId: string): BuiltContext | null {
  const { value, files } = useComposer();
  const modelId = useChatStore((s) => s.selectedModelId);
  const pinned = useContextStore((s) => contextOf(s, sessionId).pinned);
  const removed = useContextStore((s) => contextOf(s, sessionId).removed);
  const [draft, setDraft] = useState<BuiltContext | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a pin or removal changes the picks
  useEffect(() => {
    const prompt = draftPrompt(value, files);
    if (!prompt) {
      setDraft(null);
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      const { live: screen } = useChatStore.getState();
      const root = screen.getWorkspaceRoot();
      if (!root) return;
      const built = await pickContext({
        sessionId,
        root,
        modelId,
        signals: screen.getContextSignals(),
        prompt,
        earlier: (getChat(sessionId)?.messages ?? [])
          .filter((m) => m.role === "user")
          .slice(-2)
          .map(textOf),
        preview: true,
      });
      if (live) setDraft(built);
    }, PREVIEW_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sessionId, value, files, modelId, pinned, removed]);

  return draft;
}

const labelOf = (item: ContextItem) => item.symbol ?? item.rel.split("/").pop() ?? item.rel;

const formatTokens = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

/** Docked above the composer: the code going with this prompt, or that went with the last one. */
export function ContextUsed({ sessionId }: { sessionId: string }) {
  const draft = useDraftContext(sessionId);
  const { last, pinned, removed } = useContextStore((s) => contextOf(s, sessionId));
  const { remove, restore, togglePin } = useContextStore.getState();
  const [open, setOpen] = useState(false);
  const [ranking, setRanking] = useState(false);

  const built = draft ?? last;
  if (!built || (!built.items.length && !removed.length && !built.ranking.length)) return null;
  const gone = new Set(removed.map((r) => r.id));
  const items = built.items.filter((i) => !gone.has(i.id));

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="text-[11px]">
      <CollapsibleTrigger className="group flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md px-0.5 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          size={11}
          strokeWidth={2}
          className="shrink-0 transition-transform duration-[var(--dur-fast)] group-data-[state=open]:rotate-90"
        />
        <HugeiconsIcon icon={Layers01Icon} size={12} strokeWidth={1.75} className="shrink-0" />
        <span className="font-medium">{draft ? "Context for this prompt" : "Context used"}</span>
        <span className="truncate tabular-nums opacity-80">
          {items.length
            ? `${items.length} item${items.length === 1 ? "" : "s"} · ${formatTokens(items.reduce((n, i) => n + i.tokens, 0))} tokens`
            : built.building
              ? "indexing the project…"
              : "nothing relevant found"}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="maurf-collapsible-content">
        <div className="mt-1 overflow-hidden rounded-md border border-border/60 bg-card/40">
          <div className="max-h-52 overflow-y-auto py-0.5">
            {ranking ? (
              <RankingList built={built} />
            ) : (
              items.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  pinned={pinned.includes(item.id)}
                  onPin={() => togglePin(sessionId, item.id)}
                  onRemove={() => remove(sessionId, { id: item.id, label: labelOf(item) })}
                />
              ))
            )}
            {!ranking && items.length === 0 ? (
              <p className="px-2 py-1.5 text-muted-foreground">
                Mention a file or symbol with @ to add it yourself.
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/50 px-2 py-1 text-[10.5px] text-muted-foreground">
            {removed.map((r) => (
              <button
                key={r.id}
                type="button"
                title="Allow it again"
                onClick={() => restore(sessionId, r.id)}
                className="max-w-40 cursor-pointer truncate rounded outline-none line-through hover:text-foreground hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {r.label}
              </button>
            ))}
            <span className="flex-1" />
            <button
              type="button"
              aria-pressed={ranking}
              onClick={() => setRanking(!ranking)}
              className="cursor-pointer rounded outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground"
            >
              {ranking ? "Show items" : "Why these?"}
            </button>
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

const ORIGIN: Partial<Record<ContextItem["origin"], string>> = {
  attached: "attached",
  mention: "mentioned",
  memory: "memory",
};

function ItemRow({
  item,
  pinned,
  onPin,
  onRemove,
}: {
  item: ContextItem;
  pinned: boolean;
  onPin: () => void;
  onRemove: () => void;
}) {
  const label = labelOf(item);
  const file = item.rel.split("/").pop() ?? "";
  const details = [
    item.rel && `${item.rel}:${item.start}-${item.end}`,
    item.why,
    item.form !== "full" && `${item.form} shown`,
  ].filter(Boolean);
  // Attachments are managed by their chips.
  const fixed = item.origin === "attached";
  return (
    <div className="group flex h-6 items-center gap-1.5 pr-1 pl-2 hover:bg-accent/50">
      {item.rel ? (
        <FileIcon name={file} className="size-3.5 shrink-0" />
      ) : (
        <HugeiconsIcon
          icon={item.origin === "memory" ? BrainIcon : Layers01Icon}
          size={13}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
      )}
      <button
        type="button"
        title={details.join("\n")}
        disabled={!item.path}
        onClick={() => useChatStore.getState().live.openFileAt(item.path, item.start)}
        className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-1.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
      >
        <span className="shrink-0 truncate font-medium text-foreground">{label}</span>
        <span className="truncate text-[10.5px] text-muted-foreground">
          {item.symbol && item.rel ? `${file}:${item.start}` : item.rel.split("/").slice(0, -1).join("/")}
          {ORIGIN[item.origin] ? ` ${ORIGIN[item.origin]}` : ""}
          {item.form === "full" ? "" : ` · ${item.form}`}
        </span>
      </button>
      <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">
        {formatTokens(item.tokens)}
      </span>
      {fixed ? null : (
        <>
          <RowButton label={pinned ? `Unpin ${label}` : `Pin ${label}: send it every time`} pressed={pinned} onClick={onPin}>
            <HugeiconsIcon icon={PinIcon} size={11} strokeWidth={1.9} />
          </RowButton>
          <RowButton label={`Remove ${label} from this chat's context`} onClick={onRemove}>
            <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={1.9} />
          </RowButton>
        </>
      )}
    </div>
  );
}

function RowButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "grid size-5 shrink-0 cursor-pointer place-items-center rounded outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        pressed ? "text-brand-strong" : "text-muted-foreground/70",
      )}
    >
      {children}
    </button>
  );
}

/** Every candidate with its score, and why it was or was not used. */
function RankingList({ built }: { built: BuiltContext }) {
  return (
    <div className="flex flex-col gap-1.5 px-2 py-1">
      <p className="text-[10.5px] text-muted-foreground tabular-nums">
        {formatTokens(built.tokens)} of {formatTokens(built.budget)} tokens for context · picked in{" "}
        {built.ms.toFixed(0)} ms
      </p>
      {built.ranking.map((t) => (
        <div key={t.id} className="min-w-0">
          <div className="flex items-baseline gap-1.5">
            <span className="w-7 shrink-0 font-mono text-[10.5px] tabular-nums">{t.score.toFixed(2)}</span>
            <span className="min-w-0 flex-1 truncate" title={t.id}>
              {t.id}
            </span>
            <span
              className={cn(
                "shrink-0 text-[10.5px]",
                t.outcome === "used" ? "text-brand-strong" : "text-muted-foreground",
              )}
            >
              {t.outcome}
            </span>
          </div>
          <p className="pl-8.5 text-[10.5px] leading-snug text-muted-foreground">
            {t.reasons.map((r) => `${r.note} (+${r.value.toFixed(2)})`).join(", ")}
          </p>
        </div>
      ))}
    </div>
  );
}
