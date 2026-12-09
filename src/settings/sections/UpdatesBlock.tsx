import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  saveUpdateSettings,
  type UpdateChannel,
  UpdateControls,
  useUpdater,
} from "@/modules/updater";
import { SettingRow } from "../components/SettingRow";

/** Version and update preferences (updater.rs), in Settings > General. */
export function UpdatesBlock() {
  const state = useUpdater();
  const settings = state?.settings;
  const disabled = !state?.enabled;
  const save = (patch: Partial<NonNullable<typeof settings>>) => {
    if (settings) void saveUpdateSettings({ ...settings, ...patch });
  };
  return (
    <section className="flex flex-col gap-2">
      <span className="text-[11px] font-medium tracking-tight text-muted-foreground">
        Updates
      </span>
      <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-3">
        <span className="text-[12.5px] font-medium">
          Maurf{" "}
          <span className="font-mono text-[11.5px] text-muted-foreground">
            v{state?.current ?? "…"}
          </span>
        </span>
        <UpdateControls state={state} />
      </div>
      <SettingRow
        title="Check for updates automatically"
        description="Shortly after launch and every few hours. Offline checks fail silently."
      >
        <Switch
          aria-label="Check for updates automatically"
          checked={settings?.autoCheck ?? true}
          disabled={disabled}
          onCheckedChange={(v) => save({ autoCheck: v })}
        />
      </SettingRow>
      <SettingRow
        title="Download updates automatically"
        description="Fetch and verify new versions in the background. Installing always waits for you."
      >
        <Switch
          aria-label="Download updates automatically"
          checked={settings?.autoDownload ?? true}
          disabled={disabled}
          onCheckedChange={(v) => save({ autoDownload: v })}
        />
      </SettingRow>
      <SettingRow
        title="Update channel"
        description="Beta gets new features first and may be less stable. Switching back to Stable never installs an older version."
      >
        <Select
          value={settings?.channel ?? "stable"}
          disabled={disabled}
          onValueChange={(v) => save({ channel: v as UpdateChannel })}
        >
          <SelectTrigger
            aria-label="Update channel"
            className="h-8 w-28 text-[12px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="stable" className="text-[12px]">
              Stable
            </SelectItem>
            <SelectItem value="beta" className="text-[12px]">
              Beta
            </SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
    </section>
  );
}
