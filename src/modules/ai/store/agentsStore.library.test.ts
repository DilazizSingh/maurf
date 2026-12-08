import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-store", () => ({ LazyStore: class {} }));
vi.mock("../lib/native", () => ({ native: {} }));

import { roleAgent } from "../lib/agents";
import type { AgentLibrary, AgentRole, LoadedAgent } from "../lib/native";
import { delegates, merged } from "./agentsStore";

const agent = (id: string, patch: Partial<LoadedAgent> = {}): LoadedAgent => ({
  id,
  source: "global",
  file: `/c/agents/${id}.toml`,
  markdown: false,
  def: {
    name: id,
    description: "",
    icon: "tester",
    color: "sky",
    model: "routing",
    max_steps: 7,
    tools: ["read_file", "edit"],
    instructions: "raw",
    permissions: { files: "read-only", commands: [], network: false },
    context: { focus: [], ignore: [] },
  },
  tools: ["read_file"],
  persona: "raw\n\nYou are read-only",
  elevated: false,
  enabled: true,
  why_disabled: null,
  problems: [],
  ...patch,
});

const role = (id: string): AgentRole => ({ id, name: id, description: "", instructions: "", tools: ["read_file"], model: null });
const library = (agents: LoadedAgent[]) => ({ agents, templates: [] }) as unknown as AgentLibrary;

describe("custom agents as roles", () => {
  it("give the tools and instructions Rust worked out, and only when enabled", () => {
    const roles = merged([role("frontend"), role("tester")], library([agent("tester"), agent("@off", { enabled: false })]));
    expect(roles.map((r) => r.id)).toEqual(["frontend", "tester"]);
    const own = roles[1];
    expect(own).toMatchObject({ tools: ["read_file"], instructions: "raw\n\nYou are read-only", model: null, max_steps: 7, custom: true });
    // Picked in chat, it is listed with the user's own agents.
    expect(roleAgent(own)).toMatchObject({ id: "role:tester", builtIn: false, icon: "tester", color: "sky" });
    expect(roleAgent(role("frontend")).builtIn).toBe(true);
  });

  it("can take subtasks in a run", () => {
    const roles = merged([], library([agent("@reviewer")]));
    const team = delegates({ roles, customAgents: [], delegatedTools: [] });
    expect(team.map((r) => r.id)).toEqual(["@reviewer"]);
  });
});
