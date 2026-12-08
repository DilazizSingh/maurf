import { describe, expect, it } from "vitest";
import { buildStableSystem } from "./agent";

describe("instruction layers", () => {
  it("go from the user's own, to the project's, to the agent's", () => {
    const system = buildStableSystem(
      "BASE",
      { name: "Tester", instructions: "agent-says" },
      "user-says",
      "memory-says",
      "### AGENTS.md\nproject-says",
    );
    const at = (s: string) => system.indexOf(s);
    expect(at("BASE")).toBe(0);
    expect(at("memory-says")).toBeLessThan(at("user-says"));
    expect(at("user-says")).toBeLessThan(at("project-says"));
    expect(at("project-says")).toBeLessThan(at("agent-says"));
    expect(system).toContain("## PROJECT INSTRUCTIONS");
  });

  it("leave out the project's when none are trusted", () => {
    expect(buildStableSystem("BASE", null, "", null, "")).toBe("BASE");
  });
});
