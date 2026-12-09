import { create } from "zustand";
import {
  type Board,
  BUILD_TASK,
  type EmbeddedProject,
  embedded,
  errorText,
  type JobUpdate,
  type Outcome,
  type Ports,
  type RunAction,
  type SerialStatus,
} from "./native";

/** Output and Serial Monitor text kept in the UI; older text scrolls away. */
const MAX_TEXT = 256 * 1024;
const BAUD_KEY = "maurf.serial.baud";
const ENDING_KEY = "maurf.serial.ending";
export const BAUD_RATES = [
  300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400,
  460800, 921600, 2000000,
];
export const LINE_ENDINGS = [
  { label: "No line ending", value: "" },
  { label: "Newline", value: "\n" },
  { label: "Carriage return", value: "\r" },
  { label: "Both NL & CR", value: "\r\n" },
];

function append(text: string, more: string): string {
  const next = text + more;
  if (next.length <= MAX_TEXT) return next;
  const cut = next.indexOf("\n", next.length - MAX_TEXT);
  return next.slice(cut < 0 ? next.length - MAX_TEXT : cut + 1);
}

function stored(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage may fail in private mode
  }
}

export function samePort(a: string | null, b: string | null): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

type State = {
  project: EmbeddedProject | null;
  ports: Ports;
  /** Boards of the installed cores (sketches only). */
  boards: Board[];
  boardsError: string | null;
  /** FQBN for a sketch, environment for PlatformIO, unused for Rust. */
  board: string | null;
  port: string | null;
  recentBoards: string[];
  /** The running Verify or Upload. */
  job: JobUpdate | null;
  /** How the last one ended. */
  result: Outcome | null;
  output: string;
  serial: SerialStatus;
  serialText: string;
  baud: number;
  ending: string;

  /** Follows the open project: loads its choice, ports and boards. */
  start: (project: EmbeddedProject | null) => void;
  loadBoards: () => void;
  selectBoard: (board: string) => void;
  selectPort: (port: string) => void;
  run: (action: RunAction) => Promise<void>;
  stop: () => void;
  clearOutput: () => void;
  openSerial: () => Promise<void>;
  closeSerial: () => void;
  sendSerial: (text: string) => Promise<void>;
  clearSerial: () => void;
  setBaud: (baud: number) => void;
  setEnding: (ending: string) => void;
};

let listening = false;
let seq = 0;

/** The environment PlatformIO builds when none was picked: its default_envs, else the first. */
function defaultBoard(project: EmbeddedProject | null): string | null {
  if (project?.kind !== "platformio") return null;
  return project.defaultEnvs[0] ?? project.environments[0] ?? null;
}

export const useEmbeddedRun = create<State>((set, get) => {
  const persist = () => {
    const { board, port } = get();
    void embedded
      .setChoice(board, port)
      .then((c) => set({ recentBoards: c.recentBoards }))
      .catch(() => {});
  };

  /** Picks the only connected board's port when the chosen one is not there. */
  const applyPorts = (ports: Ports) => {
    set({ ports });
    const { port, project } = get();
    if (!project || ports.ports.some((p) => samePort(p.address, port))) return;
    const usb = ports.ports.filter((p) => p.usb);
    if (usb.length === 1) {
      set({ port: usb[0].address });
      persist();
    }
  };

  const listen = () => {
    if (listening) return;
    listening = true;
    void embedded.onPorts(applyPorts);
    void embedded.onJob((job) => {
      if (get().job) set({ job });
    });
    void embedded.onOutput((text) =>
      set({ output: append(get().output, text) }),
    );
    void embedded.onSerial((text) =>
      set({ serialText: append(get().serialText, text) }),
    );
    void embedded.onSerialState((serial) => {
      set({ serial });
      if (serial.error)
        set({
          serialText: append(get().serialText, `\n[${serial.error}]\n`),
        });
    });
  };

  return {
    project: null,
    ports: { ports: [], hint: null },
    boards: [],
    boardsError: null,
    board: null,
    port: null,
    recentBoards: [],
    job: null,
    result: null,
    output: "",
    serial: { port: null, baud: null, error: null },
    serialText: "",
    baud: Number(stored(BAUD_KEY, "115200")) || 115200,
    ending: stored(ENDING_KEY, "\n"),

    start: (project) => {
      listen();
      const mine = ++seq;
      const same = get().project?.root === project?.root;
      set({
        project,
        ...(same
          ? {}
          : { board: defaultBoard(project), port: null, result: null }),
      });
      if (!project) return;
      void embedded
        .choice()
        .then((c) => {
          if (mine !== seq) return;
          set({
            board: c.board ?? defaultBoard(project),
            port: c.port,
            recentBoards: c.recentBoards,
          });
          return embedded.ports().then((p) => mine === seq && applyPorts(p));
        })
        .catch(() => {});
      void embedded.serialStatus().then((serial) => set({ serial }));
      if (project.kind === "arduino" && (!same || get().boards.length === 0))
        get().loadBoards();
    },

    loadBoards: () => {
      void embedded
        .boards()
        .then((boards) => set({ boards, boardsError: null }))
        .catch((e) => set({ boards: [], boardsError: errorText(e) }));
    },

    selectBoard: (board) => {
      set({ board });
      persist();
    },

    selectPort: (port) => {
      set({ port });
      persist();
    },

    run: async (action) => {
      const { project, board, port, job } = get();
      if (!project || job) return;
      const phase =
        action === "upload" && project.kind !== "arduino"
          ? "upload"
          : "compile";
      set({
        job: { action, phase, percent: null, detail: null },
        result: null,
        output: "",
      });
      try {
        const result = await embedded.run(
          action,
          project.kind === "rust" ? null : board,
          port,
        );
        set({ result });
      } catch (e) {
        set({
          result: {
            ok: false,
            cancelled: false,
            message: errorText(e),
            problems: [],
            usage: null,
          },
        });
      } finally {
        set({ job: null });
      }
    },

    stop: () => void embedded.cancel(BUILD_TASK),

    clearOutput: () => set({ output: "" }),

    openSerial: async () => {
      const { port, baud } = get();
      if (!port) {
        set({
          serialText: append(get().serialText, "[Select a port first.]\n"),
        });
        return;
      }
      try {
        set({ serial: await embedded.serialOpen(port, baud) });
      } catch (e) {
        set({ serialText: append(get().serialText, `[${errorText(e)}]\n`) });
      }
    },

    closeSerial: () => void embedded.serialClose(),

    sendSerial: async (text) => {
      try {
        await embedded.serialWrite(text + get().ending);
      } catch (e) {
        set({ serialText: append(get().serialText, `[${errorText(e)}]\n`) });
      }
    },

    clearSerial: () => set({ serialText: "" }),

    setBaud: (baud) => {
      store(BAUD_KEY, String(baud));
      set({ baud });
      // Reconnect at the new rate when connected.
      if (get().serial.port) void get().openSerial();
    },

    setEnding: (ending) => {
      store(ENDING_KEY, ending);
      set({ ending });
    },
  };
});
