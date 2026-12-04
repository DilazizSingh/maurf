import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ value: new Map<string, unknown>() }));

vi.mock("@tauri-apps/plugin-store", () => ({
  LazyStore: class {
    get = async (key: string) => saved.value.get(key);
  },
  Store: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: async () => undefined,
  listen: async () => () => undefined,
}));

async function check(entries: [string, unknown][]) {
  saved.value = new Map(entries);
  const { needsThemeChoice } = await import("./firstRun");
  return needsThemeChoice();
}

describe("needsThemeChoice", () => {
  beforeEach(() => {
    saved.value = new Map();
  });

  it("asks on first launch, when nothing is saved", async () => {
    expect(await check([])).toBe(true);
  });

  it("never asks again once a built-in theme is saved", async () => {
    expect(await check([["themeId", "nord"]])).toBe(false);
    expect(
      await check([
        ["themeId", "maurf-default"],
        ["theme", "dark"],
      ]),
    ).toBe(false);
  });

  it("accepts a saved custom theme that still exists", async () => {
    expect(
      await check([
        ["themeId", "mine"],
        ["themes", [{ id: "mine", name: "Mine", variants: {} }]],
      ]),
    ).toBe(false);
  });

  it("asks again when the saved theme is corrupted or gone", async () => {
    expect(await check([["themeId", 42]])).toBe(true);
    expect(await check([["themeId", "deleted-custom"]])).toBe(true);
    expect(
      await check([
        ["themeId", "nord"],
        ["theme", "purple"],
      ]),
    ).toBe(true);
  });
});
