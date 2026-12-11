import { invoke } from "@tauri-apps/api/core";
import type { WorkspaceEnv } from "@/modules/workspace";

export type JumpCandidate = {
  key: string;
  title: string;
  detail: string;
  weight: number;
};

export type JumpRanked = {
  key: string;
  /** Character (not UTF-16) positions of the match in the title. */
  titleIndices: number[];
};

export type JumpWorktree = {
  root: string;
  path: string;
  branch: string | null;
  isMain: boolean;
};

/** `modules/jump` in the backend. */
export const jumpApi = {
  rank: (query: string, candidates: JumpCandidate[]) =>
    invoke<JumpRanked[]>("jump_rank", { query, candidates }),
  worktrees: (roots: { root: string; workspace: WorkspaceEnv }[]) =>
    invoke<JumpWorktree[]>("jump_worktrees", { roots }),
};
