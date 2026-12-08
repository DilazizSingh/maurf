import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { type AgentTeamPrefs, setAgentTeam } from "@/modules/settings/store";

type Limit = Exclude<keyof AgentTeamPrefs, "autoRun">;

/** The ranges are the ones agent_board.rs enforces. */
const LIMITS: { key: Limit; label: string; hint: string; min: number; max: number }[] = [
  { key: "maxRunning", label: "Agents at once", hint: "Others wait for their turn.", min: 1, max: 8 },
  { key: "maxAgents", label: "Agents per plan", hint: "Started in total, retries included.", min: 1, max: 40 },
  { key: "maxAgentSteps", label: "Steps per agent", hint: "One step is one model request.", min: 5, max: 200 },
  { key: "maxSteps", label: "Steps per plan", hint: "All agents together.", min: 10, max: 2000 },
  { key: "maxTokens", label: "Tokens per plan", hint: "Sent and received, all agents together.", min: 10_000, max: 200_000_000 },
  { key: "maxCost", label: "Cost per plan ($)", hint: "0 for no limit. Models without a known price don't count.", min: 0, max: 1000 },
];

/** How plans of several agents run. At a limit a plan waits and asks. */
export function AgentTeamBlock() {
  const team = usePreferencesStore((s) => s.agentTeam);
  return (
    <section className="flex flex-col gap-2">
      <span className="text-[11px] font-medium tracking-tight text-muted-foreground">Plans with several agents</span>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor="team-auto-run" className="flex flex-col">
          <span className="text-[12px] font-medium text-foreground">Auto-run plans</span>
          <span className="text-[11px] leading-snug text-muted-foreground">
            Start agents without showing you the plan first. Risky actions still ask.
          </span>
        </label>
        <Switch
          id="team-auto-run"
          size="sm"
          checked={team.autoRun}
          onCheckedChange={(autoRun) => void setAgentTeam({ ...team, autoRun })}
        />
      </div>
      {LIMITS.map((l) => (
        <LimitRow key={l.key} limit={l} value={team[l.key]} save={(v) => void setAgentTeam({ ...team, [l.key]: v })} />
      ))}
    </section>
  );
}

function LimitRow({ limit, value, save }: { limit: (typeof LIMITS)[number]; value: number; save: (v: number) => void }) {
  const { key, label, hint, min, max } = limit;
  /** What is being typed; null shows the saved value. */
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    const n = text?.trim() ? Number(text) : Number.NaN;
    setText(null);
    if (!Number.isFinite(n)) return;
    const whole = key === "maxCost" ? n : Math.round(n);
    const next = Math.min(max, Math.max(min, whole));
    if (next !== value) save(next);
  };
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={`team-${key}`} className="flex flex-col">
        <span className="text-[12px] font-medium text-foreground">{label}</span>
        <span className="text-[11px] text-muted-foreground">{hint}</span>
      </label>
      <Input
        id={`team-${key}`}
        type="number"
        min={min}
        max={max}
        step={key === "maxCost" ? "any" : 1}
        value={text ?? String(value)}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className="h-7 w-28 shrink-0 rounded-md px-2 text-right text-[12px] tabular-nums md:text-[12px]"
      />
    </div>
  );
}
