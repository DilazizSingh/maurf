# Maurf redesign · 02 · Step 2: IDE layout, what moved

Nothing was removed. Every item below still exists; this is where it lives now.

| Feature | Before | Now |
|---|---|---|
| Tab strip | Title bar, all tab kinds in one strip | Split by kind: documents (editor, markdown, preview, diffs, git history, AI diff) in the editor area's strip; terminals (plain, block, private, CLI agents) in the terminal panel's strip |
| Terminals | Filled the workspace as tabs | Bottom terminal panel. With no files open it fills the whole center, as before; "Maximize panel" restores full height anytime |
| New tab menu (+) | Title bar | Both strips (same menu: Terminal, Blocks, Agents, Privacy, Editor, Preview, Git Graph) |
| Tab context menu (Rename, Close, Close to the right, Close others, language) | Title bar tabs | Same menu on each strip. "Close others / to the right" now act on that strip only |
| Drag to reorder tabs | Title bar | Within each strip |
| Files / Git switch | Rail at the bottom of the sidebar | Activity bar (left edge): Files, Search files, Source control (with change count), Git graph, Agents, Settings. Clicking the active view collapses the sidebar |
| Command palette button (⌘ icon) | Title bar left | Command center field in the middle of the title bar (same palette, same shortcut) |
| Notification bell | Left of title bar on Windows/Linux, right on macOS | Right on every OS |
| Find in tab | Wide field in title bar | Search icon in title bar; expands on click or its shortcut |
| Sidebar toggle | Title bar left | Title bar right, with the new panel and agent-panel toggles |
| AI chat transcript | Floating mini window only | Docked agent panel on the right whenever the AI panel is open (⌘I / Ctrl+Shift+I, activity bar, title bar). The floating window still opens with its shortcut; "Pop out" and "Dock to the side" move between the two |
| AI composer | Bottom of the workspace | Bottom of the center column (unchanged behaviour) |

New: terminal panel actions (new terminal, split right, split down, maximize/restore, hide), the focused region gets a slightly stronger border, panel height and agent panel width persist.

Not done yet: Problems and Output tabs in the bottom panel, agent session list for CLI agents in the agent panel, the Crawl, type scale and component restyle.
