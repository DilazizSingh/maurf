import { create } from "zustand";
import {
  type CodeFileGroup,
  type CodeIndexStatus,
  type CodeLocation,
  type CodeQueryMode,
  type CodeQueryResult,
  codeIntel,
  type ImportReport,
} from "./native";

type CodeIntelTab = "symbols" | "imports";
type CodeAnchor = { path: string; line: number };

type State = {
  /** Project root the index covers (the explorer root). */
  root: string | null;
  tab: CodeIntelTab;
  mode: CodeQueryMode;
  symbol: string;
  anchor: CodeAnchor | null;
  result: CodeQueryResult | null;
  /** Locations a language server returned, shown instead of an index query. */
  external: { title: string; symbol: string; groups: CodeFileGroup[] } | null;
  loading: boolean;
  error: string | null;
  report: ImportReport | null;
  reportLoading: boolean;
  reportError: string | null;
  /** Bumped to ask the workbench to show the docked references view. */
  reveal: number;
  /** Index state for `root` (null until first asked). */
  status: CodeIndexStatus | null;
  /** Bumped each time an update lands; a result from an older one may be out of date. */
  generation: number;
  resultGeneration: number;
  setRoot: (root: string | null) => void;
  reindex: () => Promise<void>;
  setTab: (tab: CodeIntelTab) => void;
  revealView: () => void;
  run: (query: {
    mode: CodeQueryMode;
    symbol: string;
    anchor?: CodeAnchor | null;
    reveal?: boolean;
  }) => Promise<CodeQueryResult | null>;
  showLocations: (
    title: string,
    symbol: string,
    locations: CodeLocation[],
  ) => Promise<void>;
  loadReport: () => Promise<void>;
};

// Index warm-up waits for the workbench to settle; it runs on bounded
// background threads in Rust either way.
const WARM_DELAY_MS = 2500;
let querySeq = 0;
let reportSeq = 0;
let warmTimer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

/** One listener for the app's lifetime; events for other roots are dropped. */
function listenStatus() {
  if (listening) return;
  listening = true;
  void codeIntel
    .onStatus((next) => {
      const { status, generation } = useCodeIntelStore.getState();
      if (!status || status.key !== next.key) return;
      const landed = status.state !== "ready" && next.state === "ready";
      useCodeIntelStore.setState({
        status: next,
        generation: landed ? generation + 1 : generation,
      });
    })
    .catch(() => {
      listening = false;
    });
}

export const useCodeIntelStore = create<State>((set, get) => ({
  root: null,
  tab: "symbols",
  mode: "references",
  symbol: "",
  anchor: null,
  result: null,
  external: null,
  loading: false,
  error: null,
  report: null,
  reportLoading: false,
  reportError: null,
  reveal: 0,
  status: null,
  generation: 0,
  resultGeneration: 0,

  setRoot: (root) => {
    if (root === get().root) return;
    querySeq++;
    reportSeq++;
    set({
      root,
      result: null,
      external: null,
      error: null,
      loading: false,
      report: null,
      reportError: null,
      reportLoading: false,
      status: null,
    });
    if (warmTimer) clearTimeout(warmTimer);
    warmTimer = root
      ? setTimeout(() => {
          warmTimer = null;
          listenStatus();
          void codeIntel
            .status(root)
            .then((status) => {
              if (get().root === root) set({ status });
            })
            .catch(() => {});
        }, WARM_DELAY_MS)
      : null;
  },

  reindex: async () => {
    const root = get().root;
    if (!root) return;
    listenStatus();
    try {
      const status = await codeIntel.reindex(root);
      if (get().root === root) set({ status });
    } catch (e) {
      console.warn("[codeintel] re-index failed", e);
    }
  },

  setTab: (tab) => set({ tab }),

  revealView: () => set((s) => ({ reveal: s.reveal + 1 })),

  run: async ({ mode, symbol, anchor = null, reveal = true }) => {
    const root = get().root;
    const name = symbol.trim();
    if (!root || !name) return null;
    const id = ++querySeq;
    set((s) => ({
      mode,
      symbol: name,
      anchor,
      tab: "symbols",
      loading: true,
      error: null,
      external: null,
      reveal: reveal ? s.reveal + 1 : s.reveal,
    }));
    try {
      const result = await codeIntel.query({
        root,
        mode,
        symbol: name,
        path: anchor?.path,
        line: anchor?.line,
      });
      if (id === querySeq)
        set((s) => ({ result, loading: false, resultGeneration: s.generation }));
      return result;
    } catch (e) {
      if (id === querySeq) set({ result: null, loading: false, error: String(e) });
      return null;
    }
  },

  showLocations: async (title, symbol, locations) => {
    const id = ++querySeq;
    set((s) => ({
      tab: "symbols",
      symbol,
      loading: true,
      error: null,
      reveal: s.reveal + 1,
    }));
    try {
      const groups = await codeIntel.preview(get().root ?? "", locations);
      if (id === querySeq) {
        set({ external: { title, symbol, groups }, result: null, loading: false });
      }
    } catch (e) {
      if (id === querySeq) set({ loading: false, error: String(e) });
    }
  },

  loadReport: async () => {
    const root = get().root;
    if (!root) return;
    const id = ++reportSeq;
    set({ reportLoading: true, reportError: null });
    try {
      const report = await codeIntel.importReport(root);
      if (id === reportSeq) set({ report, reportLoading: false });
    } catch (e) {
      if (id === reportSeq) set({ reportLoading: false, reportError: String(e) });
    }
  },
}));
