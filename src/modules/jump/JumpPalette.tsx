import { Folder01Icon, GitBranchIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { ScrollArea } from "@/components/ui/scroll-area";
import { IS_MAC } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { agentTerminalApi } from "@/modules/agent-terminal/lib/api";
import { sessionStatus } from "@/modules/agent-terminal/lib/status";
import {
  liveAgentFor,
  selectAgentSession,
  useAgentTerminalStore,
} from "@/modules/agent-terminal/store";
import { AgentIcon } from "@/modules/agents/lib/agentIcon";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { segments } from "@/modules/command-palette/lib/quickOpen";
import { SpaceAvatar } from "@/modules/spaces/SpaceAvatar";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { type Tab, TabIcon } from "@/modules/tabs";
import { selectTabAgentStatus } from "@/modules/tabs/lib/tabAgentStatus";
import {
  leafIds,
  ptyIdForLeaf,
  useAgentActivityStore,
} from "@/modules/terminal";
import { type JumpRanked, type JumpWorktree, jumpApi } from "./lib/api";
import {
  type Attention,
  type JumpEntry,
  type JumpIcon,
  type JumpInput,
  type JumpSection,
  type JumpTarget,
  jumpEntries,
} from "./lib/entries";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tabs: Tab[];
  activeTabId: number;
  /** When each tab was last active (ms). */
  lastActive: ReadonlyMap<number, number>;
  recentFolders: string[];
  home: string | null;
  jumpToTab: (tabId: number) => void;
  openSpace: (spaceId: string) => void;
  /** Opens a terminal in `path`, inside `spaceId` when given. */
  openFolder: (path: string, spaceId: string | null) => void;
};

const SESSION_DIGITS = 6;
const SECTIONS: Record<"empty" | "typed", JumpSection[]> = {
  empty: ["sessions", "workspaces"],
  typed: ["tabs", "agents", "workspaces"],
};
const HEADINGS: Record<JumpSection, string> = {
  sessions: "Recent sessions",
  workspaces: "Workspaces",
  tabs: "Tabs",
  agents: "AI panel agents",
};
/** Rows per section before "more": short previews when several sections match. */
const EMPTY_CAP: Record<JumpSection, number> = {
  sessions: SESSION_DIGITS,
  workspaces: 8,
  tabs: 0,
  agents: 0,
};
const PREVIEW_CAP = 5;
const SINGLE_CAP = 50;
const MORE_STEP = 20;

type PanelRow = JumpInput["panel"][number];

function terminalAttention(tabs: readonly Tab[]): Map<number, Attention> {
  const activity = useAgentActivityStore.getState();
  const out = new Map<number, Attention>();
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    const ptyIds = leafIds(tab.paneTree).flatMap((leaf) => {
      const id = ptyIdForLeaf(leaf);
      return id === null ? [] : [id];
    });
    out.set(tab.id, selectTabAgentStatus(activity, ptyIds).state);
  }
  return out;
}

const within = (cwd: string, root: string) =>
  cwd === root || cwd.startsWith(`${root}/`) || cwd.startsWith(`${root}\\`);

/**
 * Jump anywhere: every tab in every space, the spaces themselves (local or
 * WSL), the git worktrees of their repositories, recent folders and the AI
 * panel's CLI agents, in one search. Candidates are built here; the backend
 * ranks them (`modules/jump`).
 */
