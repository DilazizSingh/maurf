import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { usePreferencesStore } from "@/modules/settings/preferences";
import { useChatStore } from "../store/chatStore";
import { buildMemoryTools } from "./memory";

const entry = { kind: "build", title: "Tests", text: "Run pnpm vitest", why: "asked" } as const;
const run = (name: "memory_add" | "memory_delete" | "memory_read", input: unknown) =>
  (buildMemoryTools()[name].execute as unknown as (i: unknown, o: unknown) => Promise<Record<string, unknown>>)(input, {});

describe("memory tools", () => {
  beforeEach(() => {
    invoke.mockReset();
    const { live } = useChatStore.getState();
    useChatStore.setState({ live: { ...live, getWorkspaceRoot: () => "/w" } });
    usePreferencesStore.setState({ memoryAutoSave: false, memoryInProject: false });
  });

  it("only checks an entry until the user approves it", async () => {
    invoke.mockResolvedValue({ ...entry, id: "a1" });
    const out = await run("memory_add", entry);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("memory_change", expect.objectContaining({ check: true, share: false }));
    expect(out).toMatchObject({ status: "suggested", root: "/w", change: { op: "add", title: "Tests" } });
  });

  it("saves at once with auto-save on", async () => {
    usePreferencesStore.setState({ memoryAutoSave: true });
    invoke.mockResolvedValue({ ...entry, id: "a1" });
    expect(await run("memory_add", entry)).toMatchObject({ status: "saved" });
    expect(invoke).toHaveBeenCalledWith("memory_change", expect.objectContaining({ check: false, by: "agent" }));
  });

  it("hands a refusal back to the model, and hides disabled entries from it", async () => {
    invoke.mockRejectedValueOnce("the text looks like it contains a secret (password or key)");
    expect(await run("memory_add", entry)).toEqual({
      error: "the text looks like it contains a secret (password or key)",
    });
    invoke.mockResolvedValueOnce({
      total: 2,
      entries: [{ ...entry, id: "a1" }, { ...entry, id: "b2", disabled: true }],
    });
    expect((await run("memory_read", {})).entries).toHaveLength(1);
  });
});
