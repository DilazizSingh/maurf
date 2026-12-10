import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useChatStore } from "../store/chatStore";
import { type AgentMode, usePlanStore } from "../store/planStore";

const MODES: { id: AgentMode; label: string; hint: string }[] = [
  {
    id: "ask",
    label: "Ask",
    hint: "Ask: answers from your code. Read-only, never edits files or runs commands.",
  },
  {
    id: "plan",
    label: "Plan",
    hint: "Plan: explores read-only and writes a step-by-step plan for you to approve.",
  },
  {
    id: "agent",
    label: "Agent",
    hint: "Agent: edits files and runs commands. Edits, commands and reads outside the project ask first.",
  },
  {
    id: "debug",
    label: "Debug",
    hint: "Debug: reproduces the problem, finds the root cause from logs and output, then makes the smallest fix and checks it. Asks like Agent.",
  },
];

/** Ask / Plan / Agent / Debug. Remembered between sessions (agentsStore). */
export function ModeSwitcher() {
  const mode = usePlanStore((s) => s.mode);
  const setMode = usePlanStore((s) => s.setMode);
  return (
    <fieldset className="flex shrink-0 items-center gap-0.5 rounded-md bg-muted/40 p-0.5">
      <legend className="sr-only">Agent mode</legend>
      {MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          aria-pressed={mode === m.id}
          title={m.hint}
          onClick={() => setMode(m.id)}
          className={cn(
            "h-5.5 cursor-pointer rounded px-1 @min-[17rem]:px-1.5 text-[11px] font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
            mode === m.id
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {m.label}
        </button>
      ))}
    </fieldset>
  );
}

const RUN = {
  running: { label: "Running", dot: null },
  waiting: {
    label: "Waiting for approval",
    dot: "bg-amber-500 maurf-attention-pulse",
  },
  failed: { label: "Failed", dot: "bg-destructive" },
  stopped: { label: "Stopped", dot: "bg-muted-foreground/60" },
  capped: { label: "Step limit reached", dot: "bg-amber-500" },
  done: { label: "Done", dot: "bg-success" },
} as const;

/** The agent loop's state: running, waiting for approval, failed, stopped or done. */
export function RunStatus() {
  const status = useChatStore((s) => s.agentMeta.status);
  const outcome = useChatStore((s) => s.agentMeta.lastOutcome);
  const capped = useChatStore((s) => s.agentMeta.hitStepCap);
  const run =
    status === "thinking" || status === "streaming"
      ? RUN.running
      : status === "awaiting-approval"
        ? RUN.waiting
        : status === "error"
          ? RUN.failed
          : outcome === "stopped"
            ? RUN.stopped
            : capped
              ? RUN.capped
              : outcome === "done"
                ? RUN.done
                : null;
  if (!run) return null;
  return (
    <span
      role="status"
      title={run.label}
      className="flex min-w-0 items-center gap-1.5 px-1 text-[11px] text-muted-foreground"
    >
      {run.dot ? (
        <span className={cn("size-1.5 shrink-0 rounded-full", run.dot)} />
      ) : (
        <Spinner className="size-3 shrink-0" />
      )}
      {/* Icon-only on narrow panels; the title carries the label. */}
      <span className="hidden truncate @min-[26rem]:inline">{run.label}</span>
      <span className="sr-only @min-[26rem]:hidden">{run.label}</span>
    </span>
  );
}
