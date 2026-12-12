import { toast } from "sonner";
import { create } from "zustand";
import { useChatStore } from "@/modules/ai/store/chatStore";
import {
  AGENT_LAUNCHERS,
  type AgentLaunchCommands,
} from "@/modules/agents/lib/launcher";
import {
  type AgentModelEvent,
  type AgentRegistry,
  type AgentSignalEvent,
  emptyRegistry,
  reduceAgents,
} from "@/modules/agents/model";
import {
  enableAgentHooks,
  signalToModelEvent,
  subscribeAgentEvents,
} from "@/modules/control/agents";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  disposeSession,
  handOffSession,
  leafIdForPty,
  ptyIdForLeaf,
  subscribeAgentSignals,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal";
import {
  type AgentLaunch,
  type AgentSessionRecord,
  agentTerminalApi,
} from "./lib/api";
import { sessionStatus } from "./lib/status";

/**
 * Panel sessions take terminal pane ids from their own range, far above what
 * tabs allocate. Panes moved here from a tab keep their id, so `ownPanes`
 * says which PTYs and hooks belong to the panel.
 */
const PANE_BASE = 0x4000_0000;
let nextPane = PANE_BASE;
const ownPanes = new Set<number>();
const isPanelPane = (id: number) => ownPanes.has(id);

function allocatePane(): number {
  const id = nextPane++;
  ownPanes.add(id);
  return id;
}

type State = {
  /** Every recorded session, newest first (mirrors the backend). */
  records: AgentSessionRecord[];
  loaded: boolean;
  activeId: string | null;
  /** The agent picker is open over the sessions. */
  picking: boolean;
  /** Live activity of panel agents, from hooks and shell signals. */
  live: AgentRegistry;
};

export const useAgentTerminalStore = create<State>(() => ({
  records: [],
  loaded: false,
  activeId: null,
  picking: false,
  live: emptyRegistry,
}));

const set = useAgentTerminalStore.setState;
const get = useAgentTerminalStore.getState;

function upsert(record: AgentSessionRecord): void {
  set((s) => ({
    records: s.records.some((r) => r.id === record.id)
      ? s.records.map((r) => (r.id === record.id ? record : r))
      : [record, ...s.records],
  }));
}

function dispatch(event: AgentModelEvent): void {
  set((s) => {
    const live = reduceAgents(s.live, event);
    return live === s.live ? s : { live };
  });
}

export function liveAgentFor(record: AgentSessionRecord, live: AgentRegistry) {
  if (record.paneId === null) return undefined;
  const ptyId = ptyIdForLeaf(record.paneId);
  return ptyId === null ? undefined : live[ptyId];
}

let started = false;

/** Loads the sessions and starts following them; safe to call repeatedly. */
export function ensureAgentTerminal(): void {
  if (started) return;
  started = true;
  void agentTerminalApi
    .onChange((records) => set({ records, loaded: true }))
    .catch((error) => console.error("[maurf] agent sessions listener:", error));
  subscribeAgentEvents((event) => {
    if (isPanelPane(event.paneId)) dispatch({ type: "hook", event });
  });
  subscribeAgentSignals((signal) => {
    const leaf = leafIdForPty(signal.id);
    if (leaf !== null && isPanelPane(leaf)) {
      dispatch(signalToModelEvent(signal as AgentSignalEvent));
    }
  });
  void agentTerminalApi
    .list()
    .then((records) => {
      set({ records, loaded: true });
      // A pane this page did not open belonged to a page that reloaded: its
      // PTY was closed with it.
      for (const record of records) {
        if (record.paneId !== null && !ownPanes.has(record.paneId)) {
          void agentTerminalApi.close(record.id, false, null);
        }
      }
    })
    .catch((error) => {
      set({ loaded: true });
      toast.error("Could not load agent sessions", {
        description: String(error),
      });
    });
}

export function selectAgentSession(id: string): void {
  set({ activeId: id, picking: false });
}

export function setAgentPicking(picking: boolean): void {
  set({ picking });
}

/** Leaves an ended session's page: the next open session, else the picker. */
export function deselectAgentSession(): void {
  set({ activeId: null });
}

/**
 * Panel sessions whose agent runs, and how many of those wait for the user.
 * A number (`running * 1000 + waiting`), so a selector returns a primitive.
 */
export function cliActivity(s: State): number {
  let running = 0;
  let waiting = 0;
  for (const record of s.records) {
    if (record.paneId === null) continue;
    const status = sessionStatus(record, liveAgentFor(record, s.live));
    if (!status.running && record.status !== "starting") continue;
    running += 1;
    if (status.tone === "attention") waiting += 1;
  }
  return running * 1000 + waiting;
}

function releaseTerminal(paneId: number): void {
  // Unbind first, in the same tick: a render that still mounted this pane
  // after its session was disposed would open a new shell for it.
  set((s) => ({
    records: s.records.map((r) =>
      r.paneId === paneId ? { ...r, paneId: null } : r,
    ),
  }));
  const ptyId = ptyIdForLeaf(paneId);
  if (ptyId !== null) dispatch({ type: "remove", ptyId });
  disposeSession(paneId, true);
  ownPanes.delete(paneId);
}

