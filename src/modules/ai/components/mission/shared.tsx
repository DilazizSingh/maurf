import { HugeiconsIcon } from "@hugeicons/react";
import type { ComponentProps, ReactNode } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useModelGroups } from "../../hooks/useModelOptions";
import { costLabel, formatTokens } from "../../lib/usage";
import { delegateName, useAgentsStore } from "../../store/agentsStore";
import { type AgentStatus, STATUS } from "./status";

export const SECTION =
  "text-[10.5px] font-semibold uppercase tracking-[0.06em] text-muted-foreground";

export function StatusDot({
  status,
  className,
}: {
  status: AgentStatus;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        STATUS[status].dot,
        className,
      )}
    />
  );
}

/** The color is never the only sign: the label always shows. */
export function StatusText({
  status,
  label,
}: {
  status: AgentStatus;
  label?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium",
        STATUS[status].text,
      )}
    >
      <StatusDot status={status} />
      {label ?? STATUS[status].label}
    </span>
  );
}

/** A square button with its name in a tooltip. */
export function IconButton({
  label,
  icon,
  tone,
  className,
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  label: string;
  icon: ComponentProps<typeof HugeiconsIcon>["icon"];
  tone?: "danger";
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(
            "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40",
            tone === "danger"
              ? "text-destructive hover:bg-destructive/10"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
            className,
          )}
          {...props}
        >
          <HugeiconsIcon icon={icon} size={13} strokeWidth={1.9} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-6 py-8 text-center">
      <p className="text-[12.5px] font-medium text-foreground">{title}</p>
      {children ? (
        <div className="max-w-sm text-[11.5px] leading-relaxed text-muted-foreground">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export const useAgentName = (role: string) =>
  useAgentsStore((s) => delegateName(s, role));

/** An option key's label; null is the agent's own model. */
export function useModelName(key: string | null): string | null {
  const groups = useModelGroups();
  if (!key) return null;
  for (const g of groups)
    for (const o of g.options) if (o.key === key) return o.label;
  return key;
}

export function usage(tokens: number, cost: number, unpriced = false): string {
  if (!tokens && !cost) return "No usage yet";
  return `${formatTokens(tokens)} tokens · ${costLabel(cost, unpriced)}`;
}

/** "just now", "5 min ago", "3 h ago", else the date. */
export function ago(at: number, now = Date.now()): string {
  const min = Math.round((now - at) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(at).toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}
