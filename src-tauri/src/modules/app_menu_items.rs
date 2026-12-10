//! Maurf's menus for the native macOS menu bar, VS Code style. Windows and
//! Linux draw the same menus in the title bar (src/app/lib/appMenu.ts);
//! src/app/lib/appMenu.test.ts keeps the two lists in sync.
//!
//! Every item's id is `maurf.menu.<command>`; clicks are forwarded to the
//! main webview as a `maurf:menu` event carrying `<command>`, which runs the
//! same handler as the matching shortcut. Items carry no accelerators (the
//! webview owns rebindable shortcuts), except Settings… (Cmd+,), the macOS
//! convention.
//!
//! Cross-platform so it is type-checked and tested on every OS; only the macOS
//! build installs it.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Runtime,
};

pub const MENU_ID_PREFIX: &str = "maurf.menu.";
pub const MENU_EVENT: &str = "maurf:menu";

type Entry = (&'static str, &'static str);
const SEP: Entry = ("-", "");

/// Top-level menus Maurf owns, in menu-bar order. Edit and Window stay native.
pub const MENUS: &[(&str, &[Entry])] = &[
    (
        "File",
        &[
            ("tab.new", "New Terminal"),
            ("tab.newEditor", "New File…"),
            ("tab.newPreview", "New Web Preview"),
            SEP,
            ("workspace.openFile", "Open File…"),
            ("workspace.openFolder", "Open Folder…"),
            ("workspace.clone", "Clone Repository…"),
            SEP,
            ("embedded.newSketch", "New Sketch…"),
            ("embedded.newPlatformio", "New PlatformIO Project…"),
            SEP,
            ("editor.save", "Save"),
            ("tab.close", "Close Tab"),
        ],
    ),
    (
        "View",
        &[
            ("commandPalette.open", "Command Palette…"),
            SEP,
            ("explorer.focus", "Explorer"),
            ("explorer.search", "Search Files"),
            ("pane.source", "Source Control"),
            ("git.graph", "Git Graph"),
            ("ai.toggle", "AI Panel"),
            ("ai.toggleMini", "AI Chat Window"),
            SEP,
            ("sidebar.toggle", "Toggle Sidebar"),
            ("view.togglePanel", "Toggle Panel"),
            ("view.zenMode", "Zen Mode"),
            ("explorer.toggleHidden", "Show Hidden Files"),
            SEP,
            ("view.zoomIn", "Zoom In"),
            ("view.zoomOut", "Zoom Out"),
            ("view.zoomReset", "Reset Zoom"),
        ],
    ),
    (
        "Go",
        &[
            ("commandPalette.files", "Go to File…"),
            SEP,
            ("tab.next", "Next Tab"),
            ("tab.prev", "Previous Tab"),
            SEP,
            ("space.next", "Next Space"),
            ("space.prev", "Previous Space"),
            ("space.overview", "Spaces Overview"),
            SEP,
            ("agent.focusAttention", "Agent Needing Attention"),
        ],
    ),
    (
        "Terminal",
        &[
            ("tab.new", "New Terminal"),
            ("tab.newBlock", "New Block Terminal"),
            ("tab.newPrivate", "New Private Terminal"),
            SEP,
            ("pane.splitRight", "Split Right"),
            ("pane.splitDown", "Split Down"),
            SEP,
            ("terminal.clear", "Clear Terminal"),
        ],
    ),
    (
        "Help",
        &[
            ("help.shortcuts", "Keyboard Shortcuts"),
            ("ai.settings", "AI Settings"),
            SEP,
            ("help.about", "About Maurf"),
        ],
    ),
];

/// Appended to the native Edit menu (which keeps Undo, Cut, Copy, Paste…).
pub const EDIT_EXTRAS: &[Entry] = &[
    SEP,
    ("search.focus", "Find in Tab"),
    ("commandPalette.content", "Find in Files"),
];

/// The webview command behind a menu item id, if it is one of Maurf's.
pub fn command_for(id: &str) -> Option<&str> {
    id.strip_prefix(MENU_ID_PREFIX).filter(|c| !c.is_empty())
}

fn append_entries<R: Runtime>(
    app: &AppHandle<R>,
    sub: &Submenu<R>,
    entries: &[Entry],
) -> tauri::Result<()> {
    for (cmd, label) in entries {
        if *cmd == "-" {
            sub.append(&PredefinedMenuItem::separator(app)?)?;
        } else {
            let id = format!("{MENU_ID_PREFIX}{cmd}");
            sub.append(&MenuItem::with_id(app, id, *label, true, None::<&str>)?)?;
        }
    }
    Ok(())
}

fn submenu_titled<R: Runtime>(menu: &Menu<R>, title: &str) -> tauri::Result<Option<Submenu<R>>> {
    for item in menu.items()? {
        if let Some(sub) = item.as_submenu() {
            if sub.text()? == title {
                return Ok(Some(sub.clone()));
            }
        }
    }
    Ok(None)
}

/// Replaces the default File, View and Help menus with Maurf's, adds Go and
/// Terminal after Edit, extends Edit, and adds Settings… to the app menu.
pub fn install<R: Runtime>(app: &AppHandle<R>, menu: &Menu<R>) -> tauri::Result<()> {
    for title in ["File", "View", "Help"] {
        if let Some(old) = submenu_titled(menu, title)? {
            menu.remove(&old)?;
        }
    }

    if let Some(app_menu) = menu.items()?.into_iter().next().and_then(|i| i.as_submenu().cloned()) {
        let settings = MenuItem::with_id(
            app,
            format!("{MENU_ID_PREFIX}settings.open"),
            "Settings…",
            true,
            Some("CmdOrCtrl+,"),
        )?;
        // After "About Maurf".
        app_menu.insert(&PredefinedMenuItem::separator(app)?, 1)?;
        app_menu.insert(&settings, 2)?;
    }

    if let Some(edit) = submenu_titled(menu, "Edit")? {
        append_entries(app, &edit, EDIT_EXTRAS)?;
    }

    // File right after the app menu; View, Go, Terminal after Edit; Help last.
    let position_after = |title: &str| -> tauri::Result<usize> {
        let items = menu.items()?;
        for (i, item) in items.iter().enumerate() {
            if let Some(sub) = item.as_submenu() {
                if sub.text()? == title {
                    return Ok(i + 1);
                }
            }
        }
        Ok(items.len())
    };
    for (title, entries) in MENUS {
        let sub = Submenu::new(app, *title, true)?;
        append_entries(app, &sub, entries)?;
        match *title {
            "File" => menu.insert(&sub, 1)?,
            "View" => menu.insert(&sub, position_after("Edit")?)?,
            "Go" => menu.insert(&sub, position_after("View")?)?,
            "Terminal" => menu.insert(&sub, position_after("Go")?)?,
            _ => menu.append(&sub)?,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_menu_ids_to_webview_commands() {
        assert_eq!(command_for("maurf.menu.tab.new"), Some("tab.new"));
        assert_eq!(command_for("maurf.menu."), None);
        assert_eq!(command_for("maurf.quit"), None);
    }

    #[test]
    fn every_item_has_a_command_and_label() {
        for (title, entries) in MENUS.iter().chain([("Edit", EDIT_EXTRAS)].iter()) {
            for (cmd, label) in entries.iter().filter(|(c, _)| *c != "-") {
                assert!(cmd.contains('.'), "{title}: {cmd}");
                assert!(!label.is_empty(), "{title}: {cmd}");
            }
        }
    }
}
