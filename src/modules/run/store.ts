import { openExternalUrl } from "@/lib/external-link";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import {
  ptyIdForLeaf,
  respawnLeaf,
  setRunLaunch,
  whenSessionReady,
  writeLocalToLeaf,
} from "@/modules/terminal";
import { toast } from "sonner";
import { create } from "zustand";
import { type Prepared, type RunCheck, runNative } from "./native";

/** What the app lends Run File: its editors and its Run terminal tab. */
export type RunHost = {
  /** Saves the file's editor when it has unsaved changes. */
  save: (path: string) => Promise<void>;
  /** Shows the space's Run tab; the panel opens. */
  openTerminal: (cwd: string) => {
    leafId: number;
    fresh: boolean;
    /** Gives focus back to the editor the run started from. */
    refocus: () => void;
  };
};

type Running = {
  token: number;
  leafId: number;
  label: string;
  startedAt: number;
  stopping: boolean;
};

type State = {
  /** The editor file the Run button is for. */
  path: string | null;
  check: RunCheck | null;
  running: Running | null;
  /** The file whose inline arguments field is open. */
  argsFor: string | null;
  /** Extensions with a run command (built in or configured), lowercase. */
  exts: ReadonlySet<string>;
  host: RunHost | null;
  setHost: (host: RunHost | null) => void;
  refresh: (path: string | null) => void;
  runFile: (path: string, args?: string, confirmed?: boolean) => Promise<void>;
  runProject: (confirmed?: boolean) => Promise<void>;
  stop: () => void;
  /** The Run terminal's program ended. */
  exited: (leafId: number) => void;
  openArgs: (path: string) => void;
  closeArgs: () => void;
};

let checkSeq = 0;
let runSeq = 0;
let listening = false;

/** Whether the explorer offers Run File for a file name. */
export function runnableName(name: string, exts: ReadonlySet<string>): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && exts.has(name.slice(dot + 1).toLowerCase());
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

export const configureRunCommands = () => void openSettingsWindow("run");

export const useRunStore = create<State>((set, get) => {
  /** A run still going: restart it, or ask first when the setting says so. */
  const mayStart = (
    check: RunCheck | null,
    confirmed: boolean,
    again: () => void,
  ): boolean => {
    const running = get().running;
    if (!running || confirmed || check?.whenRunning !== "ask") return true;
    toast("A run is still going", {
      description: running.label,
      action: { label: "Stop and run again", onClick: again },
    });
    return false;
  };

  const launch = async (prepared: Prepared, label: string) => {
    const host = get().host;
    if (prepared.kind === "opened" || !host) return;
    if (prepared.kind === "problem") {
      const url = prepared.url;
      toast.error(prepared.message, {
        duration: 10_000,
        action: url
          ? { label: "Download", onClick: () => void openExternalUrl(url) }
          : { label: "Settings", onClick: configureRunCommands },
        cancel: url
          ? { label: "Settings", onClick: configureRunCommands }
          : undefined,
      });
      return;
    }
    const { leafId, fresh, refocus } = host.openTerminal(prepared.cwd);
    setRunLaunch(leafId, prepared.id);
    const token = ++runSeq;
    set({
      running: { token, leafId, label, startedAt: Date.now(), stopping: false },
    });
    // A fresh tab starts the run when it mounts; a reused one restarts in place.
    const respawned =
      !fresh && (await respawnLeaf(leafId, prepared.cwd).catch(() => false));
    if (!respawned) await whenSessionReady(leafId, 15_000).catch(() => {});
    // As in VS Code the editor keeps focus, so Run again works; a click in
    // the terminal types input.
    if (get().running?.token === token) refocus();
    if (get().running?.token === token && ptyIdForLeaf(leafId) === null)
      set({ running: null });
  };

  const loadExts = () =>
    void runNative
      .settings()
      .then((view) => {
        const exts = new Set<string>(view.builtins.map((b) => b.id));
        for (const ext of Object.keys(view.settings.commands)) exts.add(ext);
        for (const ext of Object.keys(view.project?.overrides.commands ?? {}))
          exts.add(ext);
        set({ exts });
      })
      .catch(() => {});

  const listen = () => {
    if (listening) return;
    listening = true;
    void runNative
      .onSettings(() => {
        get().refresh(get().path);
        loadExts();
      })
      .catch(() => {
        listening = false;
      });
  };

  return {
    path: null,
    check: null,
    running: null,
    argsFor: null,
    exts: new Set(),
    host: null,
    setHost: (host) => {
      set({ host });
      if (!host) return;
      listen();
      loadExts();
    },
    refresh: (path) => {
      listen();
      const seq = ++checkSeq;
      if (path !== get().path) set({ path, check: null });
      if (!path) return;
      void runNative
        .check(path)
        .then((check) => {
          if (seq === checkSeq) set({ check });
        })
        .catch(() => {
          if (seq === checkSeq) set({ check: null });
        });
    },
    runFile: async (path, args, confirmed = false) => {
      const host = get().host;
      if (!host) return;
      let check: RunCheck;
      try {
        check = await runNative.check(path);
      } catch (e) {
        toast.error("Run File", { description: String(e) });
        return;
      }
      if (!check.runnable) {
        toast("This file has no run command", {
          action: { label: "Configure", onClick: configureRunCommands },
        });
        return;
      }
      if (
        !mayStart(check, confirmed, () => void get().runFile(path, args, true))
      )
        return;
      if (check.saveFirst) await host.save(path);
      let prepared: Prepared;
      try {
        prepared = await runNative.prepare(path, args);
      } catch (e) {
        toast.error("Run File", { description: String(e) });
        return;
      }
      if (args !== undefined) get().refresh(get().path);
      await launch(prepared, basename(path));
    },
    runProject: async (confirmed = false) => {
      if (!get().host) return;
      if (!mayStart(get().check, confirmed, () => void get().runProject(true)))
        return;
      try {
        await launch(
          await runNative.prepareProject(),
          get().check?.project ?? "Project",
        );
      } catch (e) {
        toast.error("Run Project", { description: String(e) });
      }
    },
    stop: () => {
      const running = get().running;
      if (!running) return;
      set({ running: { ...running, stopping: true } });
      void runNative
        .stop(running.leafId)
        .catch(() => false)
        .then((killed) => {
          if (!killed && get().running?.token === running.token)
            set({ running: null });
        });
    },
    exited: (leafId) => {
      const running = get().running;
      if (!running || running.leafId !== leafId) return;
      if (running.stopping) {
        const after = formatDuration(Date.now() - running.startedAt);
        writeLocalToLeaf(
          leafId,
          `\r\n\x1b[2mStopped after ${after}\x1b[0m\r\n`,
        );
      }
      set({ running: null });
    },
    openArgs: (path) => set({ argsFor: path }),
    closeArgs: () => set({ argsFor: null }),
  };
});
