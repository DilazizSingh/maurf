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
import { type AgentLibrary, type AgentRole, type LoadedAgent, native } from "../lib/native";
import { usePlanStore } from "./planStore";

const CHANGED_EVENT = "maurf://ai-agents-changed";

type AgentsState = {
  hydrated: boolean;
  customAgents: Agent[];
  activeId: string;
  /** Who can take a task: the specialists of agent-roles.toml, then the
   *  enabled custom agents from their files (agent_defs.rs). */
  roles: AgentRole[];
  /** The specialists of agent-roles.toml alone. */
  rolesFile: AgentRole[];
  /** Custom agents and templates, for the agent library. */
  library: AgentLibrary | null;
  libraryError: string | null;
  /** The open project, whose `.maurf/agents` load with the user's own. */
  libraryRoot: string | null;
  setLibrary: (library: AgentLibrary) => void;
  rolesPath: string | null;
  rolesError: string | null;
  /** What the user's own agents may use in a subtask (agent_roles.rs). */
  delegatedTools: string[];
  /** All agents: builtin, specialists, then custom. */
  all: () => Agent[];
  hydrate: () => Promise<void>;
  /** Reads agent-roles.toml and the agent files again (running tasks keep the
   *  role they started with). `root` is the open project, if it changed. */
  reloadRoles: (root?: string | null) => Promise<void>;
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
  rolesFile: [],
  library: null,
  libraryError: null,
  libraryRoot: null,
  rolesPath: null,
  rolesError: null,
  delegatedTools: [],
  all: () => [...BUILTIN_AGENTS, ...get().roles.map(roleAgent), ...get().customAgents],
  setLibrary: (library) => set({ library, libraryError: null, roles: merged(get().rolesFile, library) }),
  reloadRoles: async (root) => {
    if (root !== undefined) set({ libraryRoot: root });
    const [file, lib] = await Promise.allSettled([native.rolesLoad(), native.defsLoad(get().libraryRoot)]);
    if (file.status === "fulfilled") {
      const r = file.value;
      set({ rolesFile: r.roles, rolesPath: r.path, rolesError: r.error, delegatedTools: r.delegated_tools });
    } else set({ rolesError: String(file.reason) });
    if (lib.status === "fulfilled") set({ library: lib.value, libraryError: null });
    else set({ libraryError: String(lib.reason) });
    set({ roles: merged(get().rolesFile, get().library) });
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

/** A custom agent as a role: what it is told, the tools it gets and its limits. */
export function toRole(a: LoadedAgent): AgentRole {
  const model = a.def.model.trim();
  return {
    id: a.id,
    name: a.def.name,
    description: a.def.description,
    instructions: a.persona,
    tools: a.tools,
    model: !model || model === "routing" ? null : model,
    max_steps: a.def.max_steps ?? null,
    icon: a.def.icon || undefined,
    color: a.def.color || undefined,
    custom: true,
  };
}

/** The specialists, then the enabled custom agents; one of those with a
 *  specialist's id takes its place. */
export function merged(file: AgentRole[], library: AgentLibrary | null): AgentRole[] {
  const own = (library?.agents ?? []).filter((a) => a.enabled).map(toRole);
  const taken = new Set(own.map((r) => r.id));
  return [...file.filter((r) => !taken.has(r.id)), ...own];
}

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
