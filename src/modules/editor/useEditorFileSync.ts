import { IS_WINDOWS } from "@/lib/platform";
import {
  listenFsChanged,
  parentDir,
  watchAdd,
  watchRemove,
} from "@/modules/explorer/lib/watch";
import type { Tab } from "@/modules/tabs";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { type RefObject, useEffect, useRef } from "react";
import { toast } from "sonner";
import type { EditorPaneHandle } from "./EditorPane";

type Params = {
  tabs: Tab[];
  tabsRef: RefObject<Tab[]>;
  editorRefs: RefObject<Map<number, EditorPaneHandle>>;
};

/**
 * Keeps open editor tabs in sync with on-disk changes: reloads on applied AI
 * diffs, external writes, and fs-watch events, and maintains the watch set for
 * the directories of open editor files.
 */
export function useEditorFileSync({ tabs, tabsRef, editorRefs }: Params) {
  // In-app writes (accepted AI edits, plan apply) refresh open editors here.
  // A buffer with unsaved edits is never replaced silently: the user chooses.
  useEffect(() => {
    type FileWrittenPayload = { path: string; source?: string };
    const unlistenPromise =
      getCurrentWebviewWindow().listen<FileWrittenPayload>(
        "fs:file-written",
        (event) => {
          if (event.payload.source === "editor") return;
          const normalizedPath = event.payload.path.replace(/\\/g, "/");
          const currentTabs = tabsRef.current;
          for (const t of currentTabs) {
            if (t.kind !== "editor") continue;
            if (t.path.replace(/\\/g, "/") !== normalizedPath) continue;
            if (editorRefs.current.get(t.id)?.reload() !== false) continue;
            toast.warning("File changed on disk", {
              id: `reload-conflict:${normalizedPath}`,
              description: `${t.title} has unsaved edits, so the new version was not loaded. Reload drops your edits; keeping them means saving will ask before overwriting.`,
              duration: Number.POSITIVE_INFINITY,
              action: {
                label: "Reload",
                onClick: () => editorRefs.current.get(t.id)?.reload(true),
              },
              cancel: { label: "Keep mine", onClick: () => {} },
            });
          }
        },
      );
    return () => {
      void unlistenPromise.then((un) => un());
    };
  }, [tabsRef, editorRefs]);

  const editorWatchRef = useRef<Set<string>>(new Set());
  const editorFilesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const windowsPaths = IS_WINDOWS && currentWorkspaceEnv().kind === "local";
    const wantDirs = new Set<string>();
    const wantFiles = new Set<string>();
    for (const t of tabs) {
      if (t.kind !== "editor") continue;
      wantDirs.add(parentDir(t.path, windowsPaths));
      wantFiles.add(t.path);
    }
    const prevDirs = editorWatchRef.current;
    const prevFiles = editorFilesRef.current;
    watchAdd(
      [...wantDirs].filter((d) => !prevDirs.has(d)),
      [...wantFiles].filter((f) => !prevFiles.has(f)),
    );
    watchRemove(
      [...prevDirs].filter((d) => !wantDirs.has(d)),
      [...prevFiles].filter((f) => !wantFiles.has(f)),
    );
    editorWatchRef.current = wantDirs;
    editorFilesRef.current = wantFiles;
  }, [tabs]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listenFsChanged((paths) => {
      const changed = new Set(paths.map((p) => p.replace(/\\/g, "/")));
      for (const t of tabsRef.current) {
        if (t.kind !== "editor") continue;
        if (changed.has(t.path.replace(/\\/g, "/"))) {
          editorRefs.current.get(t.id)?.reload();
        }
      }
    }).then((un) => {
      if (alive) unlisten = un;
      else un();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [tabsRef, editorRefs]);
}
