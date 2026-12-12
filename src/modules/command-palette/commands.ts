import type { SearchTarget } from "@/modules/header";
import { MAX_PANES_PER_TAB, type Tab } from "@/modules/tabs";
import { leafIds } from "@/modules/terminal";
import {
  ArrowRight02Icon,
  BookOpen01Icon,
  Cancel01Icon,
  ChartLineData01Icon,
  ChipIcon,
  CodeFolderIcon,
  ComputerTerminal01Icon,
  LibraryIcon,
  Navigation03Icon,
  Tick02Icon,
  DashboardSquare01Icon,
  File01Icon,
  FileEditIcon,
  FileSearchIcon,
  FolderOpenIcon,
  GitBranchIcon,
  Globe02Icon,
  IncognitoIcon,
  KeyboardIcon,
  LayoutThreeColumnIcon,
  AiNetworkIcon,
  FileExportIcon,
  LayoutTwoColumnIcon,
  LayoutTwoRowIcon,
  PaintBoardIcon,
  PlayIcon,
  Search01Icon,
  Settings01Icon,
  SidebarLeftIcon,
  SourceCodeIcon,
  SparklesIcon,
  StopIcon,
  TerminalIcon,
  ViewIcon,
  ViewOffSlashIcon,
} from "@hugeicons/core-free-icons";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { configureRunCommands, useRunStore } from "@/modules/run/store";
import { useFirmwareView } from "@/modules/embedded/firmwareStore";
import type { RunAction } from "@/modules/embedded/native";
import { useEmbeddedRun } from "@/modules/embedded/runStore";
import { useEmbeddedStore } from "@/modules/embedded/store";
import type { PaletteItem } from "./types";

export const COMMAND_GROUPS = [
  "General",
  "Spaces",
  "Tabs",
  "Run",
  "Embedded",
  "Panes",
  "Git",
  "Search",
  "View",
  "AI",
] as const;

export type CommandPaletteActionContext = {
  tabs: Tab[];
  activeId: number;
  searchTarget: SearchTarget;
  explorerRoot: string | null;
  home: string | null;
  openNewTab: () => void;
  openNewBlock: () => void;
  openNewPrivate: () => void;
  openNewEditor: () => void;
  openNewPreview: () => void;
  openGitGraph: () => void;
  compareModels: () => void;
  openMissionControl: () => void;
  toggleSourceControl: () => void;
  closeActiveTabOrPane: () => void;
  splitPaneRight: () => void;
  splitPaneDown: () => void;
  focusSearch: () => void;
  focusExplorerSearch: () => void;
  toggleSidebar: () => void;
  toggleHiddenFiles: () => void;
  toggleAi: () => void;
  toggleTerminalPanel: () => void;
  askAiSelection: () => void;
  openSettings: () => void;
  openFolder: () => void;
  openFile: () => void;
  cloneRepository: () => void;
  openKeyboardShortcuts: () => void;
  spaces: { id: string; name: string }[];
  activeSpaceId: string | null;
  openSpacesOverview: () => void;
  /** The jump palette: any tab, space, worktree or agent session. */
  openJump: () => void;
  newSpace: () => void;
  switchSpace: (id: string) => void;
  /** The editor file Run File runs; null without one. */
  runPath?: string | null;
  /** The main window's firmware actions; without them the Embedded group is left out. */
  embedded?: {
    run: (action: RunAction) => void;
    show: (view: "output" | "serial" | "plotter") => void;
    openSettings: () => void;
  };
};

const noop = () => {};

