import { expect, it } from "vitest";
import { compatModelIdForEndpoint, type ProviderId } from "../config";
import { EMPTY_PROVIDER_KEYS } from "./keyring";
import type { Access, AccessReport, AccessReports } from "./modelAccess";
import {
  buildModelGroups,
  choiceOf,
  describeModel,
  fallbackOption,
  type ModelPrefs,
  modelLabel,
  modelRef,
  selectedOptionKey,
} from "./modelOptions";

const prefs: ModelPrefs = {
  lmstudioBaseURL: "",
  lmstudioModelId: "",
  mlxBaseURL: "",
  mlxModelId: "",
  ollamaBaseURL: "http://localhost:11434",
  ollamaModelId: "",
  openaiCompatibleBaseURL: "",
  openaiCompatibleModelId: "",
  openrouterModelId: "anthropic/claude-sonnet-5",
  openrouterContextLimit: 0,
  nvidiaModelId: "",
  customEndpoints: [],
};

it("lists only connected providers, and drops rejected keys", () => {
  const apiKeys = { ...EMPTY_PROVIDER_KEYS, anthropic: "k", openai: "k" };
  const groups = buildModelGroups({ apiKeys, invalid: ["openai"], prefs });
  expect(groups.map((g) => g.provider)).toEqual(["anthropic"]);
  expect(groups[0].options.every((o) => o.provider === "anthropic")).toBe(true);
  // Ollama has a URL but no model, so it is not set up.
  expect(groups.some((g) => g.provider === "ollama")).toBe(false);
});

it("keeps a gateway's saved model listed and merges its live list", () => {
  const apiKeys = { ...EMPTY_PROVIDER_KEYS, openrouter: "k" };
  const before = buildModelGroups({ apiKeys, invalid: [], prefs });
  expect(before[0].options.map((o) => o.key)).toEqual([
    "openrouter:anthropic/claude-sonnet-5",
  ]);
  const after = buildModelGroups({
    apiKeys,
    invalid: [],
    prefs,
    remote: {
      openrouter: [
        {
          id: "anthropic/claude-sonnet-5",
          name: "Claude Sonnet 5",
          free: false,
        },
        { id: "google/gemma-4-31b-it:free", name: "Gemma", free: true },
      ],
    },
  });
  expect(after[0].options).toHaveLength(2);
  expect(after[0].options[1]).toMatchObject({
    modelId: "openrouter-custom",
    remoteId: "google/gemma-4-31b-it:free",
    free: true,
  });
  expect(selectedOptionKey("openrouter-custom", prefs)).toBe(
    "openrouter:anthropic/claude-sonnet-5",
  );
  expect(modelLabel("openrouter-custom", prefs)).toBe("claude-sonnet-5");
});

it("includes configured local models and custom endpoints", () => {
  const groups = buildModelGroups({
    apiKeys: EMPTY_PROVIDER_KEYS,
    invalid: [],
    prefs: {
      ...prefs,
      ollamaModelId: "llama3",
      customEndpoints: [
        {
          id: "ep1",
          name: "Box",
          baseURL: "http://box",
          modelId: "qwen",
          contextLimit: 1,
        },
        { id: "ep2", name: "", baseURL: "", modelId: "x", contextLimit: 1 },
      ],
    },
  });
  expect(groups.flatMap((g) => g.options.map((o) => o.modelId))).toEqual([
    "ollama-local",
    compatModelIdForEndpoint("ep1"),
  ]);
  // Custom models go by the name the user gave them.
  expect(groups[1]).toMatchObject({ label: "Custom models", options: [{ label: "Box" }] });
});

it("tells apart two models behind the same entry", () => {
  const stamp = (id: string, p: Partial<ModelPrefs>) => describeModel(id, { ...prefs, ...p }).id;
  expect(stamp("openrouter-custom", {})).not.toBe(stamp("openrouter-custom", { openrouterModelId: "x/y" }));
  expect(stamp("ollama-local", { ollamaModelId: "a" })).not.toBe(stamp("ollama-local", { ollamaModelId: "b" }));
  expect(describeModel("claude-sonnet-5", prefs)).toMatchObject({ id: "claude-sonnet-5", provider: "anthropic" });
});

