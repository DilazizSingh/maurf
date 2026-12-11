// Auto: Rust picks the model for each request (ai_models/routing.rs). This side
// says which models are connected and what the request needs, and remembers the
// answer per chat. Loaded at startup: must not import the AI SDK.
import type { UIMessage } from "@ai-sdk/react";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Preferences } from "@/modules/settings/store";
import { estimateTokens } from "../components/contextEstimate";
import {
  customEndpointOf,
  MODEL_PRICING,
  MODELS,
  type ModelInfo,
  providerNeedsKey,
  type TaskType,
} from "../config";
import { useChatStore } from "../store/chatStore";
import { contextOf, useContextStore } from "../store/contextStore";
import type { AgentMode } from "../store/planStore";
import { getTask, useTaskStore } from "../store/taskStore";
import { loadCaps } from "./modelCaps";
import {
  buildModelGroups,
  choiceOf,
  type ModelChoice,
  type ModelOption,
  modelRef,
  optionRef,
  selectedOptionKey,
} from "./modelOptions";
import { lastModelOf } from "./modelSwitch";
import { teamRouting } from "./teamSetup";
import { endpointTarget, type ModelTarget } from "./modelTarget";
import { textOf } from "./promptContext";
import {
  FALLBACK_MODELS,
  knownModels,
  listProviderModels,
  type RemoteModel,
  type RemoteProvider,
} from "./providerModels";

type Route = { key: string; task: TaskType; reason: string; helper?: string };
type ChatRoute = Route & { promptId: string };

/** The model Auto chose last in each chat, while it applies. */
export const useRoutes = create<{ bySession: Record<string, ChatRoute> }>(() => ({
  bySession: {},
}));

export const routeOf = (sessionId: string): ChatRoute | undefined =>
  useRoutes.getState().bySession[sessionId];

function remember(sessionId: string, route: ChatRoute | null): void {
  useRoutes.setState(({ bySession: { [sessionId]: _old, ...rest } }) => ({
    bySession: route ? { ...rest, [sessionId]: route } : rest,
  }));
}

/** The model the user chose for one prompt instead of Auto's. */
const picks = new Map<string, { promptId: string; key: string }>();

export const pickForPrompt = (sessionId: string, promptId: string, key: string) =>
  void picks.set(sessionId, { promptId, key });

/**
 * A gateway offers hundreds of models: Auto looks at the ones known to be good
 * and the ones the user named. Whoever saved a free model may have no credit, so
 * they get free ones only.
 */
function gatewayModels(provider: RemoteProvider, saved: string, named: string[]): RemoteModel[] {
  const live = knownModels(provider);
  const free = (id: string) => live.find((m) => m.id === id)?.free ?? id.endsWith(":free");
  const pays = provider === "nvidia" || (saved !== "" && !free(saved));
  const ids = new Set([
    ...FALLBACK_MODELS[provider].map((m) => m.id).filter((id) => pays || free(id)),
    ...named.flatMap((key) =>
      key.startsWith(`${provider}:`) ? [key.slice(provider.length + 1)] : [],
    ),
  ]);
  if (live.length > 0) return live.filter((m) => ids.has(m.id));
  // Without the list only the user's own word says that a model exists.
  return [...ids]
    .filter((id) => named.includes(`${provider}:${id}`))
    .map((id) => ({ id, name: id, free: free(id) }));
}

function candidate(o: ModelOption, prefs: Preferences) {
  const id = o.remoteId?.slice(o.remoteId.lastIndexOf("/") + 1).replace(/:free$/, "") ?? o.modelId;
  const info: ModelInfo | undefined = MODELS.find((m) => m.id === id);
  const rated = info && providerNeedsKey(info.provider) ? info.capabilities : null;
  const price = o.free ? { input: 0, output: 0 } : MODEL_PRICING[id];
  return {
    key: o.key,
    model: optionRef(o, prefs),
    rating: rated && [rated.intelligence, rated.speed, o.free ? 5 : rated.cost],
    price: price ? price.input + price.output : null,
    free: o.free || o.provider === "nvidia",
  };
}

/** `Setup` in routing.rs. `pick` counts as connected when its gateway is. */
export function routingSetup(pick?: string) {
  const { apiKeys, invalidProviders: invalid, selectedModelId } = useChatStore.getState();
  const prefs = usePreferencesStore.getState();
  const { rules, localOnly } = prefs.routing;
  const named = [...Object.values(teamRouting(rules, "").rules), ...(pick ? [pick] : [])];
  const groups = buildModelGroups({
    apiKeys,
    invalid,
    prefs,
    remote: {
      openrouter: gatewayModels("openrouter", prefs.openrouterModelId.trim(), named),
      nvidia: gatewayModels("nvidia", prefs.nvidiaModelId.trim(), named),
    },
  });
  // The project's team config, where the user accepted or merged it (team.rs).
  const team = teamRouting(rules, selectedOptionKey(selectedModelId, prefs));
  return {
    candidates: groups.flatMap((g) => g.options).map((o) => candidate(o, prefs)),
    rules: team.rules,
    fallback: team.fallback,
    localOnly,
  };
}

export function targetOf({ modelId, prefs }: ModelChoice): ModelTarget {
  const { apiKeys, customEndpointKeys } = useChatStore.getState();
  const endpoint = customEndpointOf(modelId, prefs.customEndpoints);
  if (endpoint) return endpointTarget(endpoint, customEndpointKeys, apiKeys["openai-compatible"]);
  const { contextWindow: _own, ...ref } = modelRef(modelId, prefs);
  return { ...ref, label: "", apiKey: apiKeys[ref.provider] ?? undefined };
}

