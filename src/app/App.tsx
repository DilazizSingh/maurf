import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { consumeLaunchFiles, getLaunchDir } from "@/lib/launchDir";
import { IS_MAC } from "@/lib/platform";
import { quoteShellArg } from "@/lib/shellQuote";
import { usePresence } from "@/lib/usePresence";
import { useZoom } from "@/lib/useZoom";
import { isMarkdownPath } from "@/lib/utils";
import {
  type AgentLaunchRequest,
  AgentNotificationsBridge,
  findAgentLauncher,
  nextAttentionTarget,
  validateAgentLaunchCommand,
} from "@/modules/agents";
import {
  AgentRunBridge,
  AiAgentDock,
  AiMiniWindow,
  LocalAgentNotificationsBridge,
  SelectionAskAi,
  useAiBootstrap,
  useAiLiveBridge,
  useChatStore,
  useModelAccess,
  useModelGuard,
  useModelRegistry,
  useSelectionAskAi,
} from "@/modules/ai";
import { AiComposerProvider } from "@/modules/ai/lib/composer";
import {
  acceptWorkspaceDiffs,
  isWorkspaceDiff,
  rejectWorkspaceDiff,
} from "@/modules/ai/lib/workspaceReview";
import { native } from "@/modules/ai/lib/native";
import {
  CommandPalette,
  createCommandItems,
  type OpenFileTarget,
  type PaletteInitialMode,
} from "@/modules/command-palette";
import { useControlBridge } from "@/modules/control";
import {
  type EditorPaneHandle,
  NewEditorDialog,
  useApplyEditorFontSize,
  useEditorFileSync,
} from "@/modules/editor";
import { FileExplorer, type FileExplorerHandle } from "@/modules/explorer";
import type { GitHistorySearchHandle } from "@/modules/git-history";
import {
  Header,
  type SearchInlineHandle,
  type SearchTarget,
} from "@/modules/header";
import { setLspNavigator } from "@/modules/lsp";
import type { PreviewPaneHandle } from "@/modules/preview";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { track } from "@/modules/telemetry";
import { UsageDataNotice } from "@/modules/telemetry/UsageDataNotice";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { setShowHidden } from "@/modules/settings/store";
import {
  type ShortcutHandlers,
  type ShortcutId,
  shouldDisableAskSelection,
  shouldDisablePaneSwapShortcut,
  tabDigit,
  useGlobalShortcuts,
} from "@/modules/shortcuts";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  ActivityBar,
  useSidebarPanel,
} from "@/modules/sidebar";
import {
  SourceControlPanel,
  useRepositoryTargeting,
  useSourceControlContext,
} from "@/modules/source-control";
import {
  IndexStatusPill,
  ProjectView,
  ReferencesView,
  useCodeIntelStore,
} from "@/modules/codeintel";
import {
  type Created,
  EmbeddedPill,
  EmbeddedToolbar,
  FirmwareView,
  type RunAction,
  useEmbeddedRun,
  useEmbeddedStore,
  useFirmwareView,
} from "@/modules/embedded";
import { regionOf } from "@/modules/tabs/lib/tabRegions";
import { RunButton, runHiddenFor, useRunStore } from "@/modules/run";
import {
  SpaceSwitcher,
  useSpacePersistence,
  useSpaces,
  useSpacesBoot,
} from "@/modules/spaces";
import {
  CwdBreadcrumb,
  DiagnosticsBadge,
  PrivatePill,
  WorkspaceEnvSelector,
} from "@/modules/statusbar";
import { LspStatusPill } from "@/modules/lsp";
import { AgentStatusPill } from "@/modules/ai/components/AgentStatusPill";
import {
  TabSwitcherHud,
  type CloseTabsPlan,
  dormantShellTab,
  useTabSwitcher,
  useTabs,
  useWindowTitle,
  useWorkspaceCwd,
} from "@/modules/tabs";
import { DEFAULT_SPACE_ID } from "@/modules/tabs/lib/useTabs";
import {
  clearFocusedTerminal,
  disposeSession,
  findLeafCwd,
  hasLeaf,
  isTerminalSurfaceTarget,
  leafIds,
  navigateFocusedBlocks,
  type PaneBounds,
  ptyIdForLeaf,
  type TerminalPaneHandle,
  useAgentActivityStore,
  useTerminalFileDrop,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal";
import type { TerminalSearchController } from "@/modules/terminal/search/TerminalSearchController";
import { bindTerminalWindowFocus } from "@/modules/terminal/ghostty/renderScheduling";
import { subscribeWindowPresentation } from "@/modules/terminal/ghostty/windowPresentation";
import {
  LivePageResizeBridge,
  ThemeProvider,
  needsThemeChoice,
  neverLoadedTheme,
  useThemeFileEditing,
  WindowActivityBridge,
  WindowVibrancyBridge,
} from "@/modules/theme";
import { UpdateNotice } from "@/modules/updater";
import {
  useWorkspaceEnvStore,
  type WorkspaceEnv,
  workspaceScopeKey,
} from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { OPEN_AI_SETTINGS_EVENT } from "@/modules/settings/openSettingsWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CloseDialogs } from "./components/CloseDialogs";
import {
  TOGGLE_BLOCK_INPUT_EVENT,
  WorkspaceInputBar,
} from "./components/WorkspaceInputBar";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { AppMenuBar } from "./components/AppMenuBar";
import { CenterArea } from "./components/CenterArea";
import type { MenuCommandId } from "./lib/appMenu";
import { CloneDialog } from "./components/CloneDialog";
import { WelcomeScreen } from "./components/WelcomeScreen";
import {
  hasOpenFolder,
  pushRecentFolder,
  readRecentFolders,
} from "./lib/recentFolders";
import {
  AGENT_PANEL_MAX_WIDTH,
  AGENT_PANEL_MIN_WIDTH,
  useAgentDock,
} from "./hooks/useAgentDock";
import { useWorkbenchRegions } from "./hooks/useWorkbenchRegions";
import { useAppCloseGuard } from "./hooks/useAppCloseGuard";
import {
  hasOpenPathTab,
  renamedPath,
  spacesEmptiedByTabs,
} from "./hooks/tabCloseGuards";
import { useTabCloseGuards } from "./hooks/useTabCloseGuards";
import { useWorkspaceSwitcher } from "./hooks/useWorkspaceSwitcher";

// Real-application benchmark driver (scripts/app-lab). `__MAURF_BENCH__` is the literal `false`
// in a normal build, so this is `null` and neither the import nor its chunk is emitted.
const BenchBridge = __MAURF_BENCH__
  ? lazy(() => import("@/bench/BenchBridge"))
  : null;

// First-run theme picker: loaded only when no theme choice is saved.
const ThemeWelcome = lazy(() => import("@/modules/theme/ThemeWelcome"));

// Jump to workspace, tab or agent: loaded the first time it opens.
const JumpPalette = lazy(() => import("@/modules/jump/JumpPalette"));

export default function App() {
  const {
    tabs,
    activeId,
    setActiveId,
    allocId,
    booted,
    replaceTabs,
    moveTabToSpace,
    reorderTab,
    reorderTabByGap,
    newTabInSpace,
    removeTabsForSpace,
    markBooted,
    setActiveSpaceForNewTabs,
    newTab,
    newBlockTab,
    newAgentTab,
    newAgentGroupTab,
    newPrivateTab,
    warmTab,
    openFileTab,
    pinTab,
    newPreviewTab,
    newMarkdownTab,
    setMarkdownView,
    setOverrideLanguage,
    openAiDiffTab,
    settleAiDiffTab,
    openGitDiffTab,
    openCommitHistoryTab,
    openCompareTab,
    openMissionTab,
    openEmbeddedTab,
    openRunTab,
    openCommitFileDiffTab,
    closeTab,
    closeTabs,
    updateTab,
    selectByIndex,
    setLeafCwd,
    focusPane,
    focusNextPaneInTab,
    swapActivePaneInDirection,
    splitActivePane,
    closeActivePane,
    closePaneByLeaf,
    resetWorkspace,
  } = useTabs(getLaunchDir() ? { cwd: getLaunchDir() } : undefined);

  // Mirror `tabs` into a ref so callbacks scheduled with `setTimeout`
  // (e.g. cdInNewTab) read the latest pane state instead of a stale closure.
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);

  const activeTerminalTab = useMemo(() => {
    const t = tabs.find((x) => x.id === activeId);
    return t && t.kind === "terminal" ? t : null;
  }, [tabs, activeId]);
  const activeLeafId = activeTerminalTab?.activeLeafId ?? null;

  const searchAddons = useRef<Map<number, TerminalSearchController>>(new Map());
  const [activeSearchAddon, setActiveSearchAddon] =
    useState<TerminalSearchController | null>(null);
  const searchInlineRef = useRef<SearchInlineHandle | null>(null);
  const terminalRefs = useRef<Map<number, TerminalPaneHandle>>(new Map());
  const editorRefs = useRef<Map<number, EditorPaneHandle>>(new Map());
  const previewRefs = useRef<Map<number, PreviewPaneHandle>>(new Map());
  const [activeEditorHandle, setActiveEditorHandle] =
    useState<EditorPaneHandle | null>(null);
  const [gitHistoryHandle, setGitHistoryHandle] =
    useState<GitHistorySearchHandle | null>(null);
  const { zoomIn, zoomOut, zoomReset } = useZoom();
  useApplyEditorFontSize();
  const terminalPathDropTarget = useTerminalFileDrop();
  const explorerRef = useRef<FileExplorerHandle>(null);

  // Drives session disposal off the pane tree, not React lifecycles —
  // split/unsplit re-mount components but the leaf is still live.
  const liveLeavesRef = useRef<Set<number>>(new Set());

  const clearWorkspaceState = useCallback(() => {
    for (const id of liveLeavesRef.current) disposeSession(id);
    searchAddons.current.clear();
    terminalRefs.current.clear();
    editorRefs.current.clear();
    previewRefs.current.clear();
    setActiveSearchAddon(null);
    setActiveEditorHandle(null);
  }, []);

  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const setWorkspaceEnv = useWorkspaceEnvStore((s) => s.setEnv);
  const {
    home,
    launchCwd,
    launchCwdResolved,
    switchWorkspace,
    adoptWorkspaceEnv,
  } = useWorkspaceSwitcher({
    tabsRef,
    workspaceEnv,
    setWorkspaceEnv,
    resetWorkspace,
    clearWorkspaceState,
  });

  const activeSpaceId = useSpaces((s) => s.activeId);
  const spacesHydrated = useSpaces((s) => s.hydrated);
  const activeSpaceIdRef = useRef(activeSpaceId);
  useLayoutEffect(() => {
    tabsRef.current = tabs;
    activeIdRef.current = activeId;
    activeSpaceIdRef.current = activeSpaceId;
  }, [tabs, activeId, activeSpaceId]);
  const sourceControlSpaceId = activeSpaceId ?? DEFAULT_SPACE_ID;

  const handleWorkspaceChange = useCallback(
    async (env: WorkspaceEnv) => {
      const switched = await switchWorkspace(env);
      if (switched && activeSpaceId) {
        useSpaces.getState().setEnv(activeSpaceId, env);
      }
    },
    [switchWorkspace, activeSpaceId],
  );

  useSpacesBoot({
    ready: launchCwdResolved,
    launchCwd,
    home,
    allocId,
    replaceTabs,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
  });

  useSpacePersistence({
    tabs,
    activeId,
    activeSpaceId: activeSpaceId ?? DEFAULT_SPACE_ID,
    enabled: spacesHydrated,
  });

  const prevSpaceRef = useRef(activeSpaceId);
  useEffect(() => {
    if (!spacesHydrated || !activeSpaceId) return;
    setActiveSpaceForNewTabs(activeSpaceId);
    const prev = prevSpaceRef.current;
    prevSpaceRef.current = activeSpaceId;
    if (prev === null || prev === activeSpaceId) return;
    const meta = useSpaces
      .getState()
      .spaces.find((s) => s.id === activeSpaceId);
    if (meta) void adoptWorkspaceEnv(meta.env);
    const inSpace = tabsRef.current.filter((t) => t.spaceId === activeSpaceId);
    if (inSpace.length === 0) return;
    // Keep the active tab if it already belongs to the newly active space (a
    // cross-space jump set it explicitly); else fall to the space's last tab.
    if (inSpace.some((t) => t.id === activeId)) return;
    setActiveId(inSpace[inSpace.length - 1].id);
  }, [
    activeSpaceId,
    activeId,
    spacesHydrated,
    setActiveSpaceForNewTabs,
    setActiveId,
    adoptWorkspaceEnv,
  ]);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  // The jump palette mounts on first use and stays mounted after.
  const [jump, setJump] = useState({ open: false, used: false });
  const openJump = useCallback(() => setJump({ open: true, used: true }), []);

  // Shown up front on a fresh install (no flash of the workspace); the saved
  // choice then confirms it, or brings it up for a missing/corrupted theme.
  // Bench builds start from a fresh profile every run and must not stop here.
  const [themeWelcome, setThemeWelcome] = useState(
    () => !__MAURF_BENCH__ && neverLoadedTheme(),
  );
  useEffect(() => {
    if (__MAURF_BENCH__) return;
    void needsThemeChoice()
      .then(setThemeWelcome)
      .catch(() => setThemeWelcome(false));
  }, []);

  const spaceTabs = useMemo(
    () => tabs.filter((t) => t.spaceId === (activeSpaceId ?? DEFAULT_SPACE_ID)),
    [tabs, activeSpaceId],
  );

  const {
    sidebarRef,
    sidebarWidthRef,
    sidebarView,
    sidebarCollapsed,
    initialSidebarCollapsed,
    persistSidebarCollapsed,
    toggleSidebar,
    cycleSidebarView,
    openSidebarView,
    persistSidebarWidth,
    toggleExplorerFocus,
  } = useSidebarPanel(explorerRef);

  const [newEditorOpen, setNewEditorOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [paletteInitialMode, setPaletteInitialMode] =
    useState<PaletteInitialMode>("commands");
  const openCommandPalette = useCallback(
    (mode: PaletteInitialMode = "commands") => {
      setPaletteInitialMode(mode);
      setCommandPaletteOpen(true);
    },
    [],
  );
  const miniOpen = useChatStore((s) => s.mini.open);
  const miniPresence = usePresence(miniOpen, 200);
  const openMini = useChatStore((s) => s.openMini);
  const toggleMini = useChatStore((s) => s.toggleMini);
  const focusInput = useChatStore((s) => s.focusInput);
  const openPanel = useChatStore((s) => s.openPanel);
  const panelOpen = useChatStore((s) => s.panelOpen);
  const setLive = useChatStore((s) => s.setLive);
  const respondToApproval = useChatStore((s) => s.respondToApproval);

  const { hasComposer, keysLoaded } = useAiBootstrap();
  useModelGuard(keysLoaded);
  useModelAccess(keysLoaded);
  useModelRegistry(keysLoaded);

  const activeTab = tabs.find((t) => t.id === activeId);
  const regions = useWorkbenchRegions(spaceTabs, activeId, warmTab);
  const termTab = tabs.find((t) => t.id === regions.termId);
  const docTab = tabs.find((t) => t.id === regions.docId);
  // The docked agent panel and the floating window show the same chat; only
  // one is on screen at a time.
  const agentDockOpen = panelOpen && !miniOpen;
  const agentDock = useAgentDock(agentDockOpen);
  const isTerminalTab = activeTab?.kind === "terminal";
  const isBlockTab = activeTerminalTab?.blocks === true;
  const isEditorTab = activeTab?.kind === "editor";
  const isGitHistoryTab = activeTab?.kind === "git-history";

  useEditorFileSync({ tabs, tabsRef, editorRefs });
  useThemeFileEditing({ tabsRef, openFileTab });

  const { explorerRoot, inheritedCwdForNewTab } = useWorkspaceCwd(
    activeTab,
    tabs,
    launchCwd ?? home,
  );

  useWindowTitle(activeTab, explorerRoot);

  useEffect(() => {
    setActiveSearchAddon(
      activeLeafId !== null
        ? (searchAddons.current.get(activeLeafId) ?? null)
        : null,
    );
    setActiveEditorHandle(editorRefs.current.get(activeId) ?? null);
  }, [activeId, activeLeafId]);

  const handleSearchReady = useCallback(
    (leafId: number, addon: TerminalSearchController) => {
      searchAddons.current.set(leafId, addon);
      if (leafId === activeLeafId) setActiveSearchAddon(addon);
    },
    [activeLeafId],
  );

  const disposeTab = useCallback(
    (id: number) => {
      // Terminal-leaf-keyed maps (terminalRefs/searchAddons) are pruned by
      // the effect below as the pane tree changes; only the tab-id-keyed
      // handles need explicit cleanup here.
      editorRefs.current.delete(id);
      previewRefs.current.delete(id);
      closeTab(id);
    },
    [closeTab],
  );

  const disposeTabs = useCallback(
    (anchorId: number, plan: CloseTabsPlan) => {
      const closedIds = closeTabs(anchorId, plan);
      for (const id of closedIds) {
        editorRefs.current.delete(id);
        previewRefs.current.delete(id);
      }
    },
    [closeTabs],
  );

  const disposeDeletedTabs = useCallback(
    (ids: number[]) => {
      if (ids.length === 0) return;
      for (const spaceId of spacesEmptiedByTabs(tabsRef.current, ids)) {
        const root = useSpaces
          .getState()
          .spaces.find((s) => s.id === spaceId)?.root;
        newTabInSpace(spaceId, root ?? undefined);
      }
      for (const id of ids) disposeTab(id);
    },
    [disposeTab, newTabInSpace],
  );

  const {
    pendingCloseTab,
    pendingTerminalCloseTab,
    pendingDeleteTabs,
    pendingCloseMany,
    closeManyConfirming,
    handleClose,
    handleCloseTabsToRight,
    handleCloseOtherTabs,
    confirmClose,
    cancelClose,
    confirmTerminalClose,
    cancelTerminalClose,
    confirmDeleteClose,
    cancelDeleteClose,
    confirmCloseMany,
    cancelCloseMany,
    handlePathsDeleted,
  } = useTabCloseGuards({
    tabs,
    activeId,
    disposeTab,
    disposeDeletedTabs,
    disposeTabs,
  });

  const { pendingAppClose, confirmAppClose, cancelAppClose } =
    useAppCloseGuard(tabsRef);

  useEffect(() => {
    const live = new Set<number>();
    for (const t of tabs) {
      if (t.kind === "terminal") {
        for (const id of leafIds(t.paneTree)) live.add(id);
      }
    }
    for (const id of liveLeavesRef.current) {
      if (!live.has(id)) disposeSession(id);
    }
    liveLeavesRef.current = live;
    for (const k of [...terminalRefs.current.keys()])
      if (!live.has(k)) terminalRefs.current.delete(k);
    for (const k of [...searchAddons.current.keys()])
      if (!live.has(k)) searchAddons.current.delete(k);
  }, [tabs]);

  useEffect(() => {
    const tab = tabsRef.current.find((t) => t.id === activeId);
    if (tab?.kind !== "terminal") return;
    const ptyIds = leafIds(tab.paneTree).flatMap((leafId) => {
      const ptyId = ptyIdForLeaf(leafId);
      return ptyId === null ? [] : [ptyId];
    });
    useAgentActivityStore.getState().acknowledgeAttention(ptyIds);
  }, [activeId]);

  // Most-recently-used tab ids, most recent first, pruned to live tabs. Drives
  // the Ctrl+Tab quick switcher so it cycles by recency, not strip order.
  const mruRef = useRef<number[]>([activeId]);
  // When each tab was last active, for the jump palette's recency and ages.
  const lastActiveRef = useRef(new Map<number, number>());
  useEffect(() => {
    mruRef.current = [
      activeId,
      ...mruRef.current.filter((id) => id !== activeId),
    ];
    lastActiveRef.current.set(activeId, Date.now());
  }, [activeId]);
  useEffect(() => {
    const live = new Set(tabs.map((t) => t.id));
    mruRef.current = mruRef.current.filter((id) => live.has(id));
    for (const id of lastActiveRef.current.keys()) {
      if (!live.has(id)) lastActiveRef.current.delete(id);
    }
  }, [tabs]);

  const getSwitcherOrder = useCallback(() => {
    const space = activeSpaceId ?? DEFAULT_SPACE_ID;
    const inSpace = tabsRef.current
      .filter((t) => t.spaceId === space)
      .map((t) => t.id);
    const present = new Set(inSpace);
    const ordered = mruRef.current.filter((id) => present.has(id));
    for (const id of inSpace) if (!ordered.includes(id)) ordered.push(id);
    return [activeId, ...ordered.filter((id) => id !== activeId)];
  }, [activeId, activeSpaceId]);

  const { state: switcherState, step: stepSwitcher } = useTabSwitcher({
    getOrder: getSwitcherOrder,
    onCommit: (id) => {
      if (tabsRef.current.some((t) => t.id === id)) setActiveId(id);
    },
  });

  const cycleSpace = useCallback((delta: 1 | -1) => {
    const { spaces, activeId: sid, setActive } = useSpaces.getState();
    if (spaces.length < 2) return;
    const idx = spaces.findIndex((s) => s.id === sid);
    const next = (idx + delta + spaces.length) % spaces.length;
    setActive(spaces[next].id);
  }, []);

  const captureActiveSelection = useCallback((): string | null => {
    const t = tabs.find((x) => x.id === activeId);
    if (!t) return null;
    if (t.kind === "terminal") {
      const lid = t.activeLeafId;
      return terminalRefs.current.get(lid)?.getSelection() ?? null;
    }
    if (t.kind === "editor") {
      return editorRefs.current.get(activeId)?.getSelection() ?? null;
    }
    return null;
  }, [tabs, activeId]);

  // The Settings window points here for models, keys and agents.
  useEffect(() => {
    const un = listen(OPEN_AI_SETTINGS_EVENT, () => {
      useChatStore.getState().openAiSettings();
      void getCurrentWindow().setFocus();
    });
    return () => void un.then((fn) => fn());
  }, []);

  const togglePanelAndFocus = useCallback(() => {
    if (panelOpen) {
      useChatStore.getState().closePanel();
    } else {
      openPanel();
      focusInput(null);
    }
  }, [panelOpen, openPanel, focusInput]);

  const attachSelection = useChatStore((s) => s.attachSelection);

  const handleAttachFileToAgent = useCallback(
    (path: string) => {
      if (!hasComposer) {
        useChatStore.getState().openAiSettings();
        return;
      }
      // Dispatch a window event the composer listens for. Same pattern as
      // selections — keeps file-explorer decoupled from the AI module.
      window.dispatchEvent(
        new CustomEvent<string>("maurf:ai-attach-file", { detail: path }),
      );
      openPanel();
      focusInput(null);
    },
    [hasComposer, openPanel, focusInput],
  );

  const askFromSelection = useCallback(() => {
    if (!hasComposer) {
      useChatStore.getState().openAiSettings();
      return;
    }
    const selection = captureActiveSelection();
    if (!selection || !selection.trim()) {
      focusInput(null);
      return;
    }
    const source: "terminal" | "editor" =
      activeTab?.kind === "editor" ? "editor" : "terminal";
    attachSelection(selection, source);
  }, [
    hasComposer,
    captureActiveSelection,
    focusInput,
    attachSelection,
    activeTab,
  ]);

  const { askPopup, setAskPopup, onAskFromSelection } = useSelectionAskAi({
    captureActiveSelection,
    askFromSelection,
  });
  const askPresence = usePresence(Boolean(askPopup), 120);

  // A shell that never started (a fresh space, or what closing the last
  // terminal left) gives way to the new terminal instead of sitting beside it.
  const replacingDormantShell = useCallback(
    (open: () => number) => {
      const dormant = dormantShellTab(
        tabsRef.current,
        activeSpaceIdRef.current ?? DEFAULT_SPACE_ID,
      );
      const id = open();
      if (dormant) closeTab(dormant.id);
      return id;
    },
    [closeTab],
  );

  const openNewTab = useCallback(() => {
    replacingDormantShell(() => newTab(inheritedCwdForNewTab()));
  }, [replacingDormantShell, newTab, inheritedCwdForNewTab]);

  const openNewPrivateTab = useCallback(() => {
    replacingDormantShell(() => newPrivateTab(inheritedCwdForNewTab()));
  }, [replacingDormantShell, newPrivateTab, inheritedCwdForNewTab]);

  const openNewBlockTab = useCallback(() => {
    replacingDormantShell(() => newBlockTab(inheritedCwdForNewTab()));
  }, [replacingDormantShell, newBlockTab, inheritedCwdForNewTab]);

  // Opening the panel with no terminal to show starts one.
  const toggleTerminalPanel = useCallback(() => {
    if (regions.panelHidden && regions.termTabs.length === 0) openNewTab();
    else regions.togglePanel();
  }, [
    regions.panelHidden,
    regions.termTabs.length,
    regions.togglePanel,
    openNewTab,
  ]);

  const launchAgentGroup = useCallback(
    (request: AgentLaunchRequest) => {
      const command = validateAgentLaunchCommand(request.command);
      if (!command.ok) return;
      const launcher = findAgentLauncher(request.agent);
      const title =
        request.instances === 1
          ? launcher.label
          : `${launcher.label} × ${request.instances}`;
      const { leafIds: agentLeafIds } = newAgentGroupTab(
        inheritedCwdForNewTab(),
        title,
        request.instances,
      );
      const hooksReady = launcher.supportsHooks
        ? invoke("agent_enable_hooks", {
            agent: request.agent,
          }).catch((error) => {
            console.warn(
              `[maurf] could not enable ${request.agent} notifications:`,
              error,
            );
          })
        : Promise.resolve();

      for (const leafId of agentLeafIds) {
        void (async () => {
          await Promise.all([whenSessionReady(leafId), hooksReady]);
          if (!writeToSession(leafId, `${command.command}\r`)) {
            console.error(
              `[maurf] agent terminal ${leafId} closed before launch`,
            );
          }
        })();
      }
    },
    [inheritedCwdForNewTab, newAgentGroupTab],
  );

  const sendCd = useCallback(
    (path: string) => {
      if (activeLeafId === null) return;
      const term = terminalRefs.current.get(activeLeafId);
      if (!term) return;
      void term.writeAtPrompt(`cd ${quoteShellArg(path)}\r`).then((typed) => {
        if (typed) {
          term.focus();
          return;
        }
        toast("Terminal is busy", {
          description: "Open a new tab to go there, or exit the running program.",
        });
      });
    },
    [activeLeafId],
  );

  const cdInNewTab = useCallback(
    (path: string) => {
      const tabId = replacingDormantShell(() => newTab(path));
      setTimeout(() => {
        const tab = tabsRef.current.find((x) => x.id === tabId);
        if (!tab || tab.kind !== "terminal") return;
        const t = terminalRefs.current.get(tab.activeLeafId);
        if (!t) return;
        t.write(`cd ${quoteShellArg(path)}\r`);
        t.focus();
      }, 80);
    },
    [replacingDormantShell, newTab],
  );


  const handleOpenFile = useCallback(
    (path: string, pin?: boolean, fragment?: string) => {
      // Markdown opens in its rendered view by default; a per-tab toggle flips
      // it to the raw editor. Other files default to preview (pin=false);
      // explicit actions like context-menu "Open" pass pin=true to persist.
      const markdown = isMarkdownPath(path);
      setPendingMarkdownFragment(markdown && fragment ? { path, fragment } : null);
      if (markdown) newMarkdownTab(path);
      else openFileTab(path, pin ?? false);
    },
    [openFileTab, newMarkdownTab],
  );

  // Welcome screen, menus and palette: open a folder (a terminal there drives
  // the explorer, as "Open in Terminal" always has), a single file, or a clone.
  const [recentFolders, setRecentFolders] = useState(readRecentFolders);
  const [cloneOpen, setCloneOpen] = useState(false);
  const openCloneDialog = useCallback(() => setCloneOpen(true), []);
  const openFolderPath = useCallback(
    (path: string) => {
      cdInNewTab(path);
      setRecentFolders((list) => pushRecentFolder(list, path));
      openSidebarView("explorer");
    },
    [cdInNewTab, openSidebarView],
  );
  const pickFolder = useCallback(async () => {
    const picked = await openDialog({
      directory: true,
      defaultPath: explorerRoot ?? home ?? undefined,
    });
    if (typeof picked === "string") openFolderPath(picked);
  }, [explorerRoot, home, openFolderPath]);
  // A sketch or PlatformIO project Maurf just created (or an example it copied).
  const openCreatedProject = useCallback(
    (created: Created) => {
      openFolderPath(created.root);
      // After the folder's terminal tab settles, so the explorer follows the new folder.
      setTimeout(() => handleOpenFile(created.main, true), 150);
    },
    [openFolderPath, handleOpenFile],
  );
  const firmwareRequest = useFirmwareView((s) => s.request);
  const handledFirmwareRequest = useRef(firmwareRequest);
  useEffect(() => {
    if (firmwareRequest === handledFirmwareRequest.current) return;
    handledFirmwareRequest.current = firmwareRequest;
    openSidebarView("firmware");
  }, [firmwareRequest, openSidebarView]);
  const embeddedMode = useEmbeddedStore((s) => s.mode);
  const pickFile = useCallback(async () => {
    const picked = await openDialog({
      directory: false,
      multiple: false,
      defaultPath: explorerRoot ?? home ?? undefined,
    });
    if (typeof picked === "string") handleOpenFile(picked, true);
  }, [explorerRoot, home, handleOpenFile]);

  const openLaunchFiles = useCallback(
    (paths: string[]) => {
      for (const path of paths) handleOpenFile(path, true);
    },
    [handleOpenFile],
  );

  // Warm start: the backend emits once the window already exists. Attach on
  // mount so an "Open With" that lands mid-restore isn't dropped — the backend
  // also seeds the drain-once state, so the boot drain below is the safety net.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    (async () => {
      const off = await listen<string[]>("maurf:open-file", (e) => {
        openLaunchFiles(e.payload);
      });
      if (disposed) off();
      else unlisten = off;
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openLaunchFiles]);

  // Cold start: files arrive as CLI args (Linux/Windows) or the macOS open-files
  // event, and get_launch_files drains them once. Wait for `booted` — the spaces
  // restore ends in replaceTabs(), which overwrites the whole tab list and would
  // discard a launch tab opened before it, making the file flash open and vanish.
  // Booting first also lands the tab in the restored active space, and lets
  // openFileTab dedupe against a session that already had the file open.
  useEffect(() => {
    if (!booted) return;
    void (async () => {
      openLaunchFiles(await consumeLaunchFiles());
    })();
  }, [booted, openLaunchFiles]);

  const handleExplorerPathRenamed = useCallback(
    (from: string, to: string) => {
      for (const tab of tabsRef.current) {
        if (tab.kind !== "editor" && tab.kind !== "markdown") continue;
        const path = renamedPath(tab.path, from, to);
        if (path === null) continue;
        const i = path.lastIndexOf("/");
        updateTab(tab.id, {
          path,
          title: i === -1 ? path : path.slice(i + 1),
        });
      }
    },
    [updateTab],
  );

  const canReplaceExplorerPath = useCallback(
    (path: string) => !hasOpenPathTab(tabsRef.current, path),
    [],
  );

  const activeTerminalLeafCwd =
    activeTab?.kind === "terminal"
      ? (findLeafCwd(activeTab.paneTree, activeTab.activeLeafId) ??
        activeTab.cwd ??
        null)
      : null;

  // The editor area's file, for the language server and diagnostics badges.
  const docPath = ((t: typeof docTab) => {
    if (t?.kind === "editor") return t.path;
    if (t?.kind === "git-diff") {
      if (/^([A-Za-z]:|\/|\\)/.test(t.path)) return t.path;
      const root = t.repoRoot.replace(/[\\/]+$/, "");
      const rel = t.path.replace(/^[\\/]+/, "");
      return `${root}/${rel}`;
    }
    if (t?.kind === "git-commit-file") {
      const root = t.repoRoot.replace(/[\\/]+$/, "");
      const rel = t.path.replace(/^[\\/]+/, "");
      return `${root}/${rel}`;
    }
    return null;
  })(docTab);
  const explorerActiveFilePath =
    activeTab?.kind === "editor" || activeTab?.kind === "markdown"
      ? activeTab.path
      : null;
  const isRepositoryContextCurrent = useCallback(
    (spaceId: string, workspaceKey: string) => {
      const currentSpaceId = useSpaces.getState().activeId ?? DEFAULT_SPACE_ID;
      const currentWorkspaceKey = workspaceScopeKey(
        useWorkspaceEnvStore.getState().env,
      );
      return spaceId === currentSpaceId && workspaceKey === currentWorkspaceKey;
    },
    [],
  );
  const openSourceControl = useCallback(() => {
    openSidebarView("source-control");
  }, [openSidebarView]);
  const toggleHiddenFiles = useCallback(() => {
    openSidebarView("explorer");
    void setShowHidden(!usePreferencesStore.getState().showHidden);
  }, [openSidebarView]);
  const {
    repositoryTarget: sourceControlRepositoryTarget,
    openInSourceControl: handleOpenRepositoryInSourceControl,
    openGitHistory: handleOpenGitHistoryForPath,
    followActiveContext: handleFollowRepositoryContext,
  } = useRepositoryTargeting({
    spaceId: sourceControlSpaceId,
    workspaceKey: workspaceScopeKey(workspaceEnv),
    isContextCurrent: isRepositoryContextCurrent,
    openSourceControl,
    openCommitHistoryTab,
  });
  const explorerGitDecorations = usePreferencesStore(
    (s) => s.explorerGitDecorations,
  );
  const { sourceControl, toggleSourceControl, openGitGraphFromContext } =
    useSourceControlContext({
      activeTab,
      tabs,
      activeTerminalLeafCwd,
      explorerRoot,
      launchCwd,
      launchCwdResolved,
      home,
      sidebarView,
      sidebarCollapsed,
      explorerGitDecorations,
      repositoryTarget: sourceControlRepositoryTarget,
      cycleSidebarView,
      openCommitHistoryTab,
    });

  const openPreviewTab = useCallback(
    (url: string) => {
      const id = newPreviewTab(url);
      // Focus the address bar if the URL is empty so the user can type.
      if (!url) {
        setTimeout(() => previewRefs.current.get(id)?.focusAddressBar(), 0);
      }
      return id;
    },
    [newPreviewTab],
  );

  const splitActivePaneInActiveTab = useCallback(
    (dir: "row" | "col") => {
      const t = tabsRef.current.find((x) => x.id === activeId);
      if (!t || t.kind !== "terminal") return;
      splitActivePane(activeId, dir);
    },
    [activeId, splitActivePane],
  );

  const livePaneBounds = useCallback((tabId: number): PaneBounds[] => {
    const tab = document.querySelector<HTMLElement>(
      `[data-terminal-tab="${tabId}"]`,
    );
    if (!tab) return [];
    return [...tab.querySelectorAll<HTMLElement>("[data-pane-leaf]")].flatMap(
      (element) => {
        const id = Number(element.dataset.paneLeaf);
        if (!Number.isFinite(id)) return [];
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return [{ id, left, right, top, bottom }];
      },
    );
  }, []);

  const swapActivePane = useCallback(
    (direction: "left" | "right" | "up" | "down") => {
      swapActivePaneInDirection(activeId, direction, livePaneBounds(activeId));
    },
    [activeId, livePaneBounds, swapActivePaneInDirection],
  );

  const handleCloseTabOrPane = useCallback(() => {
    const t = tabsRef.current.find((x) => x.id === activeId);
    if (t?.kind === "terminal" && leafIds(t.paneTree).length > 1) {
      closeActivePane(activeId);
      return;
    }
    void handleClose(activeId);
  }, [activeId, closeActivePane, handleClose]);

  const [zenMode, setZenMode] = useState(false);

  // Focus an agent's tab, switching to its space first so the header and tab
  // strip don't end up showing a different space than the focused pane.
  const activateAgentTarget = useCallback(
    (tabId: number, leafId: number) => {
      const space = tabsRef.current.find((t) => t.id === tabId)?.spaceId;
      if (space && space !== useSpaces.getState().activeId) {
        useSpaces.getState().setActive(space);
      }
      setActiveId(tabId);
      focusPane(tabId, leafId);
    },
    [setActiveId, focusPane],
  );

  /**
   * Shows a firmware Output or Serial Monitor tab in the bottom panel. Without
   * focus, the editor keeps it: the tab is shown once, so the panel opens on it.
   */
  const showEmbeddedTab = useCallback(
    (view: "output" | "serial" | "plotter", focus: boolean) => {
      const back = tabsRef.current.find((t) => t.id === activeIdRef.current);
      openEmbeddedTab(view);
      if (!focus && back && regionOf(back) === "documents")
        requestAnimationFrame(() => setActiveId(back.id));
    },
    [openEmbeddedTab, setActiveId],
  );

  /**
   * Verify and Upload build what is on disk: the target project's open files
   * are saved first, as in Arduino IDE; for one file, every open C or C++
   * source and header (it may include any of them).
   */
  const runEmbedded = useCallback(
    async (action: RunAction) => {
      const target = useEmbeddedStore.getState().target;
      if (!target || useEmbeddedRun.getState().job) return;
      showEmbeddedTab("output", false);
      const norm = (p: string) => p.split("\\").join("/").toLowerCase();
      const root = target.project?.root;
      const inside = root ? `${norm(root).replace(/\/$/, "")}/` : null;
      const wanted = (path: string) =>
        inside
          ? norm(path).startsWith(inside)
          : /\.(ino|pde|c|cpp|cc|cxx|h|hpp|hh|hxx)$/i.test(path);
      await Promise.all(
        tabsRef.current
          .filter((t) => t.kind === "editor" && t.dirty && wanted(t.path))
          .map((t) => editorRefs.current.get(t.id)?.save()),
      );
      await useEmbeddedRun.getState().run(action);
    },
    [showEmbeddedTab],
  );

  // Menus Verify or Upload one file: it becomes the active file, so the toolbar
  // shows it as the target, then builds.
  useEffect(() => {
    useEmbeddedRun.getState().setHost({
      runFor: (path, action) => {
        handleOpenFile(path, true);
        void useEmbeddedStore
          .getState()
          .setActive(path, useEmbeddedStore.getState().mode)
          .then(async (target) => {
            if (!target) return;
            // Its own board and port, before the toolbar's effect catches up.
            await useEmbeddedRun.getState().start(target);
            await runEmbedded(action);
          });
      },
    });
    return () => useEmbeddedRun.getState().setHost(null);
  }, [handleOpenFile, runEmbedded]);

  const runFileFromExplorer = useCallback(
    (path: string) => void useRunStore.getState().runFile(path),
    [],
  );

  // Run File: saves through the open editor, runs in the space's Run tab.
  useEffect(() => {
    const norm = (p: string) => p.split("\\").join("/").toLowerCase();
    useRunStore.getState().setHost({
      save: async (path) => {
        const tab = tabsRef.current.find(
          (t) => t.kind === "editor" && norm(t.path) === norm(path),
        );
        if (tab?.kind === "editor" && tab.dirty)
          await editorRefs.current.get(tab.id)?.save();
      },
      openTerminal: (cwd) => {
        const back = tabsRef.current.find((t) => t.id === activeIdRef.current);
        let opened = { leafId: -1, fresh: false };
        const refocus = () => {
          if (back?.kind === "editor") editorRefs.current.get(back.id)?.focus();
        };
        replacingDormantShell(() => {
          const run = openRunTab(cwd);
          opened = { leafId: run.leafId, fresh: run.fresh };
          return run.tabId;
        });
        if (back && regionOf(back) === "documents")
          requestAnimationFrame(() => setActiveId(back.id));
        return { ...opened, refocus };
      },
    });
    return () => useRunStore.getState().setHost(null);
  }, [replacingDormantShell, openRunTab, setActiveId]);

  const shortcutHandlers = useMemo<ShortcutHandlers>(
    () => ({
      "commandPalette.open": () => openCommandPalette("commands"),
      "commandPalette.files": () => openCommandPalette("files"),
      "commandPalette.content": () => openCommandPalette("content"),
      "tab.new": openNewTab,
      "tab.newBlock": openNewBlockTab,
      "tab.newPrivate": openNewPrivateTab,
      "tab.newPreview": () => openPreviewTab(""),
      "tab.newEditor": () => setNewEditorOpen(true),
      "tab.close": handleCloseTabOrPane,
      "tab.next": () => stepSwitcher(1),
      "tab.prev": () => stepSwitcher(-1),
      "tab.selectByIndex": (e) =>
        selectByIndex(
          (tabDigit(e, e.shiftKey) ?? 1) - 1,
          activeSpaceId ?? DEFAULT_SPACE_ID,
        ),
      "space.next": () => cycleSpace(1),
      "space.prev": () => cycleSpace(-1),
      "space.overview": () => setSwitcherOpen(true),
      "space.jump": openJump,
      "pane.splitRight": () => splitActivePaneInActiveTab("row"),
      "pane.splitDown": () => splitActivePaneInActiveTab("col"),
      "pane.focusNext": () => focusNextPaneInTab(activeId, 1),
      "pane.focusPrev": () => focusNextPaneInTab(activeId, -1),
      "pane.swapLeft": () => swapActivePane("left"),
      "pane.swapRight": () => swapActivePane("right"),
      "pane.swapUp": () => swapActivePane("up"),
      "pane.swapDown": () => swapActivePane("down"),
      "pane.source": toggleSourceControl,
      "terminal.clear": () => {
        clearFocusedTerminal();
      },
      "terminal.toggleInput": () =>
        window.dispatchEvent(new CustomEvent(TOGGLE_BLOCK_INPUT_EVENT)),
      "blocks.prev": () => navigateFocusedBlocks(-1),
      "blocks.next": () => navigateFocusedBlocks(1),
      "search.focus": () => {
        const editor = editorRefs.current.get(activeId);
        if (editor) editor.openSearch();
        else searchInlineRef.current?.focus();
      },
      "ai.toggle": togglePanelAndFocus,
      "ai.toggleMini": () => {
        if (!hasComposer) {
          useChatStore.getState().openAiSettings();
          return;
        }
        toggleMini();
      },
      "ai.askSelection": onAskFromSelection,
      "ai.cliAgents": () => useChatStore.getState().openCliAgents(),
      "agent.focusAttention": () => {
        const t = nextAttentionTarget();
        if (t) activateAgentTarget(t.tabId, t.leafId);
      },
      "settings.open": () => void openSettingsWindow(),
      "sidebar.toggle": toggleSidebar,
      "explorer.focus": toggleExplorerFocus,
      "explorer.toggleHidden": toggleHiddenFiles,
      "view.zoomIn": zoomIn,
      "view.zoomOut": zoomOut,
      "view.zoomReset": zoomReset,
      "view.zenMode": () => setZenMode((v) => !v),
      "view.togglePanel": toggleTerminalPanel,
      "workspace.openFolder": () => void pickFolder(),
      "workspace.openFile": () => void pickFile(),
      "editor.undo": () => editorRefs.current.get(activeId)?.undo(),
      "editor.redo": () => editorRefs.current.get(activeId)?.redo(),
      "editor.save": () => {
        void editorRefs.current.get(activeId)?.save();
      },
      "editor.aiComplete": () =>
        editorRefs.current.get(activeId)?.triggerAiComplete(),
      "editor.codeComplete": () =>
        editorRefs.current.get(activeId)?.triggerCodeComplete(),
      "embedded.verify": () => void runEmbedded("verify"),
      "embedded.upload": () => void runEmbedded("upload"),
      "embedded.serialMonitor": () => showEmbeddedTab("serial", true),
      "run.file": () => {
        const tab = tabsRef.current.find((t) => t.id === regions.docId);
        if (tab?.kind === "editor") void useRunStore.getState().runFile(tab.path);
      },
    }),
    [
      activeId,
      openCommandPalette,
      stepSwitcher,
      cycleSpace,
      handleCloseTabOrPane,
      openNewTab,
      openNewBlockTab,
      openNewPrivateTab,
      openPreviewTab,
      activeSpaceId,
      selectByIndex,
      splitActivePaneInActiveTab,
      focusNextPaneInTab,
      swapActivePane,
      toggleSourceControl,
      hasComposer,
      togglePanelAndFocus,
      toggleMini,
      onAskFromSelection,
      toggleSidebar,
      toggleExplorerFocus,
      toggleHiddenFiles,
      zoomIn,
      zoomOut,
      zoomReset,
      activateAgentTarget,
      toggleTerminalPanel,
      runEmbedded,
      showEmbeddedTab,
      regions.docId,
      openJump,
    ],
  );

  const shortcutsDisabled = useCallback(
    (id: ShortcutId, e: KeyboardEvent) => {
      // The first-run theme picker is modal: inert stops clicks, not keys.
      if (themeWelcome) return true;
      // Cmd+1 to 6 pick the jump palette's recent sessions while it is open.
      if (id === "tab.selectByIndex" && jump.open) return true;
      const terminalPaneCount =
        activeTab?.kind === "terminal"
          ? leafIds(activeTab.paneTree).length
          : null;
      if (shouldDisablePaneSwapShortcut(id, terminalPaneCount)) return true;
      if (
        id === "editor.undo" ||
        id === "editor.redo" ||
        id === "editor.save" ||
        id === "editor.aiComplete" ||
        id === "editor.codeComplete"
      ) {
        return activeTab?.kind !== "editor";
      }
      if (id === "ai.askSelection") {
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        return shouldDisableAskSelection(
          e,
          () => isTerminalSurfaceTarget(target),
          () => !!captureActiveSelection()?.trim(),
        );
      }
      if (id === "embedded.verify" || id === "embedded.upload") {
        // Ctrl+R stays the shell's history search in a terminal.
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        return (
          !useEmbeddedStore.getState().target ||
          !useEmbeddedStore.getState().mode ||
          activeTab?.kind === "terminal" ||
          isTerminalSurfaceTarget(target)
        );
      }
      if (id === "embedded.serialMonitor")
        return !useEmbeddedStore.getState().mode;
      if (id === "run.file") {
        // Ctrl+F5 stays the terminal program's while a terminal has focus.
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        const doc = tabsRef.current.find((t) => t.id === regions.docId);
        return (
          doc?.kind !== "editor" ||
          runHiddenFor(doc.path, useEmbeddedStore.getState().project) ||
          isTerminalSurfaceTarget(target)
        );
      }
      if (id === "terminal.clear") {
        // Only intercept ⌘K while a terminal is focused; elsewhere let the key
        // fall through (we never preventDefault when disabled).
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        return !isTerminalSurfaceTarget(target);
      }
      if (
        id === "terminal.toggleInput" ||
        id === "blocks.prev" ||
        id === "blocks.next"
      ) {
        return !(activeTab?.kind === "terminal" && activeTab.blocks === true);
      }
      if (id === "sidebar.toggle") {
        // Ctrl+B is also Claude Code's "run in background" key. While a terminal
        // is focused, let Ctrl+B reach the shell/Claude instead of toggling the
        // sidebar. Ctrl+Shift+B (second binding) still toggles it from anywhere.
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        const inTerminal = isTerminalSurfaceTarget(target);
        // Only defer the plain (no-shift) Ctrl/⌘+B binding; the Shift variant
        // is the always-on toggle and is never claimed by the terminal.
        return inTerminal && !e.shiftKey;
      }
      return false;
    },
    [activeTab, captureActiveSelection, themeWelcome, regions.docId, jump.open],
  );

  useGlobalShortcuts(shortcutHandlers, { isDisabled: shortcutsDisabled });

  // Menu bar (Windows/Linux) and native macOS menus: shortcut items run the
  // shortcut's own handler; the rest are menu-only commands.
  const runMenuCommand = useCallback(
    (id: MenuCommandId) => {
      if (themeWelcome) return;
      const handler = shortcutHandlers[id as ShortcutId];
      if (handler) {
        handler(new KeyboardEvent("keydown"));
        return;
      }
      // Edit commands run after the menu hands focus back to the text.
      const afterMenu = (fn: () => void) => setTimeout(fn, 0);
      switch (id) {
        case "workspace.clone":
          setCloneOpen(true);
          break;
        case "embedded.newSketch":
          useFirmwareView.getState().show("new", { kind: "arduino" });
          break;
        case "embedded.newPlatformio":
          useFirmwareView.getState().show("new", { kind: "platformio" });
          break;
        case "git.graph":
          openGitGraphFromContext();
          break;
        case "ai.settings":
          useChatStore.getState().openAiSettings();
          break;
        case "help.shortcuts":
          void openSettingsWindow("shortcuts");
          break;
        case "help.about":
          void openSettingsWindow("about");
          break;
        case "edit.cut":
          afterMenu(() => document.execCommand("cut"));
          break;
        case "edit.copy":
          afterMenu(() => document.execCommand("copy"));
          break;
        case "edit.selectAll":
          afterMenu(() => document.execCommand("selectAll"));
          break;
        case "edit.paste":
          afterMenu(() => {
            void readText().then((text) =>
              document.execCommand("insertText", false, text),
            );
          });
          break;
        case "app.quit":
          // Goes through the same close guard as the window's close button.
          void getCurrentWindow().close();
          break;
      }
    },
    [shortcutHandlers, openGitGraphFromContext, themeWelcome],
  );

  useEffect(() => {
    if (!IS_MAC) return;
    const un = listen<string>("maurf:menu", (e) =>
      runMenuCommand(e.payload as MenuCommandId),
    );
    return () => void un.then((fn) => fn());
  }, [runMenuCommand]);

  const registerTerminalHandle = useCallback(
    (leafId: number, h: TerminalPaneHandle | null) => {
      if (h) terminalRefs.current.set(leafId, h);
      else terminalRefs.current.delete(leafId);
    },
    [],
  );

  const registerEditorHandle = useCallback(
    (id: number, h: EditorPaneHandle | null) => {
      if (h) {
        editorRefs.current.set(id, h);
        const pending = pendingEditorNavigation.current.get(id);
        if (pending != null) {
          pendingEditorNavigation.current.delete(id);
          if (pending.line === undefined) h.focus();
          else h.gotoLine(pending.line, { focus: pending.focus });
        }
      } else {
        editorRefs.current.delete(id);
      }
      if (id === activeId) setActiveEditorHandle(h);
    },
    [activeId],
  );

  const registerPreviewHandle = useCallback(
    (id: number, h: PreviewPaneHandle | null) => {
      if (h) previewRefs.current.set(id, h);
      else previewRefs.current.delete(id);
    },
    [],
  );

  const handlePreviewUrl = useCallback(
    (id: number, url: string) => updateTab(id, { url }),
    [updateTab],
  );

  const authorizedCwds = useRef(new Set<string>());
  const handleTerminalCwd = useCallback(
    (leafId: number, cwd: string) => {
      setLeafCwd(leafId, cwd);
      if (cwd && !authorizedCwds.current.has(cwd)) {
        authorizedCwds.current.add(cwd);
        native.workspaceAuthorize(cwd).catch(() => {
          authorizedCwds.current.delete(cwd);
        });
      }
    },
    [setLeafCwd],
  );

  const handleFocusLeaf = useCallback(
    (tabId: number, leafId: number) => focusPane(tabId, leafId),
    [focusPane],
  );

  const onActivateAgent = activateAgentTarget;

  const onActivateLocalAgent = useCallback(() => {
    openPanel();
    focusInput(null);
  }, [openPanel, focusInput]);

  const handleLeafExit = useCallback(
    (leafId: number, _code: number) => {
      const all = tabsRef.current;
      const tab = all.find(
        (t) => t.kind === "terminal" && hasLeaf(t.paneTree, leafId),
      );
      if (!tab || tab.kind !== "terminal") return;
      // The Run tab keeps a finished run's output on screen.
      if (tab.run && leafIds(tab.paneTree)[0] === leafId) {
        useRunStore.getState().exited(leafId);
        return;
      }
      // A shell's last pane closes its tab; the last terminal of a space
      // leaves a cold one behind and the panel hides (the app keeps running).
      if (leafIds(tab.paneTree).length === 1) closeTab(tab.id);
      else closePaneByLeaf(leafId);
    },
    [closePaneByLeaf, closeTab],
  );

  const handleEditorDirty = useCallback(
    (id: number, dirty: boolean) => updateTab(id, { dirty }),
    [updateTab],
  );


  const handleRenameTab = useCallback(
    (id: number, title: string) => updateTab(id, { customTitle: title.trim() }),
    [updateTab],
  );

  const searchTarget = useMemo<SearchTarget>(() => {
    if (isTerminalTab && activeLeafId !== null && activeSearchAddon)
      return {
        kind: "terminal",
        addon: activeSearchAddon,
        focus: () => terminalRefs.current.get(activeLeafId)?.focus(),
      };
    if (isEditorTab && activeEditorHandle)
      return {
        kind: "editor",
        handle: activeEditorHandle,
        focus: () => activeEditorHandle.focus(),
      };
    if (isGitHistoryTab && gitHistoryHandle)
      return {
        kind: "git-history",
        handle: gitHistoryHandle,
        focus: () => {},
      };
    return null;
  }, [
    isTerminalTab,
    isEditorTab,
    isGitHistoryTab,
    activeLeafId,
    activeSearchAddon,
    activeEditorHandle,
    gitHistoryHandle,
  ]);

  const activeCwd = activeTerminalLeafCwd;

  const handleNewSpace = useCallback(() => {
    const { spaces, create, setActive } = useSpaces.getState();
    const meta = create({
      name: `Space ${spaces.length + 1}`,
      root: activeCwd ?? home ?? null,
      env: workspaceEnv,
    });
    setActiveSpaceForNewTabs(meta.id);
    newTab(activeCwd ?? undefined);
    setActive(meta.id);
    return meta.id;
  }, [activeCwd, home, workspaceEnv, newTab, setActiveSpaceForNewTabs]);

  const handleDeleteSpace = useCallback(
    (id: string) => {
      const closedRoot = useSpaces
        .getState()
        .spaces.find((s) => s.id === id)?.root;
      const nextSpaceId = useSpaces.getState().remove(id);
      if (!nextSpaceId) return;
      // Closing a project stops the apps the agent started inside it.
      if (closedRoot) void native.shellBgKillUnder(closedRoot).catch(() => {});
      const root = useSpaces
        .getState()
        .spaces.find((s) => s.id === nextSpaceId)?.root;
      removeTabsForSpace(id, nextSpaceId, root ?? undefined);
    },
    [removeTabsForSpace],
  );

  const handleMoveTab = useCallback(
    (tabId: number, targetSpaceId: string) => {
      if (moveTabToSpace(tabId, targetSpaceId)) {
        useSpaces.getState().setActive(targetSpaceId);
      }
    },
    [moveTabToSpace],
  );

  const handleReorderTab = useCallback(
    (tabId: number, targetTabId: number, edge: "top" | "bottom") => {
      if (reorderTab(tabId, targetTabId, edge)) {
        const target = tabsRef.current.find((x) => x.id === targetTabId);
        if (target) useSpaces.getState().setActive(target.spaceId);
      }
    },
    [reorderTab],
  );

  const handleNewTabInSpace = useCallback(
    (spaceId: string) => {
      const root = useSpaces
        .getState()
        .spaces.find((s) => s.id === spaceId)?.root;
      newTabInSpace(spaceId, root ?? undefined);
    },
    [newTabInSpace],
  );

  const jumpToTab = useCallback(
    (tabId: number) => {
      const t = tabsRef.current.find((x) => x.id === tabId);
      if (!t) return;
      setActiveId(tabId);
      useSpaces.getState().setActive(t.spaceId);
      setSwitcherOpen(false);
    },
    [setActiveId],
  );

  // A worktree from the jump palette opens in the space it came from, so it
  // runs on that space's host; a recent folder opens like Open Folder.
  const openJumpFolder = useCallback(
    (path: string, spaceId: string | null) => {
      if (!spaceId) return openFolderPath(path);
      setActiveId(newTabInSpace(spaceId, path));
      useSpaces.getState().setActive(spaceId);
    },
    [openFolderPath, newTabInSpace, setActiveId],
  );

  const spaceSwitcher = (
    <SpaceSwitcher
      open={switcherOpen}
      onOpenChange={setSwitcherOpen}
      tabs={tabs}
      onNewSpace={() => void handleNewSpace()}
      onDeleteSpace={handleDeleteSpace}
      onNewTabInSpace={handleNewTabInSpace}
      onJumpTab={jumpToTab}
      onCloseTab={handleClose}
      onMoveTabToSpace={handleMoveTab}
      onReorderTab={handleReorderTab}
      onReorderSpaces={(ids) => useSpaces.getState().reorder(ids)}
    />
  );

  const commandPaletteItems = useMemo(
    () =>
      commandPaletteOpen
        ? createCommandItems({
            tabs,
            activeId,
            searchTarget,
            explorerRoot,
            home,
            openNewTab,
            openNewBlock: openNewBlockTab,
            openNewPrivate: openNewPrivateTab,
            openNewEditor: () => setNewEditorOpen(true),
            openNewPreview: () => openPreviewTab(""),
            openGitGraph: openGitGraphFromContext,
            compareModels: openCompareTab,
            openMissionControl: openMissionTab,
            toggleSourceControl,
            closeActiveTabOrPane: handleCloseTabOrPane,
            splitPaneRight: () => splitActivePaneInActiveTab("row"),
            splitPaneDown: () => splitActivePaneInActiveTab("col"),
            focusSearch: () => searchInlineRef.current?.focus(),
            focusExplorerSearch: () => explorerRef.current?.focusSearch(),
            toggleSidebar,
            toggleHiddenFiles,
            toggleAi: togglePanelAndFocus,
            toggleTerminalPanel,
            askAiSelection: askFromSelection,
            openSettings: () => void openSettingsWindow(),
            openFolder: () => void pickFolder(),
            openFile: () => void pickFile(),
            cloneRepository: () => setCloneOpen(true),
            openKeyboardShortcuts: () => void openSettingsWindow("shortcuts"),
            spaces: useSpaces.getState().spaces,
            activeSpaceId,
            openSpacesOverview: () => setSwitcherOpen(true),
            openJump,
            newSpace: () => void handleNewSpace(),
            switchSpace: (id) => useSpaces.getState().setActive(id),
            runPath: docTab?.kind === "editor" ? docTab.path : null,
            embedded: {
              run: (action) => void runEmbedded(action),
              show: (view) => showEmbeddedTab(view, view !== "output"),
              openSettings: () => void openSettingsWindow("embedded"),
            },
          })
        : [],
    [
      commandPaletteOpen,
      tabs,
      activeId,
      searchTarget,
      explorerRoot,
      home,
      openNewTab,
      openNewBlockTab,
      openNewPrivateTab,
      openPreviewTab,
      openGitGraphFromContext,
      openCompareTab,
      openMissionTab,
      toggleSourceControl,
      handleCloseTabOrPane,
      splitActivePaneInActiveTab,
      toggleSidebar,
      toggleHiddenFiles,
      togglePanelAndFocus,
      toggleTerminalPanel,
      askFromSelection,
      activeSpaceId,
      handleNewSpace,
      docTab,
      runEmbedded,
      showEmbeddedTab,
      openJump,
    ],
  );

  const pendingEditorNavigation = useRef<
    Map<number, { line?: number; focus: boolean }>
  >(new Map());
  const [pendingMarkdownFragment, setPendingMarkdownFragment] = useState<{
    path: string;
    fragment: string;
  } | null>(null);
  const consumePendingMarkdownFragment = useCallback(
    (path: string, fragment: string) => {
      const norm = (p: string) => p.replace(/\\/g, "/");
      setPendingMarkdownFragment((curr) =>
        curr &&
        norm(curr.path) === norm(path) &&
        curr.fragment === fragment
          ? null
          : curr,
      );
    },
    [],
  );
  const openContentHit = useCallback(
    (path: string, line: number) => {
      const id = openFileTab(path, true);
      if (id == null) return;
      const h = editorRefs.current.get(id);
      if (h) h.gotoLine(line);
      else pendingEditorNavigation.current.set(id, { line, focus: true });
    },
    [openFileTab],
  );

  // Each diff tab becomes its file's tab before the approval is sent, so the
  // file stays open whatever the run does next; focus lands on the first.
  const acceptAiDiffs = useCallback(
    (approvalIds: string[]) => {
      let first: number | null = null;
      for (const id of approvalIds) {
        if (isWorkspaceDiff(id)) continue;
        first ??= settleAiDiffTab(id, true);
        respondToApproval(id, true);
      }
      if (first !== null) setActiveId(first);
      track("diff_review", { action: "accept", files: approvalIds.length });
      // Agent workspace files: written into the project first; a refused
      // apply (the file changed since) keeps its diff tab open.
      void acceptWorkspaceDiffs(approvalIds.filter(isWorkspaceDiff));
    },
    [settleAiDiffTab, respondToApproval, setActiveId],
  );
  const rejectAiDiff = useCallback(
    (approvalId: string) => {
      settleAiDiffTab(approvalId, false);
      track("diff_review", { action: "reject", files: 1 });
      if (isWorkspaceDiff(approvalId)) rejectWorkspaceDiff(approvalId);
      else respondToApproval(approvalId, false);
    },
    [settleAiDiffTab, respondToApproval],
  );

  // `target.side` (open to the side) has no host support yet: plain open.
  const openPaletteFile = useCallback(
    (path: string, target: OpenFileTarget) => {
      if (target.line !== undefined) openContentHit(path, target.line);
      else handleOpenFile(path, true);
    },
    [openContentHit, handleOpenFile],
  );

  const openControlFile = useCallback(
    ({
      path,
      line,
      focus,
      spaceId,
    }: {
      path: string;
      line?: number;
      focus: boolean;
      spaceId: string;
    }) => {
      if (focus && useSpaces.getState().activeId !== spaceId) {
        useSpaces.getState().setActive(spaceId);
      }
      const id = openFileTab(path, true, {
        spaceId,
        activate: focus,
      });
      const editor = editorRefs.current.get(id);
      if (line !== undefined) {
        if (editor) editor.gotoLine(line, { focus });
        else pendingEditorNavigation.current.set(id, { line, focus });
      } else if (focus) {
        if (editor) editor.focus();
        else pendingEditorNavigation.current.set(id, { focus: true });
      }
      return id;
    },
    [openFileTab],
  );

  useControlBridge({
    ready: spacesHydrated && launchCwdResolved,
    tabsRef,
    activeTabIdRef: activeIdRef,
    activeSpaceIdRef,
    onOpen: openControlFile,
  });

  useEffect(() => {
    setLspNavigator({ openFile: openContentHit });
    return () => setLspNavigator(null);
  }, [openContentHit]);

  // The project index follows the open folder; a query asks for its docked view.
  const indexRoot = hasOpenFolder(explorerRoot, home, recentFolders)
    ? explorerRoot
    : null;
  useEffect(() => {
    useCodeIntelStore.getState().setRoot(indexRoot);
    useEmbeddedStore.getState().setRoot(indexRoot);
  }, [indexRoot]);
  const referencesReveal = useCodeIntelStore((s) => s.reveal);
  const handledReveal = useRef(referencesReveal);
  useEffect(() => {
    if (referencesReveal === handledReveal.current) return;
    handledReveal.current = referencesReveal;
    openSidebarView("references");
  }, [referencesReveal, openSidebarView]);

  const insertHistoryCommand = useMemo(
    () =>
      isTerminalTab && activeLeafId !== null
        ? (cmd: string) => {
            writeToSession(activeLeafId, cmd);
            terminalRefs.current.get(activeLeafId)?.focus();
          }
        : null,
    [isTerminalTab, activeLeafId],
  );

  useAiLiveBridge({
    setLive,
    activeId,
    tabs,
    explorerRoot,
    launchCwd,
    home,
    openPreviewTab,
    openCompareTab,
    openMissionTab,
    newAgentTab,
    openFileAt: openContentHit,
    terminalRefs,
    editorRefs,
  });

  const shell = (
    <ThemeProvider>
      <TooltipProvider>
        {BenchBridge && (
          <Suspense fallback={null}>
            <BenchBridge
              tabs={tabs}
              activeId={activeId}
              booted={booted}
              setActiveId={setActiveId}
              newTab={newTab}
              newBlockTab={newBlockTab}
              newAgentGroupTab={newAgentGroupTab}
              splitActivePane={splitActivePane}
              closeTab={closeTab}
              readBuffer={(leafId, maxLines) =>
                terminalRefs.current.get(leafId)?.getBuffer(maxLines) ?? null
              }
            />
          </Suspense>
        )}
        <div
          inert={themeWelcome}
          className="relative flex h-full flex-col overflow-hidden bg-frame text-foreground"
        >
          {!zenMode && (
            <Header
              onToggleSidebar={toggleSidebar}
              sidebarOpen={!sidebarCollapsed}
              onTogglePanel={toggleTerminalPanel}
              panelOpen={!regions.panelHidden}
              onToggleAgentPanel={togglePanelAndFocus}
              agentPanelOpen={agentDockOpen}
              onOpenCommandPalette={() => openCommandPalette("commands")}
              onActivateAgent={onActivateAgent}
              onActivateLocalAgent={onActivateLocalAgent}
              menuBar={IS_MAC ? null : <AppMenuBar onCommand={runMenuCommand} />}
              spaceSwitcher={spaceSwitcher}
              leading={
                <>
                  <WorkspaceEnvSelector onSelect={handleWorkspaceChange} />
                  <EmbeddedPill />
                </>
              }
              trailing={<AgentStatusPill onClick={openMini} />}
              searchTarget={searchTarget}
              searchRef={searchInlineRef}
            />
          )}

          <main className="zoom-content flex min-h-0 flex-1 pt-1 pr-1 pb-1">
            <ActivityBar
              activeView={sidebarView}
              sidebarCollapsed={sidebarCollapsed}
              onSelectView={cycleSidebarView}
              onSearchFiles={() => {
                openSidebarView("explorer");
                requestAnimationFrame(() => explorerRef.current?.focusSearch());
              }}
              onOpenGitGraph={openGitGraphFromContext}
              agentPanelOpen={agentDockOpen}
              onToggleAgents={togglePanelAndFocus}
              onOpenSettings={() => void openSettingsWindow()}
              changedCount={sourceControl.changedCount}
              embeddedMode={embeddedMode}
              onOpenEmbedded={() => {
                // Opening the view turns embedded mode on; clicking it again only closes the sidebar.
                if (sidebarCollapsed || sidebarView !== "firmware")
                  useEmbeddedStore.getState().setMode(true);
                cycleSidebarView("firmware");
              }}
            />
            <ResizablePanelGroup
              orientation="horizontal"
              className="min-h-0 flex-1"
              onLayoutChanged={(_, { isUserInteraction }) => {
                const width = sidebarRef.current?.getSize().inPixels ?? 0;
                persistSidebarWidth(width, isUserInteraction);
                agentDock.persistWidth(isUserInteraction);
              }}
            >
              <ResizablePanel
                id="sidebar"
                panelRef={sidebarRef}
                defaultSize={
                  initialSidebarCollapsed
                    ? "0px"
                    : `${sidebarWidthRef.current}px`
                }
                minSize={`${SIDEBAR_MIN_WIDTH}px`}
                maxSize={`${SIDEBAR_MAX_WIDTH}px`}
                collapsible
                collapsedSize={0}
                onResize={(size) => {
                  persistSidebarCollapsed(size.inPixels <= 0);
                }}
              >
                <div className="h-full min-h-0 p-1">
                  <div className="maurf-pane flex h-full min-h-0 flex-col">
                    <div
                      key={sidebarView}
                      className="min-h-0 flex-1 maurf-panel-in"
                    >
                      {sidebarView === "explorer" ? (
                        <FileExplorer
                          ref={explorerRef}
                          rootPath={
                            hasOpenFolder(explorerRoot, home, recentFolders)
                              ? explorerRoot
                              : null
                          }
                          onOpenFolder={pickFolder}
                          onCloneRepository={openCloneDialog}
                          onOpenSingleFile={pickFile}
                          gitStatus={
                            explorerGitDecorations ? sourceControl.status : null
                          }
                          activeFilePath={explorerActiveFilePath}
                          onOpenFile={handleOpenFile}
                          onPathRenamed={handleExplorerPathRenamed}
                          onPathsDeleted={handlePathsDeleted}
                          canReplacePath={canReplaceExplorerPath}
                          onRevealInTerminal={cdInNewTab}
                          onOpenInSourceControl={
                            handleOpenRepositoryInSourceControl
                          }
                          onOpenGitHistory={handleOpenGitHistoryForPath}
                          onAttachToAgent={handleAttachFileToAgent}
                          onRunFile={runFileFromExplorer}
                          pathDropTarget={terminalPathDropTarget}
                          visible={!sidebarCollapsed}
                        />
                      ) : sidebarView === "references" ? (
                        <ReferencesView onOpenFile={openContentHit} />
                      ) : sidebarView === "project" ? (
                        <ProjectView
                          onOpenFile={openContentHit}
                          visible={!sidebarCollapsed}
                        />
                      ) : sidebarView === "firmware" ? (
                        <FirmwareView
                          onOpenProject={openCreatedProject}
                          onRun={(action) => void runEmbedded(action)}
                          onOpenSerial={() => showEmbeddedTab("serial", true)}
                          onOpenPlotter={() => showEmbeddedTab("plotter", true)}
                        />
                      ) : (
                        <SourceControlPanel
                          open
                          sourceControl={sourceControl}
                          onOpenDiff={openGitDiffTab}
                          onOpenGitGraph={openGitGraphFromContext}
                          onOpenFile={handleOpenFile}
                          onNavigateToPath={cdInNewTab}
                          repositoryTarget={sourceControlRepositoryTarget}
                          onFollowRepositoryContext={
                            handleFollowRepositoryContext
                          }
                        />
                      )}
                    </div>

                  </div>
                </div>
              </ResizablePanel>
              <ResizableHandle className="w-0 after:inset-y-1 after:w-0.5 after:rounded-full after:transition-colors after:duration-[var(--dur-fast)] data-[separator=hover]:after:bg-border data-[separator=active]:after:bg-ring/60" />
              <ResizablePanel id="workspace" defaultSize="78%" minSize="30%">
                <div className="h-full min-h-0">
                  <CenterArea
                    tabs={tabs}
                    spaceTabs={spaceTabs}
                    activeId={activeId}
                    regions={regions}
                    onSelect={setActiveId}
                    compact={false}
                    tabBar={{
                      onNew: openNewTab,
                      onNewBlock: openNewBlockTab,
                      onNewPrivate: openNewPrivateTab,
                      onNewPreview: () => openPreviewTab(""),
                      onNewEditor: () => setNewEditorOpen(true),
                      onNewGitGraph: openGitGraphFromContext,
                      onCompare: openCompareTab,
                      onLaunchAgents: launchAgentGroup,
                      onClose: handleClose,
                      onCloseTabsToRight: handleCloseTabsToRight,
                      onCloseOtherTabs: handleCloseOtherTabs,
                      onPin: pinTab,
                      onRename: handleRenameTab,
                      onReorder: reorderTabByGap,
                      onOverrideLanguage: setOverrideLanguage,
                    }}
                    surface={{
                      registerTerminalHandle,
                      onSearchReady: handleSearchReady,
                      onCwd: handleTerminalCwd,
                      onExit: handleLeafExit,
                      onFocusLeaf: handleFocusLeaf,
                      registerEditorHandle,
                      onEditorDirtyChange: handleEditorDirty,
                      onEditorCloseTab: disposeTab,
                      registerPreviewHandle,
                      onPreviewUrlChange: handlePreviewUrl,
                      onAiDiffAccept: acceptAiDiffs,
                      onAiDiffReject: rejectAiDiff,
                      onOpenCommitFile: openCommitFileDiffTab,
                      onGitHistorySearchHandle: setGitHistoryHandle,
                      onSetMarkdownView: setMarkdownView,
                      onOpenFile: handleOpenFile,
                      pendingMarkdownFragment,
                      onConsumePendingMarkdownFragment:
                        consumePendingMarkdownFragment,
                    }}
                    onSplitRight={() => splitActivePaneInActiveTab("row")}
                    onSplitDown={() => splitActivePaneInActiveTab("col")}
                    welcome={
                      <WelcomeScreen
                        onOpenFolder={() => void pickFolder()}
                        onOpenFile={() => void pickFile()}
                        onClone={() => setCloneOpen(true)}
                        onNewSketch={() =>
                          useFirmwareView
                            .getState()
                            .show("new", { kind: "arduino" })
                        }
                        onNewPlatformio={() =>
                          useFirmwareView
                            .getState()
                            .show("new", { kind: "platformio" })
                        }
                        onOpenExample={() =>
                          useFirmwareView.getState().show("examples")
                        }
                        recent={[
                          ...new Set([
                            ...recentFolders,
                            ...useSpaces
                              .getState()
                              .spaces.map((sp) => sp.root)
                              .filter((r): r is string => !!r),
                          ]),
                        ].slice(0, 8)}
                        onOpenRecent={openFolderPath}
                        home={home}
                      />
                    }
                    docToolbar={
                      <EmbeddedToolbar
                        file={docTab?.kind === "editor" ? docTab.path : null}
                        onRunFile={(path) =>
                          void useRunStore.getState().runFile(path)
                        }
                        onRun={(action) => void runEmbedded(action)}
                        onOpenOutput={() => showEmbeddedTab("output", true)}
                        onOpenSerial={() => showEmbeddedTab("serial", true)}
                        onOpenPlotter={() => showEmbeddedTab("plotter", true)}
                      />
                    }
                    docStripEnd={
                      docPath ? (
                        <>
                          <LspStatusPill filePath={docPath} />
                          <IndexStatusPill />
                          <DiagnosticsBadge filePath={docPath} />
                          <RunButton
                            path={docTab?.kind === "editor" ? docTab.path : null}
                          />
                        </>
                      ) : null
                    }
                    termStripEnd={
                      <>
                        {termTab?.kind === "terminal" && termTab.private ? (
                          <PrivatePill />
                        ) : null}
                        {/* Output and the serial tabs have no shell directory. */}
                        {termTab?.kind === "embedded" ? null : (
                          <CwdBreadcrumb
                            cwd={
                              regions.activeRegion === "terminals"
                                ? activeCwd
                                : termTab?.kind === "terminal"
                                  ? (termTab.cwd ?? null)
                                  : null
                            }
                            filePath={null}
                            home={home}
                            onCd={sendCd}
                          />
                        )}
                      </>
                    }
                    footer={
                      <WorkspaceInputBar
                        isBlockTab={isBlockTab}
                        isTerminalTab={isTerminalTab}
                        activeLeafId={activeLeafId}
                        cwd={activeCwd}
                        home={home}
                        hasComposer={hasComposer}
                      />
                    }
                  />
                </div>
              </ResizablePanel>
              <ResizableHandle
                disabled={!agentDockOpen}
                className="w-0 after:inset-y-1 after:w-0.5 after:rounded-full after:transition-colors after:duration-[var(--dur-fast)] data-[separator=hover]:after:bg-border data-[separator=active]:after:bg-ring/60"
              />
              <ResizablePanel
                id="agent"
                panelRef={agentDock.dockRef}
                defaultSize={agentDock.defaultSize}
                minSize={`${AGENT_PANEL_MIN_WIDTH}px`}
                maxSize={`${AGENT_PANEL_MAX_WIDTH}px`}
                collapsible
                collapsedSize={0}
              >
                <aside aria-label="Agent panel" className="h-full min-h-0 p-1">
                  <div className="maurf-pane h-full min-h-0">
                    {agentDockOpen ? <AiAgentDock hasComposer={hasComposer} /> : null}
                  </div>
                </aside>
              </ResizablePanel>
            </ResizablePanelGroup>
          </main>


          <WindowVibrancyBridge />
          {IS_MAC ? <LivePageResizeBridge /> : null}
          <WindowActivityBridge
            bindFocus={bindTerminalWindowFocus}
            subscribePresentation={subscribeWindowPresentation}
          />

          <AgentNotificationsBridge
            tabs={tabs}
            activeId={activeId}
            onActivate={onActivateAgent}
          />
          <Toaster position="bottom-right" />

          {hasComposer ? (
            <>
              <AgentRunBridge
                openAiDiffTab={openAiDiffTab}
                settleAiDiffTab={settleAiDiffTab}
                openFileTab={openFileTab}
              />
              <LocalAgentNotificationsBridge />
            </>
          ) : null}

          {hasComposer && miniPresence.mounted ? (
            <AiMiniWindow state={miniPresence.state} />
          ) : null}
          {askPresence.mounted ? (
            <SelectionAskAi
              state={askPresence.state}
              x={askPopup?.x ?? 0}
              y={askPopup?.y ?? 0}
              onAsk={onAskFromSelection}
              onDismiss={() => setAskPopup(null)}
            />
          ) : null}

          {switcherState && (
            <TabSwitcherHud tabs={spaceTabs} state={switcherState} />
          )}

          <CommandPalette
            open={commandPaletteOpen}
            onOpenChange={setCommandPaletteOpen}
            initialMode={paletteInitialMode}
            commandItems={commandPaletteItems}
            workspaceRoot={explorerRoot}
            onOpenContentHit={openContentHit}
            onOpenFile={openPaletteFile}
            insertCommand={insertHistoryCommand}
          />

          {jump.used ? (
            <Suspense fallback={null}>
              <JumpPalette
                open={jump.open}
                onOpenChange={(open) => setJump((j) => ({ ...j, open }))}
                tabs={tabs}
                activeTabId={activeId}
                lastActive={lastActiveRef.current}
                recentFolders={recentFolders}
                home={home}
                jumpToTab={jumpToTab}
                openSpace={(id) => useSpaces.getState().setActive(id)}
                openFolder={openJumpFolder}
              />
            </Suspense>
          ) : null}

          <NewEditorDialog
            open={newEditorOpen}
            onOpenChange={setNewEditorOpen}
            rootPath={explorerRoot ?? home}
            onCreated={(path) => openFileTab(path)}
          />

          <CloneDialog
            open={cloneOpen}
            onOpenChange={setCloneOpen}
            defaultParent={home}
            onCloned={openFolderPath}
          />

          <UpdateNotice tabsRef={tabsRef} />
          <UsageDataNotice />

          <CloseDialogs
            tabs={tabs}
            pendingCloseTab={pendingCloseTab}
            onCancelClose={cancelClose}
            onConfirmClose={confirmClose}
            pendingTerminalCloseTab={pendingTerminalCloseTab}
            onCancelTerminalClose={cancelTerminalClose}
            onConfirmTerminalClose={confirmTerminalClose}
            pendingDeleteTabs={pendingDeleteTabs}
            onCancelDeleteClose={cancelDeleteClose}
            onConfirmDeleteClose={confirmDeleteClose}
            pendingCloseMany={pendingCloseMany}
            closeManyConfirming={closeManyConfirming}
            onCancelCloseMany={cancelCloseMany}
            onConfirmCloseMany={confirmCloseMany}
            pendingAppClose={pendingAppClose}
            onCancelAppClose={cancelAppClose}
            onConfirmAppClose={confirmAppClose}
          />
        </div>
        {themeWelcome ? (
          <Suspense fallback={<div className="fixed inset-0 z-50 bg-frame" />}>
            <ThemeWelcome onDone={() => setThemeWelcome(false)} />
          </Suspense>
        ) : null}
      </TooltipProvider>
    </ThemeProvider>
  );

  return <AiComposerProvider>{shell}</AiComposerProvider>;
}
