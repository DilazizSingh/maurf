import type { Extension } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { getLspNavigator } from "@/modules/lsp/lib/navigator";
import { INDEXED_FILE } from "./native";
import { useCodeIntelStore } from "./store";

function wordAt(view: EditorView, pos: number): string | null {
  const range = view.state.wordAt(pos);
  return range ? view.state.sliceDoc(range.from, range.to) : null;
}

function anchorAt(view: EditorView, path: string, pos: number) {
  return { path, line: view.state.doc.lineAt(pos).number };
}

/**
 * Go to definition through the project index. One match opens it; several
 * fill the docked references view. False when the index knows none.
 */
export async function indexDefinition(
  view: EditorView,
  path: string,
  pos: number,
): Promise<boolean> {
  const symbol = wordAt(view, pos);
  if (!symbol) return false;
  const store = useCodeIntelStore.getState();
  const result = await store.run({
    mode: "definition",
    symbol,
    anchor: anchorAt(view, path, pos),
    reveal: false,
  });
  const hits =
    result?.groups.flatMap((g) => g.hits.map((h) => ({ path: g.path, line: h.line }))) ?? [];
  if (hits.length === 0) return false;
  if (hits.length === 1) getLspNavigator()?.openFile(hits[0].path, hits[0].line);
  else store.revealView();
  return true;
}

/** Find all references through the project index, in the docked view. */
export async function indexReferences(
  view: EditorView,
  path: string,
  pos: number,
): Promise<boolean> {
  const symbol = wordAt(view, pos);
  if (!symbol) return false;
  const result = await useCodeIntelStore.getState().run({
    mode: "references",
    symbol,
    anchor: anchorAt(view, path, pos),
  });
  return (result?.total ?? 0) > 0;
}

/**
 * F12 / Shift-F12 for files without a running language server. Mod-click is
 * left to CodeMirror (add cursor); with a server, `lspInteractions` binds it.
 */
export function codeNavigation(path: string): Extension {
  if (!INDEXED_FILE.test(path)) return [];
  return keymap.of([
    {
      key: "F12",
      preventDefault: true,
      run: (view) => {
        void indexDefinition(view, path, view.state.selection.main.head);
        return true;
      },
    },
    {
      key: "Shift-F12",
      preventDefault: true,
      run: (view) => {
        void indexReferences(view, path, view.state.selection.main.head);
        return true;
      },
    },
  ]);
}
