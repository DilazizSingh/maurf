import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** Lifecycle the backend records (`modules/agent_terminal`). */
type SessionStatus =
  | "starting"
  | "running"
  | "exited"
  | "failed"
  | "stopped"
  | "app-closed";

export type AgentSessionRecord = {
  id: string;
  agent: string;
  command: string;
  cwd: string | null;
  /** The terminal pane running it, while that terminal is open. */
  paneId: number | null;
  startedAt: number;
  endedAt: number | null;
  updatedAt: number;
  status: SessionStatus;
  exitCode: number | null;
  /** The agent's own conversation id, kept to resume it. */
  agentSessionId: string | null;
  transcriptPath: string | null;
};

/** A CLI on the login PATH, and the version it reports. */
export type DetectedCli = { found: boolean; version: string | null };

export type AgentLaunch = {
  record: AgentSessionRecord;
  /** What to type into the session's shell. */
  line: string;
  resumed: boolean;
};

export const agentTerminalApi = {
  list: () => invoke<AgentSessionRecord[]>("agent_terminal_list"),
  create: (
    agent: string,
    command: string,
    cwd: string | null,
    paneId: number,
  ) =>
    invoke<AgentLaunch>("agent_terminal_create", {
      agent,
      command,
      cwd,
      paneId,
    }),
  adopt: (agent: string, command: string, cwd: string | null, paneId: number) =>
    invoke<AgentSessionRecord>("agent_terminal_adopt", {
      agent,
      command,
      cwd,
      paneId,
    }),
  relaunch: (id: string, paneId: number) =>
    invoke<AgentLaunch>("agent_terminal_relaunch", { id, paneId }),
  close: (id: string, stopped: boolean, code: number | null) =>
    invoke<void>("agent_terminal_close", { id, stopped, code }),
  forget: (id: string) => invoke<void>("agent_terminal_forget", { id }),
  detect: (programs: string[]) =>
    invoke<DetectedCli[]>("agent_terminal_detect", { programs }),
  onChange: (
    handler: (records: AgentSessionRecord[]) => void,
  ): Promise<UnlistenFn> =>
    listen<AgentSessionRecord[]>("maurf:agent-terminal", (event) =>
      handler(event.payload),
    ),
};
