import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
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
  /** Answered from the previous index while an update was still running. */
  stale: boolean;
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
  /** Canonical root; events for other roots are ignored. */
  key: string;
  /** building: no index yet · indexing: changes being applied · ready */
  state: "building" | "indexing" | "ready";
  files: number;
  truncated: boolean;
  /** Changed directories waiting to be applied. */
  pending: number;
  /** The watcher covers the project, so changes apply as they happen. */
  live: boolean;
  notice: string | null;
};

export type ContextSnapshot = {
  path: string;
  /** Content hash; null when the file cannot be read for the AI. */
  hash: string | null;
  text: string | null;
  /** The text is the editor's unsaved buffer. */
  buffer: boolean;
};

/** One piece of code (or a saved memory entry) sent with a prompt (`code_intel/context.rs`). */
export type ContextItem = {
  id: string;
  path: string;
  rel: string;
  symbol: string | null;
  /** 1-based lines. */
  start: number;
  end: number;
  tokens: number;
  form: "full" | "partial" | "signatures";
  origin: "attached" | "mention" | "pin" | "auto" | "type" | "memory";
  why: string;
};

export type ContextTrace = {
  id: string;
  score: number;
  reasons: { source: string; value: number; note: string }[];
  outcome: string;
};

export type BuiltContext = {
  /** The project index is still being built. */
  building: boolean;
  text: string | null;
  items: ContextItem[];
  ranking: ContextTrace[];
  tokens: number;
  budget: number;
  ms: number;
};

/** What is on screen, used to rank code for a prompt. */
export type ContextSignals = {
  active: string | null;
  open: string[];
  selection: { path: string; from: number; to: number } | null;
  terminal: string | null;
  cwd: string | null;
};

export type ContextAsk = ContextSignals & {
  prompt: string;
  /** Earlier prompts, newest first. */
  earlier: string[];
  pinned: string[];
  removed: string[];
  previous: string[];
  window: number;
  provider: string;
  used: number;
  preview: boolean;
  shareMemory: boolean;
  /** A subtask's own copy of the project, to send the code as it is there. */
  copy: string | null;
};

export type SymbolHit = { id: string; name: string; kind: string; rel: string; line: number };

export type CodeLocation = { path: string; line: number; col?: number };

type ArchLayer = "ui" | "core" | "data" | "network" | "tests" | "tooling";

type Tech = { name: string; area: string; source: string };

/** What Rust detected from manifests, folders and imports (`code_intel/arch.rs`). */
export type ProjectArchitecture = {
  name: string;
  description: string | null;
  languages: { name: string; files: number }[];
  frameworks: Tech[];
  buildSystems: Tech[];
  workspaces: { kind: string; dir: string; members: string[] }[];
  packages: { name: string; dir: string; ecosystem: string }[];
  entryPoints: { rel: string; kind: string }[];
  modules: { name: string; dir: string; layer: ArchLayer; why: string[]; files: number }[];
  layers: { layer: ArchLayer; label: string; modules: string[]; files: number }[];
  configs: { rel: string; kind: string }[];
  tests: {
    frameworks: string[];
    locations: { dir: string; files: number; style: string }[];
    files: number;
  };
  nodes: number;
  edges: number;
  truncated: boolean;
};

export const GRAPH_OPS = ["search", "neighbors", "path", "impact", "tests"] as const;
export type GraphOp = (typeof GRAPH_OPS)[number];

export type GraphNode = {
  /** Pass back as `node`; stable while the thing keeps its path and name. */
  id: string;
  kind:
    | "project"
    | "package"
    | "module"
    | "folder"
    | "config"
    | "dependency"
    | "file"
    | "test"
    | "symbol";
  name: string;
  /** Path from the root; empty for the project and third-party dependencies. */
  rel: string;
  line: number;
  symbolKind: string | null;
  layer: ArchLayer | null;
  test: boolean;
  entry: boolean;
};

export type GraphQuery = {
  op: GraphOp;
  node: string;
  to?: string;
  depth?: number;
  limit?: number;
};

export type GraphAnswer =
  | { op: "search"; items: GraphNode[] }
  | {
      op: "neighbors";
      node: GraphNode;
      groups: {
        kind: string;
        label: string;
        incoming: boolean;
        total: number;
        items: { node: GraphNode; line: number; files: number; approximate: boolean }[];
      }[];
    }
  | {
      op: "path";
      from: GraphNode;
      to: GraphNode;
      overlap: boolean;
      found: boolean;
      undirected: boolean;
      steps: {
        from: GraphNode;
        to: GraphNode;
        label: string;
        line: number;
        incoming: boolean;
        approximate: boolean;
      }[];
    }
  | {
      op: "impact";
      node: GraphNode;
      depth: number;
      direct: number;
      total: number;
      files: number;
      modules: { dir: string; files: number }[];
      tests: number;
      items: { node: GraphNode; depth: number; line: number; approximate: boolean }[];
    }
  | {
      op: "tests";
      node: GraphNode;
      total: number;
      direct: number;
      items: { node: GraphNode; how: "inline" | "direct" | "indirect"; depth: number }[];
    };