export function createCommandItems(
  ctx: CommandPaletteActionContext,
): PaletteItem[] {
  const activeTab = ctx.tabs.find((tab) => tab.id === ctx.activeId);
  const activeTerminalTab = activeTab?.kind === "terminal" ? activeTab : null;
  const activePaneCount = activeTerminalTab
    ? leafIds(activeTerminalTab.paneTree).length
    : 0;
  const onlyOneTab = ctx.tabs.length < 2;
  const noWorkspaceRoot = !ctx.explorerRoot && !ctx.home;
  const splitDisabled = !activeTerminalTab
    ? "No terminal tab"
    : activePaneCount >= MAX_PANES_PER_TAB
      ? "Pane limit"
      : undefined;
  const closeDisabled =
    onlyOneTab && activePaneCount < 2 ? "Last tab" : undefined;
  const run = useRunStore.getState();
  const runPath = ctx.runPath ?? null;
  const runCheck = runPath && run.path === runPath ? run.check : null;
  const runDisabled = !runPath
    ? "No file open in the editor"
    : runCheck && !runCheck.runnable
      ? "No run command for this file"
      : undefined;

  return [
    ...(ctx.embedded ? embeddedItems(ctx.embedded) : []),
    {
      id: "settings.open",
      title: "Open settings",
      group: "General",
      keywords: ["preferences", "config"],
      icon: Settings01Icon,
      shortcutId: "settings.open",
      run: ctx.openSettings,
    },
    {
      id: "workspace.openFolder",
      title: "Open folder...",
      group: "General",
      keywords: ["folder", "project", "workspace", "directory"],
      icon: FolderOpenIcon,
      shortcutId: "workspace.openFolder",
      run: ctx.openFolder,
    },
    {
      id: "workspace.openFile",
      title: "Open file...",
      group: "General",
      keywords: ["file", "open"],
      icon: File01Icon,
      shortcutId: "workspace.openFile",
      run: ctx.openFile,
    },
    {
      id: "workspace.clone",
      title: "Clone repository...",
      group: "General",
      keywords: ["git", "clone", "repository", "github", "url"],
      icon: GitBranchIcon,
      run: ctx.cloneRepository,
    },
    {
      id: "theme.pick",
      title: "Change theme...",
      group: "General",
      keywords: ["theme", "appearance", "color", "dark", "light"],
      icon: PaintBoardIcon,
      run: noop,
    },
    {
      id: "shortcuts.open",
      title: "Keyboard shortcuts",
      group: "General",
      keywords: ["keys", "keybindings", "settings"],
      icon: KeyboardIcon,
      run: ctx.openKeyboardShortcuts,
    },
    {
      id: "spaces.overview",
      title: "Spaces: Overview",
      group: "Spaces",
      keywords: ["spaces", "sessions", "overview", "organize", "manage", "move"],
      icon: DashboardSquare01Icon,
      run: ctx.openSpacesOverview,
    },
    {
      id: "spaces.jump",
      title: "Jump to workspace, tab or agent",
      group: "Spaces",
      keywords: ["jump", "go to", "switch", "worktree", "tab", "agent", "session", "folder", "repo", "host"],
      icon: Navigation03Icon,
      shortcutId: "space.jump",
      run: ctx.openJump,
    },
    {
      id: "spaces.new",
      title: "New Space",
      group: "Spaces",
      keywords: ["space", "session", "workspace", "group", "create"],
      icon: DashboardSquare01Icon,
      run: ctx.newSpace,
    },
    ...ctx.spaces.map((sp) => ({
      id: `spaces.switch.${sp.id}`,
      title: `Switch to ${sp.name}`,
      group: "Spaces" as const,
      keywords: ["space", "switch", "session", sp.name],
      icon: DashboardSquare01Icon,
      disabledReason:
        sp.id === ctx.activeSpaceId ? "Current space" : undefined,
      run: () => ctx.switchSpace(sp.id),
    })),
    {
      id: "tab.new",
      title: "New terminal",
      group: "Tabs",
      keywords: ["shell", "terminal", "new tab"],
      icon: TerminalIcon,
      shortcutId: "tab.new",
      run: ctx.openNewTab,
    },
    {
      id: "tab.newBlock",
      title: "New block terminal",
      group: "Tabs",
      keywords: ["blocks", "warp", "command blocks", "terminal"],
      icon: DashboardSquare01Icon,
      run: ctx.openNewBlock,
    },
    {
      id: "tab.newPrivate",
      title: "New private terminal",
      group: "Tabs",
      keywords: ["privacy", "private", "incognito", "hidden from ai"],
      icon: IncognitoIcon,
      shortcutId: "tab.newPrivate",
      run: ctx.openNewPrivate,
    },
    {
      id: "tab.newEditor",
      title: "New editor tab",
      group: "Tabs",
      keywords: ["file", "editor", "create"],
      icon: FileEditIcon,
      shortcutId: "tab.newEditor",
      disabledReason: noWorkspaceRoot ? "No workspace root" : undefined,
      run: ctx.openNewEditor,
    },
    {
      id: "tab.newPreview",
      title: "New web preview",
      group: "Tabs",
      keywords: ["browser", "web", "localhost", "preview"],
      icon: Globe02Icon,
      shortcutId: "tab.newPreview",
      run: ctx.openNewPreview,
    },
    {
      id: "tab.close",
      title: "Close tab or pane",
      group: "Tabs",
      keywords: ["close", "remove", "pane"],
      icon: Cancel01Icon,
      shortcutId: "tab.close",
      disabledReason: closeDisabled,
      run: ctx.closeActiveTabOrPane,
    },
    {
      id: "run.file",
      title: "Run File",
      group: "Run",
      keywords: ["run", "execute", "start", "launch", "play", "script"],
      icon: PlayIcon,
      shortcutId: "run.file",
      disabledReason: runDisabled,
      run: () => {
        if (runPath) void run.runFile(runPath);
      },
    },
    {
      id: "run.fileWithArgs",
      title: "Run File with Arguments…",
      group: "Run",
      keywords: ["run", "arguments", "args", "parameters", "argv"],
      icon: PlayIcon,
      disabledReason: runDisabled ?? (runCheck?.browser ? "Opens in the browser" : undefined),
      run: () => {
        if (runPath) setTimeout(() => run.openArgs(runPath), 50);
      },
    },
    {
      id: "run.project",
      title: "Run Project",
      group: "Run",
      keywords: ["run", "project", "app", "dev", "start", "serve"],
      icon: PlayIcon,
      trailing: runCheck?.project ?? undefined,
      disabledReason: runCheck?.project ? undefined : "No project run command found",
      run: () => void run.runProject(),
    },
    {
      id: "run.stop",
      title: "Stop Run",
      group: "Run",
      keywords: ["stop", "kill", "terminate", "cancel", "run"],
      icon: StopIcon,
      disabledReason: run.running ? undefined : "Nothing is running",
      run: () => run.stop(),
    },
    {
      id: "run.configure",
      title: "Configure Run Commands",
      group: "Run",
      keywords: ["run", "commands", "interpreter", "compiler", "python", "settings"],
      icon: Settings01Icon,
      run: configureRunCommands,
    },
    {
      id: "pane.splitRight",
      title: "Split pane right",
      group: "Panes",
      keywords: ["terminal", "pane", "split", "right", "column"],
      icon: LayoutTwoColumnIcon,
      shortcutId: "pane.splitRight",
      disabledReason: splitDisabled,
      run: ctx.splitPaneRight,
    },
    {
      id: "pane.splitDown",
      title: "Split pane down",
      group: "Panes",
      keywords: ["terminal", "pane", "split", "down", "row"],
      icon: LayoutTwoRowIcon,
      shortcutId: "pane.splitDown",
      disabledReason: splitDisabled,
      run: ctx.splitPaneDown,
    },
    {
      id: "git.graph",
      title: "Open git graph",
      group: "Git",
      keywords: ["git", "graph", "history", "log", "commits"],
      icon: SourceCodeIcon,
      run: ctx.openGitGraph,
    },
    {
      id: "git.source",
      title: "Toggle source control",
      group: "Git",
      keywords: ["git", "source control", "changes", "staging", "diff"],
      icon: SourceCodeIcon,
      shortcutId: "pane.source",
      run: ctx.toggleSourceControl,
    },
    {
      id: "search.content",
      title: "Find content in files",
      group: "Search",
      keywords: ["grep", "ripgrep", "text", "contents", "search in files"],
      icon: FileSearchIcon,
      trailing: "#",
      run: noop,
    },
    {
      id: "history.open",
      title: "Search command history",
      group: "Search",
      keywords: ["history", "shell", "rerun", "previous commands"],
      icon: TerminalIcon,
      trailing: ">",
      run: noop,
    },
    {
      id: "search.focus",
      title: "Find in current tab",
      group: "Search",
      keywords: ["find", "terminal", "editor", "current"],
      icon: Search01Icon,
      shortcutId: "search.focus",
      disabledReason: ctx.searchTarget ? undefined : "No searchable view",
      run: ctx.focusSearch,
    },
    {
      id: "explorer.search",
      title: "Search files by name",
      group: "Search",
      keywords: ["explorer", "workspace", "file", "open"],
      icon: Search01Icon,
      shortcutId: "explorer.search",
      disabledReason: ctx.explorerRoot ? undefined : "No workspace root",
      run: ctx.focusExplorerSearch,
    },
    {
      id: "sidebar.toggle",
      title: "Toggle file explorer",
      group: "View",
      keywords: ["sidebar", "files", "explorer"],
      icon: SidebarLeftIcon,
      shortcutId: "sidebar.toggle",
      run: ctx.toggleSidebar,
    },
    {
      id: "view.togglePanel",
      title: "Toggle terminal panel",
      group: "View",
      keywords: ["terminal", "panel", "bottom", "shell", "show", "hide"],
      icon: TerminalIcon,
      shortcutId: "view.togglePanel",
      run: ctx.toggleTerminalPanel,
    },
    {
      id: "explorer.toggleHidden",
      title: "Toggle hidden files",
      group: "View",
      keywords: ["dotfiles", "hidden", "explorer", "gitignore", "env"],
      icon: ViewIcon,
      shortcutId: "explorer.toggleHidden",
      run: ctx.toggleHiddenFiles,
    },
    {
      id: "ai.toggle",
      title: "Toggle AI agent",
      group: "AI",
      keywords: ["assistant", "chat", "agent"],
      icon: SparklesIcon,
      shortcutId: "ai.toggle",
      run: ctx.toggleAi,
    },
    {
      id: "ai.compare",
      title: "Compare models",
      group: "AI",
      keywords: ["compare", "models", "side by side", "judge", "answers"],
      icon: LayoutThreeColumnIcon,
      run: ctx.compareModels,
    },
    {
      id: "ai.mission",
      title: "Open Mission Control",
      group: "AI",
      keywords: ["mission", "agents", "plan", "team", "orchestrator", "run", "parallel", "board"],
      icon: AiNetworkIcon,
      run: ctx.openMissionControl,
    },
    {
      id: "ai.exportChat",
      title: "Export this conversation",
      group: "AI",
      keywords: ["share", "export", "conversation", "chat", "markdown", "team", "git"],
      icon: FileExportIcon,
      run: () => {
        const session = useChatStore.getState().activeSessionId;
        // Loaded on use: the palette is part of the startup bundle.
        if (session)
          void import("@/modules/ai/lib/teamSetup").then(({ chatSource, previewExport }) =>
            chatSource(session).then(previewExport),
          );
      },
    },
    {
      id: "ai.project",
      title: "Open project AI setup",
      group: "AI",
      keywords: ["instructions", "agents.md", "team", "models", "shared", "project", "memory"],
      icon: AiNetworkIcon,
      run: () => useChatStore.getState().openMemory(),
    },
    {
      id: "ai.usage",
      title: "Open usage and costs",
      group: "AI",
      keywords: ["tokens", "cost", "spend", "budget", "billing", "usage", "price", "dashboard"],
      icon: DashboardSquare01Icon,
      run: () => useChatStore.getState().openUsage(),
    },
    {
      id: "ai.cliAgents",
      title: "CLI Agents: Open",
      group: "AI",
      keywords: ["claude code", "codex", "gemini", "aider", "opencode", "terminal", "cli", "agent", "session"],
      icon: ComputerTerminal01Icon,
      shortcutId: "ai.cliAgents",
      run: () => useChatStore.getState().openCliAgents(),
    },
    {
      id: "ai.cliAgentsNew",
      title: "CLI Agents: New Session",
      group: "AI",
      keywords: ["claude code", "codex", "gemini", "aider", "start", "launch", "terminal", "cli", "agent"],
      icon: ComputerTerminal01Icon,
      run: () => {
        useChatStore.getState().openCliAgents();
        // Loaded on use: the palette is part of the startup bundle.
        void import("@/modules/agent-terminal/store").then((m) => m.setAgentPicking(true));
      },
    },
    {
      id: "ai.askSelection",
      title: "Ask AI about selection",
      group: "AI",
      keywords: ["selection", "explain", "assistant", "chat"],
      icon: SparklesIcon,
      shortcutId: "ai.askSelection",
      run: ctx.askAiSelection,
    },
  ];
}

