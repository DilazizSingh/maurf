import { describe, expect, it } from "vitest";
import {
  type AiDiffTab,
  type EditorTab,
  planAiDiffSettle,
  type Tab,
  type TerminalTab,
} from "./useTabs";

const terminal: TerminalTab = {
  id: 1,
  kind: "terminal",
  spaceId: "s",
  title: "shell",
  paneTree: { kind: "leaf", id: 2 },
  activeLeafId: 2,
};

function diff(id: number, approvalId: string, path: string): AiDiffTab {
  return {
    id,
    kind: "ai-diff",
    spaceId: "s",
    title: `${path} (AI diff)`,
    path,
    originalContent: "a",
    proposedContent: "b",
    approvalId,
    status: "pending",
    isNewFile: false,
  };
}

function editor(id: number, path: string, preview = false): EditorTab {
  return {
    id,
    kind: "editor",
    spaceId: "s",
    title: path,
    path,
    dirty: false,
    preview,
  };
}

let next = 100;
const alloc = () => next++;

describe("planAiDiffSettle", () => {
  it("accept on a closed file turns the diff into a permanent editor tab in place", () => {
    const tabs: Tab[] = [terminal, diff(5, "a1", "C:/r/x.ts"), editor(6, "C:/r/y.ts")];
    const plan = planAiDiffSettle(tabs, "a1", true, alloc);
    expect(plan?.diffId).toBe(5);
    const opened = plan?.tabs[1];
    expect(opened).toMatchObject({ kind: "editor", path: "C:/r/x.ts", preview: false });
    expect(plan?.tabId).toBe(opened?.id);
    expect(plan?.tabs).toHaveLength(3);
  });

  it("accept on an open file keeps that tab (matched across separators) and pins a preview", () => {
    const tabs: Tab[] = [terminal, editor(4, "C:\\r\\x.ts", true), diff(5, "a1", "C:/r/x.ts")];
    const plan = planAiDiffSettle(tabs, "a1", true, alloc);
    expect(plan?.tabId).toBe(4);
    expect(plan?.tabs.map((t) => t.id)).toEqual([1, 4]);
    expect(plan?.tabs[1]).toMatchObject({ preview: false });
  });

  it("repeat accepts on one file collapse into the single file tab", () => {
    let tabs: Tab[] = [terminal, diff(5, "a1", "/r/x.ts"), diff(6, "a2", "/r/x.ts")];
    const first = planAiDiffSettle(tabs, "a1", true, alloc);
    tabs = first?.tabs ?? [];
    const second = planAiDiffSettle(tabs, "a2", true, alloc);
    expect(second?.tabId).toBe(first?.tabId);
    expect(second?.tabs.filter((t) => t.kind !== "terminal")).toHaveLength(1);
  });

  it("reject focuses the open file without pinning it, else falls back and closes", () => {
    const open: Tab[] = [terminal, editor(4, "/r/x.ts", true), diff(5, "a1", "/r/x.ts")];
    const kept = planAiDiffSettle(open, "a1", false, alloc);
    expect(kept?.tabId).toBe(4);
    expect(kept?.tabs[1]).toMatchObject({ preview: true });

    const closed = planAiDiffSettle([terminal, editor(4, "/r/y.ts"), diff(5, "a1", "/r/x.ts")], "a1", false, alloc);
    expect(closed?.tabs.map((t) => t.id)).toEqual([1, 4]);
    expect(closed?.tabId).toBe(4);
  });

  it("reject of a space's last tab keeps it, marked rejected", () => {
    const plan = planAiDiffSettle([diff(5, "a1", "/r/x.ts")], "a1", false, alloc);
    expect(plan?.tabs).toEqual([{ ...diff(5, "a1", "/r/x.ts"), status: "rejected" }]);
  });

  it("returns null for an already-settled approval", () => {
    expect(planAiDiffSettle([terminal], "gone", true, alloc)).toBeNull();
  });
});
