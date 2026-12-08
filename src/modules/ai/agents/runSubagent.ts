import { generateText, stepCountIs, type ToolSet } from "ai";
import {
  customEndpointOf,
  formatProvider,
  maxOutputFor,
} from "../config";
import { buildConfiguredLanguageModel } from "../lib/agent";
import { fitEveryStep } from "../lib/contextFit";
import type { CustomEndpointKeys, ProviderKeys } from "../lib/keyring";
import { fetchCaps, reasoningOptions } from "../lib/modelCaps";
import { type ModelPrefs, modelRef } from "../lib/modelOptions";
import { withUsage } from "../lib/nativeModel";
import { budgetOverridden } from "../lib/taskRuntime";
import { getTask } from "../store/taskStore";
import { confineTools, type ToolContext } from "../tools/context";
import { buildFsTools } from "../tools/fs";
import { buildSearchTools } from "../tools/search";
import { SUBAGENTS, type SubagentType } from "./registry";

const SUBAGENT_MAX_STEPS = 12;

type Args = {
  type: SubagentType;
  prompt: string;
  keys: ProviderKeys;
  customEndpointKeys: CustomEndpointKeys;
  modelId: string;
  prefs: ModelPrefs;
  toolContext: ToolContext;
  onStep?: (label: string) => void;
};

type RunResult = {
  summary: string;
  stepCount: number;
  durationMs: number;
};

/** A subagent works for its parent's task: its cost is that task's. */
function usageTag(ctx: ToolContext) {
  const session = ctx.getSessionId() ?? undefined;
  return {
    mode: "subagent",
    session,
    task: session ? getTask(session)?.id : undefined,
    override: session ? budgetOverridden(session) : false,
  };
}

export async function runSubagent({
  type,
  prompt,
  keys,
  customEndpointKeys,
  modelId,
  prefs,
  toolContext,
  onStep,
}: Args): Promise<RunResult> {
  const def = SUBAGENTS[type];
  if (!def) throw new Error(`unknown subagent type: ${type}`);

  const readOnly: Record<string, unknown> = confineTools(
    { ...buildFsTools(toolContext), ...buildSearchTools(toolContext) } as ToolSet,
    toolContext,
  );
  const tools: Record<string, unknown> = {};
  for (const t of def.tools) {
    if (t in readOnly) tools[t] = readOnly[t];
  }

  const model = buildConfiguredLanguageModel(modelId, keys, {
    ...prefs,
    customEndpointKeys,
  });
  const custom = customEndpointOf(modelId, prefs.customEndpoints);
  const ref = modelRef(modelId, prefs);
  const caps = await fetchCaps(ref);

  const start = Date.now();
  const result = await generateText({
    model,
    system: def.systemPrompt,
    prompt,
    tools: tools as Parameters<typeof generateText>[0]["tools"],
    stopWhen: stepCountIs(SUBAGENT_MAX_STEPS),
    providerOptions: withUsage(reasoningOptions(ref, false), usageTag(toolContext)),
    prepareStep: fitEveryStep({
      window: caps.contextWindow,
      maxOutput: (custom && maxOutputFor(custom)) ?? caps.outputLimit ?? undefined,
      provider: formatProvider(modelId, prefs.customEndpoints),
      system: def.systemPrompt,
      tools: tools as ToolSet,
    }),
    onStepFinish: (step) => {
      if (!onStep) return;
      const last = step.toolCalls?.[step.toolCalls.length - 1];
      if (last) onStep(`${type}: ${last.toolName}`);
    },
  });

  return {
    summary: result.text || "(no output)",
    stepCount: result.steps?.length ?? 0,
    durationMs: Date.now() - start,
  };
}
