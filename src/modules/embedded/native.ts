import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Problem } from "@/modules/ai/lib/native";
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

/** Mirrors `modules/embedded/ports.rs`. */
export type BoardMatch = { name: string; fqbn: string };
export type SerialPortInfo = {
  address: string;
  product: string | null;
  vid: number | null;
  pid: number | null;
  usb: boolean;
  chip: string | null;
  boards: BoardMatch[];
};
export type PortHint = {
  text: string;
  links: { label: string; url: string }[];
};
export type Ports = { ports: SerialPortInfo[]; hint: PortHint | null };
export type Board = { name: string; fqbn: string; platform: string };
export type Choice = {
  /** FQBN for a sketch, environment for PlatformIO. */
  board: string | null;
  port: string | null;
  recentBoards: string[];
};
export type RunAction = "verify" | "upload";
export type JobUpdate = {
  action: RunAction;
  phase: "compile" | "upload";
  percent: number | null;
  detail: string | null;
};
export type Mem = { used: number; max: number | null; percent: number | null };
export type Usage = { flash: Mem | null; ram: Mem | null; ramWarning: boolean };
export type Outcome = {
  ok: boolean;
  cancelled: boolean;
  message: string;
  problems: Problem[];
  usage: Usage | null;
};
/** `serial.rs`: closed, connected, waiting for the board to come back, or let go for an upload. */
export type SerialLink = "closed" | "connected" | "waiting" | "paused";
export type SerialStatus = {
  port: string | null;
  baud: number | null;
  link: SerialLink;
  error: string | null;
};
/** A received line: `seq` orders it, `t` is when it began (ms since epoch). */
export type SerialLine = { seq: number; t: number; text: string };
/** Plotter values of one line: `[label, value]` pairs. */
export type SerialSample = { t: number; values: [string, number][] };
export type SerialBatch = {
  lines: SerialLine[];
  partial: SerialLine | null;
  /** Lines not sent because output came too fast. */
  skipped: number;
  samples: SerialSample[];
};
export type CrashFrame = {
  address: string;
  function: string | null;
  file: string | null;
  line: number | null;
  inlined: boolean;
};
/** A decoded ESP crash, shown under line `after`; `note` says why there are no frames. */
export type SerialCrash = {
  after: number;
  frames: CrashFrame[];
  note: string | null;
};
export type SerialSnapshot = {
  lines: SerialLine[];
  partial: SerialLine | null;
  crashes: SerialCrash[];
  samples: SerialSample[];
};
export type SerialOptions = { baud: number; dtr: boolean; rts: boolean };
/** Mirrors `choice.rs` SerialSettings, kept per project. */
export type SerialSettings = SerialOptions & {
  ending: string;
  timestamps: boolean;
  hex: boolean;
  /** Plotter time window, seconds. */
  window: number;
};

/** Job slot name of Verify and Upload, for Stop. */
export const BUILD_TASK = "build";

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
  ports: () => invoke<Ports>("embedded_ports"),
  onPorts: (cb: (p: Ports) => void): Promise<UnlistenFn> =>
    listen<Ports>("embedded:ports", (e) => cb(e.payload)),
  boards: () => invoke<Board[]>("arduino_boards"),
  choice: () => invoke<Choice>("embedded_choice_get"),
  setChoice: (board: string | null, port: string | null) =>
    invoke<Choice>("embedded_choice_set", { board, port }),
  run: (action: RunAction, board: string | null, port: string | null) =>
    invoke<Outcome>("embedded_run", { action, board, port }),
  onJob: (cb: (j: JobUpdate) => void): Promise<UnlistenFn> =>
    listen<JobUpdate>("embedded:job", (e) => cb(e.payload)),
  onOutput: (cb: (text: string) => void): Promise<UnlistenFn> =>
    listen<string>("embedded:output", (e) => cb(e.payload)),
  serialOpen: (port: string, options: SerialOptions) =>
    invoke<SerialStatus>("serial_open", { port, options }),
  serialClose: () => invoke<void>("serial_close"),
  serialWrite: (data: string) => invoke<void>("serial_write", { data }),
  serialStatus: () => invoke<SerialStatus>("serial_status"),
  serialSnapshot: (hex: boolean) =>
    invoke<SerialSnapshot>("serial_snapshot", { hex }),
  serialClear: () => invoke<void>("serial_clear"),
  serialSaveLog: (path: string, timestamps: boolean) =>
    invoke<void>("serial_save_log", {
      path,
      timestamps,
      offsetMinutes: -new Date().getTimezoneOffset(),
    }),
  serialExportCsv: (path: string) =>
    invoke<void>("serial_export_csv", { path }),
  serialSettings: () => invoke<SerialSettings>("serial_settings_get"),
  setSerialSettings: (settings: SerialSettings) =>
    invoke<void>("serial_settings_set", { settings }),
  onSerial: (cb: (batch: SerialBatch) => void): Promise<UnlistenFn> =>
    listen<SerialBatch>("embedded:serial", (e) => cb(e.payload)),
  onSerialState: (cb: (s: SerialStatus) => void): Promise<UnlistenFn> =>
    listen<SerialStatus>("embedded:serial-state", (e) => cb(e.payload)),
  onSerialCrash: (cb: (c: SerialCrash) => void): Promise<UnlistenFn> =>
    listen<SerialCrash>("embedded:serial-crash", (e) => cb(e.payload)),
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
