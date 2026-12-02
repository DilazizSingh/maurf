import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import type { Tab } from "@/modules/tabs";
import {
  pickRegionTab,
  regionOf,
  type TabRegion,
} from "@/modules/tabs/lib/tabRegions";

const PANEL_HEIGHT_KEY = "maurf.panel.height";
const PANEL_HIDDEN_KEY = "maurf.panel.hidden";
const PANEL_DEFAULT_HEIGHT = 300;
export const PANEL_MIN_HEIGHT = 120;

function readHeight(): number {
  try {
    const n = Number.parseInt(localStorage.getItem(PANEL_HEIGHT_KEY) ?? "", 10);
    return Number.isFinite(n) && n >= PANEL_MIN_HEIGHT ? n : PANEL_DEFAULT_HEIGHT;
  } catch {
    return PANEL_DEFAULT_HEIGHT;
  }
}

function readHidden(): boolean {
  try {
    return localStorage.getItem(PANEL_HIDDEN_KEY) === "1";
  } catch {
    return false;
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
 * The editor area shows document tabs and the bottom panel shows terminal
 * tabs. Each region remembers the tab it last showed; the focused tab
 * (activeId) is whichever region the user last worked in.
 */
export function useWorkbenchRegions(spaceTabs: Tab[], activeId: number) {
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
  const [initial] = useState(() => {
    const hidden = readHidden();
    const hasDocs = docTabs.length > 0;
    const hasTerms = termTabs.length > 0;
    if (!hasDocs) return { editor: "0%", panel: "100%" };
    if (!hasTerms || hidden) return { editor: "100%", panel: "0%" };
    return { editor: undefined, panel: `${heightRef.current}px` };
  });
  const [panelHidden, setPanelHidden] = useState(initial.panel === "0%");
  const [panelMaximized, setPanelMaximized] = useState(initial.editor === "0%");

  const hasDocs = docTabs.length > 0;
  const hasTerms = termTabs.length > 0;
  // Keep the region that holds the focused tab on screen, collapse a region
  // that has nothing to show, and never leave both collapsed.
  useEffect(() => {
    const editor = editorRef.current;
    const panel = panelRef.current;
    if (!editor || !panel) return;
    if (!hasTerms) panel.collapse();
    if (!hasDocs && hasTerms) editor.collapse();
    if (activeRegion === "documents" && editor.isCollapsed()) {
      editor.expand();
      if (!panel.isCollapsed()) panel.resize(`${heightRef.current}px`);
    }
    if (activeRegion === "terminals" && panel.isCollapsed()) {
      panel.resize(`${heightRef.current}px`);
    }
    if (editor.isCollapsed() && panel.isCollapsed()) editor.expand();
  }, [hasDocs, hasTerms, activeRegion]);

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
    write(PANEL_HIDDEN_KEY, collapsed ? "1" : "0");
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
    initial,
    panelHidden,
    panelMaximized,
    togglePanel,
    toggleMaximizePanel,
    onLayoutChanged,
  };
}
