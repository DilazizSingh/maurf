import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { isFirmwareFile, useEmbeddedRun } from "@/modules/embedded/runStore";
import { useEmbeddedStore } from "@/modules/embedded/store";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { useShortcutHint } from "@/modules/shortcuts/lib/useShortcutLabel";
import { type ReactNode, useRef } from "react";
import { runHiddenFor } from "./hidden";
import { useRunStore } from "./store";

type EditAction = "cut" | "copy" | "paste" | "selectAll";

const ITEM = "rounded-xl px-2.5 py-1.5 text-xs gap-2";

/**
 * The editor's right-click menu for a file Run File can run, or one the
 * firmware toolbar can build (.ino, .c, .cpp): Run, Verify and Upload items
 * plus the edit items the webview's own menu had. Other files keep that menu.
 */
export function EditorRunMenu({
  path,
  onEdit,
  children,
}: {
  path: string;
  onEdit: (action: EditAction) => void;
  children: ReactNode;
}) {
  const check = useRunStore((s) => (s.path === path ? s.check : null));
  const running = useRunStore((s) => s.running !== null);
  const hidden = useEmbeddedStore((s) => runHiddenFor(path, s.project));
  const toolbarOn = usePreferencesStore((s) => s.embeddedToolbar);
  const firmwareProject = useEmbeddedStore((s) => !!s.project);
  const building = useEmbeddedRun((s) => s.job !== null);
  const runHint = useShortcutHint("run.file");
  const verifyHint = useShortcutHint("embedded.verify");
  const uploadHint = useShortcutHint("embedded.upload");
  const runnable = !!check?.runnable && !hidden;
  const boardItems = isFirmwareFile(path) && (toolbarOn || firmwareProject);
  const store = useRunStore.getState();
  const argsAfterClose = useRef(false);
  const build = (action: "verify" | "upload") =>
    useEmbeddedRun.getState().host?.runFor(path, action);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={!runnable && !boardItems}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="min-w-52 rounded-2xl p-1"
        onCloseAutoFocus={(e) => {
          if (!argsAfterClose.current) return;
          e.preventDefault();
          argsAfterClose.current = false;
          requestAnimationFrame(() => store.openArgs(path));
        }}
      >
        {runnable ? (
          <>
            <ContextMenuItem
              className={ITEM}
              onSelect={() => void store.runFile(path)}
            >
              {check?.browser ? "Open in Browser" : "Run File"}
              <ContextMenuShortcut>{runHint}</ContextMenuShortcut>
            </ContextMenuItem>
            {check?.browser ? null : (
              <ContextMenuItem
                className={ITEM}
                onSelect={() => {
                  argsAfterClose.current = true;
                }}
              >
                Run File with Arguments…
              </ContextMenuItem>
            )}
            {running ? (
              <ContextMenuItem
                className={ITEM}
                variant="destructive"
                onSelect={() => store.stop()}
              >
                Stop
              </ContextMenuItem>
            ) : null}
          </>
        ) : null}
        {boardItems ? (
          <>
            {runnable ? <ContextMenuSeparator /> : null}
            <ContextMenuItem
              className={ITEM}
              disabled={building}
              onSelect={() => build("verify")}
            >
              Verify
              <ContextMenuShortcut>{verifyHint}</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem
              className={ITEM}
              disabled={building}
              onSelect={() => build("upload")}
            >
              Upload to Board
              <ContextMenuShortcut>{uploadHint}</ContextMenuShortcut>
            </ContextMenuItem>
          </>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem className={ITEM} onSelect={() => onEdit("cut")}>
          Cut
        </ContextMenuItem>
        <ContextMenuItem className={ITEM} onSelect={() => onEdit("copy")}>
          Copy
        </ContextMenuItem>
        <ContextMenuItem className={ITEM} onSelect={() => onEdit("paste")}>
          Paste
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem className={ITEM} onSelect={() => onEdit("selectAll")}>
          Select All
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
