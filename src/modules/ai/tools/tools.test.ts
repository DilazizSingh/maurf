import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "./context";

const canonicalize = vi.hoisted(() => vi.fn());
vi.mock("../lib/native", () => ({ native: { canonicalize } }));

import { useEmbeddedStore } from "@/modules/embedded/store";
import { isOutsideProject } from "./context";
import { buildTools, READ_ONLY_TOOLS } from "./tools";

function ctx(root: string | null, cwd: string | null = root): ToolContext {
  return {
    getCwd: () => cwd,
    getWorkspaceRoot: () => root,
  } as ToolContext;
}

const WRITE_OR_EXEC = [
  "write_file",
  "edit",
  "multi_edit",
  "create_directory",
  "bash_run",
  "bash_background",
  "bash_kill",
  "spawn_coding_agent",
  "send_to_agent",
  "open_preview",
];

describe("buildTools modes", () => {
  it("Ask and Plan get only read-only tools", () => {
    for (const mode of ["ask", "plan"] as const) {
      const tools = buildTools(ctx("/w"), mode);
      const names = Object.keys(tools);
      expect(names).toContain("read_file");
      for (const n of WRITE_OR_EXEC) expect(names).not.toContain(n);
      for (const n of names) {
        expect(READ_ONLY_TOOLS.has(n)).toBe(true);
        // An always-approve tool is a mutating one by this codebase's convention.
        expect(tools[n].needsApproval).not.toBe(true);
      }
    }
  });

  it("Agent gets every tool, and the read-only list has no typos", () => {
    // Firmware tools come with an open firmware project.
    useEmbeddedStore.setState({
      project: { kind: "arduino", root: "/w", sketch: "/w/w.ino", sketchYaml: false },
    });
    const names = Object.keys(buildTools(ctx("/w"), "agent"));
    useEmbeddedStore.setState({ project: null });
    for (const n of [...WRITE_OR_EXEC, ...READ_ONLY_TOOLS])
      expect(names).toContain(n);
  });
});

describe("specialist roles", () => {
  it("give the model only the role's tools, and never more than the mode allows", () => {
    const allowed = ["read_file", "edit", "bash_run"];
    expect(Object.keys(buildTools(ctx("/w"), "agent", allowed)).sort()).toEqual([...allowed].sort());
    expect(Object.keys(buildTools(ctx("/w"), "ask", allowed))).toEqual(["read_file"]);
  });

  it("every tool the Rust role config accepts exists", () => {
    // Keep in step with KNOWN_TOOLS in src-tauri/src/modules/agent_roles.rs.
    const known = [
      "read_file", "list_directory", "grep", "glob", "edit", "multi_edit", "write_file",
      "create_directory", "bash_run", "bash_background", "bash_logs", "bash_list", "bash_kill",
      "run_tests", "run_app", "todo_write", "get_terminal_output", "suggest_command",
      "open_preview", "run_subagent", "find_definition", "find_references", "get_callers",
      "project_architecture", "project_graph",
      "memory_read", "memory_add", "memory_update", "memory_delete",
    ];
    const names = Object.keys(buildTools(ctx("/w"), "agent"));
    for (const n of known) expect(names).toContain(n);
  });
});

describe("isOutsideProject", () => {
  it("asks only for paths outside the workspace", async () => {
    canonicalize.mockImplementation(async (p: string) => p);
    expect(await isOutsideProject(ctx("/w"), "src/a.ts")).toBe(false);
    expect(await isOutsideProject(ctx("/w"), "/w/src/a.ts")).toBe(false);
    expect(await isOutsideProject(ctx("/w"), "/etc/hosts")).toBe(true);
    expect(await isOutsideProject(ctx("/w"), "../other/a.ts")).toBe(true);
  });

  it("follows symlinks out of the project", async () => {
    canonicalize.mockImplementation(async (p: string) =>
      p === "/w/link" ? "/home/me/notes" : p,
    );
    expect(await isOutsideProject(ctx("/w"), "/w/link")).toBe(true);
  });

  it("enforces no boundary when no folder is open", async () => {
    expect(await isOutsideProject(ctx(null, "/tmp"), "/etc/hosts")).toBe(false);
  });
});
