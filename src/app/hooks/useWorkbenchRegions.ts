import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import type { Tab } from "@/modules/tabs";
import {
  pickRegionTab,
  regionOf,
  type TabRegion,
} from "@/modules/tabs/lib/tabRegions";

const PANEL_HEIGHT_KEY = "maurf.panel.height";
const PANEL_DEFAULT_HEIGHT = 300;
export const PANEL_MIN_HEIGHT = 120;
// The panel starts hidden on every launch; only its height is remembered.
const INITIAL = { editor: "100%", panel: "0%" } as const;

function readHeight(): number {
  try {
    const n = Number.parseInt(localStorage.getItem(PANEL_HEIGHT_KEY) ?? "", 10);
    return Number.isFinite(n) && n >= PANEL_MIN_HEIGHT ? n : PANEL_DEFAULT_HEIGHT;
  } catch {
    return PANEL_DEFAULT_HEIGHT;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage may fail in private mode
  }
}

/**
 * Whether focusing `activeId` should bring the hidden terminal panel on screen:
 * a running terminal always does; a cold one (no shell yet) only when the user
 * moved focus to it, not when it inherited focus from a closed tab or a launch.
 */
export function revealsPanel(
  tabs: Tab[],
  activeId: number,
  prevId: number | null,
): boolean {
  const active = tabs.find((t) => t.id === activeId);
  if (active?.kind === "embedded") return true;
  if (active?.kind !== "terminal") return false;
  return !active.cold || (prevId !== null && tabs.some((t) => t.id === prevId));
}

/**
 * The editor area shows document tabs and the bottom panel shows terminal
 * tabs. Each region remembers the tab it last showed; the focused tab
 * (activeId) is whichever region the user last worked in.
 */
export function useWorkbenchRegions(
  spaceTabs: Tab[],
  activeId: number,
  warmTab: (id: number) => void,
) {
  const docTabs = useMemo(
    () => spaceTabs.filter((t) => regionOf(t) === "documents"),
    [spaceTabs],
  );
  const termTabs = useMemo(
    () => spaceTabs.filter((t) => regionOf(t) === "terminals"),
    [spaceTabs],
  );
  const active = spaceTabs.find((t) => t.id === activeId);
  const activeRegion: TabRegion | null = active ? regionOf(active) : null;

  // Remember each region's last tab (state derived during render, so the
  // region never lags a frame behind the click that focused it).
  const [remembered, setRemembered] = useState<Record<TabRegion, number | null>>(
    { documents: null, terminals: null },
  );
  if (activeRegion && remembered[activeRegion] !== activeId) {
    setRemembered({ ...remembered, [activeRegion]: activeId });
  }
  const docId = pickRegionTab(
    docTabs,
    activeRegion === "documents" ? activeId : remembered.documents,
  );
  const termId = pickRegionTab(
    termTabs,
    activeRegion === "terminals" ? activeId : remembered.terminals,
  );

  const editorRef = useRef<PanelImperativeHandle | null>(null);
  const panelRef = useRef<PanelImperativeHandle | null>(null);
  const heightRef = useRef(readHeight());
  const [panelHidden, setPanelHidden] = useState(true);
  const [panelMaximized, setPanelMaximized] = useState(false);

  // Read by the effect below without re-running it on every tab edit.
  const spaceTabsRef = useRef(spaceTabs);
  useLayoutEffect(() => {
    spaceTabsRef.current = spaceTabs;
  }, [spaceTabs]);
  // The tab focused before the last focus change; null at mount, so a launch
  // never opens the panel.
  const prevActiveRef = useRef<number | null>(null);

  // Output and Serial Monitor tabs count as live: they exist only once opened.
  const liveTerms = termTabs.some((t) => t.kind === "embedded" || !t.cold);
  // Show the panel whenever focus moves to a terminal (new, switched to or
  // reopened), hide it once no terminal runs, and never leave both regions
  // collapsed. Keyed on activeId, not just the region: focus moving from one
  // terminal to a new one while the panel is hidden must still reveal it.
  useEffect(() => {
    const prev = prevActiveRef.current;
    prevActiveRef.current = activeId;
    const editor = editorRef.current;
    const panel = panelRef.current;
    if (!editor || !panel) return;
    if (!liveTerms) panel.collapse();
    if (activeRegion === "documents" && editor.isCollapsed()) {
      editor.expand();
      if (!panel.isCollapsed()) panel.resize(`${heightRef.current}px`);
    }
    if (
      activeRegion === "terminals" &&
      panel.isCollapsed() &&
      prev !== activeId &&
      revealsPanel(spaceTabsRef.current, activeId, prev)
    ) {
      panel.resize(`${heightRef.current}px`);
    }
    if (editor.isCollapsed() && panel.isCollapsed()) editor.expand();
  }, [liveTerms, activeRegion, activeId]);

  // A terminal starts its shell once the panel shows it, never while hidden.
  // Reads the panel itself: the effect above may have just collapsed it.
  useEffect(() => {
    const panel = panelRef.current;
    if (termId !== null && !panelHidden && panel && !panel.isCollapsed())
      warmTab(termId);
  }, [termId, panelHidden, warmTab]);

  const togglePanel = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.resize(`${heightRef.current}px`);
    else {
      panel.collapse();
      editorRef.current?.expand();
    }
  }, []);

  const toggleMaximizePanel = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (!editor.isCollapsed()) editor.collapse();
    else {
      editor.expand();
      panelRef.current?.resize(`${heightRef.current}px`);
    }
  }, []);

  /** react-resizable-panels onLayoutChanged for the vertical group. */
  const onLayoutChanged = useCallback((userInteraction: boolean) => {
    const panel = panelRef.current;
    const editor = editorRef.current;
    if (!panel || !editor) return;
    const collapsed = panel.isCollapsed();
    setPanelHidden(collapsed);
    setPanelMaximized(editor.isCollapsed() && !collapsed);
    const px = panel.getSize().inPixels;
    if (userInteraction && !collapsed && !editor.isCollapsed() && px >= PANEL_MIN_HEIGHT) {
      heightRef.current = Math.round(px);
      write(PANEL_HEIGHT_KEY, String(heightRef.current));
    }
  }, []);

  return {
    docTabs,
    termTabs,
    docId,
    termId,
    activeRegion,
    editorRef,
    panelRef,
    initial: INITIAL,
    panelHidden,
    panelMaximized,
    togglePanel,
    toggleMaximizePanel,
    onLayoutChanged,
  };
}
