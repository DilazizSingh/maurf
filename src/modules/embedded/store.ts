import { create } from "zustand";
import { type EmbeddedProject, embedded, type Target } from "./native";

type State = {
  /** The open folder's firmware project (Rust holds the shared copy). */
  project: EmbeddedProject | null;
  /** What Verify and Upload act on: the project, the active file's sketch, or the file itself. */
  target: Target | null;
  /** Embedded mode of the open folder: the toolbar shows above the editor. */
  mode: boolean;
  /** Turns embedded mode on or off for the open folder (remembered in Rust). */
  setMode: (on: boolean) => void;
  /** Main window: report the open folder; detection runs in Rust. */
  setRoot: (root: string | null) => void;
  /** Main window: report the active editor file and whether the toolbar is shown. */
  setActive: (file: string | null, toolbar: boolean) => Promise<Target | null>;
  /** Re-reads the active file (its hint can change once it is saved). */
  refreshTarget: () => void;
  /** Other windows: follow whatever the main window has open. */
  follow: () => void;
};

let listening = false;
let seq = 0;
let targetSeq = 0;
let active: { file: string | null; toolbar: boolean } = {
  file: null,
  toolbar: false,
};
const RETRY_MS = 2500;

/** One listener per window; re-detection after file changes arrives here too. */
function listenProject(set: (s: Partial<State>) => void) {
  if (listening) return;
  listening = true;
  void embedded
    .onProject((project) => {
      seq++;
      set({ project });
    })
    .catch(() => {
      listening = false;
    });
  void embedded.onTarget((target) => {
    targetSeq++;
    set({ target });
  });
  void embedded.onMode((mode) => set({ mode }));
}

/** The mode now, for a listener that started after the last event. */
function readMode(set: (s: Partial<State>) => void) {
  void embedded
    .mode()
    .then((mode) => set({ mode }))
    .catch(() => {});
}

export const useEmbeddedStore = create<State>((set, get) => ({
  project: null,
  target: null,
  mode: false,
  setMode: (on) => {
    set({ mode: on });
    void embedded
      .mode(on)
      .then((mode) => set({ mode }))
      .catch(() => {});
  },
  setRoot: (root) => {
    listenProject(set);
    const mine = ++seq;
    const open = (retry: boolean) =>
      void embedded
        .open(root)
        .then((project) => {
          if (mine !== seq) return;
          set({ project });
          readMode(set);
        })
        .catch(() => {
          if (mine !== seq) return;
          set({ project: null, mode: false });
          // At startup the folder can be reported before its grant lands.
          if (retry) setTimeout(() => mine === seq && open(false), RETRY_MS);
        });
    open(root !== null);
  },
  setActive: async (file, toolbar) => {
    listenProject(set);
    active = { file, toolbar };
    const mine = ++targetSeq;
    try {
      const target = await embedded.focus(file, toolbar);
      if (mine === targetSeq) set({ target });
      return target;
    } catch {
      return get().target;
    }
  },
  refreshTarget: () => void get().setActive(active.file, active.toolbar),
  follow: () => {
    listenProject(set);
    const mine = ++seq;
    void embedded
      .project()
      .then((project) => {
        if (mine === seq) set({ project });
      })
      .catch(() => {});
    readMode(set);
  },
}));
