import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SHORTCUTS } from "@/modules/shortcuts";
import { APP_MENUS, MAC_NATIVE_ONLY } from "./appMenu";

// The macOS menus are built natively from this Rust table.
const rust = readFileSync(
  new URL("../../../src-tauri/src/modules/app_menu_items.rs", import.meta.url),
  "utf8",
);

function rustMenu(title: string): [string, string][] {
  const block =
    title === "Edit"
      ? rust.slice(rust.indexOf("= &[", rust.indexOf("pub const EDIT_EXTRAS")) + 4)
      : rust.slice(rust.indexOf(`"${title}",\n        &[`));
  const body = block.slice(0, block.indexOf("]"));
  return [...body.matchAll(/\("([\w.]+)", "([^"]+)"\)/g)].map((m) => [m[1], m[2]]);
}

describe("application menu", () => {
  it("matches the native macOS menus item for item", () => {
    for (const menu of APP_MENUS) {
      const ts = menu.items
        .filter((i) => i !== "separator" && !MAC_NATIVE_ONLY.has(i.id))
        .map((i) => (i === "separator" ? ["", ""] : [i.id, i.label]));
      expect(rustMenu(menu.label), menu.label).toEqual(ts);
    }
  });

  it("only uses known shortcuts or menu-only commands", () => {
    const shortcutIds = new Set<string>(SHORTCUTS.map((s) => s.id));
    const extra = /^(workspace\.clone|embedded\.(newSketch|newPlatformio)|git\.graph|ai\.settings|help\.(shortcuts|about)|edit\.(cut|copy|paste|selectAll)|app\.quit)$/;
    for (const menu of APP_MENUS)
      for (const item of menu.items)
        if (item !== "separator")
          expect(shortcutIds.has(item.id) || extra.test(item.id), item.id).toBe(true);
  });
});
