import { Channel, invoke } from "@tauri-apps/api/core";
import { currentWorkspaceEnv, type WorkspaceEnv } from "@/modules/workspace";
import type { ModelStamp } from "./modelOptions";
import type { ModelTarget } from "./modelTarget";

export type ReadResult =
  | { kind: "text"; content: string; size: number }
  | { kind: "binary"; size: number }
  | { kind: "toolarge"; size: number; limit: number };

export type DirEntry = {
  name: string;
  kind: "file" | "dir" | "symlink";
  size: number;
  mtime: number;
  gitignored: boolean;
};

export type BgStatus = "starting" | "running" | "crashed" | "stopped";

export type ProjectCommands = {
  run: { command: string; source: string }[];
  test: { command: string; source: string }[];
};

export type LiveRunOutput = {
  stdout: string;
  stderr: string;
  exit_code: number | null;
  timed_out: boolean;
  truncated: boolean;
  cwd: string;
  cwd_after: string;
  duration_ms: number;
  cancelled: boolean;
  problems: Problem[];
  tests: TestSummary | null;
  /** Runs in a row showing the same error; see `fix_limit_reached`. */
  fix_attempt: number;
  fix_limit_reached: boolean;
};

export type Problem = {
  file: string;
  line: number;
  column: number | null;
  severity: "error" | "warning";
  message: string;
  source: string;
};

export type TestSummary = {
  framework: string;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  failures: {
    name: string;
    file: string | null;
    line: number | null;
    message: string;
  }[];
};

export type ActionInput = {
  tool: string;
  /** The task's agent: its definition may forbid the action. */
  agent?: string | null;
  command?: string | null;
  paths: string[];
  root: string | null;
  cwd: string | null;
  task_files: string[];
  strictness: "ask_always" | "risky_only" | "never_in_project";
  granted: string[];
};

export type ActionRisk = {
  kind: string;
  label: string;
  reason: string;
  system: boolean;
};

export type ActionAssessment = {
  ask: boolean;
  risks: ActionRisk[];
  paths: string[];
  grant_keys: string[];
  /** It leaves the agent's isolated copy: it will not run, so nobody is asked. */
  refused?: string | null;
};

export type CheckpointSummary = {
  id: string;
  task_id: string;
  label: string;
  created_ms: number;
  paths: string[];
};

export type CheckpointChange = {
  path: string;
  action: "revert" | "recreate" | "delete" | "unchanged" | "unavailable";
  added: number;
  removed: number;
};

/** Saved state of an agent task (Rust redacts the text before writing). */
export type TaskRecord = {
  id: string;
  goal: string;
  root: string | null;
  model_id: string;
  started_at: number;
  ended_at: number | null;
  state: string;
  step: string | null;
  error: string | null;
  files_changed: string[];
  checkpoints: string[];
  plan: { title: string; status: string }[];
  tools: { name: string; label: string; ok: boolean }[];
};

export type HistoryEvent = {
  kind: "text" | "tool";
  name?: string;
  text?: string;
  args?: string;
  result?: string;
  ok?: boolean;
  ms?: number;
  approval?: "approved" | "rejected";
  exit_code?: number;
};

export type HistoryFileChange = {
  path: string;
  added: number;
  removed: number;
  diff?: string;
  note?: string;
};

type HistoryBase = {
  id: string;
  session: string;
  goal: string;
  model_id: string;
  role: string | null;
  root: string | null;
  started_at: number;
  ended_at: number | null;
  state: string;
  error: string | null;
};

export type HistoryEntry = HistoryBase & {
  outcome: string | null;
  events: HistoryEvent[];
  files: HistoryFileChange[];
};

export type HistoryEntryInput = Omit<HistoryEntry, "files"> & {
  files_changed: string[];
  checkpoints: string[];
  /** The model that changed files last, for the scoreboard. */
  changed_by: ModelStamp | null;
};

export type HistorySummary = HistoryBase & {
  files: string[];
  tools: number;
  rejected: number;
};

export type HistoryFilter = {
  query?: string;
  state?: string;
  since?: number;
  file?: string;
};

export type AgentRole = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  /** The only tools a task with this role is given. */
  tools: string[];
  model: string | null;
  /** A file-defined agent's step limit (agent_defs.rs). */
  max_steps?: number | null;
  icon?: string;
  color?: string;
  /** Defined by an agent file, not agent-roles.toml. */
  custom?: boolean;
};

