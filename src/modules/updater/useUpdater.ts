import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

// Mirrors src-tauri/src/modules/updater.rs, which does the checking,
// verifying and installing; this side only shows its state.
type UpdatePhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "installing";

export type UpdateChannel = "stable" | "beta";

export type UpdateSettings = {
  autoCheck: boolean;
  autoDownload: boolean;
  channel: UpdateChannel;
  skipped: string | null;
};

export type UpdateSnapshot = {
  current: string;
  phase: UpdatePhase;
  release: { version: string; notes: string } | null;
  downloaded: number;
  total: number | null;
  error: string | null;
  settings: UpdateSettings;
  /** False in builds that have no update source (local builds). */
  enabled: boolean;
};

const EVENT = "maurf:update";
/** Asks the main window to save its state, then install (see UpdateNotice). */
export const RESTART_EVENT = "maurf:update-restart";

export function useUpdater(): UpdateSnapshot | null {
  const [state, setState] = useState<UpdateSnapshot | null>(null);
  useEffect(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    void listen<UpdateSnapshot>(EVENT, (e) => setState(e.payload)).then(
      (un) => {
        if (disposed) un();
        else off = un;
      },
    );
    // An event that lands first is newer than this reply.
    void invoke<UpdateSnapshot>("update_state").then((s) => {
      if (!disposed) setState((prev) => prev ?? s);
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, []);
  return state;
}

export const checkForUpdates = () => invoke<void>("update_check");
export const downloadUpdate = () => invoke<void>("update_download");
export const skipUpdate = () => invoke<void>("update_skip");
export const installUpdate = () => invoke<void>("update_install");
export const saveUpdateSettings = (settings: UpdateSettings) =>
  invoke<void>("update_settings", { settings });
export const requestUpdateRestart = () => emit(RESTART_EVENT);

export function downloadPercent(s: UpdateSnapshot): number | null {
  return s.total
    ? Math.min(100, Math.round((s.downloaded / s.total) * 100))
    : null;
}
