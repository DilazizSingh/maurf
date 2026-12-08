import { open, save } from "@tauri-apps/plugin-dialog";
import { useAgentsStore } from "../store/agentsStore";
import { getOrCreateChat, stopRun, targetForChat, trialRuns } from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import type { AgentEdit } from "../store/missionStore";
import type { AgentDef, AgentLibrary, AgentScope, LoadedAgent } from "./native";
import { native } from "./native";

/**
 * What the agent library does, over agent_defs.rs: Rust checks, writes and
 * reads the files; this keeps the app's list of agents in step.
 */

const root = () => useAgentsStore.getState().libraryRoot;
const apply = (library: AgentLibrary) => useAgentsStore.getState().setLibrary(library);

/** A new agent starts read-only, with tools to look around. */
export const BLANK: AgentDef = {
  name: "",
  description: "",
  icon: "spark",
  color: "lime",
  model: "",
  max_steps: null,
  tools: ["read_file", "list_directory", "grep", "glob", "find_definition", "find_references", "project_architecture"],
  instructions: "",
  permissions: { files: "read-only", commands: [], network: false },
  context: { focus: [], ignore: [] },
};

export const FILE_FILTERS = [{ name: "Maurf agents", extensions: ["toml", "md"] }];

export const isTemplate = (a: LoadedAgent) => a.source === "template" || a.source === "user-template";

/** Writes the agent and returns its id. */
export async function saveAgent(e: AgentEdit): Promise<string> {
  const def = { ...e.def, max_steps: e.def.max_steps || null };
  const saved = await native.defsSave(root(), e.scope, e.id, def, e.markdown);
  apply(saved.library);
  return saved.id;
}

export async function deleteAgent(id: string): Promise<void> {
  apply(await native.defsDelete(root(), id));
}

/** A copy to change: a template's keeps its name, an agent's says it is a copy. */
export function duplicate(a: LoadedAgent): AgentEdit {
  const template = isTemplate(a);
  return {
    id: null,
    scope: a.source === "project" ? "project" : "global",
    markdown: a.markdown,
    def: { ...a.def, name: template ? a.def.name : `${a.def.name} copy` },
    note: template ? `From the ${a.def.name} template.` : `A copy of ${a.def.name}.`,
  };
}

export async function saveAsTemplate(a: LoadedAgent): Promise<string> {
  const saved = await native.defsSave(root(), "template", null, a.def, false);
  apply(saved.library);
  return saved.id;
}

/** Asks for a file and imports its agents. Null when the user picked none. */
export async function importAgents(scope: AgentScope) {
  const path = await open({ multiple: false, directory: false, filters: FILE_FILTERS });
  if (typeof path !== "string") return null;
  const done = await native.defsImport(root(), path, scope);
  apply(done.library);
  return done.imported;
}

/** Asks where, then writes one agent as its own file or several as a bundle. */
export async function exportAgents(ids: string[], name: string): Promise<boolean> {
  const path = await save({ defaultPath: `${name}.toml`, filters: FILE_FILTERS });
  if (!path) return false;
  await native.defsExport(root(), ids, path);
  return true;
}

/** The selected model drafts a definition from the user's words, for review. */
export async function draftAgent(description: string): Promise<AgentDef> {
  const session = useChatStore.getState().activeSessionId ?? "";
  return native.defsDraft(targetForChat(session), description);
}

export async function trustProject(hash: string, trusted: boolean): Promise<void> {
  apply(await native.defsTrust(root(), hash, trusted));
}

/** Tries a saved agent on a prompt in a chat of its own, read-only. */
export function testAgent(id: string, name: string, prompt: string): string {
  const session = useChatStore.getState().addBackgroundSession(`Test · ${name}`);
  trialRuns.set(session, id);
  void getOrCreateChat(session).sendMessage({ text: prompt });
  return session;
}

export const stopTest = (session: string) => stopRun(session);

/** What an agent may do, in a few words for its row and summary. */
export function permissionWords(def: AgentDef): string[] {
  const c = def.permissions.commands;
  return [
    def.permissions.files === "edit" ? "Edits files" : "Read-only",
    c.length === 0 ? "No commands" : c.some((x) => x.trim() === "*") ? "Any command" : `${c.length} command${c.length === 1 ? "" : "s"}`,
    ...(def.permissions.network ? ["Network"] : []),
  ];
}
