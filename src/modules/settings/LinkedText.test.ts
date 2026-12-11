import { expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn() }));

import { splitPlaces } from "./LinkedText";

it("finds every place a message names, and nothing else", () => {
  expect(
    splitPlaces(
      "Arduino CLI is not installed. Install it in Settings > Embedded.",
    ),
  ).toEqual([
    "Arduino CLI is not installed. Install it in ",
    { label: "Settings > Embedded", tab: "embedded" },
    ".",
  ]);
  expect(
    splitPlaces("Check the URLs in Settings > Embedded > Board platforms"),
  ).toEqual([
    "Check the URLs in ",
    {
      label: "Settings > Embedded > Board platforms",
      tab: "embedded",
      section: "boards",
    },
  ]);
  expect(splitPlaces("Add one in AI settings.")).toEqual([
    "Add one in ",
    { label: "AI settings", tab: "ai" },
    ".",
  ]);
  expect(splitPlaces("Settings > Nowhere and plain text")).toEqual([
    "Settings > Nowhere and plain text",
  ]);
});
