import type { UIMessage } from "@ai-sdk/react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { setFavoriteModelIds } from "@/modules/settings/store";
import { getModel, isKnownModelId, type TaskType } from "../config";
import { useBoardStore } from "../store/boardStore";
import { getChat, seedMessages, useChatStore } from "../store/chatStore";
import { useProjectStore } from "../store/projectStore";
import { getTask } from "../store/taskStore";
import { sessionTitle } from "./backgroundTasks";
import {
  buildModelGroups,
  choiceOf,
  providerOfModel,
  selectedOptionKey,
} from "./modelOptions";
import {
  native,
  type ShareSource,
  type TeamChoice,
  type TeamModels,
  type TeamModelsView,
} from "./native";
import { loadMessages } from "./sessions";
import { type Budget, usageApi } from "./usage";

/**
 * What a team shares through the project (team.rs, share.rs), as the app uses
 * it: the open project's instructions and model config, and conversations as
 * files. Rust reads, checks and writes the files; this applies the choices.
 */

const root = () => useProjectStore.getState().root;

/** Providers the user can run now: a saved key, or a local setup. */
export function connectedProviders(): string[] {
  const { apiKeys, invalidProviders: invalid } = useChatStore.getState();
  const prefs = usePreferencesStore.getState();
  return [
    ...new Set(
      buildModelGroups({ apiKeys, invalid, prefs }).map((g) => g.provider),
    ),
  ];
}

/** Reads the project's instructions and model config again. */
export async function loadProject(next?: string | null): Promise<void> {
  const store = useProjectStore.getState();
  if (next !== undefined && next !== store.root)
    store.set({ root: next, instructions: null, models: null, error: null });
  const r = root();
  if (!r) return;
  const [instructions, models] = await Promise.allSettled([
    native.teamInstructions(r),
    native.teamModels(r, connectedProviders()),
  ]);
  if (root() !== r) return;
  useProjectStore.getState().set({
    instructions:
      instructions.status === "fulfilled" ? instructions.value : null,
    models: models.status === "fulfilled" ? models.value : null,
    error:
      instructions.status === "rejected" ? String(instructions.reason) : null,
  });
}

/** The trusted project instructions, read fresh for a request. */
export async function projectInstructions(): Promise<string> {
  const r = root();
  if (!r) return "";
  try {
    const instructions = await native.teamInstructions(r);
    if (root() === r) useProjectStore.getState().set({ instructions });
    return instructions.text;
  } catch {
    return "";
  }
}

export async function trustInstructions(
  file: string,
  hash: string,
  trusted: boolean,
): Promise<void> {
  const r = root();
  if (r)
    useProjectStore.getState().set({
      instructions: await native.teamInstructionsTrust(r, file, hash, trusted),
    });
}

export async function saveInstructions(
  file: string,
  content: string,
): Promise<void> {
  const r = root();
  if (r)
    useProjectStore.getState().set({
      instructions: await native.teamInstructionsSave(r, file, content),
    });
}

// ---- models ---------------------------------------------------------------------------

const GATEWAYS = new Set(["openrouter", "nvidia"]);
const LOCAL: Record<
  string,
  [
    "lmstudio-local" | "mlx-local" | "ollama-local",
    "lmstudioModelId" | "mlxModelId" | "ollamaModelId",
  ]
> = {
  lmstudio: ["lmstudio-local", "lmstudioModelId"],
  mlx: ["mlx-local", "mlxModelId"],
  ollama: ["ollama-local", "ollamaModelId"],
};

/** The model picker's key for a `provider/model`, if this app can run it. */
export function keyOf(reference: string): string | null {
  const at = reference.indexOf("/");
  if (at < 1) return null;
  const [provider, model] = [reference.slice(0, at), reference.slice(at + 1)];
  if (GATEWAYS.has(provider)) return `${provider}:${model}`;
  const local = LOCAL[provider];
  if (local)
    return usePreferencesStore.getState()[local[1]].trim() === model
      ? local[0]
      : null;
  return isKnownModelId(model) && getModel(model).provider === provider
    ? model
    : null;
}

