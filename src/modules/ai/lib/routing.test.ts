import type { UIMessage } from "@ai-sdk/react";
import { beforeEach, expect, it, vi } from "vitest";

const { invoke, live } = vi.hoisted(() => ({ invoke: vi.fn(), live: { models: [] as unknown[] } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./providerModels", async (original) => ({
  ...(await original<typeof import("./providerModels")>()),
  knownModels: (provider: string) => (provider === "openrouter" ? live.models : []),
}));

import { usePreferencesStore } from "@/modules/settings/preferences";
import { useChatStore } from "../store/chatStore";
import { EMPTY_PROVIDER_KEYS } from "./keyring";
import { modelForWork, pickForPrompt, routeChat, routeNextStep, routeOf, routingSetup } from "./routing";

const routing = { rules: {}, localOnly: false, perStep: true, classifier: false };
const user = (id: string, text: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});
const reply = (id: string, task?: string): UIMessage => ({
  id,
  role: "assistant",
  metadata: { model: { id: "m", label: "M", provider: "openai", task, reason: "why" } },
  parts: [],
});
const asked = (n: number) => invoke.mock.calls[n][1];

beforeEach(() => {
  invoke.mockReset();
  live.models = [];
  useChatStore.setState({
    apiKeys: { ...EMPTY_PROVIDER_KEYS, openai: "sk-secret" },
    autoModel: true,
    selectedModelId: "gpt-5.6",
  });
  usePreferencesStore.setState({ routing, openrouterModelId: "", nvidiaModelId: "" });
});

it("offers connected models only, without their keys", () => {
  const { candidates, fallback } = routingSetup();
  expect(candidates.every((c) => c.model.provider === "openai")).toBe(true);
  expect(candidates.find((c) => c.key === "gpt-5.6")).toMatchObject({ rating: [5, 4, 1], price: 35 });
  expect(fallback).toBe("gpt-5.6");
  expect(JSON.stringify(routingSetup())).not.toContain("sk-secret");
});

it("keeps to a gateway's free models for someone who saved a free one", () => {
  useChatStore.setState({ apiKeys: { ...EMPTY_PROVIDER_KEYS, openrouter: "k" } });
  const free = { id: "google/gemma-4-31b-it:free", name: "", free: true };
  const paid = { id: "anthropic/claude-sonnet-5", name: "", free: false };
  live.models = [free, paid, { id: "someone/unknown", name: "", free: true }];
  const keys = () => routingSetup().candidates.map((c) => c.key);
  usePreferencesStore.setState({ openrouterModelId: free.id });
  expect(keys()).toEqual([`openrouter:${free.id}`]);
  usePreferencesStore.setState({ openrouterModelId: paid.id });
  expect(keys()).toEqual([`openrouter:${free.id}`, `openrouter:${paid.id}`]);
  // A model the user named is theirs to use.
  const rules = { plan: "openrouter:someone/unknown" };
  usePreferencesStore.setState({ routing: { ...routing, rules } });
  expect(keys()).toContain("openrouter:someone/unknown");
});

it("keeps a prompt's kind of work when an approval carries it on", async () => {
  invoke.mockResolvedValue({ key: "a", task: "debug", reason: "Debugging" });
  const chat = [user("1", "hi"), reply("2", "plan"), user("3", "fix it")];
  await routeChat("s", chat, "agent", false);
  expect(asked(0).request).toMatchObject({ prompt: "fix it", previous: "plan", task: null });
  expect(routeOf("s")).toMatchObject({ key: "a", promptId: "3" });
  await routeChat("s", [...chat, reply("4", "debug")], "agent", false);
  expect(asked(1).request).toMatchObject({ task: "debug", current: "a" });
});

it("leaves the model alone when Auto is off or a specialist brings one", async () => {
  await routeChat("s", [user("1", "hi")], "agent", true);
  expect(routeOf("s")).toBeUndefined();
  useChatStore.setState({ autoModel: false });
  await routeChat("s", [user("1", "hi")], "agent", false);
  expect((await modelForWork("commit", "diff")).modelId).toBe("gpt-5.6");
  expect(invoke).not.toHaveBeenCalled();
});

it("uses the user's pick for its prompt only, and for all of its steps", async () => {
  invoke.mockResolvedValue({ key: "b", task: "code", reason: "your pick" });
  pickForPrompt("s", "1", "b");
  await routeChat("s", [user("1", "add it")], "agent", false);
  expect(asked(0).request.pick).toBe("b");
  expect(await routeNextStep("s", [])).toBe(false);
  await routeChat("s", [user("1", "add it"), reply("2"), user("3", "more")], "agent", false);
  expect(asked(1).request.pick).toBeUndefined();
});

it("asks a small model only when told to, and lives without its answer", async () => {
  usePreferencesStore.setState({ routing: { ...routing, classifier: true } });
  const unsure = { key: "a", task: "other", reason: "General", helper: "gpt-5.4-nano" };
  invoke.mockResolvedValueOnce(unsure).mockResolvedValueOnce("debug");
  invoke.mockResolvedValueOnce({ key: "c", task: "debug", reason: "Debugging" });
  await routeChat("s", [user("1", "the sidebar is off")], "agent", false);
  expect(asked(1).target).toMatchObject({ provider: "openai", model: "gpt-5.4-nano" });
  expect(asked(2).request.task).toBe("debug");
  expect(routeOf("s")?.key).toBe("c");
  invoke.mockResolvedValueOnce(unsure).mockRejectedValueOnce("offline");
  await routeChat("s", [user("3", "the sidebar is off")], "agent", false);
  expect(routeOf("s")?.key).toBe("a");
});

it("sends nothing when Auto may not use any model", async () => {
  invoke.mockRejectedValue("Auto uses local models only, and none is connected.");
  await expect(routeChat("s", [user("1", "hi")], "agent", false)).rejects.toThrow("local models");
});