/** Types the launch line once the pane's shell is up, like the tab launcher. */
async function typeLaunch(launch: AgentLaunch): Promise<void> {
  const { record, line } = launch;
  const paneId = record.paneId;
  if (paneId === null) return;
  // Aider and custom commands have no hooks: the shell's signals alone tell their state.
  const hooks = AGENT_LAUNCHERS.find((a) => a.id === record.agent)?.supportsHooks
    ? enableAgentHooks(record.agent).catch((error) => {
        console.warn(`[maurf] could not enable ${record.agent} hooks:`, error);
      })
    : Promise.resolve();
  // The panel mounts the pane once the record is active; give a cold start
  // (renderer and shell) more room than a tab's 4 s.
  await Promise.all([whenSessionReady(paneId, 10_000), hooks]);
  if (!writeToSession(paneId, `${line}\r`)) {
    toast.error("The agent's terminal closed before it could start");
  }
}

function launchFailed(error: unknown): void {
  toast.error("Could not start the agent", { description: String(error) });
}

/** `command` is the start command; launchers default to the one set in Launch agents. */
export async function startAgentSession(
  agent: string,
  cwd: string | null,
  command: string = usePreferencesStore.getState().agentLaunchCommands[
    agent as keyof AgentLaunchCommands
  ],
): Promise<void> {
  const paneId = allocatePane();
  try {
    const launch = await agentTerminalApi.create(agent, command, cwd, paneId);
    upsert(launch.record);
    selectAgentSession(launch.record.id);
    await typeLaunch(launch);
  } catch (error) {
    ownPanes.delete(paneId);
    launchFailed(error);
  }
}

/**
 * Moves an agent the user started in terminal tab pane `paneId` into the AI
 * panel, live: same process, same screen. False leaves it in its tab.
 */
export async function adoptAgentSession(
  paneId: number,
  agent: string,
  cwd: string | null,
): Promise<boolean> {
  const launcher = AGENT_LAUNCHERS.find((a) => a.id === agent);
  if (!launcher) return false;
  ensureAgentTerminal();
  // Before any await: the first load closes records bound to panes not ours.
  ownPanes.add(paneId);
  const command =
    usePreferencesStore.getState().agentLaunchCommands[launcher.id];
  try {
    const record = await agentTerminalApi.adopt(agent, command, cwd, paneId);
    if (!handOffSession(paneId)) {
      ownPanes.delete(paneId);
      void agentTerminalApi.close(record.id, false, null).catch(() => {});
      return false;
    }
    upsert(record);
    selectAgentSession(record.id);
    const ptyId = ptyIdForLeaf(paneId);
    // Its `started` signal came before the pane was ours.
    if (ptyId !== null) {
      dispatch(signalToModelEvent({ id: ptyId, kind: "started", agent }));
    }
    useChatStore.setState({
      panelOpen: true,
      aiView: "cli",
      mini: { open: false },
    });
    return true;
  } catch (error) {
    ownPanes.delete(paneId);
    console.warn("[maurf] could not move the agent to the AI panel:", error);
    return false;
  }
}

/** Runs the session again in a fresh terminal, resuming its conversation when the agent can. */
export async function relaunchAgentSession(id: string): Promise<void> {
  const previous = get().records.find((r) => r.id === id)?.paneId ?? null;
  const paneId = allocatePane();
  try {
    const launch = await agentTerminalApi.relaunch(id, paneId);
    if (previous !== null) releaseTerminal(previous);
    upsert(launch.record);
    selectAgentSession(id);
    await typeLaunch(launch);
  } catch (error) {
    ownPanes.delete(paneId);
    launchFailed(error);
  }
}

/** Ends the session and its process tree (closing the PTY hangs it up). */
export async function stopAgentSession(id: string): Promise<void> {
  const paneId = get().records.find((r) => r.id === id)?.paneId ?? null;
  await agentTerminalApi.close(id, true, null).catch(() => {});
  if (paneId !== null) releaseTerminal(paneId);
}

/** The session's shell exited on its own. */
export function agentTerminalExited(
  id: string,
  paneId: number,
  code: number,
): void {
  void agentTerminalApi.close(id, false, code).catch(() => {});
  releaseTerminal(paneId);
}

export async function forgetAgentSession(id: string): Promise<void> {
  const record = get().records.find((r) => r.id === id);
  if (record?.paneId != null) await stopAgentSession(id);
  await agentTerminalApi.forget(id).catch(() => {});
  set((s) => ({
    records: s.records.filter((r) => r.id !== id),
    activeId: s.activeId === id ? null : s.activeId,
  }));
}

/**
 * Claude Code documents Esc as its interrupt (a second Ctrl-C with nothing
 * running quits it); every other CLI gets the terminal's Ctrl-C.
 */
export function interruptAgentSession(record: AgentSessionRecord): void {
  if (record.paneId === null) return;
  writeToSession(record.paneId, record.agent === "claude" ? "\x1b" : "\x03");
}
