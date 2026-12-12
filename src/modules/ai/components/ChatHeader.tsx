import {
  Add01Icon,
  ArrowDown01Icon,
  PencilEdit02Icon,
  WorkHistoryIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  formatCost,
  formatTokens,
  type Group,
  onUsageRecorded,
  type Spend,
  usageApi,
} from "../lib/usage";
import { useChatStore } from "../store/chatStore";
import { SessionRow } from "./AiMiniWindow";
import { ChromeButton, PanelDivider } from "./PanelChrome";

const RECENT = 8;

/**
 * The Chat tab's one row: which chat this is (switch, rename, start a new
 * one), then what today cost and where to add models.
 */
export function ChatHeader({ hasComposer }: { hasComposer: boolean }) {
  const newSession = useChatStore((s) => s.newSession);
  const openAiSettings = useChatStore((s) => s.openAiSettings);
  return (
    <div className="@container/chathead flex h-10 shrink-0 items-center gap-0.5 border-b border-border/60 px-1.5">
      <ChatTitle />
      <ChromeButton label="New chat" onClick={() => newSession()}>
        <HugeiconsIcon icon={Add01Icon} size={14} strokeWidth={2} />
      </ChromeButton>
      <span className="min-w-1 flex-1" />
      <PanelDivider />
      {hasComposer ? <CostPill /> : null}
      <ChromeButton
        label="Add models: API keys and providers"
        emphasized={!hasComposer}
        onClick={() => openAiSettings()}
        className={hasComposer ? "text-foreground/85" : undefined}
      >
        <HugeiconsIcon icon={Add01Icon} size={14} strokeWidth={2} />
        {/* Icon-only in a narrow panel; the tooltip carries the label. */}
        <span
          className={cn(
            "text-[12px] font-medium",
            hasComposer
              ? "hidden @min-[27rem]/chathead:inline"
              : "hidden @min-[18rem]/chathead:inline",
          )}
        >
          Add models
        </span>
      </ChromeButton>
    </div>
  );
}