/** `provider/model` for a model picker key; null for the user's own endpoints. */
export function referenceOf(key: string): string | null {
  const gateway = key.match(/^(openrouter|nvidia):(.+)$/);
  if (gateway) return `${gateway[1]}/${gateway[2]}`;
  const prefs = usePreferencesStore.getState();
  const { modelId } = choiceOf(key, prefs);
  const local = Object.entries(LOCAL).find(([, [id]]) => id === modelId);
  if (local) return `${local[0]}/${prefs[local[1][1]].trim()}`;
  const provider = providerOfModel(modelId);
  return provider && provider !== "openai-compatible"
    ? `${provider}/${modelId}`
    : null;
}

/** The first model of a chain the user can run. */
function firstKey(view: TeamModelsView, chain: string[]): string | null {
  for (const r of chain) {
    if (!view.models.find((m) => m.reference === r)?.available) continue;
    const key = keyOf(r);
    if (key) return key;
  }
  return null;
}

/** What Auto uses in this project: the team's rules where the user took them. */
export function teamRouting(
  userRules: Partial<Record<TaskType, string>>,
  userFallback: string,
) {
  const view = useProjectStore.getState().models;
  const choice = view?.choice;
  if (!view?.config || !choice || choice === "ignore")
    return { rules: userRules, fallback: userFallback };
  const team: Partial<Record<TaskType, string>> = {};
  for (const [task, chain] of Object.entries(view.config.routing)) {
    const key = task === "fallback" ? null : firstKey(view, chain);
    if (key) team[task as TaskType] = key;
  }
  const fallback = firstKey(view, view.config.routing.fallback ?? []);
  return choice === "accept"
    ? { rules: { ...userRules, ...team }, fallback: fallback ?? userFallback }
    : { rules: { ...team, ...userRules }, fallback: userFallback };
}

/** The run budget a multi-agent run gets: the team's when accepted, the lower one when merged. */
export function teamRunBudget(own: number): number {
  const view = useProjectStore.getState().models;
  const run = view?.config?.budgets.run;
  if (!run || !view?.choice || view.choice === "ignore") return own;
  return view.choice === "accept" ? run : own > 0 ? Math.min(own, run) : run;
}

/** Accepting or merging puts the team's recommended models among the
 *  favorites and its daily and monthly budgets on this project. */
async function adopt(view: TeamModelsView, choice: TeamChoice) {
  const r = root();
  const config = view.config;
  if (!r || !config || choice === "ignore") return;
  const prefs = usePreferencesStore.getState();
  const recommended = config.recommended
    .map(keyOf)
    .filter((k): k is string => !!k && isKnownModelId(k));
  const favorites = [...new Set([...prefs.favoriteModelIds, ...recommended])];
  if (favorites.length !== prefs.favoriteModelIds.length)
    await setFavoriteModelIds(favorites);
  const usage = await usageApi.settings();
  const mine = (b: Budget) => b.scope === "project" && b.target === r;
  const wanted = (
    [
      ["day", config.budgets.daily],
      ["month", config.budgets.monthly],
    ] as const
  ).filter(([, limit]) => !!limit);
  let budgets = usage.budgets;
  for (const [period, limit] of wanted) {
    const has = budgets.some((b) => mine(b) && b.period === period);
    if (has && choice === "merge") continue;
    budgets = budgets.filter((b) => !(mine(b) && b.period === period));
    budgets.push({
      id: crypto.randomUUID(),
      scope: "project",
      target: r,
      period,
      limit: limit as number,
      hardStop: config.budgets.hard_stop,
    });
  }
  if (budgets !== usage.budgets)
    await usageApi.saveSettings({ ...usage, budgets });
}

export async function chooseModels(choice: TeamChoice | null): Promise<void> {
  const r = root();
  const view = useProjectStore.getState().models;
  if (!r || !view) return;
  const next = await native.teamModelsChoose(
    r,
    view.hash,
    choice,
    connectedProviders(),
  );
  useProjectStore.getState().set({ models: next });
  if (choice) await adopt(next, choice);
}

/** The user's own settings as a team config: favorites, Auto's rules, the
 *  selected model as fallback, and budgets. Never keys. */
