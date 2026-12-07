import { Button } from "@/components/ui/button";
import type { ProviderId } from "@/modules/ai/config";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import { Download01Icon, LayoutThreeColumnIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useChatStore } from "../store/chatStore";
import { useCompareStore } from "../store/compareStore";

type Tally = { passed: number; run: number };

/** `Row` in ai_models/scores.rs. */
type Row = {
  model: { id: string; label: string; provider: ProviderId };
  compared: number;
  wins: number;
  rating: number | null;
  rated: number;
  up: number;
  down: number;
  firstMs: number | null;
  totalMs: number | null;
  cost: number | null;
  judgeWins: number;
  tests: Tally;
  builds: Tally;
};

export const formatTime = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;

export function formatCost(dollars: number): string {
  if (dollars === 0) return "$0";
  if (dollars < 0.0001) return "<$0.0001";
  return `$${dollars.toFixed(dollars < 0.01 ? 4 : dollars < 1 ? 3 : 2)}`;
}

async function exportCsv() {
  try {
    const path = await invoke<string>("ai_scores_export");
    toast.success("Scoreboard exported", {
      description: path,
      action: { label: "Show file", onClick: () => void revealItemInDir(path).catch(() => {}) },
    });
  } catch (e) {
    toast.error("Could not export the scoreboard", { description: String(e) });
  }
}

/** How the models did in Compare and in agent tasks. Docked in the AI panel. */
export function ScoreboardView() {
  const saves = useCompareStore((s) => s.saves);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new rating changes the totals
  useEffect(() => {
    let shown = true;
    invoke<Row[]>("ai_scores").then(
      (r) => shown && setRows(r),
      (e) => shown && setError(String(e)),
    );
    return () => {
      shown = false;
    };
  }, [saves]);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          onClick={() => useChatStore.getState().live.openCompare()}
        >
          <HugeiconsIcon icon={LayoutThreeColumnIcon} size={13} strokeWidth={1.75} />
          Compare models
        </Button>
        <Button size="xs" variant="outline" disabled={!rows?.length} onClick={() => void exportCsv()}>
          <HugeiconsIcon icon={Download01Icon} size={13} strokeWidth={1.75} />
          Export CSV
        </Button>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Your ratings and picks from Compare, and whether tests and builds passed after a model
        changed files in an agent task. Kept on this computer, without prompts or answers.
      </p>
      {error ? (
        <p role="alert" className="text-[11.5px] text-destructive">
          {error}
        </p>
      ) : null}
      {rows?.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-[12px] text-muted-foreground">
          No scores yet. Compare a prompt and pick the best answer.
        </p>
      ) : null}
      <ol className="flex flex-col gap-2">
        {rows?.map((r) => (
          <ModelScore key={r.model.id} row={r} />
        ))}
      </ol>
    </div>
  );
}

const of = ({ passed, run }: Tally) => (run > 0 ? `${passed} of ${run}` : null);

function ModelScore({ row: r }: { row: Row }) {
  const thumbs = r.up + r.down > 0 ? `${r.up} up, ${r.down} down` : null;
  const facts: [string, string | null][] = [
    ["Average rating", r.rating === null ? "Not rated" : `${r.rating.toFixed(1)} of 5 (${r.rated})`],
    ["Average cost", r.cost === null ? "Not known" : `${formatCost(r.cost)} an answer`],
    ["Average first token", r.firstMs === null ? "Not known" : formatTime(r.firstMs)],
    ["Average total time", r.totalMs === null ? "Not known" : formatTime(r.totalMs)],
    ["Thumbs", thumbs],
    ["Tests passed", of(r.tests)],
    ["Builds passed", of(r.builds)],
    ["AI judge's pick (AI-generated)", r.judgeWins > 0 ? `${r.judgeWins}×` : null],
  ];
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <ProviderLogo provider={r.model.provider} size={18} className="rounded-[5px]" />
        <span title={r.model.label} className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
          {r.model.label}
        </span>
        <span className="shrink-0 text-[12px] tabular-nums">
          <span className="font-semibold">{r.wins}</span>
          <span className="text-muted-foreground">
            {r.wins === 1 ? " win" : " wins"} in {r.compared}
          </span>
        </span>
      </div>
      <dl className="grid grid-cols-1 gap-x-5 gap-y-1 text-[11.5px] @min-[26rem]:grid-cols-2">
        {facts.map(([label, value]) =>
          value ? (
            <div key={label} className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="shrink-0 tabular-nums">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
    </li>
  );
}
