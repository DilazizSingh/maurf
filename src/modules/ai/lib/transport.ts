import type { UIMessage } from "@ai-sdk/react";
import type { UIMessageChunk } from "ai";
import type { CustomEndpoint } from "../config";
import { runAgentStream, type AgentUsageDelta, type RunAgentOptions } from "./agent";
import type { ProviderKeys, CustomEndpointKeys } from "./keyring";
import { formatAiError } from "./errors";
import type { ModelStamp } from "./modelOptions";
import { lastModelOf } from "./modelSwitch";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { native } from "./native";
import { checkReadable } from "./security";
import { addStep, type MessageUsage, type UsageTag, usageOf } from "./usage";
import type { ToolContext } from "../tools/tools";
import type { AgentMode } from "../store/planStore";

async function readMaurfMd(
  workspaceRoot: string | null,
): Promise<string | null> {
  if (!workspaceRoot) return null;
  const workspace = { ...currentWorkspaceEnv() };
  const path = `${workspaceRoot.replace(/\/$/, "")}/MAURF.md`;
  try {
    const canonical = await native.canonicalize(path, workspace);
    if (!checkReadable(canonical).ok || !checkReadable(path).ok) return null;
    return await native.readProjectMemory(workspaceRoot, canonical, workspace);
  } catch {
    return null;
  }
}

export type LiveSnapshot = {
  cwd: string | null;
  terminalPrivate: boolean;
  workspaceRoot: string | null;
  activeFile: string | null;
};

type Deps = {
  getKeys: () => ProviderKeys;
  toolContext: ToolContext;
  getModelId: () => string;
  /** Saved with each reply, to show which model wrote it. */
  describeModel?: (modelId: string) => ModelStamp;
  /** Auto, between the steps of a run: true when `getModelId` changed. */
  onNextStep?: (messages: UIMessage[]) => Promise<boolean>;
  getCustomInstructions: () => string;
  /** The project's trusted instructions, read for each request. */
  getProjectInstructions?: () => Promise<string>;
  /** The open firmware project's board, limits and rules. */
  getBoardContext?: () => Promise<string | null>;
  getAgentPersona: () => { name: string; instructions: string } | null;
  getLive: () => LiveSnapshot;
  getLmstudioBaseURL?: () => string | undefined;
  getLmstudioModelId?: () => string | undefined;
  getMlxBaseURL?: () => string | undefined;
  getMlxModelId?: () => string | undefined;
  getOllamaBaseURL?: () => string | undefined;
  getOllamaModelId?: () => string | undefined;
  getOpenaiCompatibleBaseURL?: () => string | undefined;
  getOpenaiCompatibleModelId?: () => string | undefined;
  getOpenaiCompatibleContextLimit?: () => number | undefined;
  getOpenrouterModelId?: () => string | undefined;
  getOpenrouterContextLimit?: () => number | undefined;
  getNvidiaModelId?: () => string | undefined;
  getCustomEndpoints?: () => readonly CustomEndpoint[];
  getCustomEndpointKeys?: () => CustomEndpointKeys;
  onStep?: (step: string | null) => void;
  onUsage?: (delta: AgentUsageDelta) => void;
  /** Who each request is for, in the usage records. */
  getUsageTag?: () => UsageTag;
  onFit?: RunAgentOptions["onFit"];
  /** Code and memory picked for the prompt being answered. */
  getContext?: (messages: UIMessage[]) => Promise<string | null>;
  onFinishMeta?: (info: { hitStepCap: boolean; finishReason: string }) => void;
  getMode?: () => AgentMode;
  getAllowedTools?: () => readonly string[] | null;
  getMaxSteps?: () => number | undefined;
  /** Runs before each model request; may wait (queued or paused task). */
  onRequestStart?: (
    messages: UIMessage[],
    abortSignal?: AbortSignal,
  ) => Promise<void> | void;
};

type SendOptions = {
  messages: UIMessage[];
  abortSignal?: AbortSignal;
  [k: string]: unknown;
};

/** The project's own rules, and the messages with what goes with the prompt. */
export async function withContext(
  live: LiveSnapshot,
  messages: UIMessage[],
  picked: Promise<string | null> | undefined,
): Promise<{ projectMemory: string | null; messages: UIMessage[] }> {
  const [projectMemory, context] = await Promise.all([
    readMaurfMd(live.workspaceRoot),
    picked,
  ]);
  const blocks = [formatEnvBlock(live), context].filter(Boolean).join("\n\n");
  return {
    projectMemory,
    messages: blocks ? injectIntoLastUser(messages, blocks) : messages,
  };
}

