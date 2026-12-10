import type { ShortcutId } from "@/modules/shortcuts";

/**
 * The application menu, VS Code style. Windows and Linux render it in the
 * title bar (AppMenuBar); macOS builds the same menus natively in
 * src-tauri/src/modules/app_menu.rs, which forwards clicks as `maurf:menu`
 * events. appMenu.test.ts keeps both lists in sync.
 *
 * An item's id is either a ShortcutId (runs that shortcut's handler and shows
 * its live, rebindable binding) or one of the extra commands below.
 */
export type MenuCommandId =
  | ShortcutId
  | "workspace.clone"
  | "embedded.newSketch"
  | "embedded.newPlatformio"
  | "git.graph"
  | "ai.settings"
  | "help.shortcuts"
  | "help.about"
  | "edit.cut"
  | "edit.copy"
  | "edit.paste"
  | "edit.selectAll"
  | "app.quit";

export type MenuItem = { id: MenuCommandId; label: string } | "separator";
export type Menu = { label: string; items: MenuItem[] };

/** Native macOS already has these (Edit menu, Quit, Settings in app menu). */
export const MAC_NATIVE_ONLY: ReadonlySet<MenuCommandId> = new Set([
  "edit.cut",
  "edit.copy",
  "edit.paste",
  "edit.selectAll",
  "editor.undo",
  "editor.redo",
  "app.quit",
  "settings.open",
]);

export const APP_MENUS: Menu[] = [
  {
    label: "File",
    items: [
      { id: "tab.new", label: "New Terminal" },
      { id: "tab.newEditor", label: "New File…" },
      { id: "tab.newPreview", label: "New Web Preview" },
      "separator",
      { id: "workspace.openFile", label: "Open File…" },
      { id: "workspace.openFolder", label: "Open Folder…" },
      { id: "workspace.clone", label: "Clone Repository…" },
      "separator",
      { id: "embedded.newSketch", label: "New Sketch…" },
      { id: "embedded.newPlatformio", label: "New PlatformIO Project…" },
      "separator",
      { id: "editor.save", label: "Save" },
      { id: "tab.close", label: "Close Tab" },
      "separator",
      { id: "settings.open", label: "Settings…" },
      "separator",
      { id: "app.quit", label: "Exit" },
    ],
  },
  {
    label: "Edit",
    items: [
      { id: "editor.undo", label: "Undo" },
      { id: "editor.redo", label: "Redo" },
      "separator",
      { id: "edit.cut", label: "Cut" },
      { id: "edit.copy", label: "Copy" },
      { id: "edit.paste", label: "Paste" },
      { id: "edit.selectAll", label: "Select All" },
      "separator",
      { id: "search.focus", label: "Find in Tab" },
      { id: "commandPalette.content", label: "Find in Files" },
    ],
  },
  {
    label: "View",
    items: [
      { id: "commandPalette.open", label: "Command Palette…" },
      "separator",
      { id: "explorer.focus", label: "Explorer" },
      { id: "explorer.search", label: "Search Files" },
      { id: "pane.source", label: "Source Control" },
      { id: "git.graph", label: "Git Graph" },
      { id: "ai.toggle", label: "AI Panel" },
      { id: "ai.toggleMini", label: "AI Chat Window" },
      "separator",
      { id: "sidebar.toggle", label: "Toggle Sidebar" },
      { id: "view.togglePanel", label: "Toggle Panel" },
      { id: "view.zenMode", label: "Zen Mode" },
      { id: "explorer.toggleHidden", label: "Show Hidden Files" },
      "separator",
      { id: "view.zoomIn", label: "Zoom In" },
      { id: "view.zoomOut", label: "Zoom Out" },
      { id: "view.zoomReset", label: "Reset Zoom" },
    ],
  },
  {
    label: "Go",
    items: [
      { id: "commandPalette.files", label: "Go to File…" },
      "separator",
      { id: "tab.next", label: "Next Tab" },
      { id: "tab.prev", label: "Previous Tab" },
      "separator",
      { id: "space.next", label: "Next Space" },
      { id: "space.prev", label: "Previous Space" },
      { id: "space.overview", label: "Spaces Overview" },
      "separator",
      { id: "agent.focusAttention", label: "Agent Needing Attention" },
    ],
  },
  {
    label: "Terminal",
    items: [
      { id: "tab.new", label: "New Terminal" },
      { id: "tab.newBlock", label: "New Block Terminal" },
      { id: "tab.newPrivate", label: "New Private Terminal" },
      "separator",
      { id: "pane.splitRight", label: "Split Right" },
      { id: "pane.splitDown", label: "Split Down" },
      "separator",
      { id: "terminal.clear", label: "Clear Terminal" },
    ],
  },
  {
    label: "Help",
    items: [
      { id: "help.shortcuts", label: "Keyboard Shortcuts" },
      { id: "ai.settings", label: "AI Settings" },
      "separator",
      { id: "help.about", label: "About Maurf" },
    ],
  },
];
