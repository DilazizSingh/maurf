import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";
import { formatCost, onUsageRecorded, type Spend, usageApi } from "../lib/usage";
import { useChatStore } from "../store/chatStore";

/** Next to the chat header: today's spend, or the budget closest to its limit
 *  here. Opens the usage view. */
export function SpendIndicator() {
  const [spend, setSpend] = useState<Spend | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      usageApi.spend(useChatStore.getState().live.getWorkspaceRoot()).then(setSpend, () => {});
    load();
    const off = onUsageRecorded(() => {
      clearTimeout(timer);
      timer = setTimeout(load, 500);
    });
    // A new day, or another project opened.
    const every = setInterval(load, 60_000);
    return () => {
      off();
      clearTimeout(timer);
      clearInterval(every);
    };
  }, []);

  if (!spend) return null;
  const closest = spend.budgets
    .map((b) => ({ ...b, share: b.spent / b.budget.limit }))
    .sort((a, b) => b.share - a.share)[0];
  const share = closest?.share ?? 0;
  const lines = [
    `Today ${formatCost(spend.today)} · this month ${formatCost(spend.month)}`,
    closest
      ? `${closest.budget.period === "day" ? "Daily" : "Monthly"} limit ${formatCost(closest.budget.limit)}: ${Math.round(share * 100)}% used`
      : "No budget set",
    spend.unpricedToday > 0 ? `${spend.unpricedToday} request${spend.unpricedToday === 1 ? "" : "s"} today with an unknown price` : null,
  ].filter(Boolean);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => useChatStore.getState().openUsage()}
          aria-label={`Usage and costs. ${lines.join(". ")}`}
          className={cn(
            "flex h-7 shrink-0 cursor-pointer items-center rounded-md px-1.5 text-[11px] tabular-nums outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
            share >= 1 ? "text-destructive" : share >= 0.8 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {closest ? `${formatCost(closest.spent)} / ${formatCost(closest.budget.limit)}` : formatCost(spend.today)}
          <span className="hidden @min-[30rem]:inline">&nbsp;{closest?.budget.period === "month" ? "this month" : "today"}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex flex-col gap-0.5">
        {lines.map((l) => (
          <span key={l}>{l}</span>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
