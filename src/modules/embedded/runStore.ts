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

  /** Follows the open project: loads its choice, ports and boards. */
  start: (project: EmbeddedProject | null) => void;
  loadBoards: () => void;
  selectBoard: (board: string) => void;
  selectPort: (port: string) => void;
  run: (action: RunAction) => Promise<void>;
  stop: () => void;
  clearOutput: () => void;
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
  };
});