/** The chat's name: click for recent chats, the pencil renames it. */
function ChatTitle() {
  const sessions = useChatStore((s) => s.sessions);
  const activeId = useChatStore((s) => s.activeSessionId);
  const switchSession = useChatStore((s) => s.switchSession);
  const deleteSession = useChatStore((s) => s.deleteSession);
  const renameSession = useChatStore((s) => s.renameSession);
  const newSession = useChatStore((s) => s.newSession);
  const setView = useChatStore((s) => s.setAiView);
  const [editing, setEditing] = useState(false);
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const title = active?.title || "New chat";

  if (!active)
    return (
      <span className="min-w-0 flex-1 truncate px-1.5 text-[12.5px] font-medium">
        New chat
      </span>
    );

  if (editing)
    return (
      <RenameField
        initial={active.title === "New chat" ? "" : active.title}
        onDone={(next) => {
          setEditing(false);
          const name = next?.trim();
          if (name && name !== active.title) renameSession(active.id, name);
        }}
      />
    );

  const recent = [...sessions]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, RECENT);
  return (
    <div className="group/title flex min-w-0 shrink items-center">
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Chat: ${title}. Switch chat`}
                className="flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[12.5px] font-medium outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent"
              >
                <span className="truncate">{title}</span>
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  size={11}
                  strokeWidth={2}
                  className="shrink-0 opacity-60"
                />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-80">
            {title}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuItem
            onSelect={() => newSession()}
            className="gap-2 text-xs"
          >
            <HugeiconsIcon icon={Add01Icon} size={12} strokeWidth={1.75} />
            New chat
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
            Recent chats
          </DropdownMenuLabel>
          {recent.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              active={s.id === activeId}
              onSelect={() => switchSession(s.id)}
              onDelete={() => deleteSession(s.id)}
            />
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => setView("history")}
            className="gap-2 text-xs text-muted-foreground"
          >
            <HugeiconsIcon
              icon={WorkHistoryIcon}
              size={12}
              strokeWidth={1.75}
            />
            All chats in History
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ChromeButton
        label="Rename chat"
        onClick={() => setEditing(true)}
        className="min-w-6 px-1 opacity-60 group-hover/title:opacity-100 focus-visible:opacity-100"
      >
        <HugeiconsIcon icon={PencilEdit02Icon} size={13} strokeWidth={1.75} />
      </ChromeButton>
    </div>
  );
}

/** Enter or leaving the field saves; Escape keeps the old name. */
function RenameField({
  initial,
  onDone,
}: {
  initial: string;
  onDone: (title: string | null) => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (title: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(title);
  };
  return (
    <input
      // biome-ignore lint/a11y/noAutofocus: opened by the Rename button, so focus belongs here
      autoFocus
      aria-label="Chat name"
      value={value}
      maxLength={120}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        if (e.key === "Escape") finish(null);
      }}
      className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-[12.5px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
    />
  );
}

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Today's spend, or the budget nearest its limit here; opens the usage dashboard. */
function CostPill() {
  const [spend, setSpend] = useState<Spend | null>(null);
  const [models, setModels] = useState<Group[] | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      usageApi
        .spend(useChatStore.getState().live.getWorkspaceRoot())
        .then(setSpend, () => {});
    load();
    const off = onUsageRecorded(() => {
      clearTimeout(timer);
      timer = setTimeout(load, 500);
      setModels(null);
    });
    // A new day, or another project opened.
    const every = setInterval(load, 60_000);
    return () => {
      off();
      clearTimeout(timer);
      clearInterval(every);
    };
  }, []);

  if (!spend) return null;
  const closest = spend.budgets
    .map((b) => ({ ...b, share: b.spent / b.budget.limit }))
    .sort((a, b) => b.share - a.share)[0];
  const share = closest?.share ?? 0;
  const lines = [
    `Today ${formatCost(spend.today)} · this month ${formatCost(spend.month)}`,
    closest
      ? `${closest.budget.period === "day" ? "Daily" : "Monthly"} limit ${formatCost(closest.budget.limit)}: ${Math.round(share * 100)}% used`
      : "No budget set",
    spend.unpricedToday > 0
      ? `${spend.unpricedToday} request${spend.unpricedToday === 1 ? "" : "s"} today with an unknown price`
      : null,
  ].filter((l): l is string => !!l);

  // Tokens and cost per model, read when the tooltip opens.
  const loadModels = (open: boolean) => {
    if (!open || models) return;
    usageApi
      .summary({ from: startOfToday(), to: Date.now(), bucket: "day" })
      .then(
        (s) => setModels(s.byModel),
        () => setModels([]),
      );
  };

  return (
    <Tooltip onOpenChange={loadModels}>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => useChatStore.getState().openUsage()}
          aria-label={`Usage and costs. ${lines.join(". ")}`}
          className={cn(
            "mr-0.5 flex h-6 shrink-0 cursor-pointer items-center rounded-full border border-border/80 px-2 text-[11px] tabular-nums outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
            share >= 1
              ? "border-destructive/40 text-destructive"
              : share >= 0.8
                ? "border-state-waiting/40 text-state-waiting"
                : "text-muted-foreground hover:text-foreground",
          )}
        >
          {closest
            ? `${formatCost(closest.spent)} / ${formatCost(closest.budget.limit)}`
            : formatCost(spend.today)}
          <span className="hidden @min-[22rem]/chathead:inline">
            &nbsp;{closest?.budget.period === "month" ? "this month" : "today"}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex max-w-80 flex-col gap-0.5">
        {lines.map((l) => (
          <span key={l}>{l}</span>
        ))}
        {models === null ? (
          <span className="opacity-70">Loading models…</span>
        ) : models.length > 0 ? (
          <span className="mt-1 flex flex-col gap-0.5 border-t border-current/15 pt-1">
            {models.slice(0, 6).map((m) => (
              <span
                key={`${m.provider}:${m.key}`}
                className="flex justify-between gap-3 tabular-nums"
              >
                <span className="truncate">{m.key}</span>
                <span className="shrink-0 opacity-80">
                  {formatTokens(m.input + m.output)} tokens ·{" "}
                  {formatCost(m.cost)}
                </span>
              </span>
            ))}
          </span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