export default function JumpPalette({
  open,
  onOpenChange,
  tabs,
  activeTabId,
  lastActive,
  recentFolders,
  home,
  jumpToTab,
  openSpace,
  openFolder,
}: Props) {
  const spaces = useSpaces((s) => s.spaces);
  const activeSpaceId = useSpaces((s) => s.activeId);
  const [query, setQuery] = useState("");
  const [value, setValue] = useState("");
  const [attention, setAttention] = useState<Map<number, Attention> | null>(
    null,
  );
  const [panel, setPanel] = useState<PanelRow[]>([]);
  const [worktrees, setWorktrees] = useState<JumpWorktree[]>([]);
  const [ranked, setRanked] = useState<JumpRanked[]>([]);
  /** A ranking for the current query is on its way. */
  const [pending, setPending] = useState(true);
  const [more, setMore] = useState<Partial<Record<JumpSection, number>>>({});
  const typed = query.trim().length > 0;

  // Agent states are read once per opening, so rows do not move under the
  // cursor; the session list waits for the AI panel's sessions for the same reason.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a snapshot of tabs and spaces taken when the palette opens.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setAttention(null);
    setRanked([]);
    setPending(true);
    let current = true;
    const snapshot = terminalAttention(tabs);
    agentTerminalApi
      .list()
      .then((records) => {
        const live = useAgentTerminalStore.getState().live;
        return records.map((record) => ({
          record,
          status: sessionStatus(record, liveAgentFor(record, live)),
        }));
      })
      .catch(() => [])
      .then((rows) => {
        if (!current) return;
        setPanel(rows);
        setAttention(snapshot);
      });
    const roots = spaces.flatMap((s) =>
      s.root ? [{ root: s.root, workspace: s.env }] : [],
    );
    jumpApi.worktrees(roots).then(
      (found) => current && setWorktrees(found),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [open]);

  const entries = useMemo(
    () =>
      attention
        ? jumpEntries(
            {
              tabs,
              activeTabId,
              activeSpaceId,
              spaces,
              lastActive,
              tabAttention: (tab) => attention.get(tab.id) ?? null,
              panel,
              worktrees,
              recentFolders,
              home,
            },
            typed,
          )
        : [],
    [
      attention,
      tabs,
      activeTabId,
      activeSpaceId,
      spaces,
      lastActive,
      panel,
      worktrees,
      recentFolders,
      home,
      typed,
    ],
  );

  // A slower answer for an older query never replaces a newer one.
  const asked = useRef(0);
  useEffect(() => {
    if (!open || !attention) return;
    const id = ++asked.current;
    const candidates = entries.map(({ key, title, detail, weight }) => ({
      key,
      title,
      detail,
      weight,
    }));
    setPending(true);
    jumpApi.rank(query, candidates).then(
      (result) => {
        if (id !== asked.current) return;
        setRanked(result);
        setPending(false);
      },
      (error) => {
        if (id === asked.current) setPending(false);
        console.error("[maurf] jump ranking failed:", error);
      },
    );
  }, [open, attention, query, entries]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new query collapses the expanded sections.
  useEffect(() => setMore({}), [query]);

  const byKey = useMemo(
    () => new Map(entries.map((e) => [e.key, e])),
    [entries],
  );
  const sections = useMemo(() => {
    const order = SECTIONS[typed ? "typed" : "empty"];
    const rows = new Map<
      JumpSection,
      { entry: JumpEntry; indices: number[] }[]
    >(order.map((s) => [s, []]));
    for (const hit of ranked) {
      const entry = byKey.get(hit.key);
      if (entry)
        rows.get(entry.section)?.push({ entry, indices: hit.titleIndices });
    }
    const filled = order.filter((s) => (rows.get(s)?.length ?? 0) > 0);
    return filled.map((section) => {
      const all = rows.get(section) ?? [];
      const base = typed
        ? filled.length > 1
          ? PREVIEW_CAP
          : SINGLE_CAP
        : EMPTY_CAP[section];
      const shown = base + (more[section] ?? 0);
      return {
        section,
        rows: all.slice(0, shown),
        hidden: Math.max(0, all.length - shown),
      };
    });
  }, [ranked, byKey, typed, more]);

  const firstKey = sections[0]?.rows[0]?.entry.key ?? "";
  useEffect(() => setValue(firstKey), [firstKey]);

  const go = (target: JumpTarget) => {
    switch (target.kind) {
      case "tab":
        return jumpToTab(target.tabId);
      case "space":
        return openSpace(target.spaceId);
      case "folder": {
        // An open terminal there beats a second one.
        const there = tabs.find(
          (t) => t.kind === "terminal" && t.cwd && within(t.cwd, target.path),
        );
        return there
          ? jumpToTab(there.id)
          : openFolder(target.path, target.spaceId);
      }
      case "agent":
        useChatStore.setState({
          panelOpen: true,
          aiView: "cli",
          mini: { open: false },
        });
        return selectAgentSession(target.sessionId);
    }
  };
  const run = (entry: JumpEntry) => {
    onOpenChange(false);
    window.setTimeout(() => go(entry.target), 0);
  };

  const sessionRows = !typed
    ? (sections.find((s) => s.section === "sessions")?.rows ?? [])
    : [];
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (
      typed ||
      event.shiftKey ||
      event.altKey ||
      !(IS_MAC ? event.metaKey : event.ctrlKey)
    )
      return;
    const digit = Number(event.key);
    const row =
      Number.isInteger(digit) && digit >= 1 && digit <= SESSION_DIGITS
        ? sessionRows[digit - 1]
        : undefined;
    if (!row) return;
    event.preventDefault();
    run(row.entry);
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Jump to workspace, tab or agent"
      description="Search every tab, space, worktree and agent session."
      className="top-1/2 w-[min(680px,calc(100vw-32px))] -translate-y-1/2"
    >
      <Command
        shouldFilter={false}
        loop
        value={value}
        onValueChange={setValue}
        onKeyDown={onKeyDown}
      >
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder="Jump to a tab, space, worktree or agent…"
          autoFocus
        />
        <ScrollArea className="max-h-[440px]">
          <CommandList className="max-h-none overflow-visible pr-3">
            {!pending && sections.length === 0 ? (
              <CommandItem
                value="status:none"
                disabled
                className="text-[12.5px] text-muted-foreground"
              >
                {typed
                  ? "No matches"
                  : "Type to search tabs, spaces, worktrees and agents"}
              </CommandItem>
            ) : null}
            {sections.map(({ section, rows, hidden }) => (
              <CommandGroup
                key={section}
                heading={
                  typed || section !== "workspaces"
                    ? HEADINGS[section]
                    : "Recent workspaces"
                }
              >
                {rows.map(({ entry, indices }, index) => (
                  <Row
                    key={entry.key}
                    entry={entry}
                    indices={indices}
                    digit={
                      section === "sessions" && index < SESSION_DIGITS
                        ? index + 1
                        : null
                    }
                    onRun={() => run(entry)}
                  />
                ))}
                {hidden > 0 ? (
                  <CommandItem
                    value={`more:${section}`}
                    onSelect={() =>
                      setMore((m) => ({
                        ...m,
                        [section]: (m[section] ?? 0) + MORE_STEP,
                      }))
                    }
                    className="h-8 text-[12px] text-muted-foreground"
                  >
                    {hidden} more
                  </CommandItem>
                ) : null}
              </CommandGroup>
            ))}
          </CommandList>
        </ScrollArea>
        <div className="flex h-8 shrink-0 items-center gap-4 border-t border-border/50 px-4 text-[11px] text-muted-foreground">
          <Hint keys="↑↓" label="navigate" />
          <Hint keys="↵" label="jump" />
          {!typed && sessionRows.length > 0 ? (
            <Hint keys={IS_MAC ? "⌘1–6" : "Ctrl+1–6"} label="recent session" />
          ) : null}
        </div>
      </Command>
    </CommandDialog>
  );
}

