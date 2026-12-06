import { expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
// No native side in tests: the NVIDIA model list falls back to its defaults.
vi.mock("./proxyFetch", () => ({
  proxyFetch: vi.fn(async () => {
    throw new Error("no native client in tests");
  }),
}));

import { checkProviderKey } from "./keyCheck";

it("hands the key to the native check and passes its answer on", async () => {
  invoke.mockResolvedValueOnce({ status: "invalid", httpStatus: 401 });
  expect(await checkProviderKey("openai", " sk-x ")).toEqual({ status: "invalid", httpStatus: 401 });
  expect(invoke).toHaveBeenLastCalledWith("ai_provider_check", {
    target: { provider: "openai", label: "OpenAI", apiKey: "sk-x", model: "" },
  });
});

it("names a real NVIDIA model, because only a prompt can prove its key", async () => {
  invoke.mockResolvedValueOnce({ status: "connected" });
  await checkProviderKey("nvidia", "nvapi-x");
  expect(invoke.mock.lastCall?.[1].target.model).toMatch(/^nvidia\//);
});

it("does not call a key invalid when the check itself fails", async () => {
  invoke.mockRejectedValueOnce("no native side");
  expect(await checkProviderKey("openai", "k")).toMatchObject({ status: "network" });
});
