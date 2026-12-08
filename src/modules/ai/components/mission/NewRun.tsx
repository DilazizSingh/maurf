import { useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { useModelGroups } from "../../hooks/useModelOptions";
import { startMission } from "../../lib/coordinator";
import { formatCost } from "../../lib/usage";
import { delegates, useAgentsStore } from "../../store/agentsStore";
import { useChatStore } from "../../store/chatStore";
import { useMissionStore } from "../../store/missionStore";
import { SECTION } from "./shared";

const AUTO = "auto";

/** Parses the budget field: null for none, NaN when it is not a sum of money. */
export function parseBudget(text: string): number | null {
  const t = text.trim().replace(/^\$/, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 1000 ? n : Number.NaN;
}

/** A goal, the agents and model to use, and a budget. The orchestrator drafts a
 *  plan from it, which the user reviews before anything runs. */
export function NewRun({ onCancel }: { onCancel: (() => void) | null }) {
  const draft = useMissionStore((s) => s.draft);
  const setDraft = useMissionStore((s) => s.setDraft);
  const agents = delegates(
    useAgentsStore(
      useShallow((s) => ({
        roles: s.roles,
        customAgents: s.customAgents,
        delegatedTools: s.delegatedTools,
      })),
    ),
  );
  const options = useModelGroups().flatMap((g) => g.options);
  const setting = usePreferencesStore((s) => s.agentTeam.maxCost);
  const root = useChatStore((s) => s.live).getWorkspaceRoot();
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const ids = { goal: useId(), budget: useId(), hint: useId() };

  const picked = draft.agents.filter((id) => agents.some((a) => a.id === id));
  const on = (id: string) => picked.length === 0 || picked.includes(id);
  const toggle = (id: string) => {
    const now = agents.filter((a) => on(a.id)).map((a) => a.id);
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    // At least one; all of them is stored as none, so agents added later are in too.
    if (next.length === 0) return;
    setDraft({ agents: next.length === agents.length ? [] : next });
  };
  const budget = parseBudget(draft.budget);
  const badBudget = Number.isNaN(budget);
  const blocked = !root
    ? "Open a project folder first: agents work in isolated copies of it."
    : agents.length === 0
      ? "There are no agents to delegate to. Add one in AI settings → Agents."
      : null;

  const submit = () => {
    setTouched(true);
    if (blocked || badBudget || !draft.goal.trim()) return;
    try {
      const session = startMission(draft.goal, {
        agents: picked,
        model: draft.model,
        budget,
      });
      useMissionStore.getState().started(session, draft.goal.trim());
      setTouched(false);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <form
      aria-labelledby="mc-new"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-6 py-8"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="mc-new"
          className="text-[20px] font-semibold tracking-tight text-foreground"
        >
          New run
        </h2>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          Describe the goal. The orchestrator reads the code, splits the work
          between agents and drafts a plan. Nothing runs until you review it.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor={ids.goal}
          className="text-[12px] font-medium text-foreground"
        >
          Goal
        </label>
        <textarea
          id={ids.goal}
          // biome-ignore lint/a11y/noAutofocus: the form is the only thing on screen
          autoFocus
          rows={4}
          value={draft.goal}
          aria-invalid={touched && !draft.goal.trim()}
          aria-describedby={
            touched && !draft.goal.trim() ? `${ids.goal}-err` : undefined
          }
          placeholder="For example: add sign-in with GitHub, with the API route, the login page and tests"
          onChange={(e) => setDraft({ goal: e.target.value })}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              (e.metaKey || e.ctrlKey) &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              submit();
            }
          }}
          className="field-sizing-content max-h-64 min-h-24 w-full resize-none rounded-md border border-border bg-card px-3 py-2.5 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:border-brand-strong/60 focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
        />
        {touched && !draft.goal.trim() ? (
          <p id={`${ids.goal}-err`} className="text-[11.5px] text-destructive">
            Write what the agents should get done.
          </p>
        ) : null}
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-[12px] font-medium text-foreground">
          Agents
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              aria-pressed={on(a.id)}
              title={a.description}
              onClick={() => toggle(a.id)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12px] outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
                on(a.id)
                  ? "border-brand-strong/50 bg-brand-strong/10 font-medium text-foreground"
                  : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  on(a.id) ? "bg-success" : "bg-muted-foreground/40",
                )}
              />
              {a.name}
            </button>
          ))}
        </div>
        <p className="text-[11.5px] text-muted-foreground">
          The orchestrator gives work only to the agents picked here. At least
          one stays on.
        </p>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-foreground">Model</span>
          <Select
            value={draft.model ?? AUTO}
            onValueChange={(v) => setDraft({ model: v === AUTO ? null : v })}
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
              <SelectItem value={AUTO} className="rounded-md text-[12.5px]">
                Auto: each agent's own model
              </SelectItem>
              {options.map((o) => (
                <SelectItem
                  key={o.key}
                  value={o.key}
                  title={o.detail}
                  className="rounded-md text-[12.5px]"
                >
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[11.5px] text-muted-foreground">
            {draft.model
              ? "The orchestrator and every agent use it."
              : "Agents use the model their role prefers."}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={ids.budget}
            className="text-[12px] font-medium text-foreground"
          >
            Budget{" "}
            <span className="font-normal text-muted-foreground">
              (optional)
            </span>
          </label>
          <div className="relative">
            <span
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[12.5px] text-muted-foreground"
            >
              $
            </span>
            <input
              id={ids.budget}
              inputMode="decimal"
              value={draft.budget}
              aria-invalid={badBudget}
              aria-describedby={ids.hint}
              placeholder={setting > 0 ? setting.toFixed(2) : "No limit"}
              onChange={(e) => setDraft({ budget: e.target.value })}
              className="h-8 w-full rounded-md border border-border bg-card pr-2.5 pl-6 text-[12.5px] tabular-nums outline-none placeholder:text-muted-foreground focus-visible:border-brand-strong/60 focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
            />
          </div>
          <p
            id={ids.hint}
            className={cn(
              "text-[11.5px]",
              badBudget ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {badBudget
              ? "Enter an amount in dollars, up to 1000."
              : `The run pauses when it reaches ${budget ? formatCost(budget) : setting > 0 ? `${formatCost(setting)}, your setting` : "your limits"}.`}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <p
          role={error || blocked ? "alert" : undefined}
          className={cn(
            "min-w-48 flex-1 text-[11.5px]",
            error || blocked ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {error ?? blocked ?? "Next: review and edit the plan, then run it."}
        </p>
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rounded-md text-[12px]"
            onClick={onCancel}
          >
            Cancel
          </Button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          disabled={!!blocked}
          className="rounded-md text-[12px]"
        >
          Draft the plan
        </Button>
      </div>
      <section
        aria-label="How a run works"
        className="grid gap-3 rounded-lg border border-border/70 bg-muted/30 p-4 sm:grid-cols-3"
      >
        {[
          [
            "Plan",
            "The orchestrator splits the goal into subtasks with dependencies.",
          ],
          [
            "Run",
            "Agents work in parallel, each in its own copy, and message each other.",
          ],
          [
            "Review",
            "You accept or reject their merged changes, file by file.",
          ],
        ].map(([title, text], i) => (
          <div key={title} className="flex flex-col gap-1">
            <span className={SECTION}>
              {i + 1}. {title}
            </span>
            <span className="text-[11.5px] leading-relaxed text-muted-foreground">
              {text}
            </span>
          </div>
        ))}
      </section>
    </form>
  );
}
