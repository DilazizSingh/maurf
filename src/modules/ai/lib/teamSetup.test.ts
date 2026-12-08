import { beforeEach, describe, expect, it, vi } from "vitest";

const prefs = vi.hoisted(() => ({
  ollamaModelId: "qwen",
  lmstudioModelId: "",
  mlxModelId: "",
  favoriteModelIds: [] as string[],
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: { getState: () => prefs },
}));
vi.mock("@/modules/settings/store", () => ({ setFavoriteModelIds: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("./native", () => ({ native: {} }));
vi.mock("./usage", () => ({ usageApi: {} }));
vi.mock("./sessions", () => ({ loadMessages: vi.fn() }));
vi.mock("./backgroundTasks", () => ({ sessionTitle: (s: string) => s }));
vi.mock("../store/chatStore", () => ({
  getChat: vi.fn(),
  seedMessages: new Map(),
  useChatStore: { getState: () => ({}) },
}));
vi.mock("../config", () => ({
  isKnownModelId: (id: string) => ["claude-sonnet-5", "gpt-5.4"].includes(id),
  getModel: (id: string) => ({
    provider: id.startsWith("claude") ? "anthropic" : "openai",
  }),
}));

import { useProjectStore } from "../store/projectStore";
import { keyOf, teamRouting, teamRunBudget } from "./teamSetup";
import type { TeamModelsView } from "./native";

const view = (choice: TeamModelsView["choice"]): TeamModelsView => ({
  file: "",
  exists: true,
  error: null,
  hash: "h",
  choice,
  pending: !choice,
  missing: ["anthropic"],
  rules: {},
  config: {
    recommended: [],
    routing: {
      code: ["anthropic/claude-sonnet-5", "openai/gpt-5.4"],
      plan: ["openai/gpt-5.4"],
      fallback: ["openai/gpt-5.4"],
    },
    budgets: { run: 2, hard_stop: false },
  },
  models: [
    {
      reference: "anthropic/claude-sonnet-5",
      provider: "anthropic",
      available: false,
    },
    { reference: "openai/gpt-5.4", provider: "openai", available: true },
  ],
});

describe("team model config", () => {
  beforeEach(() => useProjectStore.setState({ models: null }));

  it("names models the way the picker does, or not at all", () => {
    expect(keyOf("anthropic/claude-sonnet-5")).toBe("claude-sonnet-5");
    expect(keyOf("openai/claude-sonnet-5")).toBeNull();
    expect(keyOf("openrouter/qwen/qwen3-coder")).toBe(
      "openrouter:qwen/qwen3-coder",
    );
    expect(keyOf("ollama/qwen")).toBe("ollama-local");
    expect(keyOf("ollama/llama3")).toBeNull();
    expect(keyOf("nonsense")).toBeNull();
  });

  it("changes nothing until the user takes it, and then by their choice", () => {
    const mine = { plan: "my-model" };
    expect(teamRouting(mine, "mine")).toEqual({
      rules: mine,
      fallback: "mine",
    });
    useProjectStore.setState({ models: view("accept") });
    // Each chain falls back to the first model the user can run.
    expect(teamRouting(mine, "mine")).toEqual({
      rules: { plan: "gpt-5.4", code: "gpt-5.4" },
      fallback: "gpt-5.4",
    });
    useProjectStore.setState({ models: view("merge") });
    expect(teamRouting(mine, "mine")).toEqual({
      rules: { plan: "my-model", code: "gpt-5.4" },
      fallback: "mine",
    });
    useProjectStore.setState({ models: view("ignore") });
    expect(teamRouting(mine, "mine").rules).toBe(mine);
  });

  it("budgets a run by the choice: the team's, or the lower one", () => {
    expect(teamRunBudget(5)).toBe(5);
    useProjectStore.setState({ models: view("accept") });
    expect(teamRunBudget(5)).toBe(2);
    useProjectStore.setState({ models: view("merge") });
    expect(teamRunBudget(1)).toBe(1);
    expect(teamRunBudget(5)).toBe(2);
  });
});
