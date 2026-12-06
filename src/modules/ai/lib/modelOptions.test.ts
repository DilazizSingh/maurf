import { expect, it } from "vitest";
import { compatModelIdForEndpoint } from "../config";
import { EMPTY_PROVIDER_KEYS } from "./keyring";
import {
  buildModelGroups,
  describeModel,
  type ModelPrefs,
  modelLabel,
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
