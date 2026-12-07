import { create } from "zustand";
import { choiceOf } from "@/modules/ai/lib/modelOptions";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { codeIntel, type SummaryJob } from "./native";
import { useCodeIntelStore } from "./store";

/** Room for a model that thinks before it writes; the prompt asks for 250 words. */
const MAX_OUTPUT_TOKENS = 4096;
const CONFIRMED_KEY = "maurf.project.generateWithoutAsking";

type Run = {
  root: string;
  /** Summary being written now. */
  scope: string;
  title: string;
  done: number;
  total: number;
  stop: AbortController;
};

/** The model the user was told about, by its option key. */
export type SummaryModel = { key: string; label: string };

type State = {
  tab: "architecture" | "graph";
  /** Folder shown in the Architecture tab; "" is the project. */
  scope: string;
  /** Nodes visited in the Graph tab, the shown one last. */
  trail: string[];
  run: Run | null;
  runError: string | null;
  /** Bumped when a summary is stored, so an open view reads it. */
  stored: number;
  showScope: (scope: string) => void;
  showNode: (id: string) => void;
  back: () => void;
  /** One scope, or (null) every summary that is missing or out of date. */
  generate: (root: string, scope: string | null, model: SummaryModel) => Promise<void>;
};

export function generatesWithoutAsking(): boolean {
  try {
    return localStorage.getItem(CONFIRMED_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberGenerate(): void {
  try {
    localStorage.setItem(CONFIRMED_KEY, "1");
  } catch {
    // asked again next time
  }
}

async function askModel(job: SummaryJob, key: string, abortSignal: AbortSignal): Promise<string> {
  const [{ buildConfiguredLanguageModel }, { generateText }] = await Promise.all([
    import("@/modules/ai/lib/agent"),
    import("ai"),
  ]);
  const { apiKeys, customEndpointKeys } = useChatStore.getState();
  const { modelId, prefs } = choiceOf(key, usePreferencesStore.getState());
  const { text, finishReason } = await generateText({
    model: buildConfiguredLanguageModel(modelId, apiKeys, { ...prefs, customEndpointKeys }),
    system: job.system,
    prompt: job.prompt,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    abortSignal,
    providerOptions: { maurf: { usage: { mode: "project-summary" } } },
  });
  if (finishReason === "length") {
    throw new Error("The model ran out of room before finishing. Try another model.");
  }
  return text;
}

export const useProjectStore = create<State>((set, get) => ({
  tab: "architecture",
  scope: "",
  trail: [],
  run: null,
  runError: null,
  stored: 0,

  showScope: (scope) => set({ tab: "architecture", scope, runError: null }),
  showNode: (id) =>
    set((s) => ({
      tab: "graph",
      trail: s.trail[s.trail.length - 1] === id ? s.trail : [...s.trail.slice(-49), id],
    })),
  back: () => set((s) => ({ trail: s.trail.slice(0, -1) })),

  generate: async (root, scope, model) => {
    if (get().run) return;
    const stop = new AbortController();
    set({ run: { root, scope: scope ?? "", title: "", done: 0, total: 0, stop }, runError: null });
    try {
      const jobs = await codeIntel.summaryPlan(root, scope);
      // shortcut: one request at a time, run a few in parallel if large projects feel slow
      for (let [i, job] of jobs.entries()) {
        if (stop.signal.aborted) return;
        set({ run: { root, scope: job.scope, title: job.title, done: i, total: jobs.length, stop } });
        // The project comes last and reads what was just written about its modules.
        if (job.scope === "" && i > 0) [job] = await codeIntel.summaryPlan(root, "");
        const text = await askModel(job, model.key, stop.signal);
        if (stop.signal.aborted) return;
        await codeIntel.storeSummary(root, job, text, model.label);
        set((s) => ({ stored: s.stored + 1 }));
      }
    } catch (e) {
      if (!stop.signal.aborted) set({ runError: e instanceof Error ? e.message : String(e) });
    } finally {
      set({ run: null });
    }
  },
}));

// Another folder: nothing here belongs to it, and no more tokens for the old one.
useCodeIntelStore.subscribe((s, prev) => {
  if (s.root === prev.root) return;
  useProjectStore.getState().run?.stop.abort();
  useProjectStore.setState({ scope: "", trail: [], runError: null });
});
