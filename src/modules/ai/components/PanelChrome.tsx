import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The one divider of the panel's rows: tab bar, chat header, status strip, toolbar. */
export function PanelDivider({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("mx-1 h-4 w-px shrink-0 bg-border", className)}
    />
  );
}

/** A neutral icon button of the panel's rows, with its label as a tooltip. */
export function ChromeButton({
  label,
  pressed,
  emphasized,
  onClick,
  className,
  children,
}: {
  label: string;
  pressed?: boolean;
  /** Accent fill: the one action the user should take next. */
  emphasized?: boolean;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-pressed={pressed}
          className={cn(
            "flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
            emphasized
              ? "bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              : pressed
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            className,
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
