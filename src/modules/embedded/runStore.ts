import { create } from "zustand";
import { useEmbeddedStore } from "./store";
import {
  type Board,
  BUILD_TASK,
  embedded,
  errorText,
  type JobUpdate,
  type Outcome,
  type Ports,
  type RunAction,
  type Target,
  usesFqbn,
} from "./native";

/** Output text kept in the UI; older text scrolls away. */
const MAX_TEXT = 256 * 1024;

function append(text: string, more: string): string {
  const next = text + more;
  if (next.length <= MAX_TEXT) return next;
  const cut = next.indexOf("\n", next.length - MAX_TEXT);
  return next.slice(cut < 0 ? next.length - MAX_TEXT : cut + 1);
}

export function samePort(a: string | null, b: string | null): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** The main window's way to Verify or Upload one file (menus): it opens the file first. */
export type EmbeddedHost = {
  runFor: (path: string, action: RunAction) => void;
};

/** Files the toolbar can build for a board. */
export function isFirmwareFile(path: string): boolean {
  return /\.(ino|pde|c|cpp|cc|cxx)$/i.test(path);
}

type State = {
  host: EmbeddedHost | null;
  setHost: (host: EmbeddedHost | null) => void;
  /** What Verify and Upload act on; null leaves the pickers working but nothing to build. */
  target: Target | null;
  ports: Ports;
  /** Boards of the installed cores (sketches and single files). */
  boards: Board[];
  boardsError: string | null;
  /** FQBN for a sketch, environment for PlatformIO, unused for Rust. */
  board: string | null;
  port: string | null;
  recentBoards: string[];
  /** The running Verify or Upload. */
  job: JobUpdate | null;
  /** How the last one ended, and which it was. */
  result: Outcome | null;
  lastAction: RunAction | null;
  output: string;

  /** Follows the target: loads its choice, ports and boards. */
  /** Resolves once the target's board and port are loaded. */
  start: (target: Target | null) => Promise<void>;
  loadBoards: () => void;
  selectBoard: (board: string) => void;
  selectPort: (port: string) => void;
  run: (action: RunAction) => Promise<void>;
  stop: () => void;
  clearOutput: () => void;
};

let listening = false;
let seq = 0;
/** The choice being loaded: the toolbar and a menu's Verify may start the same target. */
let loading: { key: string; done: Promise<void> } | null = null;

/** The environment PlatformIO builds when none was picked: its default_envs, else the first. */
function defaultBoard(target: Target | null): string | null {
  const project = target?.project;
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
    const { port } = get();
    if (ports.ports.some((p) => samePort(p.address, port))) return;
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
  };

  return {
    host: null,
    setHost: (host) => set({ host }),
    target: null,
    ports: { ports: [], hint: null },
    boards: [],
    boardsError: null,
    board: null,
    port: null,
    recentBoards: [],
    job: null,
    result: null,
    lastAction: null,
    output: "",

    start: (target) => {
      listen();
      const before = get().target;
      const same = !!before && before.key === target?.key;
      set({
        target,
        ...(same ? {} : { board: defaultBoard(target), result: null }),
      });
      const key = target?.key ?? "";
      if (same && loading?.key === key) return loading.done;
      const mine = ++seq;
      // Without a target the pickers keep working on the last board and port used.
      const done: Promise<void> = embedded
        .choice()
        .then((c) => {
          if (mine !== seq) return;
          set({
            board: c.board ?? defaultBoard(target),
            port: c.port ?? get().port,
            recentBoards: c.recentBoards,
          });
          return embedded.ports().then((p) => {
            if (mine === seq) applyPorts(p);
          });
        })
        .catch(() => {})
        .finally(() => {
          if (loading?.done === done) loading = null;
        });
      loading = { key, done };
      if (usesFqbn(target) && (!same || get().boards.length === 0))
        get().loadBoards();
      return done;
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
      const { target, board, port, job } = get();
      if (!target || job) return;
      const phase =
        action === "upload" && !usesFqbn(target) ? "upload" : "compile";
      set({
        job: { action, phase, percent: null, detail: null },
        result: null,
        lastAction: action,
        output: "",
      });
      try {
        const result = await embedded.run(
          action,
          target.project?.kind === "rust" ? null : board,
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
        // Saved before the run, so a hint (desktop program, ESP-IDF) may have changed.
        useEmbeddedStore.getState().refreshTarget();
      }
    },

    stop: () => void embedded.cancel(BUILD_TASK),

    clearOutput: () => set({ output: "" }),
  };
});
