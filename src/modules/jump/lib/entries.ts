import { homeRelativePath } from "@/lib/homeRelativePath";
import type { AgentSessionRecord } from "@/modules/agent-terminal/lib/api";
import type {
  SessionStatusView,
  StatusTone,
} from "@/modules/agent-terminal/lib/status";
import { displayAgent } from "@/modules/agents/lib/format";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
import { labelFor } from "@/modules/tabs/lib/tabLabel";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import type { AgentTabStatus } from "@/modules/terminal/lib/agentActivity";
import type { JumpCandidate, JumpWorktree } from "./api";

export type Attention = AgentTabStatus["state"];

export type JumpTarget =
  | { kind: "tab"; tabId: number }
  | { kind: "space"; spaceId: string }
  /** A worktree or recent folder; opened in `spaceId` when it came from one. */
  | { kind: "folder"; path: string; spaceId: string | null }
  | { kind: "agent"; sessionId: string };

export type JumpSection = "sessions" | "workspaces" | "tabs" | "agents";

export type JumpIcon =
  | { kind: "tab"; tab: Tab }
  | { kind: "space"; space: SpaceMeta }
  | { kind: "agent"; agent: string }
  | { kind: "folder"; worktree: boolean };

export type JumpEntry = JumpCandidate & {
  section: JumpSection;
  /** Where it is, shown beside the title. */
  location: string;
  attention: Attention;
  /** The AI panel's own words for a CLI agent's state. */
  statusLabel: string | null;
  lastActive: number | null;
  target: JumpTarget;
  icon: JumpIcon;
};

export type JumpInput = {
  tabs: readonly Tab[];
  activeTabId: number;
  activeSpaceId: string | null;
  spaces: readonly SpaceMeta[];
  /** When each tab was last the active one (ms). */
  lastActive: ReadonlyMap<number, number>;
  tabAttention: (tab: Tab) => Attention;
  panel: readonly { record: AgentSessionRecord; status: SessionStatusView }[];
  worktrees: readonly JumpWorktree[];
  recentFolders: readonly string[];
  home: string | null;
};

/** Above any millisecond timestamp: a tier always outranks recency. */
const TIER = 1e13;

const tier = (attention: Attention) =>
  attention === "attention"
    ? 4
    : attention === "working"
      ? 3
      : attention === "finished"
        ? 2
        : 1;

const TONE_ATTENTION: Record<StatusTone, Attention> = {
  attention: "attention",
  busy: "working",
  ok: "finished",
  danger: "finished",
  muted: null,
};

/** Matched but never shown, so "terminal" or "diff" finds those tabs. */
const KIND_WORDS: Record<Tab["kind"], string> = {
  terminal: "terminal shell",
  editor: "editor file",
  markdown: "markdown file",
  preview: "preview browser web",
  "ai-diff": "diff ai changes",
  "git-diff": "diff git changes",
  "git-history": "git history log",
  "git-commit-file": "diff git commit",
  compare: "compare models",
  mission: "mission control agents",
  embedded: "firmware embedded serial",
};

function tabPlace(tab: Tab): string {
  switch (tab.kind) {
    case "terminal":
      return tab.cwd ?? "";
    case "editor":
    case "markdown":
      return tab.path;
    case "preview":
      return tab.url;
    default:
      return "";
  }
}

const trimSlash = (path: string) => path.replace(/[\\/]+$/, "") || path;
const baseName = (path: string) => trimSlash(path).split(/[\\/]/).pop() || path;
const hostOf = (space: SpaceMeta | undefined) =>
  space?.env.kind === "wsl" ? `WSL ${space.env.distro}` : "";
const joined = (...parts: (string | null | undefined)[]) =>
  parts.filter(Boolean).join(" · ");

/**
 * Everything the jump palette can go to. With no query: recent sessions
 * (terminals and AI panel agents, the ones that need you first) and recent
 * workspaces. With one: every tab, agent session, space, worktree and recent
 * folder, across all spaces and hosts.
 */
