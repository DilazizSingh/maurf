import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Delete02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useModelGroups } from "../hooks/useModelOptions";
import { runPlan } from "../lib/coordinator";
import { type Board, native, type Subtask } from "../lib/native";
import { delegates, useAgentsStore } from "../store/agentsStore";
import { type PlanDraft as Draft, useBoardStore } from "../store/boardStore";
import { stopRun } from "../store/chatRuntime";

type Item = Draft["subtasks"][number];

export const FIELD = "rounded-md px-2 text-[11.5px] md:text-[11.5px] focus-visible:ring-2";

const toItem = (s: Subtask): Item => ({
  id: s.id,
  title: s.title,
  role: s.role,
  prompt: s.prompt,
  depends_on: s.deps,
  expected_output: s.expected,
  files: s.likely_files,
  model: s.model,
});

/** A plan before it runs: the user edits it, then starts it. Rust checks it again. */
export function PlanDraft({ board }: { board: Board }) {
  const session = board.session;
  const kept = board.subtasks.filter((s) => s.state === "done");
  const edited = useBoardStore((s) => s.drafts[session]);
  const draft: Draft = edited ?? {
    subtasks: board.subtasks.filter((s) => s.state !== "done").map(toItem),
    checks: board.checks,
  };
  const items = draft.subtasks;
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agents = useDelegates();

  const save = (next: Partial<Draft>) => {
    setError(null);
    useBoardStore.getState().setDraft(session, { ...draft, ...next });
  };
  const patch = (id: string, p: Partial<Item>) =>
    save({ subtasks: items.map((s) => (s.id === id ? { ...s, ...p } : s)) });
  const move = (i: number, by: number) => {
    const next = [...items];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    save({ subtasks: next });
  };
  const remove = (id: string) =>
    save({
      subtasks: items
        .filter((s) => s.id !== id)
        .map((s) => ({ ...s, depends_on: s.depends_on.filter((d) => d !== id) })),
    });
  const add = () => {
    const taken = new Set([...kept, ...items].map((s) => s.id));
    let n = taken.size + 1;
    while (taken.has(`task-${n}`)) n++;
    const id = `task-${n}`;
    save({
      subtasks: [
        ...items,
        { id, title: "", role: agents[0]?.id ?? "", prompt: "", depends_on: [], expected_output: "", files: [], model: null },
      ],
    });
    setOpen(id);
  };
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      if (edited)
        useBoardStore.getState().set(await native.boardEdit(session, edited.subtasks, edited.checks, agents));
      await runPlan(session, true);
      useBoardStore.getState().setDraft(session, undefined);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-1">
        {kept.length ? (
          <p className="px-1.5 pb-1 text-[10.5px] text-muted-foreground">
            Already done and kept: {kept.map((s) => s.title).join(", ")}
          </p>
        ) : null}
        <ol className="flex flex-col gap-1">
          {items.map((s, i) => (
            <li key={s.id} className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-card/50 p-1.5">
              <div className="flex items-center gap-1">
                <span className="w-4 shrink-0 text-center text-[10.5px] tabular-nums text-muted-foreground">{i + 1}</span>
                <Input
                  aria-label={`Title of subtask ${i + 1}`}
                  placeholder="What this subtask does"
                  value={s.title}
                  onChange={(e) => patch(s.id, { title: e.target.value })}
                  className={cn(FIELD, "h-6 flex-1 font-medium")}
                />
                <IconButton label="Move up" disabled={i === 0} onClick={() => move(i, -1)} icon={ArrowUp01Icon} />
                <IconButton
                  label="Move down"
                  disabled={i === items.length - 1}
                  onClick={() => move(i, 1)}
                  icon={ArrowDown01Icon}
                />
                <IconButton label="Remove subtask" onClick={() => remove(s.id)} icon={Delete02Icon} />
              </div>
              <div className="flex flex-wrap items-center gap-1 pl-5">
                <AgentSelect value={s.role} onChange={(role) => patch(s.id, { role })} />
                <ModelSelect value={s.model} onChange={(model) => patch(s.id, { model })} />
                {s.depends_on.length ? (
                  <span className="order-last min-w-0 basis-full truncate text-[10.5px] text-muted-foreground">
                    after {s.depends_on.map((d) => [...kept, ...items].find((x) => x.id === d)?.title || d).join(", ")}
                  </span>
                ) : null}
                <span className="flex-1" />
                <LinkButton expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                  {open === s.id ? "Close" : "Edit"}
                </LinkButton>
              </div>
              {open === s.id ? (
                <Details
                  key={s.id}
                  s={s}
                  others={[...kept, ...items].filter((x) => x.id !== s.id)}
                  patch={(p) => patch(s.id, p)}
                />
              ) : null}
            </li>
          ))}
        </ol>
        <div className="flex items-center justify-between py-1">
          <LinkButton onClick={add} disabled={items.length + kept.length >= board.limits.max_subtasks}>
            <span className="flex items-center gap-1">
              <HugeiconsIcon icon={Add01Icon} size={10} strokeWidth={2} />
              Add subtask
            </span>
          </LinkButton>
        </div>
        <Field label="Checks on the merged result, one command per line">
          <Textarea
            value={draft.checks.join("\n")}
            onChange={(e) => save({ checks: e.target.value.split("\n") })}
            placeholder="None: the result is merged but not verified"
            className={cn(FIELD, "min-h-8 py-1.5 font-mono text-[11px] md:text-[11px]")}
          />
        </Field>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border/60 px-2 py-1.5">
        <p role={error ? "alert" : undefined} className={cn("min-w-0 flex-1 text-[10.5px]", error ? "text-destructive" : "text-muted-foreground")}>
          {error ?? "Nothing runs until you start it."}
        </p>
        <LinkButton onClick={() => void stopRun(session)} disabled={busy}>
          Cancel
        </LinkButton>
        <LinkButton strong onClick={() => void run()} disabled={busy || items.length === 0}>
          Run plan
        </LinkButton>
      </div>
    </>
  );
}

