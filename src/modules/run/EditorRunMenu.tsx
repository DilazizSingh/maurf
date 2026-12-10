import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useEmbeddedStore } from "@/modules/embedded/store";
import { useShortcutHint } from "@/modules/shortcuts/lib/useShortcutLabel";
import { type ReactNode, useRef } from "react";
import { runHiddenFor } from "./hidden";
import { useRunStore } from "./store";

type EditAction = "cut" | "copy" | "paste" | "selectAll";

const ITEM = "rounded-xl px-2.5 py-1.5 text-xs gap-2";

/**
 * The editor's right-click menu for a file Run File can run: Run items plus
 * the edit items the webview's own menu had. Other files keep that menu.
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
  const runHint = useShortcutHint("run.file");
  const enabled = !!check?.runnable && !hidden;
  const store = useRunStore.getState();
  const argsAfterClose = useRef(false);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={!enabled}>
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
