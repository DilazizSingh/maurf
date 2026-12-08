import { useEffect, useId, useMemo, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useModelGroups } from "../../hooks/useModelOptions";
import { saveAgent } from "../../lib/agentLibrary";
import { AGENT_COLOR, type AgentIconId } from "../../lib/agents";
import { type AgentDef, type AgentProblem, native } from "../../lib/native";
import { useAgentsStore } from "../../store/agentsStore";
import { type AgentEdit, useMissionStore } from "../../store/missionStore";
import { AGENT_ICONS } from "../AgentSwitcher";
import { SECTION } from "./shared";

const TOOL_GROUPS: {
  label: string;
  needs?: "edit" | "commands";
  tools: string[];
}[] = [
  {
    label: "Read and search",
    tools: [
      "read_file",
      "list_directory",
      "grep",
      "glob",
      "find_definition",
      "find_references",
      "get_callers",
      "project_architecture",
      "project_graph",
      "memory_read",
    ],
  },
  {
    label: "Change files",
    needs: "edit",
    tools: [
      "edit",
      "multi_edit",
      "write_file",
      "create_directory",
      "memory_add",
      "memory_update",
      "memory_delete",
    ],
  },
  {
    label: "Run commands",
    needs: "commands",
    tools: [
      "bash_run",
      "bash_background",
      "bash_logs",
      "bash_list",
      "bash_kill",
      "run_tests",
      "run_app",
    ],
  },
  {
    label: "Other",
    tools: [
      "todo_write",
      "get_terminal_output",
      "suggest_command",
      "open_preview",
      "run_subagent",
    ],
  },
];

const FIELD =
  "w-full rounded-md border border-border bg-card px-2.5 text-[12.5px] outline-none placeholder:text-muted-foreground focus-visible:border-brand-strong/60 focus-visible:ring-2 focus-visible:ring-ring";
const lines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

type Commands = "none" | "some" | "any";
const commandsOf = (c: string[]): Commands =>
  c.length === 0 ? "none" : c.some((x) => x.trim() === "*") ? "any" : "some";

/** Writes a custom agent: who it is, what it may do, how it works. Rust checks
 *  it as it is typed (agent_defs.rs) and again when it is saved. */