/** A custom agent as its file says (agent_defs.rs). */
export type AgentDef = {
  name: string;
  description: string;
  icon: string;
  color: string;
  /** A model id, "coding", "reasoning" or "fast"; "" or "routing" lets routing choose. */
  model: string;
  max_steps?: number | null;
  tools: string[];
  instructions: string;
  permissions: { files: "read-only" | "edit"; commands: string[]; network: boolean };
  context: { focus: string[]; ignore: string[] };
};

export type AgentProblem = { level: "error" | "warning"; field: string; message: string };

export type LoadedAgent = {
  /** `<name>` for the user's, `@<name>` for a project's, `template:…` for templates. */
  id: string;
  source: "global" | "project" | "template" | "user-template";
  file: string;
  markdown: boolean;
  def: AgentDef;
  /** The tools it gets: those it lists that its permissions allow. */
  tools: string[];
  persona: string;
  elevated: boolean;
  enabled: boolean;
  why_disabled: string | null;
  problems: AgentProblem[];
};

export type AgentLibrary = {
  agents: LoadedAgent[];
  templates: LoadedAgent[];
  errors: { file: string; error: string }[];
  project: { root: string; hash: string; trusted: boolean; needs_trust: boolean } | null;
  global_dir: string;
  project_dir: string | null;
  known_tools: string[];
  icons: string[];
  colors: string[];
};

export type AgentScope = "global" | "project" | "template";

export type RolesLoad = {
  roles: AgentRole[];
  path: string;
  error: string | null;
  /** What the user's own agents may use in a subtask. */
  delegated_tools: string[];
};

export type NewSubtask = {
  id: string;
  title: string;
  /** Left out: the agent that suits the subtask best. */
  role?: string;
  prompt: string;
  depends_on?: string[];
  expected_output?: string;
  /** Files it will likely touch. */
  files?: string[];
  /** An option key; null for the agent's own model. */
  model?: string | null;
};

export type SubtaskState =
  /** An agent handed it over; the user has not agreed yet. */
  | "proposed"
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "blocked"
  | "skipped"
  | "cancelled";

export type Subtask = {
  id: string;
  title: string;
  role: string;
  prompt: string;
  deps: string[];
  state: SubtaskState;
  child: string | null;
  workspace: string | null;
  result: string | null;
  files: string[];
  /** Model requests of the current attempt. */
  steps: number;
  expected: string;
  likely_files: string[];
  model: string | null;
  attempts: number;
  /** The subtask whose agent handed this work over. */
  from: string | null;
  /** What its agents' requests used, every attempt included. */
  tokens: number;
  cost: number;
};

export type BoardLimits = {
  max_running: number;
  max_agents: number;
  max_total_steps: number;
  max_subtask_steps: number;
  max_tokens: number;
  max_cost: number;
  max_disk_gb: number;
};

/** The merged result of a plan and its checks (agent_merge.rs). */
export type BoardMerge = {
  state:
    | "merging"
    | "resolving"
    | "checking"
    | "ask"
    | "passed"
    | "unchecked"
    | "failed"
    | "conflicts"
    | "error"
    | "cancelled";
  workspace: string | null;
  files: string[];
  conflicts: string[];
  /** Conflicts the integrator proposed a resolution for. */
  resolved: string[];
  checks: {
    command: string;
    state: "waiting" | "running" | "passed" | "failed" | "cancelled";
    output: string;
    ms: number;
  }[];
  error: string | null;
};

export type Board = {
  session: string;
  goal: string;
  state: "draft" | "running" | "merging" | "replan" | "done" | "cancelled";
  created_ms: number;
  steps: number;
  subtasks: Subtask[];
  limits: BoardLimits & { max_subtasks: number; max_attempts: number; max_replans: number };
  rev: number;
  root: string;
  tokens: number;
  cost: number;
  unpriced: boolean;
  agents: number;
  replans: number;
  /** Why agents work in the project itself instead of isolated copies. */
  shared: string | null;
  checks: string[];
  merge: BoardMerge | null;
  /** The limit that holds the run until the user raises it. */
  hold: string | null;
  /** Nothing goes on without the user. */
  waiting: boolean;
  /** Bytes all agent copies took when last measured. */
  disk: number;
  /** Its checks, run in the project after the user accepted changes. */
  verified: BoardMerge | null;
};