type DirCount = { dir: string; files: number };

/** Architecture summary of a folder ("" is the project). */
export type ProjectSummary = {
  scope: string;
  title: string;
  level: "project" | "module" | "folder";
  layer: ArchLayer | null;
  /** Markdown */
  text: string;
  /** The model that wrote `text`; null for the structural summary. */
  model: string | null;
  at: number | null;
  stale: boolean;
  /** Rough tokens one generation uses, answer included. */
  tokens: number;
  /** Project only: summaries missing or out of date. */
  pending: { scopes: number; tokens: number };
  keyFiles: { rel: string; users: number; exports: string[] }[];
  symbols: GraphNode[];
  uses: DirCount[];
  usedBy: DirCount[];
  folders: DirCount[];
  written: string[];
};

/** One model request, prepared in Rust with secrets masked. */
export type SummaryJob = {
  scope: string;
  title: string;
  system: string;
  prompt: string;
  hash: string;
  tokens: number;
};

/** Languages the Rust index parses (`code_intel/parse.rs`). */
export const INDEXED_FILE = /\.(rs|tsx?|mts|cts|jsx?|mjs|cjs|py|pyi|go)$/i;

export const codeIntel = {
  status: (root: string) =>
    invoke<CodeIndexStatus>("code_index_status", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  reindex: (root: string) =>
    invoke<CodeIndexStatus>("code_reindex", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  onStatus: (handler: (status: CodeIndexStatus) => void) =>
    getCurrentWebviewWindow().listen<CodeIndexStatus>("code-intel:status", (e) =>
      handler(e.payload),
    ),
  /** The editor's unsaved text for `path`; null once saved, reverted or closed. */
  setBuffer: (path: string, content: string | null) =>
    invoke<void>("code_buffer_set", {
      path,
      content,
      workspace: currentWorkspaceEnv(),
    }),
  /** Unsaved editor changes as a diff against disk, or null. */
  bufferDiff: (path: string) =>
    invoke<string | null>("code_buffer_diff", {
      path,
      workspace: currentWorkspaceEnv(),
    }),
  snapshot: (paths: string[], text: boolean) =>
    invoke<ContextSnapshot[]>("ai_context_snapshot", {
      paths,
      text,
      workspace: currentWorkspaceEnv(),
    }),
  /** Ranks and picks the code to send with a prompt. */
  buildContext: (root: string, ask: ContextAsk) =>
    invoke<BuiltContext>("ai_context_build", { root, ask, workspace: currentWorkspaceEnv() }),
  searchSymbols: (root: string, query: string, limit: number) =>
    invoke<SymbolHit[]>("ai_symbol_search", { root, query, limit, workspace: currentWorkspaceEnv() }),
  readSymbol: (root: string, id: string) =>
    invoke<{ path: string; text: string; start: number; end: number }>("ai_symbol_read", {
      root,
      id,
      workspace: currentWorkspaceEnv(),
    }),
  /** `text` with literal secrets masked. */
  redact: (text: string) => invoke<string>("ai_redact", { text }),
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
  architecture: (root: string) =>
    invoke<ProjectArchitecture>("project_architecture", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  graph: (root: string, query: GraphQuery) =>
    invoke<GraphAnswer>("project_graph", {
      root,
      ...query,
      workspace: currentWorkspaceEnv(),
    }),
  /** Compact text for the agent; without `op`, the architecture of `node` or the project. */
  graphText: (root: string, query: Partial<GraphQuery>) =>
    invoke<string>("project_graph_text", {
      root,
      ...query,
      workspace: currentWorkspaceEnv(),
    }),
  summary: (root: string, scope: string) =>
    invoke<ProjectSummary>("project_summary", {
      root,
      scope,
      workspace: currentWorkspaceEnv(),
    }),
  /** Requests for one scope, or (null) for every summary missing or out of date. */
  summaryPlan: (root: string, scope: string | null) =>
    invoke<SummaryJob[]>("project_summary_plan", {
      root,
      scope,
      workspace: currentWorkspaceEnv(),
    }),
  storeSummary: (root: string, job: SummaryJob, text: string, model: string) =>
    invoke<void>("project_summary_store", {
      root,
      scope: job.scope,
      hash: job.hash,
      text,
      model,
      workspace: currentWorkspaceEnv(),
    }),
  /** Writes ARCHITECTURE.md; "exists" means a file Maurf did not write was left alone. */
  exportSummary: (root: string, overwrite: boolean) =>
    invoke<{ status: "written" | "exists"; path: string }>("project_summary_export", {
      root,
      overwrite,
      workspace: currentWorkspaceEnv(),
    }),
  preview: (root: string, locations: CodeLocation[]) =>
    invoke<CodeFileGroup[]>("code_preview", {
      root,
      locations,
      workspace: currentWorkspaceEnv(),
    }),
};
