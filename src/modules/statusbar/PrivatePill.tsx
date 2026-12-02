import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { IncognitoIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

/** Marks a private terminal, whose output the AI never sees. */
export function PrivatePill() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex shrink-0 cursor-default items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning">
          <HugeiconsIcon icon={IncognitoIcon} size={11} strokeWidth={2} />
          <span>Private: hidden from AI</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64 text-[11px] leading-relaxed">
        AI can't see this terminal's output. Use it for secrets, SSH, or
        anything you don't want sent to the model.
      </TooltipContent>
    </Tooltip>
  );
}
