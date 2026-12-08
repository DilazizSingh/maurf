import { emit, listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  BUILTIN_AGENTS,
  loadAgents,
  newAgentId,
  roleAgent,
  saveActiveAgentId,
  saveAgentMode,
  saveCustomAgents,
  type Agent,
} from "../lib/agents";
import { type AgentRole, native } from "../lib/native";
import { usePlanStore } from "./planStore";

const CHANGED_EVENT = "maurf://ai-agents-changed";

type AgentsState = {
  hydrated: boolean;
  customAgents: Agent[];
  activeId: string;
  /** Specialist roles from agent-roles.toml, the file, and why it was not used. */
  roles: AgentRole[];
  rolesPath: string | null;
  rolesError: string | null;
  /** What the user's own agents may use in a subtask (agent_roles.rs). */
  delegatedTools: string[];
  /** All agents: builtin, specialists, then custom. */
  all: () => Agent[];
  hydrate: () => Promise<void>;
  /** Reads agent-roles.toml again (running tasks keep the role they started with). */
  reloadRoles: () => Promise<void>;
  setActiveId: (id: string) => void;
  upsert: (agent: Agent) => void;
  remove: (id: string) => void;
};

let initialized = false;

function broadcast(): void {
  void emit(CHANGED_EVENT);
}

export const useAgentsStore = create<AgentsState>((set, get) => ({
  hydrated: false,
  customAgents: [],
  activeId: BUILTIN_AGENTS[0].id,
  roles: [],
  rolesPath: null,
  rolesError: null,
  delegatedTools: [],
  all: () => [...BUILTIN_AGENTS, ...get().roles.map(roleAgent), ...get().customAgents],
  reloadRoles: async () => {
    try {
      const r = await native.rolesLoad();
      set({ roles: r.roles, rolesPath: r.path, rolesError: r.error, delegatedTools: r.delegated_tools });
    } catch (e) {
      set({ rolesError: String(e) });
    }
  },
  hydrate: async () => {
    if (initialized) return;
    initialized = true;
    void get().reloadRoles();
    const { custom, activeId, mode } = await loadAgents();
    set({ customAgents: custom, activeId, hydrated: true });
    // Restore the Ask/Plan/Agent choice, then save every later change.
    // Subscribing after the restore keeps the default from overwriting it.
    usePlanStore.getState().setMode(mode);
    usePlanStore.subscribe((s, prev) => {
      if (s.mode !== prev.mode) void saveAgentMode(s.mode);
    });

    void listen(CHANGED_EVENT, async () => {
      const fresh = await loadAgents();
      set({ customAgents: fresh.custom, activeId: fresh.activeId });
    });
  },
  setActiveId: (id) => {
    set({ activeId: id });
    void saveActiveAgentId(id).then(broadcast);
  },
  upsert: (agent) => {
    if (agent.builtIn) return;
    const list = get().customAgents;
    const idx = list.findIndex((a) => a.id === agent.id);
    const next =
      idx === -1 ? [...list, agent] : list.map((a) => (a.id === agent.id ? agent : a));
    set({ customAgents: next });
    void saveCustomAgents(next).then(broadcast);
  },
  remove: (id) => {
    const list = get().customAgents.filter((a) => a.id !== id);
    set({ customAgents: list });
    let active = get().activeId;
    if (active === id) {
      active = BUILTIN_AGENTS[0].id;
      set({ activeId: active });
      void saveActiveAgentId(active);
    }
    void saveCustomAgents(list).then(broadcast);
  },
}));

/** Who a subtask can be given to: the specialists, then the user's own agents. */
export function delegates(s: Pick<AgentsState, "roles" | "customAgents" | "delegatedTools">): AgentRole[] {
  const own = s.customAgents.map(({ id, name, description, instructions }) => ({
    id,
    name,
    description,
    instructions,
    tools: s.delegatedTools,
    model: null,
  }));
  return [...s.roles, ...own];
}

export function delegateName(s: Pick<AgentsState, "roles" | "customAgents">, id: string): string {
  return [...s.roles, ...s.customAgents].find((a) => a.id === id)?.name ?? id;
}

export { newAgentId };
