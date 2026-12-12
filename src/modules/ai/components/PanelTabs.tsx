import {
  ArrowUpRight01Icon,
  BrainIcon,
  BubbleChatIcon,
  Cancel01Icon,
  ComputerTerminal01Icon,
  Settings01Icon,
  TaskDaily01Icon,
  WorkHistoryIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useEffect, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { cliActivity, useAgentTerminalStore } from "@/modules/agent-terminal";
import { type AiView, useChatStore } from "../store/chatStore";
import { isTaskActive, useTaskStore } from "../store/taskStore";
import { ChromeButton, PanelDivider } from "./PanelChrome";

type TabId = "chat" | "cli" | "tasks" | "history" | "memory";

const TABS: {
  id: TabId;
  label: string;
  hint: string;
  icon: IconSvgElement;
  /** Icon tint and underline while active. */
  tint: string;
  bar: string;
}[] = [
  {
    id: "chat",
    label: "Chat",
    hint: "Chat with Maurf",
    icon: BubbleChatIcon,
    tint: "text-tab-chat",
    bar: "after:bg-tab-chat",
  },
  {
    id: "cli",
    label: "CLI Agents",
    hint: "CLI Agents: run Claude Code, Codex and other agent CLIs here",
    icon: ComputerTerminal01Icon,
    tint: "text-cli",
    bar: "after:bg-cli",
  },
  {
    id: "tasks",
    label: "Tasks",
    hint: "Tasks: Maurf's running and background agents, plans and specialists",
    icon: TaskDaily01Icon,
    tint: "text-tab-tasks",
    bar: "after:bg-tab-tasks",
  },
  {
    id: "history",
    label: "History",
    hint: "History: past chats and agent actions",
    icon: WorkHistoryIcon,
    tint: "text-tab-history",
    bar: "after:bg-tab-history",
  },
  {
    id: "memory",
    label: "Memory",
    hint: "Memory: what Maurf remembers, team instructions and shared chats",
    icon: BrainIcon,
    tint: "text-tab-memory",
    bar: "after:bg-tab-memory",
  },
];

const SEEN_KEY = "maurf.cliAgents.seen";

/** Below 24rem the bar tightens: smaller controls, badges on the CLI pill's corner. */
const NARROW_CONTROL = "@max-[24rem]/tabs:min-w-6 @max-[24rem]/tabs:px-1";
const CORNER =
  "@max-[24rem]/tabs:absolute @max-[24rem]/tabs:-top-1.5 @max-[24rem]/tabs:-right-2 @max-[24rem]/tabs:h-3.5 @max-[24rem]/tabs:ring-2 @max-[24rem]/tabs:ring-background";

function readSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

/**
 * The AI panel's tab bar: Chat, CLI Agents, Tasks, History and Memory, then
 * AI settings, pop-out and close. CLI Agents always shows its name; the other
 * tabs fold to icons in a narrow panel.
 */
export function PanelTabs({ view }: { view: AiView }) {
  const setView = useChatStore((s) => s.setAiView);
  const openMini = useChatStore((s) => s.openMini);
  const closePanel = useChatStore((s) => s.closePanel);
  const [seen, setSeen] = useState(readSeen);
  useEffect(() => {
    if (view !== "cli" || seen) return;
    setSeen(true);
    try {
      localStorage.setItem(SEEN_KEY, "1");
    } catch {
      // storage may fail in private mode
    }
  }, [view, seen]);

  // Arrow keys move along the tabs, as in any tab list.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const at = TABS.findIndex((t) => t.id === view);
    const next =
      TABS[(at + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    e.preventDefault();
    setView(next.id);
    e.currentTarget
      .querySelector<HTMLElement>(`[data-tab="${next.id}"]`)
      ?.focus();
  };

  return (
    <div className="@container/tabs flex h-10 shrink-0 items-stretch border-b border-border px-1 @max-[24rem]/tabs:px-0.5">
      <div
        role="tablist"
        aria-label="AI panel"
        onKeyDown={onKeyDown}
        className="flex min-w-0 flex-1 items-stretch gap-0.5"
      >
        {TABS.map((tab) => (
          <Tab
            key={tab.id}
            tab={tab}
            active={view === tab.id}
            isNew={tab.id === "cli" && !seen}
            onSelect={() => setView(tab.id)}
          />
        ))}
      </div>
      <div className="flex shrink-0 items-center">
        <PanelDivider className="@max-[24rem]/tabs:mx-0.5" />
        <ChromeButton
          className={NARROW_CONTROL}
          label={
            view === "settings"
              ? "Back to chat"
              : "AI settings: models, API keys and agents"
          }
          pressed={view === "settings"}
          onClick={() => setView(view === "settings" ? "chat" : "settings")}
        >
          <HugeiconsIcon icon={Settings01Icon} size={14} strokeWidth={1.75} />
          <span className="-ml-0.5 text-[9.5px] font-bold tracking-wide @max-[24rem]/tabs:hidden">
            AI
          </span>
        </ChromeButton>
        <ChromeButton
          className={NARROW_CONTROL}
          label="Pop out to a floating window"
          onClick={openMini}
        >
          <HugeiconsIcon
            icon={ArrowUpRight01Icon}
            size={14}
            strokeWidth={1.75}
          />
        </ChromeButton>
        <ChromeButton
          className={NARROW_CONTROL}
          label="Close AI panel"
          onClick={closePanel}
        >
          <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.75} />
        </ChromeButton>
      </div>
    </div>
  );
}

function Tab({
  tab,
  active,
  isNew,
  onSelect,
}: {
  tab: (typeof TABS)[number];
  active: boolean;
  isNew: boolean;
  onSelect: () => void;
}) {
  const cli = tab.id === "cli";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          role="tab"
          data-tab={tab.id}
          aria-selected={active}
          tabIndex={active ? 0 : -1}
          onClick={onSelect}
          className={cn(
            "group relative flex shrink-0 cursor-pointer items-center outline-none",
            // The underline: thin, in the tab's own colour.
            "after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:rounded-full after:transition-opacity after:duration-[var(--dur-fast)]",
            active ? cn(tab.bar, "after:opacity-100") : "after:opacity-0",
            "px-0.5 @max-[24rem]/tabs:px-0",
          )}
        >
          <span
            className={cn(
              "relative flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[12px] transition-colors duration-[var(--dur-fast)] group-focus-visible:ring-2 group-focus-visible:ring-ring @max-[24rem]/tabs:px-1",
              cli
                ? cn(
                    "font-medium text-cli ring-1 ring-inset",
                    active
                      ? "bg-cli/16 ring-cli/40"
                      : "bg-cli/8 ring-cli/25 group-hover:bg-cli/14",
                  )
                : active
                  ? "font-medium text-foreground"
                  : "text-muted-foreground group-hover:bg-accent group-hover:text-foreground",
            )}
          >
            <HugeiconsIcon
              icon={tab.icon}
              size={14}
              strokeWidth={1.75}
              className={cn("shrink-0", (active || cli) && tab.tint)}
            />
            <span
              className={cn(!cli && "sr-only @min-[31rem]/tabs:not-sr-only")}
            >
              {tab.label}
            </span>
            {cli ? <CliBadge isNew={isNew} /> : null}
            {tab.id === "tasks" ? <TasksBadge /> : null}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tab.hint}</TooltipContent>
    </Tooltip>
  );
}

