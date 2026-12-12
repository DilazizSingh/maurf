import { useEffect } from "react";
import { toast } from "sonner";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { telemetryApi } from "./index";

/** After launch settles, so it never competes with startup or the update notice. */
const DELAY_MS = 12_000;

/**
 * Says once, in the app and without blocking anything, that anonymous usage
 * data is shared and where to turn it off. New installs and updated ones alike.
 */
export function UsageDataNotice() {
  useEffect(() => {
    const timer = setTimeout(() => {
      telemetryApi
        .settings()
        .then((s) => {
          if (!s.enabled || s.noticeShown) return;
          toast("Maurf shares anonymous usage data", {
            id: "maurf-usage-data",
            description:
              "How often it's used, the app version and OS, which features and models, and token counts. Never your code, prompts, file names or keys.",
            duration: 20_000,
            action: {
              label: "Settings",
              onClick: () => void openSettingsWindow("general", "privacy"),
            },
          });
          return telemetryApi.noticeSeen();
        })
        .catch(() => {});
    }, DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return null;
}
