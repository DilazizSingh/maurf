import { describe, expect, it } from "vitest";
import type { AgentSessionRecord } from "@/modules/agent-terminal/lib/api";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { type Attention, type JumpInput, jumpEntries } from "./entries";

const space = (id: string, root: string | null, wsl?: string): SpaceMeta => ({
  id,
  name: id.toUpperCase(),
  root,
  env: wsl ? { kind: "wsl", distro: wsl } : { kind: "local" },
  createdAt: 0,
  updatedAt: 0,
});

const terminal = (id: number, spaceId: string, cwd: string): Tab =>
  ({
    id,
    kind: "terminal",
    spaceId,
    title: `t${id}`,
    cwd,
    paneTree: { kind: "leaf", id: id * 10 },
    activeLeafId: id * 10,
  }) as Tab;

const editor = (id: number, spaceId: string, path: string): Tab =>
  ({ id, kind: "editor", spaceId, title: path.split("/").pop(), path }) as Tab;

function input(over: Partial<JumpInput> = {}): JumpInput {
  const attention: Record<number, Attention> = {
    1: "idle",
    2: "attention",
    3: "working",
    4: "finished",
  };
  return {
    tabs: [
      terminal(1, "a", "/home/me/app"),
      terminal(2, "a", "/home/me/app"),
      terminal(3, "b", "/home/me/site"),
      terminal(4, "b", "/home/me/site"),
      editor(5, "b", "/home/me/site/index.ts"),
    ],
    activeTabId: 1,
    activeSpaceId: "a",
    spaces: [space("a", "/home/me/app"), space("b", "/home/me/site", "Ubuntu")],
    lastActive: new Map([
      [1, 500],
      [2, 100],
      [3, 300],
      [4, 400],
      [5, 900],
    ]),
    tabAttention: (tab) => attention[tab.id] ?? null,
    panel: [],
    worktrees: [],
    recentFolders: [],
    home: "/home/me",
    ...over,
  };
}

const order = (entries: ReturnType<typeof jumpEntries>, section: string) =>
  entries
    .filter((e) => e.section === section)
    .sort((x, y) => y.weight - x.weight)
    .map((e) => e.key);

describe("jumpEntries without a query", () => {
  it("puts sessions that need you first, then working, then done, and skips the idle tab you are on", () => {
    expect(order(jumpEntries(input(), false), "sessions")).toEqual([
      "tab:2",
      "tab:3",
      "tab:4",
    ]);
  });

  it("keeps the tab you are on when it needs you", () => {
    const keys = order(
      jumpEntries(input({ activeTabId: 2 }), false),
      "sessions",
    );
    expect(keys[0]).toBe("tab:2");
  });

  it("lists other spaces by their last used tab, then recent folders", () => {
    const entries = jumpEntries(
      input({ recentFolders: ["/home/me/app", "/home/me/notes/"] }),
      false,
    );
    expect(order(entries, "workspaces")).toEqual([
      "space:b",
      "folder:/home/me/notes",
    ]);
  });

  it("includes running AI panel agents, not ended ones", () => {
    const record = (id: string, paneId: number | null): AgentSessionRecord => ({
      id,
      agent: "claude",
      command: "claude",
      cwd: "/home/me/app",
      paneId,
      startedAt: 0,
      endedAt: null,
      updatedAt: 999,
      status: "running",
      exitCode: null,
      agentSessionId: null,
      transcriptPath: null,
    });
    const status = {
      label: "Needs approval",
      tone: "attention" as const,
      running: true,
    };
    const entries = jumpEntries(
      input({
        panel: [
          { record: record("live", 7), status },
          { record: record("old", null), status },
        ],
      }),
      false,
    );
    const sessions = order(entries, "sessions");
    expect(sessions[0]).toBe("agent:live");
    expect(sessions).not.toContain("agent:old");
    expect(entries.find((e) => e.key === "agent:live")?.location).toBe(
      "~/app · Needs approval",
    );
  });
});

describe("jumpEntries with a query", () => {
  it("offers every tab, this space's first, and matches hosts and kinds without showing them", () => {
    const entries = jumpEntries(input(), true);
    expect(order(entries, "tabs").slice(0, 2)).toEqual(["tab:1", "tab:2"]);
    const site = entries.find((e) => e.key === "tab:5");
    expect(site?.location).toBe("B · ~/site/index.ts");
    expect(site?.detail).toContain("WSL Ubuntu");
    expect(site?.detail).toContain("editor");
  });

  it("adds worktrees not already open as a space, opened in the space they came from", () => {
    const entries = jumpEntries(
      input({
        worktrees: [
          {
            root: "/home/me/app",
            path: "/home/me/app",
            branch: "main",
            isMain: true,
          },
          {
            root: "/home/me/app",
            path: "/home/me/.maurf/worktrees/app-fix",
            branch: "fix",
            isMain: false,
          },
        ],
      }),
      true,
    );
    const worktrees = entries.filter((e) => e.key.startsWith("worktree:"));
    expect(worktrees.map((e) => [e.title, e.location, e.target])).toEqual([
      [
        "app-fix",
        "fix · ~/.maurf/worktrees/app-fix",
        {
          kind: "folder",
          path: "/home/me/.maurf/worktrees/app-fix",
          spaceId: "a",
        },
      ],
    ]);
  });
});
