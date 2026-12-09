import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { currentWorkspaceEnv } from "@/modules/workspace";

/** Mirrors `modules/embedded/detect.rs`. */
export type EmbeddedProject =
  | { kind: "arduino"; root: string; sketch: string; sketchYaml: boolean }
  | {
      kind: "platformio";
      root: string;
      environments: string[];
      defaultEnvs: string[];
    }
  | {
      kind: "rust";
      root: string;
      target: string | null;
      runner: string | null;
    };

export type CliInfo = { path: string; version: string; managed: boolean };
export type PioInfo = { path: string; version: string | null };
export type BoardPlatform = {
  id: string;
  name: string;
  maintainer: string;
  installed: string | null;
  latest: string | null;
  deprecated: boolean;
  boards: string[];
};
export type EmbeddedProgress = {
  task: string;
  done: number;
  total: number | null;
};
export type EmbeddedSettings = { boardManagerUrls: string[] };
export type CoreAction = "install" | "upgrade" | "uninstall";

/** Progress task id of the arduino-cli download. */
export const CLI_TASK = "arduino-cli";
export const PLATFORMIO_INSTALL_GUIDE =
  "https://docs.platformio.org/en/latest/core/installation/index.html";

export const embedded = {
  open: (root: string | null) =>
    invoke<EmbeddedProject | null>("embedded_open", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  project: () => invoke<EmbeddedProject | null>("embedded_project"),
  onProject: (cb: (p: EmbeddedProject | null) => void): Promise<UnlistenFn> =>
    listen<EmbeddedProject | null>("embedded:project", (e) => cb(e.payload)),
  onProgress: (cb: (p: EmbeddedProgress) => void): Promise<UnlistenFn> =>
    listen<EmbeddedProgress>("embedded:progress", (e) => cb(e.payload)),
  settings: () => invoke<EmbeddedSettings>("embedded_settings_get"),
  saveSettings: (settings: EmbeddedSettings) =>
    invoke<EmbeddedSettings>("embedded_settings_set", { settings }),
  cliStatus: () => invoke<CliInfo | null>("arduino_cli_status"),
  installCli: () =>
    invoke<{ info: CliInfo; updated: boolean }>("arduino_cli_install"),
  cores: (refresh: boolean) =>
    invoke<{ platforms: BoardPlatform[]; warning: string | null }>(
      "arduino_cores",
      { refresh },
    ),
  core: (action: CoreAction, id: string, version: string | null) =>
    invoke<string[]>("arduino_core", { action, id, version }),
  cancel: (task: string) => invoke<void>("embedded_cancel", { task }),
  pioStatus: () => invoke<PioInfo | null>("platformio_status"),
};

export const PROJECT_LABEL: Record<EmbeddedProject["kind"], string> = {
  arduino: "Arduino",
  platformio: "PlatformIO",
  rust: "Embedded Rust",
};

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function errorText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}
