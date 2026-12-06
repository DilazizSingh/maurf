import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import {
  clearCustomEndpointKey,
  clearKey,
  getAllCustomEndpointKeys,
  headersSlot,
  parseHeaders,
} from "./keyring";

beforeEach(() => invoke.mockReset());

it.each([
  ["provider", () => clearKey("openai")],
  ["endpoint", () => clearCustomEndpointKey("custom")],
] as const)(
  "propagates failed %s deletion and accepts native absence",
  async (_, clear) => {
    invoke.mockRejectedValueOnce(new Error("keychain access denied"));
    await expect(clear()).rejects.toThrow("keychain access denied");
    invoke.mockResolvedValueOnce(undefined);
    await expect(clear()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledTimes(2);
  },
);

it("loads a custom model's key and headers, each from its own account", async () => {
  invoke.mockResolvedValueOnce(["sk-x", '{"X-Team":"a"}']);
  const ep = { id: "ep1", name: "", baseURL: "", modelId: "", contextLimit: 1 };
  const secrets = await getAllCustomEndpointKeys([ep]);
  expect(invoke.mock.lastCall?.[1].accounts).toEqual(["compat-ep1-api-key", "compat-ep1-headers"]);
  expect(secrets.ep1).toBe("sk-x");
  expect(parseHeaders(secrets[headersSlot("ep1")])).toEqual({ "X-Team": "a" });
  expect(parseHeaders("broken")).toEqual({});
});
