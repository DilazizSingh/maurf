import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ActionAssessment, Problem } from "@/modules/ai/lib/native";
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

/** Mirrors `modules/embedded/target.rs`: what Verify and Upload act on. */
export type Target = {
  /** The project it builds; null when one file is built as a hidden sketch. */
  project: EmbeddedProject | null;
  /** The C, C++ or loose .ino file built as a hidden sketch. */
  file: string | null;
  name: string;
  /** Where its board, port and serial settings are kept. */
  key: string;
  /** main() without setup()/loop(), or ESP-IDF's app_main(). */
  hint: "desktop" | "espidf" | null;
};
/** What to install before building: Arduino CLI, a board platform or PlatformIO. */
export type SetupNeed = "cli" | "core" | "platformio";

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
/** Mirrors `EmbeddedSettings` in modules/embedded/mod.rs (embedded.json). */
export type EmbeddedSettings = {
  boardManagerUrls: string[];
  /** Embedded mode turns on by itself for Arduino and PlatformIO projects. */
  autoMode: boolean;
  serialBaud: number;
  serialEnding: string;
  serialTimestamps: boolean;
};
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
/** `wifi`: an ESP board the WiFi starter templates build for. */
export type Board = {
  name: string;
  fqbn: string;
  platform: string;
  wifi: boolean;
};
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
  /** Headers a failed build could not find. */
  missingHeaders?: string[];
  /** Set instead of building when a toolchain is missing. */
  setup?: SetupNeed | null;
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

/** Mirrors `library.rs`. */
export type Library = {
  name: string;
  /** PlatformIO registry owner; null for the Arduino index. */
  owner: string | null;
  author: string;
  sentence: string;
  website: string | null;
  latest: string | null;
  installed: string | null;
  /** "platform" and "builtin" ship with a core and cannot be removed. */
  location: "user" | "platform" | "builtin" | null;
  /** The lib_deps entry of a PlatformIO library. */
  spec: string | null;
  used: boolean;
};
export type LibraryList = {
  kind: "arduino" | "platformio" | "cargo";
  env: string | null;
  libraries: Library[];
};
export type LibraryDep = {
  name: string;
  version: string;
  installed: string | null;
};
export type LibraryAction = "install" | "update" | "remove";
export type LibraryOp = {
  action: LibraryAction;
  name: string;
  version: string | null;
  owner: string | null;
  spec: string | null;
  deps: boolean;
};
/** Mirrors `create.rs`. */
export type Example = { name: string; path: string };
export type ExampleGroup = {
  library: string;
  location: "builtin" | "user" | "platform";
  examples: Example[];
};
export type ExampleList = {
  board: string | null;
  groups: ExampleGroup[];
  warning: string | null;
};
export type Created = { root: string; main: string };
export type PioBoard = {
  id: string;
  name: string;
  platform: string;
  vendor: string;
  mcu: string;
  frameworks: string[];
  wifi: boolean;
};
export type TemplateId = "blink" | "serial" | "wifiscan" | "webserver";
export type NewProject = {
  kind: "arduino" | "platformio";
  name: string;
  parent: string;
  board: string;
  framework: string | null;
  template: TemplateId;
};
export type NewDefaults = {
  sketchbook: string;
  pioProjects: string;
  board: string | null;
};

/** Job slot name of a library install, update or removal. */
export const LIB_TASK = "library";

/** Job slot name of Verify and Upload, for Stop. */
export const BUILD_TASK = "build";

/** Progress task id of the arduino-cli download. */
export const CLI_TASK = "arduino-cli";
/** Popular cores, one click each. RP2040 is Arduino's own core from the default index. */
export const QUICK_PLATFORMS: { id: string; label: string; hint: string }[] = [
  { id: "arduino:avr", label: "Arduino AVR", hint: "Uno, Nano, Mega" },
  { id: "esp32:esp32", label: "ESP32", hint: "Espressif ESP32 boards" },
  { id: "esp8266:esp8266", label: "ESP8266", hint: "NodeMCU, Wemos D1" },
  { id: "arduino:mbed_rp2040", label: "RP2040", hint: "Raspberry Pi Pico" },
];
export const PLATFORMIO_INSTALL_GUIDE =
  "https://docs.platformio.org/en/latest/core/installation/index.html";

