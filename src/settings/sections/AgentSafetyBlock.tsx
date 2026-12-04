import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  type ApprovalStrictness,
  setApprovalStrictness,
  setMaxActiveAgents,
} from "@/modules/settings/store";

const STRICTNESS: { value: ApprovalStrictness; label: string; hint: string }[] = [
  {
    value: "ask_always",
    label: "Ask every time",
    hint: "Every file change and command waits for you.",
  },
  {
    value: "risky_only",
    label: "Ask for risky actions only",
    hint: "Deleting or moving files, writes outside the project, system changes, installs, downloads run in a shell, elevated rights and git history rewrites.",
  },
  {
    value: "never_in_project",
    label: "Never ask inside the project folder",
    hint: "Only actions that reach outside the project ask: outside writes, system changes, global installs, sudo, downloads run in a shell.",
  },
];

/** Approval strictness and the per-project agent limit, enforced in code. */
export function AgentSafetyBlock() {
  const strictness = usePreferencesStore((s) => s.approvalStrictness);
  const maxActive = usePreferencesStore((s) => s.maxActiveAgents);

  return (
    <section className="flex flex-col gap-2">
      <span className="text-[11px] font-medium tracking-tight text-muted-foreground">
        Approvals
      </span>
      <RadioGroup
        value={strictness}
        onValueChange={(v) => void setApprovalStrictness(v as ApprovalStrictness)}
        className="gap-1.5"
        aria-label="When the agent asks before acting"
      >
        {STRICTNESS.map((o) => (
          <label
            key={o.value}
            htmlFor={`strictness-${o.value}`}
            className={cn(
              "flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 transition-colors",
              strictness === o.value
                ? "border-brand-strong/40 bg-brand-strong/5"
                : "border-border bg-card/60 hover:bg-muted/40",
            )}
          >
            <RadioGroupItem id={`strictness-${o.value}`} value={o.value} className="mt-0.5" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[12px] font-medium text-foreground">{o.label}</span>
              <span className="text-[11px] leading-snug text-muted-foreground">{o.hint}</span>
            </span>
          </label>
        ))}
      </RadioGroup>

      <div className="mt-2 flex items-center justify-between gap-3">
        <span className="flex flex-col">
          <span className="text-[12px] font-medium text-foreground">
            Agents running at once per project
          </span>
          <span className="text-[11px] text-muted-foreground">
            More tasks wait in a queue, so two never edit the same files.
          </span>
        </span>
        <fieldset className="flex shrink-0 overflow-hidden rounded-md border border-border" aria-label="Agents running at once per project">
          {[1, 2, 3, 4].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={maxActive === n}
              onClick={() => void setMaxActiveAgents(n)}
              className={cn(
                "h-7 w-7 text-[12px] tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                maxActive === n
                  ? "bg-brand-strong/15 font-semibold text-brand-strong"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {n}
            </button>
          ))}
        </fieldset>
      </div>
    </section>
  );
}