export function jumpEntries(input: JumpInput, typed: boolean): JumpEntry[] {
  const spaces = new Map(input.spaces.map((s) => [s.id, s]));
  const short = (path: string) => homeRelativePath(path, input.home);
  const entries: JumpEntry[] = [];
  const spaceRecency = new Map<string, number>();

  for (const tab of input.tabs) {
    const space = spaces.get(tab.spaceId);
    const lastActive = input.lastActive.get(tab.id) ?? null;
    if (lastActive !== null) {
      spaceRecency.set(
        tab.spaceId,
        Math.max(spaceRecency.get(tab.spaceId) ?? 0, lastActive),
      );
    }
    const attention = tab.kind === "terminal" ? input.tabAttention(tab) : null;
    const place = tabPlace(tab);
    const location = joined(space?.name, place && short(place));
    const entry = {
      key: `tab:${tab.id}`,
      title: labelFor(tab),
      location,
      detail: `${location} ${hostOf(space)} ${KIND_WORDS[tab.kind]}`,
      attention,
      statusLabel: null,
      lastActive,
      target: { kind: "tab", tabId: tab.id },
      icon: { kind: "tab", tab },
    } as const;
    if (typed) {
      // This space's tabs first, then everywhere else; recent first within each.
      const here = tab.spaceId === input.activeSpaceId ? TIER : 0;
      entries.push({
        ...entry,
        section: "tabs",
        weight: here + (lastActive ?? 0),
      });
    } else if (
      tab.kind === "terminal" &&
      // The tab you are on is news only when it is busy or needs you.
      !(tab.id === input.activeTabId && tier(attention) === 1)
    ) {
      entries.push({
        ...entry,
        section: "sessions",
        weight: tier(attention) * TIER + (lastActive ?? 0),
      });
    }
  }

  for (const { record, status } of input.panel) {
    if (!typed && record.paneId === null) continue;
    const attention = TONE_ATTENTION[status.tone];
    const location = joined(record.cwd && short(record.cwd), status.label);
    entries.push({
      key: `agent:${record.id}`,
      section: typed ? "agents" : "sessions",
      title: displayAgent(record.agent),
      location,
      detail: `${location} ${record.command} ai panel cli agent session`,
      weight: tier(attention) * TIER + record.updatedAt,
      attention,
      statusLabel: status.label,
      lastActive: record.updatedAt,
      target: { kind: "agent", sessionId: record.id },
      icon: { kind: "agent", agent: record.agent },
    });
  }

  const known = new Set<string>();
  for (const space of input.spaces) {
    if (space.root) known.add(trimSlash(space.root));
    if (!typed && space.id === input.activeSpaceId) continue;
    const location = joined(space.root && short(space.root), hostOf(space));
    entries.push({
      key: `space:${space.id}`,
      section: "workspaces",
      title: space.name,
      location,
      detail: `${location} space workspace project`,
      weight: spaceRecency.get(space.id) ?? 0,
      attention: null,
      statusLabel: null,
      lastActive: spaceRecency.get(space.id) ?? null,
      target: { kind: "space", spaceId: space.id },
      icon: { kind: "space", space },
    });
  }

  if (typed) {
    for (const worktree of input.worktrees) {
      const path = trimSlash(worktree.path);
      if (known.has(path)) continue;
      known.add(path);
      const space = input.spaces.find(
        (s) => s.root && trimSlash(s.root) === trimSlash(worktree.root),
      );
      const location = joined(worktree.branch, short(path));
      entries.push({
        key: `worktree:${path}`,
        section: "workspaces",
        title: baseName(path),
        location,
        detail: `${baseName(worktree.root)} ${location} ${hostOf(space)} worktree branch`,
        weight: 0,
        attention: null,
        statusLabel: null,
        lastActive: null,
        target: { kind: "folder", path, spaceId: space?.id ?? null },
        icon: { kind: "folder", worktree: true },
      });
    }
  }

  input.recentFolders.forEach((folder, index) => {
    const path = trimSlash(folder);
    if (known.has(path)) return;
    known.add(path);
    entries.push({
      key: `folder:${path}`,
      section: "workspaces",
      title: baseName(path),
      location: short(path),
      detail: `${short(path)} recent folder`,
      // After every space, in the list's own most-recent-first order.
      weight: -1 - index,
      attention: null,
      statusLabel: null,
      lastActive: null,
      target: { kind: "folder", path, spaceId: null },
      icon: { kind: "folder", worktree: false },
    });
  });

  return entries;
}
