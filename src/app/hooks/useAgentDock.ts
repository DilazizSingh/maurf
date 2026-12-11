import { useEffect, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

// v2: widths saved before the 520 px default were mostly the old, cramped default.
const WIDTH_KEY = "maurf.agentPanel.width.v2";
// Fits every header button, the model and the chat name without clipping.
const DEFAULT_WIDTH = 520;
export const AGENT_PANEL_MIN_WIDTH = 300;
export const AGENT_PANEL_MAX_WIDTH = 720;

function readWidth(): number {
  try {
    const n = Number.parseInt(localStorage.getItem(WIDTH_KEY) ?? "", 10);
    return Number.isFinite(n)
      ? Math.min(AGENT_PANEL_MAX_WIDTH, Math.max(AGENT_PANEL_MIN_WIDTH, n))
      : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

/** The right-hand agent panel: follows `visible`, remembers its width. */
export function useAgentDock(visible: boolean) {
  const dockRef = useRef<PanelImperativeHandle | null>(null);
  const widthRef = useRef(readWidth());
  const [initialVisible] = useState(visible);

  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    if (visible && dock.isCollapsed()) dock.resize(`${widthRef.current}px`);
    if (!visible && !dock.isCollapsed()) dock.collapse();
  }, [visible]);

  const persistWidth = (userInteraction: boolean) => {
    const px = dockRef.current?.getSize().inPixels ?? 0;
    if (!userInteraction || px < AGENT_PANEL_MIN_WIDTH) return;
    widthRef.current = Math.round(px);
    try {
      localStorage.setItem(WIDTH_KEY, String(widthRef.current));
    } catch {
      // storage may fail in private mode
    }
  };

  return {
    dockRef,
    defaultSize: initialVisible ? `${widthRef.current}px` : "0px",
    persistWidth,
  };
}
