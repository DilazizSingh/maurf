import { create } from "zustand";

/** Newest output kept per live run; the Rust side already caps each update. */
export const LIVE_TAIL_CHARS = 64 * 1024;

export type LiveRun = {
  text: string;
  cwd: string | null;
  startedAt: number;
};

type RunOutputState = {
  /** Live `bash_run` output by tool-call id, only while the command runs. */
  runs: Record<string, LiveRun>;
  start: (id: string, cwd: string | null) => void;
  append: (id: string, chunk: string) => void;
  end: (id: string) => void;
};

export const useRunOutputStore = create<RunOutputState>((set) => ({
  runs: {},
  start: (id, cwd) =>
    set((s) => ({
      runs: { ...s.runs, [id]: { text: "", cwd, startedAt: Date.now() } },
    })),
  append: (id, chunk) =>
    set((s) => {
      const run = s.runs[id];
      if (!run) return s;
      const text = run.text + chunk;
      return {
        runs: {
          ...s.runs,
          [id]: {
            ...run,
            text:
              text.length > LIVE_TAIL_CHARS ? text.slice(-LIVE_TAIL_CHARS) : text,
          },
        },
      };
    }),
  end: (id) =>
    set((s) => {
      if (!s.runs[id]) return s;
      const { [id]: _done, ...runs } = s.runs;
      return { runs };
    }),
}));
