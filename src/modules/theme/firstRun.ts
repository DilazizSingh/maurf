import { getSavedThemeChoice, isThemePref } from "@/modules/settings/store";
import { listCustomThemes } from "./customThemes";
import { getBuiltinTheme } from "./themes";

/**
 * Whether to show the first-run theme picker: no theme was ever chosen, or
 * the saved choice is unreadable or gone (a removed custom theme). The app
 * already falls back to the default theme in those cases.
 */
export async function needsThemeChoice(): Promise<boolean> {
  const { themeId, mode } = await getSavedThemeChoice();
  if (typeof themeId !== "string") return true;
  if (mode !== undefined && !isThemePref(mode)) return true;
  if (getBuiltinTheme(themeId)) return false;
  return !(await listCustomThemes()).some((t) => t.id === themeId);
}