export async function ownConfig(): Promise<TeamModels> {
  const prefs = usePreferencesStore.getState();
  const refs = (keys: string[]) => [
    ...new Set(keys.map(referenceOf).filter((r): r is string => !!r)),
  ];
  const routing: Record<string, string[]> = {};
  for (const [task, key] of Object.entries(prefs.routing.rules)) {
    const ref = key ? referenceOf(key) : null;
    if (ref) routing[task] = [ref];
  }
  const selected = referenceOf(
    selectedOptionKey(useChatStore.getState().selectedModelId, prefs),
  );
  if (selected) routing.fallback = [selected];
  const r = root();
  const usage = r ? await usageApi.settings().catch(() => null) : null;
  const project =
    usage?.budgets.filter((b) => b.scope === "project" && b.target === r) ?? [];
  return {
    recommended: refs(prefs.favoriteModelIds),
    routing,
    budgets: {
      run: prefs.agentTeam.maxCost > 0 ? prefs.agentTeam.maxCost : null,
      daily: project.find((b) => b.period === "day")?.limit ?? null,
      monthly: project.find((b) => b.period === "month")?.limit ?? null,
      hard_stop: project.some((b) => b.hardStop),
    },
  };
}

const TOML = [{ name: "Team model config", extensions: ["toml"] }];

/** Writes the user's settings into the project, for the team to get through Git. */
export async function shareOwnConfig(): Promise<void> {
  const r = root();
  if (!r) return;
  useProjectStore.getState().set({
    models: await native.teamModelsSave(
      r,
      connectedProviders(),
      await ownConfig(),
      null,
    ),
  });
}

export async function exportOwnConfig(): Promise<boolean> {
  const path = await save({ defaultPath: "models.toml", filters: TOML });
  if (!path) return false;
  await native.teamModelsExport(await ownConfig(), path);
  return true;
}

/** Puts a config file the user picks into the project. */
export async function importConfig(): Promise<boolean> {
  const r = root();
  const path = r
    ? await open({ multiple: false, directory: false, filters: TOML })
    : null;
  if (!r || typeof path !== "string") return false;
  useProjectStore.getState().set({
    models: await native.teamModelsSave(r, connectedProviders(), null, path),
  });
  return true;
}

// ---- shared conversations ------------------------------------------------------------

function lastReply(messages: UIMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    const text = m.parts
      .flatMap((p) => (p.type === "text" ? [p.text] : []))
      .join("\n")
      .trim();
    if (text) return text;
  }
  return null;
}

/** A chat as it is now, for the export preview. */
export async function chatSource(session: string): Promise<ShareSource> {
  const messages =
    getChat(session)?.messages ?? (await loadMessages(session)) ?? [];
  const task = getTask(session);
  const files = task?.filesChanged.length
    ? ` Files changed: ${task.filesChanged.join(", ")}.`
    : "";
  return {
    title: sessionTitle(session),
    kind: "chat",
    messages,
    outcome: task ? `The last task ended: ${task.state}.${files}` : null,
  };
}

/** A plan's run, with each agent's changes while its copy is still there. */
export async function runSource(session: string): Promise<ShareSource | null> {
  const board =
    useBoardStore.getState().bySession[session] ??
    (await native.boardGet(session).catch(() => null));
  if (!board) return null;
  const diffs: { file: string; diff: string }[] = [];
  for (const s of board.subtasks.filter(
    (x) => x.workspace && x.state === "done",
  )) {
    const files = await native
      .workspaceDiffs(s.workspace as string)
      .catch(() => []);
    for (const f of files)
      if (f.diff) diffs.push({ file: `${s.title}: ${f.rel}`, diff: f.diff });
  }
  const messages =
    getChat(session)?.messages ??
    (await loadMessages(session).catch(() => null)) ??
    [];
  return {
    title: board.goal,
    kind: "run",
    run: board,
    diffs,
    outcome: lastReply(messages),
  };
}

/** Opens the export preview of a chat or a run in the Project view. */
export async function previewExport(source: ShareSource): Promise<void> {
  const draft = await native.sharePreview(source);
  useProjectStore
    .getState()
    .set({ draft, drop: [], viewing: null, tab: "chats" });
  useChatStore.getState().setAiView("memory");
  useChatStore.getState().openPanel();
}

/** A new chat that goes on from an imported conversation. */
export function continueFrom(
  title: string,
  turns: { role: "user" | "assistant"; text: string }[],
): string {
  const store = useChatStore.getState();
  const id = store.addBackgroundSession(`${title} (continued)`);
  const messages: UIMessage[] = turns.map((t) => ({
    id: crypto.randomUUID(),
    role: t.role,
    parts: [{ type: "text", text: t.text }],
  }));
  seedMessages.set(id, messages);
  store.persistMessages(id, messages);
  store.switchSession(id);
  store.setAiView("chat");
  return id;
}
