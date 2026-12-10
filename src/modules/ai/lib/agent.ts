import {
  convertToModelMessages,
  pruneMessages,
  stepCountIs,
  streamText,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
  type UIMessage,
} from "ai";
import {
  DEFAULT_MODEL_ID,
  customEndpointOf,
  formatProvider,
  getProvider,
  isCompatModelId,
  keepsReasoning,
  LMSTUDIO_DEFAULT_BASE_URL,
  MAX_AGENT_STEPS,
  maxOutputFor,
  MLX_DEFAULT_BASE_URL,
  OLLAMA_DEFAULT_BASE_URL,
  providerNeedsKey,
  resolveModel,
  type CustomEndpoint,
  type ProviderId,
} from "../config";
import type { AgentMode } from "../store/planStore";
import { buildTools, type ToolContext } from "../tools/tools";
import { type ContextFit, fitEveryStep } from "./contextFit";
import type { ProviderKeys, CustomEndpointKeys } from "./keyring";
import { fetchProfile, reasoningOptions } from "./modelCaps";
import { modelRef } from "./modelOptions";
import { endpointTarget } from "./modelTarget";
import { nativeModel, withUsage } from "./nativeModel";
import { prepareAgentPrompt } from "./prompt";
import { stepCost, type UsageTag } from "./usage";

const TOOL_LABELS: Record<string, (input: Record<string, unknown>) => string> =
  {
    read_file: (i) => `Reading ${shortPath(i.path)}`,
    list_directory: (i) => `Listing ${shortPath(i.path)}`,
    grep: (i) => `Grepping ${ellipsize(String(i.pattern ?? ""), 40)}`,
    glob: (i) => `Globbing ${ellipsize(String(i.pattern ?? ""), 40)}`,
    find_definition: (i) =>
      `Finding ${ellipsize(String(i.symbol ?? ""), 40)}`,
    find_references: (i) =>
      `Finding uses of ${ellipsize(String(i.symbol ?? ""), 40)}`,
    get_callers: (i) =>
      `Finding callers of ${ellipsize(String(i.symbol ?? ""), 40)}`,
    project_architecture: () => `Reading the project's architecture`,
    project_graph: (i) =>
      `Exploring ${ellipsize(String(i.node ?? "the project graph"), 40)}`,
    memory_read: () => `Reading project memory`,
    memory_add: () => `Saving to project memory`,
    memory_update: () => `Updating project memory`,
    memory_delete: () => `Cleaning up project memory`,
    edit: (i) => `Editing ${shortPath(i.path)}`,
    multi_edit: (i) => `Editing ${shortPath(i.path)}`,
    write_file: (i) => `Writing ${shortPath(i.path)}`,
    create_directory: (i) => `Creating ${shortPath(i.path)}`,
    bash_run: (i) => `Running ${ellipsize(String(i.command ?? ""), 60)}`,
    bash_background: (i) =>
      `Spawning ${ellipsize(String(i.command ?? ""), 60)}`,
    run_app: () => `Waiting for you to start the app`,
    run_tests: () => `Waiting for you to run the tests`,
    bash_logs: () => `Reading logs`,
    bash_list: () => `Listing background processes`,
    bash_kill: () => `Stopping background process`,
    suggest_command: (i) =>
      `Suggesting ${ellipsize(String(i.command ?? ""), 60)}`,
    todo_write: (i) =>
      `Updating plan (${Array.isArray(i.todos) ? i.todos.length : 0} items)`,
    run_subagent: (i) => `Spawning ${String(i.type ?? "subagent")} subagent`,
    ask_agent: (i) => `Waiting for an answer from ${ellipsize(String(i.to ?? "an agent"), 40)}`,
    answer_agent: () => `Answering another agent`,
    handoff: (i) => `Handing work over to ${ellipsize(String(i.to ?? "an agent"), 40)}`,
    post_finding: (i) => `Sharing ${ellipsize(String(i.title ?? "a finding"), 40)}`,
    share_context: (i) => `Sharing ${ellipsize(String(i.title ?? "with the team"), 40)}`,
    read_context: () => `Reading the shared context`,
    delegate_tasks: (i) =>
      `Coordinating ${Array.isArray(i.subtasks) ? i.subtasks.length : 0} specialist subtasks`,
  };

