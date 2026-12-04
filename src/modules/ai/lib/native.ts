import { Channel, invoke } from "@tauri-apps/api/core";
import { currentWorkspaceEnv, type WorkspaceEnv } from "@/modules/workspace";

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
  projectDetectCommands: (root: string) =>
    invoke<ProjectCommands>("project_detect_commands", {
      root,
      workspace: currentWorkspaceEnv(),
    }),
};