/** What the user does with a plan; agents have no way to. */
export type BoardAction =
  | { kind: "run"; shared: string | null; reviewed: boolean }
  | { kind: "retry" | "skip" | "accept"; id: string }
  | { kind: "assign"; id: string; role: string; model: string | null }
  | { kind: "revise"; id: string; title: string; prompt: string }
  | { kind: "raise" | "recheck" | "finish" | "replan" | "cancel" };

/** One plan in the run history (agent_board.rs). */
export type RunSummary = {
  session: string;
  goal: string;
  state: Board["state"];
  created_ms: number;
  root: string;
  tokens: number;
  cost: number;
  unpriced: boolean;
  max_cost: number;
  subtasks: number;
  done: number;
  failed: number;
  outcome:
    | "review"
    | "running"
    | "checking"
    | "replanning"
    | "passed"
    | "unchecked"
    | "checks-failed"
    | "conflicts"
    | "done"
    | "stopped"
    | "interrupted";
};

/** A project instructions file (team.rs). */
export type InstructionSource = {
  file: "AGENTS.md" | ".maurf/instructions.md";
  path: string;
  status: "missing" | "new" | "changed" | "trusted" | "declined";
  content: string;
  hash: string;
  tokens: number;
  clipped: boolean;
  error: string | null;
};

export type ProjectInstructions = {
  sources: InstructionSource[];
  /** What every request of the project gets: the trusted files, in order. */
  text: string;
  tokens: number;
  clipped: boolean;
};

export type TeamChoice = "accept" | "merge" | "ignore";

/** `.maurf/models.toml`; models are written provider/model. */
export type TeamModels = {
  recommended: string[];
  routing: Record<string, string[]>;
  budgets: { run?: number | null; daily?: number | null; monthly?: number | null; hard_stop: boolean };
};

export type TeamModelsView = {
  file: string;
  exists: boolean;
  config: TeamModels | null;
  error: string | null;
  hash: string;
  choice: TeamChoice | null;
  pending: boolean;
  models: { reference: string; provider: string; available: boolean }[];
  /** Providers the config uses that the user has no key for. */
  missing: string[];
  rules: Record<string, string>;
};

/** One item of a shared conversation (share.rs). */
export type ShareItem = {
  id: number;
  kind: "prompt" | "context" | "reply" | "tool" | "diff" | "outcome";
  title: string;
  text: string;
  redacted: number;
};

export type SharedConversation = {
  format: string;
  version: number;
  title: string;
  kind: "chat" | "run";
  created_ms: number;
  items: ShareItem[];
};

export type ShareSource = {
  title: string;
  kind: "chat" | "run";
  messages?: unknown[];
  run?: unknown;
  diffs?: { file: string; diff: string }[];
  outcome?: string | null;
};

/** A message between a plan's agents, the orchestrator and the user (agent_bus.rs). */
export type BusMessage = {
  id: number;
  kind: "request" | "response" | "handoff" | "question" | "finding" | "status" | "blocker";
  /** A subtask's id, `orchestrator` or `user`. */
  from: string;
  /** Null for everyone. */
  to: string | null;
  task: string | null;
  at: number;
  text: string;
  files: string[];
  reply_to: number | null;
  /** The shared item it is about. */
  item: string | null;
  /** Who has a question now, or how it ended. */
  stage: "agent" | "orchestrator" | "user" | "answered" | "dropped" | null;
};

export type SharedKind = "decision" | "finding" | "file" | "constraint" | "contract";

/** Something a plan's agents know together (agent_context.rs). */
export type SharedItem = {
  id: string;
  kind: SharedKind;
  title: string;
  text: string;
  files: string[];
  author: string;
  version: number;
  at: number;
  pinned: boolean;
  history: { version: number; text: string; author: string; at: number }[];
  /** Writes that would have replaced someone else's. */
  proposals: { text: string; author: string; at: number }[];
  /** The newest version each subtask was given. */
  used: Record<string, number>;
  removed: boolean;
};

export type FileClaim = { file: string; task: string; at: number };

export type SharedWrite = {
  id?: string;
  kind: SharedKind;
  title: string;
  text: string;
  files?: string[];
  /** The version it builds on. */
  version?: number;
};