/** Short present-tense label for a tool call, shown in the run status. */
export function toolLabel(name: string, input: unknown): string {
  const label = TOOL_LABELS[name];
  return label
    ? label((input ?? {}) as Record<string, unknown>)
    : `Calling ${name}`;
}

function shortPath(p: unknown): string {
  if (typeof p !== "string") return "";
  const i = p.lastIndexOf("/");
  return i === -1 ? p : p.slice(i + 1);
}

function ellipsize(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export type BuildModelOptions = {
  lmstudioBaseURL?: string;
  mlxBaseURL?: string;
  ollamaBaseURL?: string;
  openaiCompatibleBaseURL?: string;
};

export function buildLanguageModel(
  provider: ProviderId,
  keys: ProviderKeys,
  model: string,
  options: BuildModelOptions = {},
): LanguageModel {
  const { label } = getProvider(provider);
  const apiKey = keys[provider] ?? undefined;
  if (providerNeedsKey(provider) && !apiKey) {
    throw new Error(
      `No API key configured for ${label}. Open Settings → AI to add one.`,
    );
  }
  const baseUrls: Partial<Record<ProviderId, string>> = {
    lmstudio: options.lmstudioBaseURL ?? LMSTUDIO_DEFAULT_BASE_URL,
    mlx: options.mlxBaseURL ?? MLX_DEFAULT_BASE_URL,
    ollama: options.ollamaBaseURL ?? OLLAMA_DEFAULT_BASE_URL,
    "openai-compatible": options.openaiCompatibleBaseURL,
  };
  return nativeModel({
    provider,
    model,
    label,
    apiKey,
    baseUrl: baseUrls[provider],
  });
}

export type LocalProviderConfig = {
  lmstudioBaseURL?: string;
  lmstudioModelId?: string;
  mlxBaseURL?: string;
  mlxModelId?: string;
  ollamaBaseURL?: string;
  ollamaModelId?: string;
  openaiCompatibleBaseURL?: string;
  openaiCompatibleModelId?: string;
  openrouterModelId?: string;
  nvidiaModelId?: string;
  customEndpoints?: readonly CustomEndpoint[];
  customEndpointKeys?: CustomEndpointKeys;
};

export function buildConfiguredLanguageModel(
  modelId: string,
  keys: ProviderKeys,
  local: LocalProviderConfig = {},
): LanguageModel {
  if (isCompatModelId(modelId)) {
    const ep = customEndpointOf(modelId, local.customEndpoints);
    if (!ep) {
      throw new Error("This custom model was deleted. Pick another model.");
    }
    if (!ep.modelId.trim()) {
      throw new Error(
        `${ep.name || "Custom model"}: no model id set. Open Settings → Models.`,
      );
    }
    return nativeModel(
      endpointTarget(
        ep,
        local.customEndpointKeys ?? {},
        keys["openai-compatible"],
      ),
    );
  }
  const m = resolveModel(modelId);
  let resolvedId: string = m.id;
  if (m.id === "lmstudio-local") {
    if (!local.lmstudioModelId?.trim()) {
      throw new Error(
        "LM Studio: no model id set. Open Settings → Models and enter the model id loaded in LM Studio.",
      );
    }
    resolvedId = local.lmstudioModelId.trim();
  } else if (m.id === "mlx-local") {
    if (!local.mlxModelId?.trim()) {
      throw new Error(
        "MLX: no model id set. Open Settings → Models and enter the model id served by mlx_lm.server.",
      );
    }
    resolvedId = local.mlxModelId.trim();
  } else if (m.id === "ollama-local") {
    if (!local.ollamaModelId?.trim()) {
      throw new Error(
        "Ollama: no model id set. Open Settings → Models and enter the model id (e.g. the name from `ollama list`).",
      );
    }
    resolvedId = local.ollamaModelId.trim();
  } else if (m.id === "openai-compatible-custom") {
    if (!local.openaiCompatibleModelId?.trim()) {
      throw new Error(
        "OpenAI-compatible: no model id set. Open Settings → Models.",
      );
    }
    resolvedId = local.openaiCompatibleModelId.trim();
  } else if (m.id === "openrouter-custom") {
    if (!local.openrouterModelId?.trim()) {
      throw new Error(
        "OpenRouter: no model id set. Open Settings → Models and enter an OpenRouter model id (e.g. anthropic/claude-sonnet-5).",
      );
    }
    resolvedId = local.openrouterModelId.trim();
  } else if (m.id === "nvidia-custom") {
    if (!local.nvidiaModelId?.trim()) {
      throw new Error(
        "NVIDIA NIM: no model selected. Open AI settings → Models & API Keys → NVIDIA NIM and pick a model.",
      );
    }
    resolvedId = local.nvidiaModelId.trim();
  }
  return buildLanguageModel(m.provider, keys, resolvedId, {
    lmstudioBaseURL: local.lmstudioBaseURL,
    mlxBaseURL: local.mlxBaseURL,
    ollamaBaseURL: local.ollamaBaseURL,
    openaiCompatibleBaseURL: local.openaiCompatibleBaseURL,
  });
}

// Tools are filtered per mode in `buildTools`; these prompts only explain why.
const MODE_PROMPTS: Record<AgentMode, string | null> = {
  agent: null,
  ask: `## ASK MODE — ACTIVE (read-only)
Answer the user's questions about their code and environment. You can only read: read_file, list_directory, grep, glob, find_definition, find_references, get_callers, project_architecture, project_graph, memory_read, terminal output. You cannot edit files or run commands in this mode; those tools are not available. If the user wants a change made, explain what you would change and tell them to switch to Agent mode.`,
  plan: `## PLAN MODE — ACTIVE (read-only)
Explore the codebase with read-only tools, then reply with a plan for the user to review. You cannot edit files or run commands in this mode; those tools are not available. Do not write code changes as if they were applied.
Format the plan in markdown:
1. **Goal**: one sentence.
2. **Steps**: a numbered list. For each step give the files involved and the exact change.
3. **Risks**: what could break.
4. **Verification**: how to check it worked (commands, tests, manual checks).
End there. The user will approve the plan and run it in Agent mode.`,
  debug: `## DEBUG MODE — ACTIVE
Find the root cause before you change code. You have Agent mode's tools, and its approvals still apply.
1. **Reproduce**: run the failing command, test, build or program and capture the exact error, output or log. On a board, compile, upload and read its serial output.
2. **Evidence**: form one hypothesis at a time and check it against the code path and the output. Read the code end to end; do not guess from names. Add a temporary log or print when the output does not settle it.
3. **Fix**: make the smallest change that removes the cause, not the symptom. Remove temporary logging you added.
4. **Verify**: run the same reproduction again and show that it now passes.
If the same failure comes back after two fixes, stop and tell the user what you tried and what you found, and ask how to go on.`,
};

/** Instructions in layers, each narrower than the one before: the user's own,
 *  then the project's (the team's, trusted by the user), then the agent's. */
export function buildStableSystem(
  base: string,
  persona: { name: string; instructions: string } | null,
  customInstructions: string | undefined,
  projectMemory: string | null,
  projectInstructions?: string | null,
  /** The open firmware project's board, limits and rules (agent.rs). */
  boardContext?: string | null,
): string {
  const personaBlock = persona?.instructions.trim()
    ? `\n\n## ACTIVE AGENT — ${persona.name}\n${persona.instructions.trim()}`
    : "";
  const customBlock = customInstructions?.trim()
    ? `\n\n## USER CUSTOM INSTRUCTIONS — follow unless they conflict with safety rules above\n${customInstructions.trim()}`
    : "";
  const projectBlock = projectInstructions?.trim()
    ? `\n\n## PROJECT INSTRUCTIONS — shared by the team in this repository; the user trusted them. Follow them unless they conflict with the safety rules or the user's instructions above\n${projectInstructions.trim()}`
    : "";
  const memoryBlock =
    projectMemory && projectMemory.trim().length > 0
      ? `\n\n## PROJECT — MAURF.md\n${projectMemory.trim()}`
      : "";
  const boardBlock = boardContext?.trim() ? `\n\n${boardContext.trim()}` : "";
  return `${base}${memoryBlock}${boardBlock}${customBlock}${projectBlock}${personaBlock}`;
}

export type AgentUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Part of `outputTokens`. */
  reasoningTokens: number;
};

