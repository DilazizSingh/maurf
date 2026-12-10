import { currentWorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type WhenRunning = "restart" | "ask";

/** Rust `run::Check`. */
export type RunCheck = {
  runnable: boolean;
  /** Runs by opening the default browser (HTML). */
  browser: boolean;
  /** Arguments last used with Run File with Arguments. */
  args: string | null;
  /** The open folder's run command, for Run Project. */
  project: string | null;
  saveFirst: boolean;
  whenRunning: WhenRunning;
};

export type Prepared =
  | { kind: "terminal"; id: number; cwd: string }
  | { kind: "opened" }
  | { kind: "problem"; message: string; url: string | null };

export type Overrides = {
  commands: Record<string, string>;
  tools: Record<string, string>;
};

export type RunSettings = Overrides & {
  saveFirst: boolean;
  cwd: "file" | "root";
  whenRunning: WhenRunning;
};

export type SettingsRow = { id: string; label: string; detail: string };

export type RunSettingsView = {
  settings: RunSettings;
  project: { root: string; overrides: Overrides } | null;
  /** id = extension, detail = what it runs. */
  builtins: SettingsRow[];
  /** detail = download page. */
  tools: SettingsRow[];
};

export const runNative = {
  check: (path: string) =>
    invoke<RunCheck>("run_check", { path, workspace: currentWorkspaceEnv() }),
  prepare: (path: string, args?: string) =>
    invoke<Prepared>("run_prepare", {
      path,
      args: args ?? null,
      workspace: currentWorkspaceEnv(),
    }),
  prepareProject: () => invoke<Prepared>("run_project_prepare"),
  stop: (paneId: number) => invoke<boolean>("run_stop", { paneId }),
  settings: () => invoke<RunSettingsView>("run_settings_get"),
  saveSettings: (settings: RunSettings, project: RunSettingsView["project"]) =>
    invoke<void>("run_settings_set", { settings, project }),
  onSettings: (fn: () => void): Promise<UnlistenFn> =>
    listen("run:settings", fn),
};