export function AgentEditor({ edit }: { edit: AgentEdit }) {
  const { def } = edit;
  const library = useAgentsStore((s) => s.library);
  const hasProject = !!useAgentsStore((s) => s.libraryRoot);
  const models = useModelGroups().flatMap((g) => g.options);
  const ids = {
    name: useId(),
    desc: useId(),
    instr: useId(),
    cmds: useId(),
    focus: useId(),
    ignore: useId(),
    steps: useId(),
  };
  const [checked, setChecked] = useState<{
    problems: AgentProblem[];
    tools: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Typed as is; the definition gets the lines.
  const [commandText, setCommandText] = useState(
    def.permissions.commands.filter((c) => c.trim() !== "*").join("\n"),
  );
  const [focusText, setFocusText] = useState(def.context.focus.join("\n"));
  const [ignoreText, setIgnoreText] = useState(def.context.ignore.join("\n"));
  // "Only these" stays chosen while its list is still empty.
  const [mode, setMode] = useState<Commands>(
    commandsOf(def.permissions.commands),
  );

  const set = (patch: Partial<AgentDef>) =>
    useMissionStore
      .getState()
      .setLibrary({ edit: { ...edit, def: { ...def, ...patch } } });
  const setEdit = (patch: Partial<AgentEdit>) =>
    useMissionStore.getState().setLibrary({ edit: { ...edit, ...patch } });
  const permit = (patch: Partial<AgentDef["permissions"]>) =>
    set({ permissions: { ...def.permissions, ...patch } });

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void native.defsCheck(def).then(
        (c) => live && setChecked(c),
        () => {},
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [def]);

  const known = library?.known_tools ?? [];
  const groups = useMemo(() => {
    const listed = new Set(TOOL_GROUPS.flatMap((g) => g.tools));
    const rest = known.filter((t) => !listed.has(t));
    return TOOL_GROUPS.map((g) =>
      g.label === "Other" ? { ...g, tools: [...g.tools, ...rest] } : g,
    );
  }, [known]);
  const problems = checked?.problems ?? [];
  const errors = problems.filter((p) => p.level === "error");
  const modelIds = [...new Set(models.map((o) => o.modelId))];
  const modelValue =
    def.model.trim() && def.model !== "routing" ? def.model : "routing";

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const id = await saveAgent(edit);
      useMissionStore.getState().setLibrary({ edit: null, picked: id });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-label={edit.id ? `Edit ${def.name || "agent"}` : "New agent"}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
          <div className="flex flex-col gap-1">
            <h2 className="text-[17px] font-semibold tracking-tight text-foreground">
              {edit.id ? `Edit ${def.name || "agent"}` : "New agent"}
            </h2>
            {edit.note ? (
              <p className="text-[12px] text-muted-foreground">{edit.note}</p>
            ) : null}
          </div>

          <section aria-label="Identity" className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={ids.name}
                className="text-[12px] font-medium text-foreground"
              >
                Name
              </label>
              <input
                id={ids.name}
                value={def.name}
                maxLength={60}
                onChange={(e) => set({ name: e.target.value })}
                placeholder="For example: API reviewer"
                className={cn(FIELD, "h-8")}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={ids.desc}
                className="text-[12px] font-medium text-foreground"
              >
                Description
              </label>
              <input
                id={ids.desc}
                value={def.description}
                maxLength={300}
                onChange={(e) => set({ description: e.target.value })}
                placeholder="One sentence: what it is for"
                className={cn(FIELD, "h-8")}
              />
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-[12px] font-medium text-foreground">
                Icon
              </legend>
              <div className="flex flex-wrap gap-1">
                {(library?.icons ?? []).map((icon) => (
                  <button
                    key={icon}
                    type="button"
                    aria-pressed={def.icon === icon}
                    aria-label={icon}
                    title={icon}
                    onClick={() => set({ icon })}
                    className={cn(
                      "grid size-8 place-items-center rounded-md border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      def.icon === icon
                        ? cn(
                            "border-brand-strong/60",
                            AGENT_COLOR[def.color]?.chip,
                            AGENT_COLOR[def.color]?.text,
                          )
                        : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <HugeiconsIcon
                      icon={AGENT_ICONS[icon as AgentIconId]}
                      size={15}
                      strokeWidth={1.75}
                    />
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-[12px] font-medium text-foreground">
                Color
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {(library?.colors ?? []).map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-pressed={def.color === color}
                    aria-label={color}
                    title={color}
                    onClick={() => set({ color })}
                    className={cn(
                      "grid size-8 place-items-center rounded-full border outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      def.color === color
                        ? "border-foreground/70"
                        : "border-transparent",
                    )}
                  >
                    <span
                      className={cn(
                        "size-5 rounded-full",
                        AGENT_COLOR[color]?.chip,
                        "ring-1 ring-inset ring-current",
                        AGENT_COLOR[color]?.text,
                      )}
                    />
                  </button>
                ))}
              </div>
            </fieldset>
          </section>

          <section className="flex flex-col gap-1.5">
            <label
              htmlFor={ids.instr}
              className="text-[12px] font-medium text-foreground"
            >
              Role instructions
            </label>
            <textarea
              id={ids.instr}
              rows={10}
              value={def.instructions}
              onChange={(e) => set({ instructions: e.target.value })}
              placeholder="What it does, how it works step by step, how it checks its work and what it reports."
              className={cn(
                FIELD,
                "field-sizing-content max-h-[28rem] min-h-40 resize-none py-2 leading-relaxed",
              )}
            />
          </section>

          <section aria-labelledby="mc-perm" className="flex flex-col gap-3">
            <h3 id="mc-perm" className={SECTION}>
              Permissions
            </h3>
            <Segmented
              label="Files"
              value={def.permissions.files}
              options={[
                ["read-only", "Read only"],
                ["edit", "Can edit"],
              ]}
              onChange={(files) =>
                permit({ files: files as AgentDef["permissions"]["files"] })
              }
            />
            <Segmented
              label="Commands"
              value={mode}
              options={[
                ["none", "None"],
                ["some", "Only these"],
                ["any", "Any command"],
              ]}
              onChange={(m) => {
                setMode(m as Commands);
                permit({
                  commands:
                    m === "none"
                      ? []
                      : m === "any"
                        ? ["*"]
                        : lines(commandText),
                });
              }}
            />
            {mode === "some" ? (
              <div className="flex flex-col gap-1 sm:pl-24">
                <label
                  htmlFor={ids.cmds}
                  className="text-[11.5px] text-muted-foreground"
                >
                  One per line; <code className="font-mono">*</code> matches
                  anything, as in <code className="font-mono">cargo test*</code>
                </label>
                <textarea
                  id={ids.cmds}
                  rows={3}
                  value={commandText}
                  onChange={(e) => {
                    setCommandText(e.target.value);
                    permit({ commands: lines(e.target.value) });
                  }}
                  className={cn(
                    FIELD,
                    "field-sizing-content max-h-48 min-h-16 resize-none py-1.5 font-mono text-[11.5px]",
                  )}
                />
              </div>
            ) : null}
            <div className="flex items-center gap-3">
              <span className="w-20 shrink-0 text-[12px] text-foreground">
                Network
              </span>
              <Switch
                checked={def.permissions.network}
                onCheckedChange={(network) => permit({ network })}
                aria-label="Network access for its commands"
              />
              <span className="text-[11.5px] text-muted-foreground">
                {def.permissions.network
                  ? "Its commands may download and connect."
                  : "Commands that reach the network are refused."}
              </span>
            </div>
          </section>

          <section aria-labelledby="mc-tools" className="flex flex-col gap-3">
            <h3 id="mc-tools" className={SECTION}>
              Tools
            </h3>
            {groups.map((g) => {
              const off =
                (g.needs === "edit" && def.permissions.files !== "edit") ||
                (g.needs === "commands" && mode === "none");
              return (
                <fieldset key={g.label} className="flex flex-col gap-1.5">
                  <legend className="mb-1 text-[11.5px] text-muted-foreground">
                    {g.label}
                    {off
                      ? ` · needs ${g.needs === "edit" ? "Can edit" : "commands"} above`
                      : ""}
                  </legend>
                  <div className="flex flex-wrap gap-1">
                    {g.tools.map((t) => {
                      const on = def.tools.includes(t);
                      return (
                        <button
                          key={t}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            set({
                              tools: on
                                ? def.tools.filter((x) => x !== t)
                                : [...def.tools, t],
                            })
                          }
                          className={cn(
                            "h-6 rounded-md border px-2 font-mono text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                            on
                              ? "border-brand-strong/50 bg-brand-strong/10 text-foreground"
                              : "border-border text-muted-foreground hover:bg-accent",
                            off &&
                              on &&
                              "line-through decoration-muted-foreground/70",
                          )}
                        >
                          {t}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
          </section>

          <section
            aria-labelledby="mc-run"
            className="grid gap-4 sm:grid-cols-2"
          >
            <h3 id="mc-run" className={cn(SECTION, "sm:col-span-2")}>
              Model and limits
            </h3>
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-foreground">
                Model
              </span>
              <Select
                value={modelValue}
                onValueChange={(v) => set({ model: v === "routing" ? "" : v })}
              >
                <SelectTrigger
                  aria-label="Model"
                  className="h-8 w-full rounded-md text-[12.5px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent
                  position="popper"
                  className="max-h-72 rounded-lg p-1"
                >
                  <SelectItem
                    value="routing"
                    className="rounded-md text-[12.5px]"
                  >
                    Use routing
                  </SelectItem>
                  <SelectItem
                    value="coding"
                    className="rounded-md text-[12.5px]"
                  >
                    Any coding model
                  </SelectItem>
                  <SelectItem
                    value="reasoning"
                    className="rounded-md text-[12.5px]"
                  >
                    Any reasoning model
                  </SelectItem>
                  <SelectItem value="fast" className="rounded-md text-[12.5px]">
                    Any fast model
                  </SelectItem>
                  {[
                    ...new Set([
                      ...modelIds,
                      ...(["routing", "coding", "reasoning", "fast"].includes(
                        modelValue,
                      )
                        ? []
                        : [modelValue]),
                    ]),
                  ].map((id) => (
                    <SelectItem
                      key={id}
                      value={id}
                      className="rounded-md text-[12.5px]"
                    >
                      {models.find((o) => o.modelId === id)?.label ?? id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={ids.steps}
                className="text-[12px] font-medium text-foreground"
              >
                Step limit{" "}
                <span className="font-normal text-muted-foreground">
                  (optional)
                </span>
              </label>
              <input
                id={ids.steps}
                inputMode="numeric"
                value={def.max_steps ?? ""}
                onChange={(e) => {
                  const n = Number.parseInt(e.target.value, 10);
                  set({ max_steps: Number.isFinite(n) ? n : null });
                }}
                placeholder="The app's limit"
                className={cn(FIELD, "h-8 tabular-nums")}
              />
            </div>
          </section>

          <section
            aria-labelledby="mc-ctx"
            className="grid gap-4 sm:grid-cols-2"
          >
            <h3 id="mc-ctx" className={cn(SECTION, "sm:col-span-2")}>
              Context
            </h3>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={ids.focus}
                className="text-[12px] font-medium text-foreground"
              >
                Focus on
              </label>
              <textarea
                id={ids.focus}
                rows={3}
                value={focusText}
                placeholder={"src/ui/**\n**/*.css"}
                onChange={(e) => {
                  setFocusText(e.target.value);
                  set({
                    context: { ...def.context, focus: lines(e.target.value) },
                  });
                }}
                className={cn(
                  FIELD,
                  "field-sizing-content max-h-40 min-h-16 resize-none py-1.5 font-mono text-[11.5px]",
                )}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={ids.ignore}
                className="text-[12px] font-medium text-foreground"
              >
                Leave alone
              </label>
              <textarea
                id={ids.ignore}
                rows={3}
                value={ignoreText}
                placeholder={"dist/**\nvendor/**"}
                onChange={(e) => {
                  setIgnoreText(e.target.value);
                  set({
                    context: { ...def.context, ignore: lines(e.target.value) },
                  });
                }}
                className={cn(
                  FIELD,
                  "field-sizing-content max-h-40 min-h-16 resize-none py-1.5 font-mono text-[11.5px]",
                )}
              />
            </div>
          </section>

          {edit.id ? null : (
            <section aria-labelledby="mc-where" className="flex flex-col gap-3">
              <h3 id="mc-where" className={SECTION}>
                Where to keep it
              </h3>
              <Segmented
                label="Save in"
                value={edit.scope}
                options={[
                  ["global", "Your agents"],
                  ...(hasProject
                    ? ([["project", "This project"]] as [string, string][])
                    : []),
                  ["template", "Your templates"],
                ]}
                onChange={(scope) =>
                  setEdit({ scope: scope as AgentEdit["scope"] })
                }
              />
              <Segmented
                label="Format"
                value={edit.markdown ? "md" : "toml"}
                options={[
                  ["toml", "TOML"],
                  ["md", "Markdown"],
                ]}
                onChange={(f) => setEdit({ markdown: f === "md" })}
              />
              {edit.scope === "project" ? (
                <p className="text-[11.5px] text-muted-foreground">
                  Saved in the project's .maurf/agents folder, so it can be
                  shared through Git. Others who open the project must trust it
                  before it can change anything.
                </p>
              ) : null}
            </section>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-border bg-background px-6 py-3">
        {problems.length ? (
          <ul
            aria-label="Checks"
            className="flex max-h-28 flex-col gap-0.5 overflow-y-auto text-[11.5px]"
          >
            {problems.map((p) => (
              <li
                key={`${p.field}-${p.message}`}
                className={
                  p.level === "error" ? "text-destructive" : "text-warning"
                }
              >
                <span className="font-medium">
                  {p.level === "error" ? "Fix" : "Note"}
                </span>{" "}
                · {p.message}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <p
            role={error ? "alert" : undefined}
            className={cn(
              "min-w-48 flex-1 truncate text-[11.5px]",
              error ? "text-destructive" : "text-muted-foreground",
            )}
            title={checked?.tools.join(", ")}
          >
            {error ??
              (checked
                ? `It gets ${checked.tools.length} tool${checked.tools.length === 1 ? "" : "s"}: ${checked.tools.join(", ") || "none"}`
                : "Checking…")}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rounded-md text-[12px]"
            onClick={() =>
              useMissionStore.getState().setLibrary({ edit: null })
            }
          >
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            className="rounded-md text-[12px]"
            disabled={busy || errors.length > 0 || !checked}
          >
            {edit.id ? "Save changes" : "Save agent"}
          </Button>
        </div>
      </div>
    </form>
  );
}

function Segmented({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [string, string][];
  onChange: (v: string) => void;
}) {
  return (
    <fieldset className="flex flex-wrap items-center gap-3">
      <legend className="float-left w-20 shrink-0 text-[12px] text-foreground">
        {label}
      </legend>
      <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            onClick={() => onChange(v)}
            className={cn(
              "h-7 rounded px-2.5 text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              value === v
                ? "bg-card font-medium text-foreground shadow-[var(--mf-shadow-1)]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
