import type { Tab } from "./useTabs";

/**
 * The workbench shows two tab regions: documents (editor, previews, diffs,
 * git history) in the editor area and terminals (with a firmware project's
 * Output and Serial Monitor) in the bottom panel. Tabs stay one list per
 * space; a region is a view over it.
 */
export type TabRegion = "documents" | "terminals";

export function regionOf(tab: Tab): TabRegion {
  return tab.kind === "terminal" || tab.kind === "embedded"
    ? "terminals"
    : "documents";
}

/**
 * Maps a drop gap in a region's tab strip (0..regionTabs.length) to the gap
 * in the space's full tab list that reorderTabsByGap expects.
 */
export function regionGapToSpaceGap(
  spaceTabs: Tab[],
  regionTabs: Tab[],
  gap: number,
): number {
  if (regionTabs.length === 0) return spaceTabs.length;
  if (gap < regionTabs.length) {
    return spaceTabs.findIndex((t) => t.id === regionTabs[gap].id);
  }
  const last = regionTabs[regionTabs.length - 1];
  return spaceTabs.findIndex((t) => t.id === last.id) + 1;
}

/** The tab a region shows: the remembered one if still there, else its last. */
export function pickRegionTab(
  regionTabs: Tab[],
  rememberedId: number | null,
): number | null {
  if (rememberedId !== null && regionTabs.some((t) => t.id === rememberedId)) {
    return rememberedId;
  }
  return regionTabs[regionTabs.length - 1]?.id ?? null;
}
