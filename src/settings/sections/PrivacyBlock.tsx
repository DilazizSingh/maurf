import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { telemetryApi } from "@/modules/telemetry";
import { SettingRow } from "../components/SettingRow";

/** Anonymous usage analytics (telemetry.rs), in Settings > General. */
export function PrivacyBlock() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    telemetryApi.settings().then((s) => setEnabled(s.enabled), () => setEnabled(null));
  }, []);
  const change = (next: boolean) => {
    setEnabled(next);
    telemetryApi.setEnabled(next).catch((e) => {
      setEnabled(!next);
      toast.error("Could not save the setting", { description: String(e) });
    });
  };
  return (
    <section id="settings-privacy" className="flex scroll-mt-2 flex-col gap-2">
      <span className="text-[11px] font-medium tracking-tight text-muted-foreground">Privacy</span>
      <SettingRow
        title="Share anonymous usage data"
        description="Helps us see how Maurf is used: app opens and time in use, version and OS, which features and models, and token counts. Sent only to Maurf's own server. Never code, prompts, file or project names, or keys. Off stops sending at once."
      >
        <Switch
          aria-label="Share anonymous usage data"
          checked={enabled ?? true}
          disabled={enabled === null}
          onCheckedChange={change}
        />
      </SettingRow>
    </section>
  );
}
