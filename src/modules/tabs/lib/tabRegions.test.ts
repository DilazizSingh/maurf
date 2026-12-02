import { describe, expect, it } from "vitest";
import {
  pickRegionTab,
  regionGapToSpaceGap,
  regionOf,
} from "./tabRegions";
import {
  nextActiveInSpace,
  planCloseOtherTabs,
  planCloseTabsToRight,
  type Tab,
} from "./useTabs";

function tab(id: number, kind: Tab["kind"], spaceId = "a"): Tab {
  return { id, kind, spaceId, title: `t${id}` } as Tab;
}

// Space order: doc1, term2, doc3, term4, doc5
const space = [
  tab(1, "editor"),
  tab(2, "terminal"),
  tab(3, "markdown"),
  tab(4, "terminal"),
  tab(5, "git-diff"),
];
const docs = space.filter((t) => regionOf(t) === "documents");
const terms = space.filter((t) => regionOf(t) === "terminals");

describe("tab regions", () => {
  it("puts terminals in the panel and everything else in the editor area", () => {
    expect(docs.map((t) => t.id)).toEqual([1, 3, 5]);
    expect(terms.map((t) => t.id)).toEqual([2, 4]);
  });

  it("maps a region drop gap to the space gap", () => {
    expect(regionGapToSpaceGap(space, docs, 0)).toBe(0);
    expect(regionGapToSpaceGap(space, docs, 1)).toBe(2);
    expect(regionGapToSpaceGap(space, docs, 3)).toBe(5);
    expect(regionGapToSpaceGap(space, terms, 1)).toBe(3);
    expect(regionGapToSpaceGap(space, terms, 2)).toBe(4);
  });

  it("keeps the remembered tab, else falls back to the region's last", () => {
    expect(pickRegionTab(terms, 2)).toBe(2);
    expect(pickRegionTab(terms, 99)).toBe(4);
    expect(pickRegionTab([], 2)).toBeNull();
  });

  it("scopes close-others and close-to-the-right to the anchor's region", () => {
    expect(planCloseOtherTabs(space, 3, 3).closeIds).toEqual([1, 5]);
    expect(planCloseTabsToRight(space, 2, 2).closeIds).toEqual([4]);
  });

  it("hands focus to a neighbour in the same region when one exists", () => {
    expect(nextActiveInSpace(space, 4)).toBe(2);
    expect(nextActiveInSpace(space, 3)).toBe(1);
    const lone = [tab(1, "editor"), tab(2, "terminal")];
    expect(nextActiveInSpace(lone, 2)).toBe(1);
  });
});
