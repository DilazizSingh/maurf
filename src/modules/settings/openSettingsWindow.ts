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

export async function openSettingsWindow(tab?: SettingsTab): Promise<void> {
  await invoke("open_settings_window", { tab: tab ?? null });
}

/** Models, API keys and agents live in the main window's AI panel. */
export const OPEN_AI_SETTINGS_EVENT = "maurf:open-ai-settings";

/** From the Settings window: open AI settings in the main window. */
export async function openAiSettingsInMain(): Promise<void> {
  await emitTo("main", OPEN_AI_SETTINGS_EVENT);
}
