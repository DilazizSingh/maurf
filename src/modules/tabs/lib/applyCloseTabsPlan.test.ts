import { describe, expect, it } from "vitest";
import {
  applyCloseTabsPlan,
  dormantShellTab,
  planCloseTabsToRight,
  planSingleTabClose,
  type Tab,
} from "./useTabs";

function editor(id: number, spaceId = "a"): Tab {
  return {
    id,
    kind: "editor",
    spaceId,
    title: `file-${id}`,
    path: `/file-${id}`,
    dirty: false,
    preview: false,
  };
}

function terminal(id: number, leafId: number, spaceId = "a"): Tab {
  return {
    id,
    kind: "terminal",
    spaceId,
    title: "shell",
    paneTree: { kind: "leaf", id: leafId },
    activeLeafId: leafId,
  };
}

const noAllocation = () => {
  throw new Error("Unexpected tab allocation");
};

describe("applyCloseTabsPlan", () => {
  it("plans single-tab cleanup before React schedules any state update", () => {
    const tabs = [terminal(1, 10), terminal(2, 20), editor(3, "b")];
    const first = planSingleTabClose(tabs, 2, 2, noAllocation);
    if (!first) throw new Error("Expected terminal close plan");
    expect(first?.disposeLeafIds).toEqual([20]);
    expect(first?.nextActiveId).toBe(1);
    expect(first?.tabs.map((tab) => tab.id)).toEqual([1, 3]);
    expect(planSingleTabClose(first.tabs, 2, 1, noAllocation)).toBeNull();
    expect(tabs).toHaveLength(3);
  });

  it("replaces the last terminal of a space with a cold shell and disposes its panes", () => {
    const last: Tab = { ...terminal(1, 10), cwd: "/proj" } as Tab;
    let nextId = 5;
    const result = planSingleTabClose(
      [last, editor(3, "b")],
      1,
      1,
      () => nextId++,
    );
    expect(result?.closeIds).toEqual([1]);
    expect(result?.disposeLeafIds).toEqual([10]);
    expect(result?.nextActiveId).toBe(5);
    expect(result?.tabs[0]).toMatchObject({
      id: 5,
      kind: "terminal",
      spaceId: "a",
      cwd: "/proj",
      cold: true,
      paneTree: { kind: "leaf", id: 6 },
    });
    // The cold shell it leaves is what a new terminal takes over.
    if (!result) throw new Error("Expected a replacement plan");
    expect(dormantShellTab(result.tabs, "a")?.id).toBe(5);
  });

  it("preserves the active tab when closing a background editor", () => {
    const result = planSingleTabClose(
      [terminal(1, 10), editor(2), editor(3, "b")],
      2,
      3,
      noAllocation,
    );
    expect(result?.nextActiveId).toBe(3);
    expect(result?.disposeLeafIds).toEqual([]);
  });

  it("returns every split leaf of the closed terminal without touching its neighbor", () => {
    const split: Tab = {
      ...terminal(2, 20),
      kind: "terminal",
      activeLeafId: 20,
      paneTree: {
        kind: "split",
        id: 99,
        dir: "row",
        children: [
          { kind: "leaf", id: 20 },
          { kind: "leaf", id: 21 },
        ],
      },
    };
    expect(
      planSingleTabClose([terminal(1, 10), split], 2, 1, noAllocation)
        ?.disposeLeafIds,
    ).toEqual([20, 21]);
  });

  it("replaces the last Git graph in a background space without stealing focus", () => {
    const other = terminal(1, 10, "b");
    const graph: Tab = {
      kind: "git-history",
      id: 2,
      spaceId: "a",
      title: "History",
      repoRoot: "/repo",
    };
    let nextId = 3;
    const result = planSingleTabClose([other, graph], 2, 1, () => nextId++);
    expect(result?.nextActiveId).toBe(1);
    expect(result?.disposeLeafIds).toEqual([]);
    expect(result?.tabs[0]).toBe(other);
    expect(result?.tabs[1]).toMatchObject({
      id: 3,
      kind: "terminal",
      spaceId: "a",
      cwd: "/repo",
      cold: true,
    });
  });

  it("finds a dormant shell only when it is the space's one plain cold terminal", () => {
    const cold = (id: number, over: Partial<Tab> = {}) =>
      ({ ...terminal(id, id * 10), cold: true, ...over }) as Tab;
    expect(dormantShellTab([cold(1), editor(2)], "a")?.id).toBe(1);
    expect(dormantShellTab([cold(1)], "b")).toBeNull();
    expect(dormantShellTab([terminal(1, 10)], "a")).toBeNull();
    expect(dormantShellTab([cold(1), terminal(2, 20)], "a")).toBeNull();
    expect(
      dormantShellTab([cold(1, { blocks: true } as Partial<Tab>)], "a"),
    ).toBeNull();
    expect(
      dormantShellTab([cold(1, { private: true } as Partial<Tab>)], "a"),
    ).toBeNull();
    expect(
      dormantShellTab([cold(1, { customTitle: "api" } as Partial<Tab>)], "a"),
    ).toBeNull();
  });

  it("closes exactly the planned tabs and returns terminal leaves to dispose", () => {
    const tabs = [terminal(1, 10), terminal(2, 20), editor(3), editor(4)];
    const result = applyCloseTabsPlan(tabs, 1, {
      closeIds: [2, 3],
      nextActiveId: 1,
    });

    expect(result?.tabs.map((tab) => tab.id)).toEqual([1, 4]);
    expect(result?.closeIds).toEqual([2, 3]);
    expect(result?.disposeLeafIds).toEqual([20]);
    expect(result?.nextActiveId).toBe(1);
  });

  it("does not sweep in a tab added after the close range was planned", () => {
    const original = [editor(1), editor(2), editor(3)];
    const plan = planCloseTabsToRight(original, 1, 1);
    const current = [...original, editor(4)];

    expect(
      applyCloseTabsPlan(current, 1, plan)?.tabs.map((tab) => tab.id),
    ).toEqual([1, 4]);
  });

  it("does not close a planned tab that moved to another space", () => {
    const tabs = [editor(1), editor(2), editor(3, "b")];
    const result = applyCloseTabsPlan(tabs, 1, {
      closeIds: [2, 3],
      nextActiveId: 1,
    });

    expect(result?.tabs.map((tab) => tab.id)).toEqual([1, 3]);
    expect(result?.closeIds).toEqual([2]);
  });

  it("falls back to the anchor when the planned active tab is unavailable", () => {
    const result = applyCloseTabsPlan([editor(1), editor(2)], 1, {
      closeIds: [2],
      nextActiveId: 2,
    });

    expect(result?.nextActiveId).toBe(1);
  });

  it("does nothing when the anchor no longer exists", () => {
    expect(
      applyCloseTabsPlan([editor(2)], 1, {
        closeIds: [2],
        nextActiveId: 1,
      }),
    ).toBeNull();
  });
});
