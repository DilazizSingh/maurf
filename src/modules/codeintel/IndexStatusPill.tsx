import { useEffect, useState } from "react";
import { useCodeIntelStore } from "./lib/store";

const PILL_CLASS =
  "maurf-pill-in ml-1.5 flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/50 bg-accent/50 px-2 text-[10.5px] font-medium text-muted-foreground transition-colors duration-200 hover:bg-accent hover:text-foreground";

/** Most updates land in milliseconds; only work that lasts is worth showing. */
const SETTLE_MS = 400;

/** True once the index has been busy for a moment, so quick saves never flicker. */
export function useIndexBusy(): boolean {
  const busy = useCodeIntelStore((s) => !!s.status && s.status.state !== "ready");
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [busy]);
  return shown;
}

/** Shown in the editor strip while the project index catches up; opens the docked view. */
export function IndexStatusPill() {
  const status = useCodeIntelStore((s) => s.status);
  const revealView = useCodeIntelStore((s) => s.revealView);
  const busy = useIndexBusy();
  if (!status || !busy) return null;
  const label = status.notice
    ? "Rebuilding index"
    : status.state === "building"
      ? "Indexing project"
      : "Updating index";
  return (
    <button
      type="button"
      className={PILL_CLASS}
      onClick={revealView}
      title={
        status.notice ??
        "The code index is applying recent changes; AI context uses them as soon as it finishes."
      }
    >
      <span aria-hidden className="size-1.5 rounded-full bg-warning motion-safe:animate-pulse" />
      <span role="status">{label}</span>
    </button>
  );
}