/** What the user does with the shared context; agents have `busShare`. */
export type SharedEdit =
  | ({ op: "save" } & SharedWrite)
  | { op: "pin"; id: string; on: boolean }
  | { op: "remove"; id: string }
  | { op: "resolve"; id: string; take: number | null };

/** An `agent-bus` event. `run` is the plan's `created_ms`. */
export type BusChanges = {
  session: string;
  run: number;
  changes: ({ message: BusMessage } | { item: SharedItem } | { claim: FileClaim })[];
};

export type BusSnapshot = { run: number; messages: BusMessage[]; items: SharedItem[]; claims: FileClaim[] };

export type BoardStart = {
  id: string;
  title: string;
  role: string;
  model: string | null;
  prompt: string;
  attempt: number;
  overlays: string[];
};

export type AgentWorkspace = {
  id: string;
  root: string;
  path: string;
  mode: "git" | "copy";
  branch: string | null;
  created_ms: number;
  files: number;
  session: string | null;
  /** Files in which the work it started from overlaps. */
  conflicts: string[];
};

export type WorkspaceChange = {
  rel: string;
  kind: "added" | "modified" | "deleted";
  conflict: boolean;
};

export type WorkspaceFileReview = WorkspaceChange & {
  path: string;
  binary: boolean;
  original: string;
  proposed: string;
  conflicts: number;
  /** The integrator resolved agents' overlapping changes; the user must look at it. */
  resolved: boolean;
  /** Hex hash of the project file as shown; apply refuses if it changed. */
  expect: string | null;
  diff: string;
  added: number;
  removed: number;
};

/** A size on disk: "0.3 GB", "12 MB". */
export const gigabytes = (bytes: number) =>
  bytes >= 1e8 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : `${Math.ceil(bytes / 2 ** 20)} MB`;

/** A file of one agent's own work, against what it started from. */
export type WorkspaceFileDiff = Pick<WorkspaceFileReview, "rel" | "kind" | "binary" | "diff" | "added" | "removed">;

/** An agent copy nothing uses any more. */
export type Leftover = { id: string; root: string | null; created_ms: number; bytes: number; why: "crash" | "unused" };

/** A file someone changed after the task last saved. */
export type FileDrift = { path: string; change: "modified" | "deleted" | "created" };

export type RestoreReport = {
  written: string[];
  deleted: string[];
  failed: [string, string][];
  safety_checkpoint: string | null;
};

export type CommandOutput = {
  stdout: string;
  stderr: string;
  exit_code: number | null;
  timed_out: boolean;
  truncated: boolean;
};

type GrepHit = {
  path: string;
  rel: string;
  line: number;
  text: string;
};

export type GrepResponse = {
  hits: GrepHit[];
  truncated: boolean;
  files_scanned: number;
};

type GlobHit = { path: string; rel: string };
export type GlobResponse = { hits: GlobHit[]; truncated: boolean };

