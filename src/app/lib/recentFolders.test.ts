import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_RECENT_FOLDERS,
  pushRecentFolder,
  readRecentFolders,
} from "./recentFolders";

describe("recent folders", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });
  });

  it("puts the newest first without duplicates and persists", () => {
    let list = pushRecentFolder([], "/a");
    list = pushRecentFolder(list, "/b");
    list = pushRecentFolder(list, "/a");
    expect(list).toEqual(["/a", "/b"]);
    expect(readRecentFolders()).toEqual(["/a", "/b"]);
  });

  it("caps the list", () => {
    let list: string[] = [];
    for (let i = 0; i < MAX_RECENT_FOLDERS + 3; i++) list = pushRecentFolder(list, `/${i}`);
    expect(list).toHaveLength(MAX_RECENT_FOLDERS);
    expect(list[0]).toBe(`/${MAX_RECENT_FOLDERS + 2}`);
  });

  it("ignores corrupt storage", () => {
    localStorage.setItem("maurf.recentFolders", "{not json");
    expect(readRecentFolders()).toEqual([]);
  });
});
