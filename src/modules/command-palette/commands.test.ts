import { describe, expect, it } from "vitest";
import type { Tab } from "@/modules/tabs";
import { useEmbeddedStore } from "@/modules/embedded/store";
import {
  type CommandPaletteActionContext,
  createCommandItems,
} from "./commands";

function terminalTab(id: number): Tab {
  return {
    id,
    kind: "terminal",
    spaceId: "s",
    title: "shell",
    paneTree: { kind: "leaf", id: id * 10 },
    activeLeafId: id * 10,
  } as unknown as Tab;
}

function baseContext(
  over: Partial<CommandPaletteActionContext> = {},
): CommandPaletteActionContext {
  const noop = () => {};
  return {
    tabs: [terminalTab(1)],
    activeId: 1,
    searchTarget: "content" as never,
    explorerRoot: "/workspace",
    home: "/home/me",
    spaces: [],
    activeSpaceId: null,
    openNewTab: noop,
    openFolder: noop,
    openFile: noop,
    cloneRepository: noop,
    openNewBlock: noop,
    openNewPrivate: noop,
    openNewEditor: noop,
    openNewPreview: noop,
    openGitGraph: noop,
    compareModels: noop,
    openMissionControl: noop,
    toggleSourceControl: noop,
    closeActiveTabOrPane: noop,
    splitPaneRight: noop,
    splitPaneDown: noop,
    focusSearch: noop,
    focusExplorerSearch: noop,
    toggleSidebar: noop,
    toggleHiddenFiles: noop,
    toggleAi: noop,
    toggleTerminalPanel: noop,
    askAiSelection: noop,
    openSettings: noop,
    openKeyboardShortcuts: noop,
    openSpacesOverview: noop,
    openJump: noop,
    newSpace: noop,
    switchSpace: noop,
    ...over,
  };
}

function reasonById(over: Partial<CommandPaletteActionContext>, id: string) {
  const item = createCommandItems(baseContext(over)).find((i) => i.id === id);
  if (!item) throw new Error(`no command item ${id}`);
  return item.disabledReason;
}

describe("createCommandItems", () => {
  it("enables split on a terminal tab below the pane limit", () => {
    expect(reasonById({}, "pane.splitRight")).toBeUndefined();
    expect(reasonById({}, "pane.splitDown")).toBeUndefined();
  });

  it("disables split when there is no terminal tab", () => {
    const editorTab = { ...terminalTab(1), kind: "editor" } as unknown as Tab;
    expect(reasonById({ tabs: [editorTab] }, "pane.splitRight")).toBe(
      "No terminal tab",
    );
  });

  it("disables close on the last tab with a single pane", () => {
    expect(reasonById({}, "tab.close")).toBe("Last tab");
  });

  it("enables close when more than one tab is open", () => {
    expect(
      reasonById({ tabs: [terminalTab(1), terminalTab(2)] }, "tab.close"),
    ).toBeUndefined();
  });

  it("disables content search when there is no searchable view", () => {
    expect(reasonById({ searchTarget: null as never }, "search.focus")).toBe(
      "No searchable view",
    );
  });

  it("disables explorer search when there is no workspace root", () => {
    expect(reasonById({ explorerRoot: null }, "explorer.search")).toBe(
      "No workspace root",
    );
  });

  it("lists the embedded actions, Verify and Upload only with something to build", () => {
    const embedded = { run: () => {}, show: () => {}, openSettings: () => {} };
    const items = createCommandItems(baseContext({ embedded }));
    const titles = items.filter((i) => i.group === "Embedded").map((i) => i.title);
    expect(titles).toContain("Embedded: Verify");
    expect(titles).toContain("Embedded: Open Example…");
    expect(titles.every((t) => t.startsWith("Embedded: "))).toBe(true);
    expect(titles).toContain("Embedded: Show Toolbar");
    expect(titles).toContain("Embedded: Hide Toolbar");
    // Hidden toolbar: Verify and Upload wait for it, Show is the way back.
    useEmbeddedStore.setState({ mode: false });
    expect(reasonById({ embedded }, "embedded.upload")).toBe(
      "The embedded toolbar is hidden",
    );
    expect(reasonById({ embedded }, "embedded.showToolbar")).toBeUndefined();
    expect(reasonById({ embedded }, "embedded.hideToolbar")).toBe(
      "Already hidden",
    );
    useEmbeddedStore.setState({ mode: true });
    expect(reasonById({ embedded }, "embedded.upload")).toBe(
      "Open a .ino, .cpp, or .c file",
    );
    expect(reasonById({ embedded }, "embedded.showToolbar")).toBe(
      "Already shown",
    );
    expect(reasonById({ embedded }, "embedded.serial")).toBeUndefined();
    useEmbeddedStore.setState({ mode: false });
    expect(reasonById({}, "run.file")).toBe("No file open in the editor");
  });

  it("marks the active space as the current one", () => {
    const reason = reasonById(
      { spaces: [{ id: "sp1", name: "One" }], activeSpaceId: "sp1" },
      "spaces.switch.sp1",
    );
    expect(reason).toBe("Current space");
  });
});
