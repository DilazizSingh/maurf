import { invoke } from "@tauri-apps/api/core";
import { currentWorkspaceEnv } from "@/modules/workspace";

export type CodeQueryMode =
  | "definition"
  | "references"
  | "callers"
  | "callees"
  | "implementations"
  | "members"
  | "impact";

type CodeHit = {
  /** 1-based */
  line: number;
  col: number;
  preview: string;
  kind: string;
  /** Matched by name only (dynamic dispatch, unknown receiver, ambiguous). */
  approximate: boolean;
  context: string | null;
};

export type CodeFileGroup = { path: string; rel: string; hits: CodeHit[] };

type CodeSymbol = {
  name: string;
  kind: string;
  container: string | null;
  rel: string;
  line: number;
  exported: boolean;
};

export type CodeQueryResult = {
  mode: CodeQueryMode;
  symbol: string;
  targets: CodeSymbol[];
  ambiguous: boolean;
  groups: CodeFileGroup[];
  total: number;
  approximate: number;
  truncated: boolean;
};

export type ImportIssueKind = "unresolved" | "unused_import" | "unused_export";

export type ImportIssue = {
  kind: ImportIssueKind;
  rel: string;
  line: number;
  message: string;
  approximate: boolean;
};

type ImportCycle = { rels: string[]; line: number };

export type ImportReport = {
  issues: ImportIssue[];
  cycles: ImportCycle[];
  truncated: boolean;
};

export type CodeIndexStatus = {
  state: "building" | "ready";
  files: number;
  truncated: boolean;
};

export type CodeLocation = { path: string; line: number; col?: number };

/** Languages the Rust index parses (`code_intel/parse.rs`). */
export const INDEXED_FILE = /\.(rs|tsx?|mts|cts|jsx?|mjs|cjs|py|pyi|go)$/i;

export const codeIntel = {
  status: (root: string) =>
    invoke<CodeIndexStatus>("code_index_status", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  query: (params: {
    root: string;
    mode: CodeQueryMode;
    symbol: string;
    path?: string | null;
    line?: number | null;
    limit?: number;
  }) =>
    invoke<CodeQueryResult>("code_query", {
      root: params.root,
      mode: params.mode,
      symbol: params.symbol,
      path: params.path ?? null,
      line: params.line ?? null,
      limit: params.limit ?? null,
      workspace: currentWorkspaceEnv(),
    }),
  importReport: (root: string) =>
    invoke<ImportReport>("code_import_report", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  preview: (root: string, locations: CodeLocation[]) =>
    invoke<CodeFileGroup[]>("code_preview", {
      root,
      locations,
      workspace: currentWorkspaceEnv(),
    }),
};
