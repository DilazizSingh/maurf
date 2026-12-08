import { type RefObject, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useManagedAgentsStore } from "@/modules/agents/store/managedAgentsStore";
import {
  findLeafCwd,
  type TerminalPaneHandle,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal";
import type { EditorPaneHandle } from "@/modules/editor";
import type { Tab } from "@/modules/tabs";
import type { Live } from "../store/chatStore";
import { useAgentsStore } from "../store/agentsStore";
import { loadProject } from "./teamSetup";
import { redactSensitive } from "./redact";

type TuiWaitResult = "ready" | "gone" | "timeout";

async function waitForClaudeTuiReady(
  readBuf: () => string | null,
  timeoutMs = 8000,
): Promise<TuiWaitResult> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const buf = readBuf();
    if (buf === null) return "gone";
    if (buf.includes("shortcuts") || buf.includes("? for")) return "ready";
    await new Promise((r) => setTimeout(r, 120));
  }
  return "timeout";
}

type Params = {
  setLive: (live: Live) => void;
  activeId: number;
  tabs: Tab[];
  explorerRoot: string | null;
  launchCwd: string | null;
  home: string | null;
  openPreviewTab: (url: string) => void;
  openCompareTab: () => void;
  openMissionTab: () => void;
  openFileAt: (path: string, line: number) => void;
  newAgentTab: (
    cwd: string | undefined,
    title: string,
  ) => { tabId: number; leafId: number };
  terminalRefs: RefObject<Map<number, TerminalPaneHandle>>;
  editorRefs: RefObject<Map<number, EditorPaneHandle>>;
};

/**
 * Publishes the live workspace context (cwd, terminal buffer, active file,
 * managed-agent spawning, ...) into the chat store so AI tools can read and
 * act on the foreground state.
 *
 * The live object's getters read the latest state through a ref, so the bridge
 * is published once instead of re-running on every tab/cwd change — cwd updates
 * arrive from terminal OSC on shell output and would otherwise churn constantly.
 */