/** The chat shows an Error's message; Rust rejects with the text alone. */
const decide = (args: Record<string, unknown>) =>
  invoke<Route>("ai_route", args).catch((e) => {
    throw new Error(String(e));
  });

/** What the agent did in the task so far, as `Action`s. */
const actionsOf = (sessionId: string) =>
  (getTask(sessionId)?.tools ?? []).map((t) => ({ tool: t.name, ok: t.ok && !t.exit }));

const hasImages = (messages: UIMessage[]) =>
  messages.some((m) =>
    m.parts.some((p) => p.type === "file" && p.mediaType.startsWith("image/")),
  );

/**
 * Before a chat's request: decides its model when Auto is on or the user picked
 * one for this prompt, unless the chat's specialist brings its own. Throws a
 * message for the user when no model may be used.
 */
export async function routeChat(
  sessionId: string,
  messages: UIMessage[],
  mode: AgentMode,
  pinned: boolean,
): Promise<void> {
  const at = messages.map((m) => m.role).lastIndexOf("user");
  const prompt = messages[at];
  const picked = picks.get(sessionId);
  const pick = picked && picked.promptId === prompt?.id ? picked.key : undefined;
  if (pinned || !prompt || !(pick || useChatStore.getState().autoModel))
    return remember(sessionId, null);

  const before = routeOf(sessionId);
  // An approval carries the same prompt on.
  const goesOn = at < messages.length - 1 && before?.promptId === prompt.id;
  const { classifier, perStep } = usePreferencesStore.getState().routing;
  const { usage } = contextOf(useContextStore.getState(), sessionId);
  const earlier = messages.slice(0, at).filter((m) => m.role === "assistant").pop();
  const setup = routingSetup(pick);
  const request = {
    mode,
    prompt: textOf(prompt),
    previous: (earlier && lastModelOf(earlier)?.task) ?? null,
    task: goesOn ? before.task : null,
    done: perStep ? actionsOf(sessionId) : null,
    pick,
    current: goesOn ? before.key : null,
    tokens: estimateTokens(messages),
    overhead: usage && usage.system + usage.tools + usage.code,
    images: hasImages(messages),
    tools: true,
  };
  let route = await decide({ setup, request, classifier });
  if (route.helper) {
    const target = targetOf(choiceOf(route.helper, usePreferencesStore.getState()));
    const task = await invoke<TaskType | null>("ai_route_classify", {
      target,
      prompt: request.prompt,
    }).catch(() => null);
    if (task)
      route = await decide({
        setup,
        request: { ...request, task },
        classifier: false,
      });
  }
  remember(sessionId, { ...route, promptId: prompt.id });
  useTaskStore.getState().patch(sessionId, { modelId: route.key });
}

/** Between the steps of an agent run: true when another model takes over. */
export async function routeNextStep(sessionId: string, messages: UIMessage[]): Promise<boolean> {
  const route = routeOf(sessionId);
  if (!route || !useChatStore.getState().autoModel) return false;
  if (!usePreferencesStore.getState().routing.perStep) return false;
  if (picks.get(sessionId)?.promptId === route.promptId) return false;
  const { usage } = contextOf(useContextStore.getState(), sessionId);
  const next = await decide({
    setup: routingSetup(),
    request: {
      mode: "agent",
      task: route.task,
      done: actionsOf(sessionId),
      current: route.key,
      tokens: usage ? usage.conversation + usage.results : 0,
      overhead: usage && usage.system + usage.tools + usage.code,
      images: hasImages(messages),
      tools: true,
    },
    classifier: false,
    // The model at work can finish the task.
  }).catch(() => route);
  if (next.key === route.key) return false;
  remember(sessionId, { ...next, promptId: route.promptId });
  useTaskStore.getState().patch(sessionId, { modelId: next.key });
  return true;
}

/** The model for work outside the chat, such as a commit message. */
export async function modelForWork(
  task: TaskType,
  prompt: string,
): Promise<ModelChoice<Preferences>> {
  const { autoModel, selectedModelId } = useChatStore.getState();
  const prefs = usePreferencesStore.getState();
  if (!autoModel) return { modelId: selectedModelId, prefs };
  const request = { mode: "ask", task, tokens: Math.ceil(prompt.length / 4), overhead: 0 };
  const { key } = await decide({
    setup: routingSetup(),
    request,
    classifier: false,
  });
  return choiceOf(key, usePreferencesStore.getState());
}

export type RoutePlan = {
  tasks: { task: TaskType; label: string; automatic: string; used: string; why: string }[];
  /** The file with past decisions, once there are any. */
  log: string | null;
};

/** What would go where with the current settings, without logging it. */
export const planRoutes = () => invoke<RoutePlan>("ai_route_plan", { setup: routingSetup() });

/** Makes the connected gateways' models known, so that Auto can use them. */
export async function loadGatewayModels(): Promise<void> {
  const { apiKeys } = useChatStore.getState();
  const gateways = (["openrouter", "nvidia"] as const).filter((p) => apiKeys[p]);
  if (gateways.length === 0) return;
  await Promise.all(gateways.map(listProviderModels));
  await loadCaps(routingSetup().candidates.map((c) => c.model));
}

/** The model Auto would give code to, of `options`: the smart default once a
 *  first key is connected. */
export async function bestModel(options: ModelOption[]): Promise<ModelOption | undefined> {
  if (options.length < 2) return options[0];
  const prefs = usePreferencesStore.getState();
  const setup = { candidates: options.map((o) => candidate(o, prefs)) };
  const plan = await invoke<RoutePlan>("ai_route_plan", { setup }).catch(() => null);
  const key = plan?.tasks.find((t) => t.task === "code")?.automatic;
  return options.find((o) => o.key === key) ?? options[0];
}