const EMBEDDED_NO_TARGET = "Open a .ino, .cpp, or .c file";

function embeddedItems(
  host: NonNullable<CommandPaletteActionContext["embedded"]>,
): PaletteItem[] {
  const { target, mode, setMode } = useEmbeddedStore.getState();
  const busy = useEmbeddedRun.getState().job !== null;
  const buildDisabled = !mode
    ? "The embedded toolbar is hidden"
    : !target
      ? EMBEDDED_NO_TARGET
      : busy
        ? "A build is running"
        : undefined;
  const view = useFirmwareView.getState();
  const item = (
    id: string,
    title: string,
    icon: PaletteItem["icon"],
    run: () => void,
    more: Partial<PaletteItem> = {},
  ): PaletteItem => ({
    id: `embedded.${id}`,
    title: `Embedded: ${title}`,
    group: "Embedded",
    keywords: ["embedded", "arduino", "esp32", "board", "firmware"],
    icon,
    run,
    ...more,
  });
  return [
    item("showToolbar", "Show Toolbar", ViewIcon, () => setMode(true), {
      keywords: ["embedded", "toolbar", "board", "arduino", "esp32", "mode"],
      disabledReason: mode ? "Already shown" : undefined,
    }),
    item("hideToolbar", "Hide Toolbar", ViewOffSlashIcon, () => setMode(false), {
      keywords: ["embedded", "toolbar", "board", "arduino", "esp32", "mode"],
      disabledReason: mode ? undefined : "Already hidden",
    }),
    item("verify", "Verify", Tick02Icon, () => host.run("verify"), {
      shortcutId: "embedded.verify",
      keywords: ["compile", "build", "check", "arduino", "embedded"],
      disabledReason: buildDisabled,
    }),
    item("upload", "Upload to Board", ArrowRight02Icon, () => host.run("upload"), {
      shortcutId: "embedded.upload",
      keywords: ["flash", "upload", "board", "arduino", "esp32", "embedded"],
      disabledReason: buildDisabled,
    }),
    item("stop", "Stop", StopIcon, () => useEmbeddedRun.getState().stop(), {
      disabledReason: busy ? undefined : "Nothing is running",
    }),
    item("serial", "Open Serial Monitor", ComputerTerminal01Icon, () => host.show("serial"), {
      shortcutId: "embedded.serialMonitor",
    }),
    item("plotter", "Open Serial Plotter", ChartLineData01Icon, () => host.show("plotter")),
    item("output", "Show Output", ViewIcon, () => host.show("output")),
    item("newSketch", "New Sketch…", ChipIcon, () =>
      view.show("new", { kind: "arduino" }),
    ),
    item("newPlatformio", "New PlatformIO Project…", CodeFolderIcon, () =>
      view.show("new", { kind: "platformio" }),
    ),
    item("examples", "Open Example…", BookOpen01Icon, () => view.show("examples")),
    item("libraries", "Libraries…", LibraryIcon, () => view.show("libraries")),
    item("settings", "Settings / Install Arduino CLI", Settings01Icon, host.openSettings),
  ];
}