function Details({ s, others, patch }: { s: Item; others: { id: string; title: string }[]; patch: (p: Partial<Item>) => void }) {
  // Kept as typed; the list only has the finished names.
  const [files, setFiles] = useState(s.files.join("\n"));
  return (
    <div className="flex flex-col gap-1.5 pl-5">
      <Field label="Instructions">
        <Textarea
          value={s.prompt}
          onChange={(e) => patch({ prompt: e.target.value })}
          className={cn(FIELD, "max-h-48 min-h-16 py-1.5")}
        />
      </Field>
      <Field label="Expected output">
        <Textarea
          value={s.expected_output}
          onChange={(e) => patch({ expected_output: e.target.value })}
          className={cn(FIELD, "max-h-32 min-h-8 py-1.5")}
        />
      </Field>
      <Field label="Files it will likely touch, one per line">
        <Textarea
          value={files}
          onChange={(e) => {
            setFiles(e.target.value);
            patch({ files: e.target.value.split("\n").map((f) => f.trim()).filter(Boolean) });
          }}
          className={cn(FIELD, "max-h-32 min-h-8 py-1.5 font-mono text-[11px] md:text-[11px]")}
        />
      </Field>
      {others.length ? (
        <fieldset className="flex flex-wrap items-center gap-1">
          <legend className="mb-0.5 text-[10.5px] text-muted-foreground">Starts after</legend>
          {others.map((o) => {
            const on = s.depends_on.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  patch({ depends_on: on ? s.depends_on.filter((d) => d !== o.id) : [...s.depends_on, o.id] })
                }
                className={cn(
                  "max-w-48 truncate rounded border px-1.5 py-0.5 text-[10.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  on
                    ? "border-brand-strong/40 bg-brand-strong/15 text-brand-strong"
                    : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {o.title || o.id}
              </button>
            );
          })}
        </fieldset>
      ) : null}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child
    <label className="flex flex-col gap-0.5">
      <span className="text-[10.5px] text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

export function IconButton({
  label,
  icon,
  onClick,
  disabled,
  pressed,
}: {
  label: string;
  icon: typeof Add01Icon;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30",
        pressed ? "text-brand-strong" : "text-muted-foreground",
      )}
    >
      <HugeiconsIcon icon={icon} size={12} strokeWidth={1.75} />
    </button>
  );
}

function useDelegates() {
  const parts = useAgentsStore(
    useShallow((s) => ({ roles: s.roles, customAgents: s.customAgents, delegatedTools: s.delegatedTools })),
  );
  return delegates(parts);
}

export const TRIGGER = "h-6 gap-1 rounded-md px-1.5 text-[11px] data-[size=sm]:h-6 [&_svg:not([class*='size-'])]:size-3";
export const ITEM = "rounded-md py-1 pl-2 text-[11.5px]";

export function AgentSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const agents = useDelegates();
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label="Agent" className={cn(TRIGGER, "max-w-36")}>
        <SelectValue placeholder="Agent" />
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-64 rounded-lg p-1">
        {agents.map((a) => (
          <SelectItem key={a.id} value={a.id} title={a.description} className={ITEM}>
            {a.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const OWN = "own";

export function ModelSelect({ value, onChange }: { value: string | null; onChange: (key: string | null) => void }) {
  const options = useModelGroups().flatMap((g) => g.options);
  return (
    <Select value={value ?? OWN} onValueChange={(v) => onChange(v === OWN ? null : v)}>
      <SelectTrigger size="sm" aria-label="Model" className={cn(TRIGGER, "max-w-44")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-64 rounded-lg p-1">
        <SelectItem value={OWN} className={ITEM}>
          Agent's model
        </SelectItem>
        {options.map((o) => (
          <SelectItem key={o.key} value={o.key} className={ITEM}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function LinkButton({
  onClick,
  strong,
  disabled,
  expanded,
  children,
}: {
  onClick: () => void;
  strong?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        strong ? "bg-brand-strong/15 text-brand-strong hover:bg-brand-strong/25" : "text-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}
