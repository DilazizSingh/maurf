import { create } from "zustand";
import { type AgentDef, type AgentScope, native, type RunSummary } from "../lib/native";
import { useChatStore } from "./chatStore";

export type MissionSection = "board" | "messages" | "shared" | "review";

/** The New run form, kept while the tab is closed. `agents` empty: all of them. */
export type RunDraft = {
  goal: string;
  agents: string[];
  model: string | null;
  budget: string;
};

const NEW_DRAFT: RunDraft = { goal: "", agents: [], model: null, budget: "" };

/** An agent being written in the library, kept while the tab is closed. */
export type AgentEdit = {
  /** The agent it changes; null for a new one. */
  id: string | null;
  scope: AgentScope;
  markdown: boolean;
  def: AgentDef;
  /** Where it came from, shown above the form ("Drafted by …", "Copy of …"). */
  note: string | null;
};

/** The orchestrator's place in the roster; subtask ids can't take it (agent_board.rs). */
export const ORCHESTRATOR = "orchestrator";

type MissionStore = {
  /** The run on screen, by its coordinator chat; null picks the newest. */
  run: string | null;
  /** The agent whose detail is open: a subtask id or ORCHESTRATOR. */
  agent: string | null;
  tab: MissionSection;
  /** The New run form is open. */
  composing: boolean;
  /** Runs started here whose plan is not drafted yet. */
  starting: Record<string, { goal: string; at: number }>;
  /** Every chat's newest plan (agent_board.rs), newest first. */
  history: RunSummary[];
  draft: RunDraft;
  setDraft: (patch: Partial<RunDraft>) => void;
  pick: (run: string | null) => void;
  setAgent: (agent: string | null) => void;
  setTab: (tab: MissionSection) => void;
  compose: (on: boolean) => void;
  started: (session: string, goal: string) => void;
  refresh: () => Promise<void>;
  /** Mission Control shows the runs, or the agent library. */
  view: "runs" | "library";
  setView: (view: "runs" | "library") => void;
  /** Opens Mission Control on the agent library. */
  openLibrary: () => void;
  /** The library's selected agent or template, by id. */
  picked: string | null;
  edit: AgentEdit | null;
  /** The library's test run: the agent and the chat it runs in. */
  trial: { agent: string; session: string } | null;
  /** The "Describe the agent you want" form is open. */
  describing: boolean;
  setLibrary: (
    patch: Partial<Pick<MissionStore, "picked" | "edit" | "trial" | "describing">>,
  ) => void;
};

export const useMissionStore = create<MissionStore>((set) => ({
  run: null,
  agent: null,
  tab: "board",
  composing: false,
  starting: {},
  history: [],
  draft: NEW_DRAFT,
  setDraft: (patch) => set((s) => ({ draft: { ...s.draft, ...patch } })),
  pick: (run) => set({ run, agent: null, tab: "board", composing: false, view: "runs" }),
  setAgent: (agent) => set({ agent }),
  setTab: (tab) => set({ tab }),
  compose: (composing) => set({ composing }),
  started: (session, goal) =>
    set((s) => ({
      starting: { ...s.starting, [session]: { goal, at: Date.now() } },
      // The picks stay for the next run; the goal was this one's.
      draft: { ...s.draft, goal: "" },
      run: session,
      agent: null,
      tab: "board",
      composing: false,
    })),
  view: "runs",
  setView: (view) => set({ view }),
  openLibrary: () => {
    set({ view: "library" });
    useChatStore.getState().live.openMission();
  },
  picked: null,
  edit: null,
  trial: null,
  describing: false,
  setLibrary: (patch) => set(patch),
  refresh: async () => {
    const history = await native.boardList().catch(() => null);
    if (history) set({ history });
  },
}));
