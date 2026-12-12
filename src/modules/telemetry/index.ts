import { invoke } from "@tauri-apps/api/core";

/** Event names Rust accepts (telemetry.rs `sanitize`); anything else is dropped there too. */
type Name = "agent_run" | "specialist_picked" | "diff_review";

/**
 * Counts a feature use for anonymous usage analytics. Fire and forget: Rust
 * keeps only known properties, each cut to a fixed list of words or a count,
 * and does nothing when the user turned sharing off.
 */
export function track(name: Name, props: Record<string, string | number> = {}): void {
  invoke("telemetry_track", { name, props }).catch(() => {});
}

export type TelemetrySettings = { enabled: boolean; noticeShown: boolean };

export const telemetryApi = {
  settings: () => invoke<TelemetrySettings>("telemetry_settings"),
  setEnabled: (enabled: boolean) => invoke<void>("telemetry_set_enabled", { enabled }),
  noticeSeen: () => invoke<void>("telemetry_notice_seen"),
};
