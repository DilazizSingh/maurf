import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type AgentMode, usePlanStore } from "../store/planStore";

const MODES: { id: AgentMode; label: string; hint: string; on: string }[] = [
  {
    id: "ask",
    label: "Ask",
    hint: "Ask: answers from your code. Read-only, never edits files or runs commands.",
    on: "bg-mode-ask text-on-mode",
  },
  {
    id: "plan",
    label: "Plan",
    hint: "Plan: explores read-only and writes a step-by-step plan for you to approve.",
    on: "bg-mode-plan text-on-mode",
  },
  {
    id: "agent",
    label: "Agent",
    hint: "Agent: edits files and runs commands. Edits, commands and reads outside the project ask first.",
    on: "bg-primary text-primary-foreground",
  },
  {
    id: "debug",
    label: "Debug",
    hint: "Debug: reproduces the problem, finds the root cause from logs and output, then makes the smallest fix and checks it. Asks like Agent.",
    on: "bg-mode-debug text-on-mode",
  },
];

/**
 * Ask / Plan / Agent / Debug. Remembered between sessions (agentsStore). The
 * active mode is filled with its colour, so it is plain at a glance whether
 * the agent may change files.
 */
export function ModeSwitcher() {
  const mode = usePlanStore((s) => s.mode);
  const setMode = usePlanStore((s) => s.setMode);
  return (
    <fieldset className="flex shrink-0 items-center gap-px rounded-md bg-muted/50 p-0.5">
      <legend className="sr-only">Agent mode</legend>
      {MODES.map((m) => (
        <Tooltip key={m.id}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-pressed={mode === m.id}
              aria-label={m.hint}
              onClick={() => setMode(m.id)}
              className={cn(
                "h-6 cursor-pointer rounded px-1.5 text-[11.5px] font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
                mode === m.id
                  ? cn(m.on, "shadow-sm")
                  : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
              )}
            >
              {m.label}
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-64">
            {m.hint}
          </TooltipContent>
        </Tooltip>
      ))}
    </fieldset>
  );
}