/** Running CLI sessions (amber while one waits for the user), else "New" until first opened. */
function CliBadge({ isNew }: { isNew: boolean }) {
  const activity = useAgentTerminalStore(cliActivity);
  const running = Math.floor(activity / 1000);
  const waiting = activity % 1000;
  if (running > 0)
    return (
      <span
        className={cn(
          "flex h-4 items-center gap-1 rounded-full tabular-nums @max-[24rem]/tabs:bg-background @max-[24rem]/tabs:px-1 @max-[24rem]/tabs:text-[10px]",
          CORNER,
        )}
      >
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            waiting
              ? "bg-state-waiting maurf-attention-pulse"
              : "bg-cli animate-pulse",
          )}
        />
        <span className="text-[11px]">{running}</span>
        <span className="sr-only">
          {` session${running === 1 ? "" : "s"} running${waiting ? `, ${waiting} waiting for you` : ""}`}
        </span>
      </span>
    );
  if (!isNew) return null;
  return (
    <span
      className={cn(
        "flex h-3.5 items-center rounded-full bg-cli px-1 text-[9px] leading-none font-semibold tracking-wide text-on-mode uppercase",
        CORNER,
      )}
    >
      New
    </span>
  );
}

/** Maurf tasks at work across chats; amber while one waits for approval. */
function TasksBadge() {
  const counts = useTaskStore((s) => {
    let active = 0;
    let waiting = 0;
    for (const t of Object.values(s.bySession)) {
      if (!isTaskActive(t)) continue;
      active += 1;
      if (t.state === "awaiting-approval") waiting += 1;
    }
    return active * 1000 + waiting;
  });
  const active = Math.floor(counts / 1000);
  if (!active) return null;
  const waiting = counts % 1000 > 0;
  return (
    <span
      className={cn(
        "flex h-4 min-w-4 items-center justify-center gap-0.5 rounded-full px-1 text-[10px] font-medium tabular-nums",
        waiting
          ? "bg-state-waiting/15 text-state-waiting"
          : "bg-tab-tasks/15 text-tab-tasks",
      )}
    >
      {waiting ? (
        <span
          aria-hidden
          className="size-1 rounded-full bg-state-waiting maurf-attention-pulse"
        />
      ) : null}
      {active}
      <span className="sr-only">{` running${waiting ? ", waiting for your approval" : ""}`}</span>
    </span>
  );
}
