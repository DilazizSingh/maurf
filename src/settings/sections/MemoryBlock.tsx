import { Switch } from "@/components/ui/switch";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { setMemoryAutoSave, setMemoryInProject } from "@/modules/settings/store";
import { SettingRow } from "../components/SettingRow";

/** Project memory settings (memory.rs), in AI settings and in the Memory view. */
export function MemoryBlock() {
  const autoSave = usePreferencesStore((s) => s.memoryAutoSave);
  const inProject = usePreferencesStore((s) => s.memoryInProject);
  return (
    <section className="flex flex-col gap-2">
      <span className="text-[11px] font-medium tracking-tight text-muted-foreground">Project memory</span>
      <SettingRow
        title="Save without asking"
        description="The agent adds, updates and deletes entries itself. When off, each change waits for you in the chat."
      >
        <Switch
          aria-label="Save to project memory without asking"
          checked={autoSave}
          onCheckedChange={(v) => void setMemoryAutoSave(v)}
        />
      </SettingRow>
      <SettingRow
        title="Share through the project"
        description="Also keeps the memory in .maurf/memory.md so you can commit it, and reads what others add there. Turning this off leaves the file in place."
      >
        <Switch
          aria-label="Share project memory through the project folder"
          checked={inProject}
          onCheckedChange={(v) => void setMemoryInProject(v)}
        />
      </SettingRow>
    </section>
  );
}
