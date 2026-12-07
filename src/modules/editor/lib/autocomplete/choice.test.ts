import { beforeEach, expect, it } from "vitest";
import { compatModelIdForEndpoint } from "@/modules/ai/config";
import { useCapsStore } from "@/modules/ai/lib/modelCaps";
import { DEFAULT_PREFERENCES } from "@/modules/settings/store";
import { autocompleteChoice } from "./choice";

const endpoint = { id: "ep1", name: "Box", baseURL: "http://box/v1 ", modelId: "qwen", contextLimit: 1_000 };
const prefs = { ...DEFAULT_PREFERENCES, customEndpoints: [endpoint] };

beforeEach(() => useCapsStore.setState({ autocomplete: null }));

it("follows the fastest connected model until one is picked", () => {
  expect(autocompleteChoice(prefs)).toBeNull();
  useCapsStore.setState({ autocomplete: { provider: "groq", model: "openai/gpt-oss-20b" } });
  expect(autocompleteChoice(prefs)).toMatchObject({ provider: "groq", modelId: "openai/gpt-oss-20b" });
  const picked = { ...prefs, autocompleteProvider: "openai" as const, autocompleteModelId: "gpt-5.4-nano" };
  expect(autocompleteChoice(picked)).toMatchObject({ provider: "openai", modelId: "gpt-5.4-nano" });
});

it("finds a custom model's settings, picked or automatic", () => {
  const picked = {
    ...prefs,
    autocompleteProvider: "openai-compatible" as const,
    autocompleteModelId: compatModelIdForEndpoint("ep1"),
  };
  expect(autocompleteChoice(picked)?.endpoint).toBe(endpoint);
  useCapsStore.setState({
    autocomplete: { provider: "openai-compatible", model: "qwen", baseUrl: "http://box/v1" },
  });
  expect(autocompleteChoice(prefs)?.endpoint).toBe(endpoint);
});