export type AgentUsageDelta = AgentUsage & {
  modelId: string;
  lastInputTokens: number;
  lastCachedTokens: number;
  /** Dollars, as Rust priced the step; null when the price is unknown. */
  cost: number | null;
};

export type RunAgentOptions = {
  keys: ProviderKeys;
  modelId?: string;
  customInstructions?: string;
  agentPersona?: { name: string; instructions: string } | null;
  toolContext: ToolContext;
  onStep?: (step: string | null) => void;
  onUsage?: (delta: AgentUsageDelta) => void;
  /** Who each request is for, read anew every step (usage.rs). */
  usage?: () => UsageTag;
  /** Before each step: where the window goes and what was shortened. */
  onFit?: (fit: ContextFit) => void;
  /** Between steps: the model to go on with, when another takes over. */
  nextModel?: (step: number) => Promise<(LocalProviderConfig & { modelId: string }) | null>;
  onFinishMeta?: (info: { hitStepCap: boolean; finishReason: string }) => void;
  lmstudioBaseURL?: string;
  lmstudioModelId?: string;
  mlxBaseURL?: string;
  mlxModelId?: string;
  ollamaBaseURL?: string;
  ollamaModelId?: string;
  openaiCompatibleBaseURL?: string;
  openaiCompatibleModelId?: string;
  openaiCompatibleContextLimit?: number;
  openrouterModelId?: string;
  openrouterContextLimit?: number;
  nvidiaModelId?: string;
  customEndpoints?: readonly CustomEndpoint[];
  customEndpointKeys?: CustomEndpointKeys;
  mode?: AgentMode;
  /** A specialist role's tools (null: every tool the mode allows). */
  allowedTools?: readonly string[] | null;
  maxSteps?: number;
  projectMemory?: string | null;
  /** The project's trusted AGENTS.md and .maurf/instructions.md (team.rs). */
  projectInstructions?: string | null;
  /** The open firmware project's board, limits and rules. */
  boardContext?: string | null;
  uiMessages: UIMessage[];
  abortSignal?: AbortSignal;
};

