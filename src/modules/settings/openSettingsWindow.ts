import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";

export type SettingsTab =
  | "general"
  | "editor"
  | "themes"
  | "shortcuts"
  | "embedded"
  | "run"
  | "about";

/** Opens Settings on `tab`, scrolled to the element `settings-<section>` when given. */
export async function openSettingsWindow(
  tab?: SettingsTab,
  section?: string,
): Promise<void> {
  const where = tab && section ? `${tab}#${section}` : tab;
  await invoke("open_settings_window", { tab: where ?? null });
}

/** Models, API keys and agents live in the main window's AI panel. */
export const OPEN_AI_SETTINGS_EVENT = "maurf:open-ai-settings";

/** From the Settings window: open AI settings in the main window. */
export async function openAiSettingsInMain(): Promise<void> {
  await emitTo("main", OPEN_AI_SETTINGS_EVENT);
}
