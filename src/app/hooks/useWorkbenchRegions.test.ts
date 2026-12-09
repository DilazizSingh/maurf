import { describe, expect, it } from "vitest";
import type { Tab } from "@/modules/tabs";
import { regionOf } from "@/modules/tabs/lib/tabRegions";
import { revealsPanel } from "./useWorkbenchRegions";

const term = (id: number, cold = false): Tab =>
  ({
    id,
    kind: "terminal",
    spaceId: "a",
    title: "shell",
    paneTree: { kind: "leaf", id: id * 10 },
    activeLeafId: id * 10,
    ...(cold && { cold: true }),
  }) as Tab;
const doc = (id: number): Tab =>
  ({
    id,
    kind: "editor",
    spaceId: "a",
    title: "f",
    path: "/f",
    dirty: false,
    preview: false,
  }) as Tab;

describe("revealsPanel", () => {
  it("reveals for a new terminal even when a terminal already had focus", () => {
    // The bug: panel hidden from its own header (focus stays on terminal 1),
    // then New Terminal focuses terminal 2 and the panel must come back.
    expect(revealsPanel([term(1), term(2)], 2, 1)).toBe(true);
  });

  it("reveals a build Output or Serial Monitor tab, which sit in the panel", () => {
    const output = {
      id: 3,
      kind: "embedded",
      spaceId: "a",
      title: "Output",
      view: "output",
    } as Tab;
    expect(revealsPanel([doc(1), output], 3, 1)).toBe(true);
    expect(regionOf(output)).toBe("terminals");
  });

  it("reveals a cold terminal the user switched to", () => {
    expect(revealsPanel([doc(1), term(2, true)], 2, 1)).toBe(true);
  });

  it("keeps the panel hidden at launch and after closing the last terminal", () => {
    expect(revealsPanel([term(1, true)], 1, null)).toBe(false);
    // Restore replaced every tab: the previous focus no longer exists.
    expect(revealsPanel([doc(5), term(6, true)], 6, 1)).toBe(false);
    // Closing the last terminal leaves a cold one focused in its place.
    expect(revealsPanel([term(3, true)], 3, 2)).toBe(false);
  });

  it("never reveals for a document", () => {
    expect(revealsPanel([term(1), doc(2)], 2, 1)).toBe(false);
  });
});