export function useAiLiveBridge(params: Params) {
  const { setLive, terminalRefs, editorRefs } = params;
  // A project's own agents (.maurf/agents) come and go with it.
  useEffect(() => {
    void useAgentsStore.getState().reloadRoles(params.explorerRoot);
    // ...and so do its instructions and model config (team.rs).
    void loadProject(params.explorerRoot);
  }, [params.explorerRoot]);
  const ref = useRef(params);
  // A Compare tab asks about what was on screen before it.
  const comparing = params.tabs.some(
    (t) => t.id === params.activeId && t.kind === "compare",
  );
  ref.current = comparing
    ? { ...params, activeId: ref.current.activeId }
    : params;

  useEffect(() => {
    const findCwd = () => {
      const { activeId, tabs, explorerRoot, launchCwd, home } = ref.current;
      const active = tabs.find((x) => x.id === activeId);
      if (active?.kind === "terminal") {
        return (
          findLeafCwd(active.paneTree, active.activeLeafId) ??
          active.cwd ??
          null
        );
      }
      for (let i = tabs.length - 1; i >= 0; i--) {
        const t = tabs[i];
        if (t.kind !== "terminal") continue;
        const cwd = findLeafCwd(t.paneTree, t.activeLeafId) ?? t.cwd;
        if (cwd) return cwd;
      }
      return explorerRoot ?? launchCwd ?? home ?? null;
    };

    setLive({
      getCwd: findCwd,
      getTerminalContext: () => {
        const { activeId, tabs } = ref.current;
        const t = tabs.find((x) => x.id === activeId);
        if (t?.kind !== "terminal") return null;
        if (t.private) return null;
        const buf = terminalRefs.current.get(t.activeLeafId)?.getBuffer(300);
        return buf ? redactSensitive(buf) : null;
      },
      isActiveTerminalPrivate: () => {
        const { activeId, tabs } = ref.current;
        const t = tabs.find((x) => x.id === activeId);
        return t?.kind === "terminal" && t.private === true;
      },
      injectIntoActivePty: (text) => {
        const { activeId, tabs } = ref.current;
        const t = tabs.find((x) => x.id === activeId);
        if (t?.kind !== "terminal") return false;
        const term = terminalRefs.current.get(t.activeLeafId);
        if (!term) return false;
        term.write(text);
        term.focus();
        return true;
      },
      getWorkspaceRoot: () => {
        const { explorerRoot, launchCwd, home } = ref.current;
        return explorerRoot ?? launchCwd ?? home ?? null;
      },
      getActiveFile: () => {
        const { activeId, tabs } = ref.current;
        const t = tabs.find((x) => x.id === activeId);
        return t?.kind === "editor" ? t.path : null;
      },
      getContextSignals: () => {
        const { activeId, tabs } = ref.current;
        const files = tabs.filter((t) => t.kind === "editor" || t.kind === "markdown");
        const active = files.find((t) => t.id === activeId)?.path ?? null;
        const lines = active ? editorRefs.current.get(activeId)?.getSelectedLines() : null;
        // The active terminal, else the last one; private ones are never read.
        const terminal =
          tabs.find((t) => t.id === activeId && t.kind === "terminal") ??
          tabs.filter((t) => t.kind === "terminal" && !t.private).pop();
        const buffer =
          terminal?.kind === "terminal" && !terminal.private
            ? terminalRefs.current.get(terminal.activeLeafId)?.getBuffer(300)
            : null;
        return {
          active,
          open: files.map((t) => t.path).slice(-20),
          selection: active && lines ? { path: active, ...lines } : null,
          terminal: buffer ? redactSensitive(buffer) : null,
          cwd: findCwd(),
        };
      },
      openPreview: (url: string) => {
        ref.current.openPreviewTab(url);
        return true;
      },
      openCompare: () => ref.current.openCompareTab(),
      openMission: () => ref.current.openMissionTab(),
      spawnManagedAgent: (prompt: string, sessionId: string) => {
        const trimmed = prompt.trim();
        if (!trimmed) return null;
        const oneLine = trimmed.replace(/\s*\r?\n\s*/g, " ");
        const cwd = findCwd();
        const short =
          oneLine.length > 32 ? `${oneLine.slice(0, 32)}…` : oneLine;
        const { tabId, leafId } = ref.current.newAgentTab(
          cwd ?? undefined,
          `claude · ${short}`,
        );
        useManagedAgentsStore
          .getState()
          .register({ leafId, tabId, sessionId, task: oneLine, cwd });
        const hooksReady = invoke("agent_enable_hooks", { agent: "claude" }).catch(
          () => {},
        );
        void (async () => {
          await Promise.all([whenSessionReady(leafId), hooksReady]);
          if (!writeToSession(leafId, "claude\r")) {
            useManagedAgentsStore.getState().remove(leafId);
            return;
          }
          const readBuf = () => {
            const term = terminalRefs.current.get(leafId);
            return term ? term.getBuffer(120) : null;
          };
          const result = await waitForClaudeTuiReady(readBuf);
          if (result !== "ready") {
            if (result === "timeout") {
              console.warn(
                "[maurf] Claude TUI did not appear in time; aborting prompt send",
              );
            }
            useManagedAgentsStore.getState().remove(leafId);
            return;
          }
          if (!writeToSession(leafId, `\x1b[200~${trimmed}\x1b[201~`)) {
            useManagedAgentsStore.getState().remove(leafId);
            return;
          }
          setTimeout(() => writeToSession(leafId, "\r"), 120);
          useManagedAgentsStore.getState().setPhase(leafId, "working");
        })();
        return { tabId, leafId };
      },
      readLeafBuffer: (leafId: number) => {
        const buf = terminalRefs.current.get(leafId)?.getBuffer(300);
        return buf ? redactSensitive(buf) : null;
      },
      openFileAt: (path, line) => ref.current.openFileAt(path, line),
      openTerminalWith: (cwd, title, command) => {
        const { leafId } = ref.current.newAgentTab(
          cwd ?? findCwd() ?? undefined,
          title,
        );
        void whenSessionReady(leafId).then(() =>
          writeToSession(leafId, `${command}\r`),
        );
        return true;
      },
    });
  }, [setLive, terminalRefs, editorRefs]);
}
