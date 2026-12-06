import { describe, expect, it, vi } from "vitest";
import type { CodeQueryResult } from "@/modules/codeintel/lib/native";

const { query, graphText } = vi.hoisted(() => ({ query: vi.fn(), graphText: vi.fn() }));
vi.mock("@/modules/codeintel/lib/native", async (original) => ({
  ...(await original<object>()),
  codeIntel: { query, graphText },
}));

import { buildCodeTools, formatResult } from "./code";
import type { ToolContext } from "./context";

const result: CodeQueryResult = {
  mode: "references",
  symbol: "area",
  targets: [
    { name: "area", kind: "method", container: "Circle", rel: "src/shapes.rs", line: 15, exported: false },
    { name: "area", kind: "method", container: "Square", rel: "src/shapes.rs", line: 30, exported: false },
  ],
  ambiguous: true,
  groups: [
    {
      path: "/w/src/lib.rs",
      rel: "src/lib.rs",
      hits: [
        { line: 9, col: 4, preview: "c.area()", kind: "call", approximate: true, context: "area_sum" },
        { line: 12, col: 4, preview: "Circle::area(&c)", kind: "call", approximate: false, context: null },
      ],
    },
  ],
  total: 3,
  approximate: 1,
  truncated: false,
  stale: false,
};

describe("code tools", () => {
  it("trim results to compact lines and flag approximate links", () => {
    const out = formatResult(result, 1);
    expect(out.results).toEqual(["src/lib.rs:9  call  c.area()  (area_sum)  ~approximate"]);
    expect(out.truncated).toBe(true);
    expect(out.definitions).toEqual([
      "method Circle::area  src/shapes.rs:15",
      "method Square::area  src/shapes.rs:30",
    ]);
    expect(out.note).toMatch(/path/);
    expect(out).not.toHaveProperty("stale");
    expect(formatResult({ ...result, stale: true }, 1).stale).toMatch(/still applying/);
  });

  it("query the workspace root and anchor only with a path", async () => {
    query.mockResolvedValue({ ...result, ambiguous: false });
    const ctx = { getWorkspaceRoot: () => "/w", getCwd: () => "/w" } as ToolContext;
    const tools = buildCodeTools(ctx);
    const run = (name: keyof typeof tools, args: object) =>
      (tools[name].execute as (a: object, o: object) => Promise<unknown>)(args, {});
    await run("get_callers", { symbol: "area", line: 3 });
    expect(query).toHaveBeenLastCalledWith(
      expect.objectContaining({ root: "/w", mode: "callers", path: undefined, line: undefined }),
    );
    await run("find_references", { symbol: "area", path: "src/lib.rs", line: 9 });
    expect(query).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "references", path: "/w/src/lib.rs", line: 9, limit: 40 }),
    );
  });

  it("pass graph questions to Rust and hand back its text or its error", async () => {
    const ctx = { getWorkspaceRoot: () => "/w", getCwd: () => "/w" } as ToolContext;
    const tools = buildCodeTools(ctx);
    const run = (name: keyof typeof tools, args: object) =>
      (tools[name].execute as (a: object, o: object) => Promise<unknown>)(args, {});
    graphText.mockResolvedValueOnce("2 test(s) reach it");
    expect(await run("project_graph", { op: "tests", node: "src/a.ts" })).toEqual({
      root: "/w",
      result: "2 test(s) reach it",
    });
    expect(graphText).toHaveBeenLastCalledWith("/w", { op: "tests", node: "src/a.ts", limit: 40 });
    graphText.mockRejectedValueOnce("nothing is called `x`");
    expect(await run("project_architecture", { path: "x" })).toEqual({
      root: "/w",
      error: "nothing is called `x`",
    });
  });

  it("report no workspace instead of guessing a root", async () => {
    const ctx = { getWorkspaceRoot: () => null, getCwd: () => null } as ToolContext;
    const tools = buildCodeTools(ctx);
    const out = await (tools.find_definition.execute as (a: object, o: object) => Promise<unknown>)(
      { symbol: "x" },
      {},
    );
    expect(out).toEqual({ error: "no workspace folder is open" });
  });
});