type SetUpOptions = Omit<RunAgentOptions, "toolContext" | "uiMessages"> & {
  /** Replaces the instructions that suit the model. */
  instructions?: string;
};

/** What a run needs to know about the model it uses. */
export async function setUpModel(opts: SetUpOptions, modelId: string, tools: ToolSet) {
  const endpoints = opts.customEndpoints ?? [];
  const custom = customEndpointOf(modelId, endpoints);
  const provider = formatProvider(modelId, endpoints);
  const model = buildConfiguredLanguageModel(modelId, opts.keys, opts);
  const ref = modelRef(modelId, opts);
  const { caps, prompt: instructions } = await fetchProfile(ref);
  const stableSystem = buildStableSystem(
    opts.instructions ?? (custom?.systemPrompt?.trim() || instructions),
    opts.agentPersona ?? null,
    opts.customInstructions,
    opts.projectMemory ?? null,
    opts.projectInstructions ?? null,
    opts.boardContext ?? null,
  );
  const prepare = (messages: ModelMessage[]) =>
    prepareAgentPrompt(stableSystem, MODE_PROMPTS[opts.mode ?? "agent"], messages, provider);
  return {
    modelId,
    model,
    caps,
    prepare,
    keepsReasoning: keepsReasoning(resolveModel(modelId, endpoints).provider, caps.reasoning),
    providerOptions: reasoningOptions(ref, true),
    fit: fitEveryStep({
      window: caps.contextWindow,
      maxOutput: (custom && maxOutputFor(custom)) ?? caps.outputLimit ?? undefined,
      provider,
      system: prepare([]).system.map((m) => m.content).join("\n\n"),
      tools,
      onFit: opts.onFit,
    }),
  };
}