export const native = {
  workspaceCurrentDir: () => invoke<string>("workspace_current_dir"),
  workspaceAuthorize: (path: string) =>
    invoke<string>("workspace_authorize", {
      path,
      workspace: currentWorkspaceEnv(),
    }),
  readProjectMemory: (root: string, checkedPath: string, workspace: WorkspaceEnv) =>
    invoke<string | null>("fs_read_project_memory", {
      root,
      checkedPath,
      workspace,
    }),
  readFile: (path: string) =>
    invoke<ReadResult>("ai_read_file", {
      path,
      workspace: currentWorkspaceEnv(),
    }),
  writeFile: (path: string, content: string) =>
    invoke<void>("fs_write_file", {
      path,
      content,
      workspace: currentWorkspaceEnv(),
    }),
  canonicalize: (path: string, workspace = currentWorkspaceEnv()) =>
    invoke<string>("fs_canonicalize", {
      path,
      workspace,
    }),
  createFile: (path: string) =>
    invoke<void>("fs_create_file", { path, workspace: currentWorkspaceEnv() }),
  createDir: (path: string) =>
    invoke<void>("fs_create_dir", { path, workspace: currentWorkspaceEnv() }),
  // AI tooling never sees dot-prefixed entries regardless of the user's
  // explorer preference — keeps .git / .env / .ssh out of agent context.
  readDir: (path: string) =>
    invoke<DirEntry[]>("ai_read_dir", {
      path,
      showHidden: false,
      workspace: currentWorkspaceEnv(),
    }),
  grep: (params: {
    pattern: string;
    root: string;
    glob?: string[];
    caseInsensitive?: boolean;
    maxResults?: number;
  }) =>
    invoke<GrepResponse>("ai_grep", {
      pattern: params.pattern,
      root: params.root,
      glob: params.glob ?? null,
      caseInsensitive: params.caseInsensitive ?? null,
      maxResults: params.maxResults ?? null,
      workspace: currentWorkspaceEnv(),
    }),
  glob: (params: { pattern: string; root: string; maxResults?: number }) =>
    invoke<GlobResponse>("ai_glob", {
      pattern: params.pattern,
      root: params.root,
      maxResults: params.maxResults ?? null,
      workspace: currentWorkspaceEnv(),
    }),
  runCommand: (
    command: string,
    cwd?: string | null,
    timeoutSecs?: number,
  ) =>
    invoke<CommandOutput>("shell_run_command", {
      command,
      cwd: cwd ?? null,
      timeoutSecs: timeoutSecs ?? null,
      workspace: currentWorkspaceEnv(),
    }),

  shellSessionOpen: (cwd?: string | null) =>
    invoke<number>("shell_session_open", {
      cwd: cwd ?? null,
      workspace: currentWorkspaceEnv(),
    }),
  shellSessionRun: (
    id: number,
    command: string,
    cwd?: string | null,
    timeoutSecs?: number,
  ) =>
    invoke<{
      stdout: string;
      stderr: string;
      exit_code: number | null;
      timed_out: boolean;
      truncated: boolean;
      cwd_after: string;
    }>("shell_session_run", {
      id,
      command,
      cwd: cwd ?? null,
      timeoutSecs: timeoutSecs ?? null,
      workspace: currentWorkspaceEnv(),
    }),
  /** `shellSessionRun` that streams redacted output to `onOutput` while it
   * runs; `shellRunCancel(runId)` kills its whole process tree. */
  shellSessionRunLive: (
    id: number,
    command: string,
    cwd: string | null,
    timeoutSecs: number | undefined,
    runId: string,
    onOutput: (chunk: string) => void,
  ) => {
    const channel = new Channel<string>();
    channel.onmessage = onOutput;
    return invoke<LiveRunOutput>("shell_session_run_live", {
      id,
      command,
      cwd,
      timeoutSecs: timeoutSecs ?? null,
      workspace: currentWorkspaceEnv(),
      runId,
      onOutput: channel,
    });
  },
  shellRunCancel: (runId: string) =>
    invoke<void>("shell_run_cancel", { runId }),
  /** Saves shown output to a temp log; returns the shell command that prints it. */
  shellWriteRunLog: (runId: string, text: string) =>
    invoke<string>("shell_write_run_log", { runId, text }),
  shellSessionClose: (id: number) =>
    invoke<void>("shell_session_close", { id }),
  /** `session` tags it so stopping that chat stops it too. */
  shellBgSpawn: (
    command: string,
    cwd?: string | null,
    session?: string | null,
  ) =>
    invoke<number>("shell_bg_spawn", {
      command,
      cwd: cwd ?? null,
      workspace: currentWorkspaceEnv(),
      session: session ?? null,
    }),
  /** Logs come back redacted and without colour codes. */
  shellBgLogs: (handle: number, sinceOffset?: number) =>
    invoke<{
      bytes: string;
      next_offset: number;
      dropped: number;
      exited: boolean;
      exit_code: number | null;
      status: BgStatus;
      urls: string[];
      /** Where it crashed (only when status is "crashed"). */
      problems: Problem[];
    }>("shell_bg_logs", { handle, sinceOffset: sinceOffset ?? null }),
  shellBgKill: (handle: number) => invoke<void>("shell_bg_kill", { handle }),
  shellBgRestart: (handle: number) =>
    invoke<void>("shell_bg_restart", { handle }),
  shellBgKillSession: (session: string) =>
    invoke<void>("shell_bg_kill_session", { session }),
  shellBgKillUnder: (root: string) =>
    invoke<void>("shell_bg_kill_under", { root }),
  shellBgList: () =>
    invoke<
      {
        handle: number;
        command: string;
        cwd: string | null;
        started_at_ms: number;
        exited: boolean;
        exit_code: number | null;
        status: BgStatus;
        urls: string[];
      }[]
    >("shell_bg_list"),
  /** Risky-action check behind every mutating agent tool (agent_guard.rs). */
  assessAction: (input: ActionInput) =>
    invoke<ActionAssessment>("agent_assess_action", {
      input,
      workspace: currentWorkspaceEnv(),
    }),
  /** Copies the current state of `paths` into a checkpoint before the agent changes them. */
  checkpointRecord: (request: {
    session: string;
    checkpoint: string;
    task: string;
    label: string;
    paths: string[];
  }) =>
    invoke<void>("agent_checkpoint_record", {
      request,
      workspace: currentWorkspaceEnv(),
    }),
  checkpointList: (session: string) =>
    invoke<CheckpointSummary[]>("agent_checkpoint_list", { session }),
  checkpointPreview: (session: string, checkpoint: string) =>
    invoke<CheckpointChange[]>("agent_checkpoint_preview", {
      session,
      checkpoint,
      workspace: currentWorkspaceEnv(),
    }),
  checkpointRestore: (session: string, checkpoint: string) =>
    invoke<RestoreReport>("agent_checkpoint_restore", {
      session,
      checkpoint,
      workspace: currentWorkspaceEnv(),
    }),
  checkpointDeleteSession: (session: string) =>
    invoke<void>("agent_checkpoint_delete_session", { session }),
  taskSave: (session: string, task: TaskRecord) =>
    invoke<void>("agent_task_save", { session, task, workspace: currentWorkspaceEnv() }),
  taskLoad: (session: string) =>
    invoke<TaskRecord | null>("agent_task_load", { session }),
  taskCheck: (session: string) =>
    invoke<FileDrift[]>("agent_task_check", { session, workspace: currentWorkspaceEnv() }),
  taskDelete: (session: string) => invoke<void>("agent_task_delete", { session }),
  /** Redacted, capped and diffed in Rust (agent_history.rs). */
  historySave: (entry: HistoryEntryInput) =>
    invoke<void>("agent_history_save", { entry, workspace: currentWorkspaceEnv() }),
  historyList: (filter?: HistoryFilter) =>
    invoke<HistorySummary[]>("agent_history_list", { filter: filter ?? null }),
  historyGet: (id: string) => invoke<HistoryEntry | null>("agent_history_get", { id }),
  historyClear: () => invoke<void>("agent_history_clear"),
  /** Specialist roles from `agent-roles.toml` (agent_roles.rs). */
  rolesLoad: () => invoke<RolesLoad>("agent_roles_load"),
  /** What a team shares through the project's files (team.rs). */
  teamInstructions: (root: string) =>
    invoke<ProjectInstructions>("team_instructions", { root, workspace: currentWorkspaceEnv() }),
  teamInstructionsTrust: (root: string, file: string, hash: string, trusted: boolean) =>
    invoke<ProjectInstructions>("team_instructions_trust", { root, file, hash, trusted, workspace: currentWorkspaceEnv() }),
  teamInstructionsSave: (root: string, file: string, content: string) =>
    invoke<ProjectInstructions>("team_instructions_save", { root, file, content, workspace: currentWorkspaceEnv() }),
  teamModels: (root: string, connected: string[]) =>
    invoke<TeamModelsView>("team_models", { root, connected, workspace: currentWorkspaceEnv() }),
  teamModelsChoose: (root: string, hash: string, choice: TeamChoice | null, connected: string[]) =>
    invoke<TeamModelsView>("team_models_choose", { root, hash, choice, connected, workspace: currentWorkspaceEnv() }),
  teamModelsSave: (root: string, connected: string[], config: TeamModels | null, from: string | null) =>
    invoke<TeamModelsView>("team_models_save", { root, connected, config, from, workspace: currentWorkspaceEnv() }),
  teamModelsExport: (config: TeamModels, path: string) => invoke<void>("team_models_export", { config, path }),
  /** Conversations and runs as files a team shares (share.rs). */
  sharePreview: (source: ShareSource) => invoke<SharedConversation>("share_preview", { source }),
  shareSave: (shared: SharedConversation, path: string | null, root: string | null) =>
    invoke<string>("share_save", { shared, path, root, workspace: currentWorkspaceEnv() }),
  shareList: (root: string) =>
    invoke<{ file: string; title: string; kind: "chat" | "run"; created_ms: number; items: number }[]>("share_list", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
  shareOpen: (path: string) =>
    invoke<{ shared: SharedConversation; turns: { role: "user" | "assistant"; text: string }[]; file: string }>(
      "share_open",
      { path },
    ),
  /** Custom agents and templates from their files (agent_defs.rs). */
  defsLoad: (root: string | null) =>
    invoke<AgentLibrary>("agent_defs_load", { root, workspace: currentWorkspaceEnv() }),
  defsCheck: (def: AgentDef) =>
    invoke<{ problems: AgentProblem[]; tools: string[]; elevated: boolean }>("agent_defs_check", { def }),
  defsSave: (root: string | null, scope: AgentScope, id: string | null, def: AgentDef, markdown: boolean) =>
    invoke<{ id: string; library: AgentLibrary }>("agent_defs_save", {
      root,
      scope,
      id,
      def,
      markdown,
      workspace: currentWorkspaceEnv(),
    }),
  defsDelete: (root: string | null, id: string) =>
    invoke<AgentLibrary>("agent_defs_delete", { root, id, workspace: currentWorkspaceEnv() }),
  defsTrust: (root: string | null, hash: string, trusted: boolean) =>
    invoke<AgentLibrary>("agent_defs_trust", { root, hash, trusted, workspace: currentWorkspaceEnv() }),
  defsImport: (root: string | null, path: string, scope: AgentScope) =>
    invoke<{ imported: { added: string[]; skipped: { file: string; error: string }[] }; library: AgentLibrary }>(
      "agent_defs_import",
      { root, path, scope, workspace: currentWorkspaceEnv() },
    ),
  defsExport: (root: string | null, ids: string[], path: string) =>
    invoke<void>("agent_defs_export", { root, ids, path, workspace: currentWorkspaceEnv() }),
  defsDraft: (target: ModelTarget, description: string) =>
    invoke<AgentDef>("agent_defs_draft", { target, description }),
  /** The coordinator's task board; limits are enforced in agent_board.rs.
   *  Every change also comes as an `agent-board` event. */
  boardPlan: (
    session: string,
    root: string,
    goal: string,
    subtasks: NewSubtask[],
    agents: AgentRole[],
    limits: BoardLimits,
  ) =>
    invoke<Board>("agent_board_plan", {
      session,
      root,
      goal,
      subtasks,
      agents,
      limits,
      workspace: currentWorkspaceEnv(),
    }),
  boardEdit: (session: string, subtasks: NewSubtask[], checks: string[], agents: AgentRole[]) =>
    invoke<Board>("agent_board_edit", { session, subtasks, checks, agents }),
  boardAct: (session: string, action: BoardAction, agents: AgentRole[]) =>
    invoke<Board>("agent_board_act", { session, action, agents }),
  boardStart: (session: string) =>
    invoke<[Board, BoardStart[]]>("agent_board_start", { session }),
  boardAttach: (session: string, id: string, attempt: number, child: string, workspace: string | null) =>
    invoke<Board>("agent_board_attach", { session, id, attempt, child, workspace }),
  boardFinish: (
    session: string,
    id: string,
    attempt: number,
    ok: boolean,
    result: string,
    files: string[],
  ) => invoke<Board>("agent_board_finish", { session, id, attempt, ok, result, files }),
  /** Merges the finished agents' work and runs the plan's checks. */
  boardMerge: (session: string, strictness: ActionInput["strictness"]) =>
    invoke<Board>("agent_board_merge", { session, strictness, workspace: currentWorkspaceEnv() }),
  /** Has `target` propose how overlapping changes go together, then checks. */
  boardResolve: (session: string, target: ModelTarget, strictness: ActionInput["strictness"]) =>
    invoke<Board>("agent_board_resolve", { session, target, strictness, workspace: currentWorkspaceEnv() }),
  /** Runs a plan's checks in the project; answers when they are through. */
  boardVerify: (session: string, strictness: ActionInput["strictness"], allowed: boolean) =>
    invoke<Board>("agent_board_verify", { session, strictness, allowed, workspace: currentWorkspaceEnv() }),
  boardVerifyStop: (session: string) => invoke<Board>("agent_board_verify_stop", { session }),
  /** Stops what an earlier run of the app's chats left; returns every subtask
   *  chat with its agent. */
  boardRestore: () => invoke<[chat: string, agent: string][]>("agent_board_restore"),
  boardGet: (session: string) => invoke<Board | null>("agent_board_get", { session }),
  /** Every chat's newest plan, newest first. */
  boardList: () => invoke<RunSummary[]>("agent_board_list"),
  /** Messages and shared context of a plan's agents (agent_bus.rs). `chat` is a
   *  running subtask's chat: Rust signs what it sends with that subtask. */
  busAsk: (chat: string, to: string, question: string, target: ModelTarget | null) =>
    invoke<string>("agent_bus_ask", { chat, to, question, target }),
  busAnswer: (chat: string, id: number, answer: string) => invoke<void>("agent_bus_answer", { chat, id, answer }),
  busHandoff: (chat: string, to: string, title: string, work: string, files: string[], agents: AgentRole[]) =>
    invoke<string>("agent_bus_handoff", { chat, to, title, work, files, agents }),
  busShare: (chat: string, item: SharedWrite) => invoke<string>("agent_bus_share", { chat, item }),
  busRead: (chat: string, query: string) => invoke<string>("agent_bus_read", { chat, query }),
  busClaim: (chat: string, root: string, paths: string[]) => invoke<void>("agent_bus_claim", { chat, root, paths }),
  /** What the agent has not seen; with `last`, what it must not leave behind. */
  busInbox: (chat: string, last: boolean) => invoke<string | null>("agent_bus_inbox", { chat, last }),
  busGet: (session: string) => invoke<BusSnapshot>("agent_bus_get", { session }),
  /** The user's answer; null leaves the question to the agent. */
  busReply: (session: string, id: number, text: string | null) => invoke<void>("agent_bus_reply", { session, id, text }),
  busEdit: (session: string, edit: SharedEdit) => invoke<void>("agent_bus_edit", { session, edit }),
  busDigest: (session: string) => invoke<string | null>("agent_bus_digest", { session }),
  busDelete: (session: string) => invoke<void>("agent_bus_delete", { session }),
  /** Isolated working copies for delegated agents (agent_workspace.rs). */
  workspaceIsGit: (root: string) => invoke<boolean>("agent_workspace_is_git", { root }),
  /** Why `root` can't have isolated copies, if so. */
  workspaceUnsupported: (root: string) =>
    invoke<string | null>("agent_workspace_unsupported", { root, workspace: currentWorkspaceEnv() }),
  workspaceCreate: (
    root: string,
    id: string,
    git: boolean,
    session: string | null,
    overlays: string[],
    sharePackages: boolean,
  ) =>
    invoke<AgentWorkspace>("agent_workspace_create", {
      sharePackages,
      root,
      id,
      git,
      session,
      overlays,
      workspace: currentWorkspaceEnv(),
    }),
  workspaceChanges: (id: string) =>
    invoke<WorkspaceChange[]>("agent_workspace_changes", { id }),
  workspaceReview: (id: string) =>
    invoke<WorkspaceFileReview[]>("agent_workspace_review", { id }),
  workspaceApply: (id: string, rel: string, merged: string | null, expect: string | null) =>
    invoke<string>("agent_workspace_apply", { id, rel, merged, expect }),
  workspaceDiscard: (id: string, keepBranch: boolean) =>
    invoke<void>("agent_workspace_discard", { id, keepBranch }),
  workspaceList: () => invoke<AgentWorkspace[]>("agent_workspace_list"),
  workspaceDiffs: (id: string) => invoke<WorkspaceFileDiff[]>("agent_workspace_diffs", { id }),
  /** Removes every copy and branch of an ended plan; returns the copies' ids. */
  workspaceDiscardPlan: (session: string) => invoke<string[]>("agent_workspace_discard_plan", { session }),
  workspaceLeftovers: () => invoke<Leftover[]>("agent_workspace_leftovers"),
  workspaceSettleLeftovers: (ids: string[], keep: boolean) =>
    invoke<void>("agent_workspace_settle_leftovers", { ids, keep }),
  /** Bytes all agent copies take. */
  workspaceUsage: () => invoke<number>("agent_workspace_usage"),
  /** Why an isolated agent's tool call may not use these paths; null lets it. */
  confine: (chat: string, tool: string, paths: string[]) =>
    invoke<string | null>("agent_confine", { chat, tool, paths }),
  projectDetectCommands: (root: string) =>
    invoke<ProjectCommands>("project_detect_commands", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
};