it("names a model the way its server does", () => {
  const endpoint = { id: "ep1", name: "Box", baseURL: " http://box/v1 ", modelId: "qwen ", contextLimit: 9_000 };
  const all = { ...prefs, ollamaModelId: "llama3", openrouterContextLimit: 5_000, customEndpoints: [endpoint] };
  expect(modelRef("claude-sonnet-5", all)).toEqual({ provider: "anthropic", model: "claude-sonnet-5" });
  expect(modelRef("openrouter-custom", all)).toEqual({
    provider: "openrouter",
    model: "anthropic/claude-sonnet-5",
    contextWindow: 5_000,
  });
  expect(modelRef("openrouter-custom", prefs).contextWindow).toBeUndefined();
  expect(modelRef("ollama-local", all)).toEqual({
    provider: "ollama",
    model: "llama3",
    baseUrl: "http://localhost:11434",
  });
  expect(modelRef(compatModelIdForEndpoint("ep1"), all)).toEqual({
    provider: "openai-compatible",
    model: "qwen",
    baseUrl: "http://box/v1",
    contextWindow: 9_000,
  });
});

it("runs another of a gateway's models without saving it", () => {
  const saved = { ...prefs, openrouterContextLimit: 1_000 };
  const { modelId, prefs: own } = choiceOf("openrouter:deepseek/deepseek-v4-pro", saved);
  expect(modelRef(modelId, own)).toEqual({ provider: "openrouter", model: "deepseek/deepseek-v4-pro" });
  expect(describeModel(modelId, own)).toMatchObject({ label: "deepseek-v4-pro", provider: "openrouter" });
  expect(saved.openrouterModelId).toBe("anthropic/claude-sonnet-5");
  expect(choiceOf("openrouter:anthropic/claude-sonnet-5", saved).prefs).toBe(saved);
  expect(choiceOf("openai/gpt-oss-20b", saved)).toEqual({ modelId: "openai/gpt-oss-20b", prefs: saved });
});

it("hides models the key may not use, marks free ones, and falls back to free", () => {
  const apiKeys = { ...EMPTY_PROVIDER_KEYS, nvidia: "k", openai: "k" };
  const report = (provider: ProviderId, models: Record<string, Access>): AccessReport => ({
    provider,
    fingerprint: "f",
    account: "unknown",
    models,
    checkedAt: 1,
    running: false,
  });
  const access: AccessReports = {
    nvidia: report("nvidia", { "z-ai/glm-5.3-flash": "free", "big/paid": "needs-credits" }),
    openai: report("openai", { "gpt-5.4-mini": "paid", "gpt-5.5-pro": "unavailable" }),
  };
  const remote = {
    nvidia: [
      { id: "big/paid", name: "big/paid", free: false },
      { id: "z-ai/glm-5.3-flash", name: "z-ai/glm-5.3-flash", free: false },
    ],
  };
  const usable = buildModelGroups({ apiKeys, invalid: [], prefs, remote, access }).flatMap((g) => g.options);
  expect(usable.find((o) => o.remoteId === "big/paid")).toBeUndefined();
  expect(usable.find((o) => o.modelId === "gpt-5.5-pro")).toBeUndefined();
  expect(usable.find((o) => o.remoteId === "z-ai/glm-5.3-flash")).toMatchObject({ free: true, access: "free" });
  expect(usable.find((o) => o.modelId === "gpt-5.4-mini")).toMatchObject({ free: false, access: "paid" });

  const all = buildModelGroups({ apiKeys, invalid: [], prefs, remote, access, locked: true }).flatMap((g) => g.options);
  expect(all.find((o) => o.remoteId === "big/paid")?.access).toBe("needs-credits");
  expect(fallbackOption(all)?.remoteId).toBe("z-ai/glm-5.3-flash");
  expect(fallbackOption(all, { exclude: "nvidia:z-ai/glm-5.3-flash", free: true })).toBeUndefined();
  expect(fallbackOption(all, { exclude: "nvidia:z-ai/glm-5.3-flash" })?.modelId).toBe("gpt-5.4-mini");
});