export function createContextAwareTransport(deps: Deps) {
  /** The settings of the model to run, read anew when Auto changes it. */
  const settings = () => ({
    lmstudioBaseURL: deps.getLmstudioBaseURL?.(),
    lmstudioModelId: deps.getLmstudioModelId?.(),
    mlxBaseURL: deps.getMlxBaseURL?.(),
    mlxModelId: deps.getMlxModelId?.(),
    ollamaBaseURL: deps.getOllamaBaseURL?.(),
    ollamaModelId: deps.getOllamaModelId?.(),
    openaiCompatibleBaseURL: deps.getOpenaiCompatibleBaseURL?.(),
    openaiCompatibleModelId: deps.getOpenaiCompatibleModelId?.(),
    openaiCompatibleContextLimit: deps.getOpenaiCompatibleContextLimit?.(),
    openrouterModelId: deps.getOpenrouterModelId?.(),
    openrouterContextLimit: deps.getOpenrouterContextLimit?.(),
    nvidiaModelId: deps.getNvidiaModelId?.(),
    customEndpoints: deps.getCustomEndpoints?.(),
    customEndpointKeys: deps.getCustomEndpointKeys?.(),
  });

  const run = async (options: SendOptions) => {
    await deps.onRequestStart?.(options.messages, options.abortSignal);
    const { projectMemory, messages: messagesForRun } = await withContext(
      deps.getLive(),
      options.messages,
      deps.getContext?.(options.messages),
    );
    const modelId = deps.getModelId();
    const model = deps.describeModel?.(modelId);
    /** The models that took over between steps, by step. */
    const took = new Map<number, ModelStamp | undefined>();
    const result = await runAgentStream({
      keys: deps.getKeys(),
      modelId,
      customInstructions: deps.getCustomInstructions(),
      projectInstructions: (await deps.getProjectInstructions?.()) ?? null,
      boardContext: (await deps.getBoardContext?.()) ?? null,
      agentPersona: deps.getAgentPersona(),
      toolContext: deps.toolContext,
      onStep: deps.onStep,
      onUsage: deps.onUsage,
      usage: deps.getUsageTag,
      onFit: deps.onFit,
      nextModel: async (step) => {
        if (!(await deps.onNextStep?.(options.messages))) return null;
        const modelId = deps.getModelId();
        took.set(step, deps.describeModel?.(modelId));
        return { modelId, ...settings() };
      },
      onFinishMeta: deps.onFinishMeta,
      ...settings(),
      mode: deps.getMode?.(),
      allowedTools: deps.getAllowedTools?.() ?? null,
      maxSteps: deps.getMaxSteps?.(),
      projectMemory,
      uiMessages: messagesForRun,
      abortSignal: options.abortSignal,
    });
    const last = options.messages[options.messages.length - 1];
    const before = last?.role === "assistant" ? lastModelOf(last) : null;
    /** What the reply used so far; a continued reply goes on from its own. */
    let used: MessageUsage | undefined =
      last?.role === "assistant" ? usageOf(last.metadata) : undefined;
    const stream = result.toUIMessageStream({
      originalMessages: options.messages,
      onError: formatAiError,
      messageMetadata: ({ part }) => {
        if (part.type === "start") return model && !before ? { model } : undefined;
        if (part.type !== "finish-step") return undefined;
        used = addStep(used, part.usage, part.providerMetadata);
        return { usage: used };
      },
    });
    if (model && before && before.id !== model.id) took.set(0, model);
    return took.size > 0 || deps.onNextStep ? stream.pipeThrough(markSwitches(took)) : stream;
  };

  return {
    sendMessages: run,
    async reconnectToStream(): Promise<null> {
      return null;
    },
  };
}

/** Notes inside a reply where another model carries it on. */
function markSwitches(took: ReadonlyMap<number, ModelStamp | undefined>) {
  let step = 0;
  return new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(chunk, controller) {
      if (chunk.type === "start-step") {
        const model = took.get(step);
        if (model) controller.enqueue({ type: "data-model", data: model });
        step += 1;
      }
      controller.enqueue(chunk);
    },
  });
}

/** Adds `block` to the request only; the saved message stays as typed. */
function injectIntoLastUser(
  messages: UIMessage[],
  block: string,
): UIMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const parts = m.parts as ReadonlyArray<{ type: string; text?: string }>;
    let textIdx = -1;
    for (let j = 0; j < parts.length; j++) {
      if (parts[j].type === "text") {
        textIdx = j;
        break;
      }
    }
    const nextParts =
      textIdx === -1
        ? [{ type: "text", text: block }, ...parts]
        : parts.map((p, idx) =>
            idx === textIdx
              ? { ...p, text: `${block}\n\n${p.text ?? ""}` }
              : p,
          );
    const out = messages.slice();
    out[i] = { ...m, parts: nextParts } as UIMessage;
    return out;
  }
  return messages;
}

function formatEnvBlock(live: LiveSnapshot): string | null {
  const lines: string[] = [];
  if (live.workspaceRoot) lines.push(`workspace_root: ${live.workspaceRoot}`);
  if (live.cwd) lines.push(`active_terminal_cwd: ${live.cwd}`);
  if (live.activeFile) lines.push(`active_file: ${live.activeFile}`);
  if (live.terminalPrivate) lines.push("active_terminal_mode: private");
  if (lines.length === 0) return null;
  return `<env>\n${lines.join("\n")}\n</env>`;
}
