import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import {
  checkForUpdates,
  downloadPercent,
  downloadUpdate,
  requestUpdateRestart,
  type UpdateSnapshot,
} from "./useUpdater";

/** The update button and its status line, shared by Settings and About. */
export function UpdateControls({
  state,
  children,
}: {
  state: UpdateSnapshot | null;
  /** More buttons for the same row. */
  children?: ReactNode;
}) {
  const pct = state ? downloadPercent(state) : null;
  const version = state?.release ? `v${state.release.version}` : "";
  const [label, action]: [string, (() => unknown) | null] = !state
    ? ["Check for updates", null]
    : state.phase === "checking"
      ? ["Checking…", null]
      : state.phase === "downloading"
        ? [pct === null ? "Downloading…" : `Downloading… ${pct}%`, null]
        : state.phase === "installing"
          ? ["Installing…", null]
          : state.phase === "ready"
            ? ["Restart to update", requestUpdateRestart]
            : state.phase === "available"
              ? [`Download ${version}`, downloadUpdate]
              : ["Check for updates", checkForUpdates];
  const status = !state
    ? ""
    : !state.enabled
      ? "This build does not check for updates. Official releases do."
      : state.error
        ? state.error
        : state.phase === "upToDate"
          ? `You're up to date (v${state.current}).`
          : state.phase === "available"
            ? `Maurf ${version} is available.`
            : state.phase === "ready"
              ? `${version} is downloaded and verified.`
              : "";

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!action || !state?.enabled}
          onClick={() => void action?.()}
        >
          {label}
        </Button>
        {children}
      </div>
      {status ? (
        <p
          className={cn(
            "text-[11px]",
            state?.error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {status}
        </p>
      ) : null}
    </div>
  );
}