function Row({
  entry,
  indices,
  digit,
  onRun,
}: {
  entry: JumpEntry;
  indices: number[];
  digit: number | null;
  onRun: () => void;
}) {
  const title = useMemo(() => {
    const chars = Array.from(entry.title);
    let at = 0;
    return segments(chars, new Set(indices), 0, chars.length).map((part) => {
      const start = at;
      at += Array.from(part.text).length;
      return { ...part, start };
    });
  }, [entry.title, indices]);
  return (
    <CommandItem
      value={entry.key}
      onSelect={onRun}
      className="h-9 gap-2.5 py-0 text-[12.5px]"
    >
      <EntryIcon icon={entry.icon} />
      <span className="max-w-[55%] shrink-0 truncate">
        {title.map((part) => (
          <span
            key={part.start}
            className={
              part.hit ? "font-semibold text-foreground" : "text-foreground/85"
            }
          >
            {part.text}
          </span>
        ))}
      </span>
      {/* Long locations lose their start, so the folder and file stay visible. */}
      <span className="min-w-0 flex-1 truncate text-left text-[11px] font-normal text-muted-foreground [direction:rtl]">
        <bdi dir="ltr">{entry.location}</bdi>
      </span>
      {entry.statusLabel ? (
        <StatusDot attention={entry.attention} label={entry.statusLabel} />
      ) : null}
      {entry.lastActive !== null ? (
        <span className="shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground">
          {ago(entry.lastActive)}
        </span>
      ) : null}
      {digit !== null ? (
        <CommandShortcut className="font-mono tracking-normal">
          {IS_MAC ? `⌘${digit}` : `Ctrl+${digit}`}
        </CommandShortcut>
      ) : null}
    </CommandItem>
  );
}

function EntryIcon({ icon }: { icon: JumpIcon }) {
  switch (icon.kind) {
    case "tab":
      return <TabIcon tab={icon.tab} />;
    case "space":
      return (
        <SpaceAvatar
          space={icon.space}
          className="size-4 rounded-[4px] text-[9px]"
        />
      );
    case "agent":
      return (
        <AgentIcon
          agent={icon.agent}
          size={14}
          className="shrink-0 text-muted-foreground"
        />
      );
    case "folder":
      return (
        <HugeiconsIcon
          icon={icon.worktree ? GitBranchIcon : Folder01Icon}
          size={14}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
      );
  }
}

const DOT: Record<NonNullable<Attention>, string> = {
  attention: "bg-attention maurf-attention-pulse",
  working: "bg-brand-strong",
  finished: "bg-success",
  idle: "bg-muted-foreground/50",
};

function StatusDot({
  attention,
  label,
}: {
  attention: Attention;
  label: string;
}) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-[11px] font-normal text-muted-foreground">
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", DOT[attention ?? "idle"])}
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px]">
        {keys}
      </kbd>
      {label}
    </span>
  );
}

/** "now", "5m", "3h", "2d". */
function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}