export const embedded = {
  open: (root: string | null) =>
    invoke<EmbeddedProject | null>("embedded_open", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  project: () => invoke<EmbeddedProject | null>("embedded_project"),
  focus: (file: string | null, toolbar: boolean) =>
    invoke<Target | null>("embedded_focus", {
      file,
      toolbar,
      workspace: currentWorkspaceEnv(),
    }),
  onTarget: (cb: (t: Target | null) => void): Promise<UnlistenFn> =>
    listen<Target | null>("embedded:target", (e) => cb(e.payload)),
  onProject: (cb: (p: EmbeddedProject | null) => void): Promise<UnlistenFn> =>
    listen<EmbeddedProject | null>("embedded:project", (e) => cb(e.payload)),
  onProgress: (cb: (p: EmbeddedProgress) => void): Promise<UnlistenFn> =>
    listen<EmbeddedProgress>("embedded:progress", (e) => cb(e.payload)),
  settings: () => invoke<EmbeddedSettings>("embedded_settings_get"),
  /** Saves only the fields given. */
  saveSettings: (settings: Partial<EmbeddedSettings>) =>
    invoke<EmbeddedSettings>("embedded_settings_set", { settings }),
  /** The open folder's embedded mode; `on` sets it and is remembered per folder. */
  mode: (on?: boolean) => invoke<boolean>("embedded_mode", { on: on ?? null }),
  onMode: (cb: (on: boolean) => void): Promise<UnlistenFn> =>
    listen<boolean>("embedded:mode", (e) => cb(e.payload)),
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
  libraries: () => invoke<LibraryList>("embedded_libraries"),
  searchLibraries: (query: string, header: boolean) =>
    invoke<Library[]>("embedded_library_search", { query, header }),
  libraryDeps: (name: string, version: string | null) =>
    invoke<LibraryDep[]>("embedded_library_deps", { name, version }),
  library: (op: LibraryOp) => invoke<string[]>("embedded_library", { op }),
  libraryZip: (path: string) =>
    invoke<string[]>("embedded_library_zip", { path }),
  examples: () => invoke<ExampleList>("embedded_examples"),
  openExample: (path: string) =>
    invoke<Created>("embedded_open_example", { path }),
  newDefaults: () => invoke<NewDefaults>("embedded_new_defaults"),
  pioBoards: () => invoke<PioBoard[]>("platformio_boards"),
  newProject: (project: NewProject) =>
    invoke<Created>("embedded_new_project", { project }),
};

/** A compile or upload the agent ran (agent.rs). */
export type BuildReport = {
  ok: boolean;
  cancelled: boolean;
  message: string;
  board: string;
  port: string | null;
  problems: Problem[];
  moreProblems: number;
  usage: Usage | null;
  missingHeaders: string[];
  nextStep: string;
};

/** What read_serial saw, secrets masked. */
export type SerialReport = {
  port: string | null;
  baud: number | null;
  link: SerialLink;
  matched: boolean | null;
  matchedLine: string | null;
  lines: string[];
  skipped: number;
  partial: string | null;
  crashes: string[];
  note: string | null;
  nextStep: string | null;
};

export type SerialRead = {
  lines?: number;
  waitFor?: string;
  timeoutSecs?: number;
  onlyNew?: boolean;
};

/** The AI agent's firmware tools. Device actions need `approve` from the approval card first. */
export const embeddedAgent = {
  assess: (tool: string, input: unknown, task: string) =>
    invoke<ActionAssessment>("embedded_agent_assess", { tool, input, task }),
  approve: (callId: string, task: string, keys: string[], forTask: boolean) =>
    invoke<void>("embedded_agent_approve", { callId, task, keys, forTask }),
  boards: () => invoke<Record<string, unknown>>("embedded_agent_boards"),
  compile: (task: string) =>
    invoke<BuildReport>("embedded_agent_compile", { task }),
  upload: (callId: string, task: string) =>
    invoke<BuildReport>("embedded_agent_upload", { callId, task }),
  readSerial: (callId: string, task: string, read: SerialRead) =>
    invoke<SerialReport>("embedded_agent_read_serial", {
      callId,
      task,
      ...read,
    }),
  cancelRead: (callId: string) =>
    invoke<void>("embedded_agent_cancel", { callId }),
  writeSerial: (
    callId: string,
    task: string,
    text: string,
    lineEnding: string | null,
  ) =>
    invoke<Record<string, unknown>>("embedded_agent_write_serial", {
      callId,
      task,
      text,
      lineEnding,
    }),
  installLibrary: (
    callId: string,
    task: string,
    name: string,
    version: string | null,
    owner: string | null,
  ) =>
    invoke<Record<string, unknown>>("embedded_agent_install_library", {
      callId,
      task,
      name,
      version,
      owner,
    }),
  context: () => invoke<string | null>("embedded_agent_context"),
  serialForAi: (text: string) =>
    invoke<string>("embedded_serial_for_ai", { text }),
  secretView: (path: string, text: string) =>
    invoke<string | null>("embedded_secret_view", { path, text }),
  secretRestore: (path: string, original: string, edited: string) =>
    invoke<string>("embedded_secret_restore", { path, original, edited }),
  redactModel: <T>(value: T) => invoke<T>("embedded_redact_model", { value }),
};

export const PROJECT_LABEL: Record<EmbeddedProject["kind"], string> = {
  arduino: "Arduino",
  platformio: "PlatformIO",
  rust: "Embedded Rust",
};

/** What the toolbar says Verify and Upload act on, e.g. "Sketch: Blink" or "File: main.cpp". */
export function targetLabel(t: Target, board: string | null): string {
  switch (t.project?.kind) {
    case "arduino":
      return `Sketch: ${t.name}`;
    case "platformio":
      return `PlatformIO: ${board ?? t.name}`;
    case "rust":
      return `Rust: ${t.name}`;
    default:
      return `File: ${t.name}`;
  }
}

/** Sketches and single files build with arduino-cli, so they pick an FQBN. */
export function usesFqbn(t: Target | null): boolean {
  return !t?.project || t.project.kind === "arduino";
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function errorText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}
