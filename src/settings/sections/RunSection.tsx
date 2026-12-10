import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import {
  type Overrides,
  type RunSettings,
  type RunSettingsView,
  runNative,
} from "@/modules/run/native";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { SectionHeader } from "../components/SectionHeader";
import { SettingRow } from "../components/SettingRow";

const VARIABLES = [
  "${file}",
  "${fileDir}",
  "${fileName}",
  "${fileBasenameNoExt}",
  "${workspaceFolder}",
  "${outDir}",
];
const CARD = "rounded-lg border border-border/60 bg-card/60";
const SAVE_DELAY = 400;

type Scope = "global" | "project";

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function RunSection() {
  const [view, setView] = useState<RunSettingsView | null>(null);
  const [scope, setScope] = useState<Scope>("global");
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<RunSettingsView | null>(null);

  useEffect(() => {
    void runNative
      .settings()
      .then((v) => {
        latest.current = v;
        setView(v);
      })
      .catch((e) => setError(String(e)));
    return () => {
      // Leaving the section saves what is still waiting.
      if (timer.current) {
        clearTimeout(timer.current);
        const v = latest.current;
        if (v) void runNative.saveSettings(v.settings, v.project);
      }
    };
  }, []);

  if (error) return <p className="text-[12px] text-destructive">{error}</p>;
  if (!view) return <SectionHeader title="Run" />;

  const update = (next: RunSettingsView) => {
    latest.current = next;
    setView(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void runNative
        .saveSettings(next.settings, next.project)
        .catch((e) =>
          toast.error("Run settings were not saved", {
            description: String(e),
          }),
        );
    }, SAVE_DELAY);
  };
  const setSettings = (patch: Partial<RunSettings>) =>
    update({ ...view, settings: { ...view.settings, ...patch } });

  const project = scope === "project" ? view.project : null;
  const scoped: Overrides = project ? project.overrides : view.settings;
  const setScoped = (next: Overrides) => {
    if (project && view.project)
      update({ ...view, project: { ...view.project, overrides: next } });
    else setSettings({ commands: next.commands, tools: next.tools });
  };
  const setKey = (kind: keyof Overrides, key: string, value: string | null) => {
    const map = { ...scoped[kind] };
    if (value === null) delete map[key];
    else map[key] = value;
    setScoped({ ...scoped, [kind]: map });
  };

  const builtin = new Map(view.builtins.map((b) => [b.id, b.detail]));
  const exts = [
    ...new Set([
      ...view.builtins.map((b) => b.id),
      ...Object.keys(view.settings.commands),
      ...Object.keys(view.project?.overrides.commands ?? {}),
    ]),
  ];
  // What applies when this scope sets nothing.
  const fallbackCommand = (ext: string) =>
    (project ? view.settings.commands[ext] : undefined) ??
    builtin.get(ext) ??
    "";
  const fallbackTool = (id: string) =>
    (project ? view.settings.tools[id] : undefined) ?? "Looked up on PATH";

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title="Run"
        description="Run File runs the file open in the editor in the terminal panel's Run tab. Maurf never installs interpreters or compilers."
      />

      <div className="flex flex-col gap-2">
        <Label>Running</Label>
        <SettingRow
          title="Save before running"
          description="Save the file first when it has unsaved changes."
        >
          <Switch
            checked={view.settings.saveFirst}
            onCheckedChange={(v) => setSettings({ saveFirst: v })}
          />
        </SettingRow>
        <SettingRow
          title="Working directory"
          description="Where the program starts."
        >
          <Select
            value={view.settings.cwd}
            onValueChange={(v) => setSettings({ cwd: v as RunSettings["cwd"] })}
          >
            <SelectTrigger size="sm" className="h-8 w-40 text-[12px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="file" className="text-[12px]">
                The file's folder
              </SelectItem>
              <SelectItem value="root" className="text-[12px]">
                The project root
              </SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          title="Running again while a run is going"
          description="Stop the run and start again, or ask first."
        >
          <Select
            value={view.settings.whenRunning}
            onValueChange={(v) =>
              setSettings({ whenRunning: v as RunSettings["whenRunning"] })
            }
          >
            <SelectTrigger size="sm" className="h-8 w-40 text-[12px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="restart" className="text-[12px]">
                Stop and restart
              </SelectItem>
              <SelectItem value="ask" className="text-[12px]">
                Ask first
              </SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
      </div>

      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] text-muted-foreground">
          {project
            ? `Settings for ${folderName(project.root)} take priority over the ones for all projects.`
            : "Commands and paths for every project."}
        </p>
        {view.project ? (
          <div
            role="radiogroup"
            aria-label="Applies to"
            className="flex shrink-0 rounded-md border border-border/60 p-0.5"
          >
            {(["global", "project"] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={scope === s}
                onClick={() => setScope(s)}
                className={cn(
                  "h-6 cursor-pointer rounded px-2.5 text-[11.5px] text-muted-foreground transition-colors duration-[var(--dur-fast)] hover:text-foreground",
                  scope === s && "bg-accent text-foreground",
                )}
              >
                {s === "global"
                  ? "All projects"
                  : `This project (${folderName(view.project?.root ?? "")})`}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label>Run commands</Label>
        <div className={cn(CARD, "divide-y divide-border/50")}>
          {exts.map((ext) => (
            <OverrideRow
              key={`${scope}:${ext}`}
              label={`.${ext}`}
              mono
              value={scoped.commands[ext] ?? ""}
              placeholder={fallbackCommand(ext) || "No command"}
              onChange={(v) => setKey("commands", ext, v.trim() ? v : null)}
              onReset={
                scoped.commands[ext] !== undefined
                  ? () => setKey("commands", ext, null)
                  : undefined
              }
            />
          ))}
          <AddExtension
            known={exts}
            onAdd={(ext) => setKey("commands", ext, "${file}")}
          />
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Commands run through{" "}
          {navigator.userAgent.includes("Windows") ? "cmd.exe" : "sh"}.
          Variables: {VARIABLES.join(" ")}, and an interpreter or compiler below
          as {"${python}"}, {"${node}"}, {"${cc}"} and so on. Paths are quoted
          for you; arguments from Run File with Arguments go at the end.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label>Interpreters and compilers</Label>
        <div className={cn(CARD, "divide-y divide-border/50")}>
          {view.tools.map((tool) => (
            <OverrideRow
              key={`${scope}:${tool.id}`}
              label={tool.label}
              hint={`\${${tool.id}}`}
              value={scoped.tools[tool.id] ?? ""}
              placeholder={fallbackTool(tool.id)}
              onChange={(v) => setKey("tools", tool.id, v.trim() ? v : null)}
              onReset={
                scoped.tools[tool.id] !== undefined
                  ? () => setKey("tools", tool.id, null)
                  : undefined
              }
              link={{ label: "Download", url: tool.detail }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function OverrideRow({
  label,
  hint,
  mono,
  value,
  placeholder,
  onChange,
  onReset,
  link,
}: {
  label: string;
  hint?: string;
  mono?: boolean;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onReset?: () => void;
  link?: { label: string; url: string };
}) {
  return (
    <div className="flex items-center gap-3 px-3 py-1.5">
      <div className="flex w-44 shrink-0 flex-col">
        <span
          className={cn(
            "truncate text-[12px]",
            mono && "font-mono text-[11.5px]",
          )}
          title={label}
        >
          {label}
        </span>
        {hint ? (
          <span className="font-mono text-[10.5px] text-muted-foreground">
            {hint}
          </span>
        ) : null}
      </div>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        title={value || placeholder}
        spellCheck={false}
        autoComplete="off"
        aria-label={label}
        className="h-7 min-w-0 flex-1 font-mono text-[11.5px]"
      />
      {link ? (
        <button
          type="button"
          onClick={() => void openExternalUrl(link.url)}
          className="shrink-0 cursor-pointer text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {link.label}
        </button>
      ) : null}
      <Button
        size="xs"
        variant="ghost"
        className={cn("shrink-0", !onReset && "invisible")}
        onClick={onReset}
        tabIndex={onReset ? 0 : -1}
      >
        Reset to default
      </Button>
    </div>
  );
}

function AddExtension({
  known,
  onAdd,
}: {
  known: string[];
  onAdd: (ext: string) => void;
}) {
  const [ext, setExt] = useState("");
  const clean = ext.trim().replace(/^\./, "").toLowerCase();
  const valid = /^[a-z0-9_+-]{1,16}$/.test(clean) && !known.includes(clean);
  return (
    <form
      className="flex items-center gap-3 px-3 py-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onAdd(clean);
        setExt("");
      }}
    >
      <Input
        value={ext}
        onChange={(e) => setExt(e.target.value)}
        placeholder=".ext"
        aria-label="New extension"
        spellCheck={false}
        className="h-7 w-44 shrink-0 font-mono text-[11.5px]"
      />
      <Button type="submit" size="xs" variant="outline" disabled={!valid}>
        Add a command
      </Button>
    </form>
  );
}
