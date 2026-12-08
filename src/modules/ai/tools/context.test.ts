import type { ToolSet } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const confine = vi.hoisted(() => vi.fn());
vi.mock("../lib/native", () => ({ native: { confine } }));

import { confineTools, type ToolContext } from "./context";

const execute = vi.fn(async () => ({ ok: true }));
const needsApproval = vi.fn(async () => true);
const tools = { write_file: { execute, needsApproval }, todo_write: { execute } } as unknown as ToolSet;
type Call = (input: unknown, options?: unknown) => Promise<unknown>;
const confined = (isolated: boolean) =>
  confineTools(tools, { isolated: () => isolated, getSessionId: () => "c" } as unknown as ToolContext) as unknown as Record<
    string,
    { execute: Call; needsApproval: Call }
  >;

beforeEach(() => {
  vi.clearAllMocks();
  confine.mockResolvedValue(null);
});

describe("tools of an isolated agent", () => {
  it("refuses what leaves the copy, without asking the user", async () => {
    confine.mockResolvedValue("Refused: outside");
    const t = confined(true).write_file;
    expect(await t.needsApproval({ path: "../x" })).toBe(false);
    expect(await t.execute({ path: "../x" })).toEqual({ error: "Refused: outside" });
    expect(confine).toHaveBeenLastCalledWith("c", "write_file", ["../x"]);
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses when the check itself fails", async () => {
    confine.mockRejectedValue("no answer");
    expect(await confined(true).write_file.execute({ path: "a" })).toEqual({ error: "Refused: no answer" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("lets everything else through, with its approval", async () => {
    const t = confined(true);
    expect(await t.write_file.needsApproval({ path: "a" })).toBe(true);
    expect(await t.write_file.execute({ path: "a" })).toEqual({ ok: true });
    expect(await t.todo_write.execute({ todos: [] })).toEqual({ ok: true });
    expect(confine).toHaveBeenCalledTimes(2);
    expect(confined(false)).toBe(tools);
  });
});
