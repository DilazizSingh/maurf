import { create } from "zustand";
import { type EmbeddedProject, embedded } from "./native";

type State = {
  /** The open folder's firmware project (Rust holds the shared copy). */
  project: EmbeddedProject | null;
  /** Main window: report the open folder; detection runs in Rust. */
  setRoot: (root: string | null) => void;
  /** Other windows: follow whatever the main window has open. */
  follow: () => void;
};

let listening = false;
let seq = 0;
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
}

export const useEmbeddedStore = create<State>((set) => ({
  project: null,
  setRoot: (root) => {
    listenProject(set);
    const mine = ++seq;
    const open = (retry: boolean) =>
      void embedded
        .open(root)
        .then((project) => {
          if (mine === seq) set({ project });
        })
        .catch(() => {
          if (mine !== seq) return;
          set({ project: null });
          // At startup the folder can be reported before its grant lands.
          if (retry) setTimeout(() => mine === seq && open(false), RETRY_MS);
        });
    open(root !== null);
  },
  follow: () => {
    listenProject(set);
    const mine = ++seq;
    void embedded
      .project()
      .then((project) => {
        if (mine === seq) set({ project });
      })
      .catch(() => {});
  },
}));