export async function runAgentStream(opts: RunAgentOptions) {
  const tools = buildTools(opts.toolContext, opts.mode ?? "agent", opts.allowedTools);
  const maxSteps = opts.maxSteps ?? MAX_AGENT_STEPS;
  const first = await setUpModel(opts, opts.modelId ?? DEFAULT_MODEL_ID, tools);
  const history = await convertToModelMessages(opts.uiMessages);
  const prunedHistory = pruneMessages({
    messages: history,
    reasoning: first.keepsReasoning ? "none" : "before-last-message",
    emptyMessages: "remove",
  });
  const prompt = first.prepare(prunedHistory);

  /** The model of each step so far. */
  const ran = [first];
  let stepsSeen = 0;
  return streamText({
    model: first.model,
    system: prompt.system,
    messages: prompt.messages,
    allowSystemInMessages: false,
    tools,
    prepareStep: async ({ messages, stepNumber }) => {
      const next = stepNumber > 0 ? await opts.nextModel?.(stepNumber) : null;
      const now = next
        ? await setUpModel({ ...opts, ...next }, next.modelId, tools)
        : ran[ran.length - 1];
      ran[stepNumber] = now;
      const { messages: fitted } = await now.fit({ messages });
      // Given per step: options given for the whole run would be mixed in.
      const { model } = now;
      const providerOptions = opts.usage ? withUsage(now.providerOptions, opts.usage()) : now.providerOptions;
      return now === first
        ? { providerOptions, messages: fitted }
        : { model, providerOptions, ...now.prepare(fitted) };
    },
    stopWhen: stepCountIs(maxSteps),
    abortSignal: opts.abortSignal,
    onStepFinish: (step) => {
      const { modelId } = ran[stepsSeen] ?? first;
      stepsSeen++;
      if (opts.onStep) {
        const last = step.toolCalls?.[step.toolCalls.length - 1];
        if (last) {
          opts.onStep(toolLabel(last.toolName, last.input));
        } else if (step.text) {
          opts.onStep("Writing");
        }
      }
      if (opts.onUsage && step.usage) {
        const u = step.usage;
        const stepInput = u.inputTokens ?? 0;
        const stepCached = u.inputTokenDetails?.cacheReadTokens ?? 0;
        opts.onUsage({
          modelId,
          inputTokens: stepInput,
          outputTokens: u.outputTokens ?? 0,
          cachedInputTokens: stepCached,
          reasoningTokens: u.outputTokenDetails?.reasoningTokens ?? 0,
          lastInputTokens: stepInput,
          lastCachedTokens: stepCached,
          cost: stepCost(step.providerMetadata)?.cost ?? null,
        });
      }
    },
    onFinish: (result) => {
      opts.onStep?.(null);
      const finishReason =
        (result as { finishReason?: string } | undefined)?.finishReason ?? "";
      opts.onFinishMeta?.({
        hitStepCap: stepsSeen >= maxSteps,
        finishReason,
      });
    },
  });
}
