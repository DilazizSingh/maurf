import { create } from "zustand";
import type { AgentWorkspace, Board, Leftover, NewSubtask, WorkspaceFileReview } from "../lib/native";

/** Review progress of one agent workspace, per file. */
export type WorkspaceReviewState = {
  files: Record<string, "pending" | "accepted" | "rejected">;
  conflicts: number;
  /** Cleaned up: the workspace (and its branch, unless kept) is gone. */
  closed: boolean;
  /** Its changes to the project when last read. */
  list: WorkspaceFileReview[];
};

/** The user's edits to a plan that has not started. */
export type PlanDraft = { subtasks: Required<NewSubtask>[]; checks: string[] };

const EMPTY_REVIEW: WorkspaceReviewState = { files: {}, conflicts: 0, closed: false, list: [] };

type BoardStore = {
  /** Coordinator chat id -> its task board, as Rust last returned it. */
  bySession: Record<string, Board>;
  reviews: Record<string, WorkspaceReviewState>;
  /** Agent workspaces by id (mode and branch, for clean-up). */
  workspaces: Record<string, AgentWorkspace>;
  /** A one-time question waiting for the user (docked in the plan board). */
  gitQuestion: { session: string; answer: (useGit: boolean) => void } | null;
  /** Agent copies an earlier run of the app left behind. */
  leftovers: Leftover[];
  /** Edits by coordinator chat, kept while another chat is open. */
  drafts: Record<string, PlanDraft | undefined>;
  setDraft: (session: string, draft: PlanDraft | undefined) => void;
  set: (board: Board) => void;
  setReview: (ws: string, patch: Partial<WorkspaceReviewState>) => void;
  addWorkspace: (ws: AgentWorkspace) => void;
};

export const useBoardStore = create<BoardStore>((set) => ({
  bySession: {},
  reviews: {},
  workspaces: {},
  gitQuestion: null,
  leftovers: [],
  addWorkspace: (ws) => set((s) => ({ workspaces: { ...s.workspaces, [ws.id]: ws } })),
  drafts: {},
  setDraft: (session, draft) => set((s) => ({ drafts: { ...s.drafts, [session]: draft } })),
  // Events and replies can cross: never go back to an older state.
  set: (board) =>
    set((s) =>
      (s.bySession[board.session]?.rev ?? -1) > board.rev
        ? s
        : { bySession: { ...s.bySession, [board.session]: board } },
    ),
  setReview: (ws, patch) =>
    set((s) => ({
      reviews: {
        ...s.reviews,
        [ws]: { ...EMPTY_REVIEW, ...s.reviews[ws], ...patch },
      },
    })),
}));

/** The board a subtask chat belongs to, and its subtask. */
export function boardOfChild(child: string | null) {
  if (!child) return null;
  for (const b of Object.values(useBoardStore.getState().bySession)) {
    const s = b.subtasks.find((x) => x.child === child);
    if (s) return { board: b, subtask: s };
  }
  return null;
}
