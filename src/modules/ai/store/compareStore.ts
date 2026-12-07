// The Compare tab's state. Loaded at startup with the composer: must not import
// the AI SDK (lib/compare.ts does the work).
import type { FileUIPart, UIMessage } from "ai";
import { create } from "zustand";
import type { ModelStamp } from "../lib/modelOptions";

export type CompareDraft = {
  text: string;
  /** Files, selections and snippets, as blocks of text. */
  attached: string;
  images: FileUIPart[];
  /** What the two above came from. */
  names: string[];
};

export type CompareColumn = {
  model: ModelStamp;
  state: "waiting" | "streaming" | "done" | "stopped" | "failed";
  text: string;
  thinking: string;
  error: string | null;
  firstMs: number | null;
  totalMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cost: number | null;
  thumb: boolean | null;
  stars: number | null;
};

export type Judgement =
  | { state: "running"; model: ModelStamp }
  | { state: "failed"; model: ModelStamp; error: string }
  | {
      state: "done";
      model: ModelStamp;
      /** Columns. */
      best: number;
      scores: Map<number, number>;
      reason: string;
      tokens: number | null;
      cost: number | null;
    };

export type Comparison = {
  id: string;
  sessionId: string;
  prompt: UIMessage;
  /** For the judge: the prompt with its context, and the turn before it. */
  request: string;
  earlier: string;
  /** What was left out so that every model gets the same text. */
  notice: string | null;
  columns: CompareColumn[];
  best: number | null;
  /** The column whose answer went to the chat. */
  used: number | null;
  judge: Judgement | null;
};

export const EMPTY_DRAFT: CompareDraft = { text: "", attached: "", images: [], names: [] };

type State = {
  draft: CompareDraft;
  run: Comparison | null;
  /** Counts saves, for a scoreboard that is open meanwhile. */
  saves: number;
};

export const useCompareStore = create<State>(() => ({ draft: EMPTY_DRAFT, run: null, saves: 0 }));

/** Changes the comparison `id`, if it is still the one shown. */
export function patchRun(id: string, change: (run: Comparison) => Partial<Comparison>): void {
  useCompareStore.setState(({ run }) => (run?.id === id ? { run: { ...run, ...change(run) } } : {}));
}

export const patchColumn = (id: string, at: number, change: Partial<CompareColumn>): void =>
  patchRun(id, ({ columns }) => ({
    columns: columns.map((c, i) => (i === at ? { ...c, ...change } : c)),
  }));

export const isRunning = (run: Comparison | null): boolean =>
  !!run?.columns.some((c) => c.state === "waiting" || c.state === "streaming");
