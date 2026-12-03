import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger,
} from "@/components/ui/menubar";
import { MaurfLogo } from "@/components/MaurfLogo";
import { SHORTCUTS, type ShortcutId, useShortcutLabel } from "@/modules/shortcuts";
import { useRef } from "react";
import { APP_MENUS, type MenuCommandId, type MenuItem } from "../lib/appMenu";

const keyOf = (item: MenuItem | undefined) =>
  item === undefined || item === "separator" ? "start" : item.id;

const SHORTCUT_IDS = new Set<string>(SHORTCUTS.map((s) => s.id));

/** Windows / Linux: the Maurf mark and a VS Code style menu bar. */
export function AppMenuBar({ onCommand }: { onCommand: (id: MenuCommandId) => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  // Menus take focus; give it back to the editor or input that had it, so
  // Edit commands (cut, copy, paste) act on the user's text.
  const prevFocus = useRef<HTMLElement | null>(null);
  const remember = () => {
    const a = document.activeElement;
    if (a instanceof HTMLElement && !rootRef.current?.contains(a)) prevFocus.current = a;
  };
  return (
    <div
      ref={rootRef}
      className="flex shrink-0 items-center gap-1"
      onPointerDownCapture={remember}
      onKeyDownCapture={remember}
    >
      <MaurfLogo alt="Maurf" className="ml-1 size-5 rounded-[5px]" />
      <Menubar className="h-7 gap-0 border-none bg-transparent p-0 shadow-none">
        {APP_MENUS.map((menu) => (
          <MenubarMenu key={menu.label}>
            <MenubarTrigger className="h-7 px-2 text-[12.5px] font-normal text-muted-foreground data-[state=open]:text-foreground">
              {menu.label}
            </MenubarTrigger>
            <MenubarContent
              className="min-w-60"
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                prevFocus.current?.focus();
              }}
            >
              {menu.items.map((item, i) =>
                item === "separator" ? (
                  <MenubarSeparator key={`sep-after-${keyOf(menu.items[i - 1])}`} />
                ) : (
                  <MenubarItem key={item.id} onSelect={() => onCommand(item.id)}>
                    {item.label}
                    {SHORTCUT_IDS.has(item.id) ? (
                      <ItemShortcut id={item.id as ShortcutId} />
                    ) : null}
                  </MenubarItem>
                ),
              )}
            </MenubarContent>
          </MenubarMenu>
        ))}
      </Menubar>
    </div>
  );
}

function ItemShortcut({ id }: { id: ShortcutId }) {
  const keys = useShortcutLabel(id);
  return keys ? <MenubarShortcut>{keys}</MenubarShortcut> : null;
}
