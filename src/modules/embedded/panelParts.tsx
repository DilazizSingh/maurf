import type { ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useEmbeddedRun } from "./runStore";
import { useSerial } from "./serialStore";

export const smallButton =
  "h-6 shrink-0 cursor-pointer rounded-md px-2 text-[11.5px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50";

/** The slim header row of a bottom-panel embedded view. */
export function PanelBar({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-border/50 px-3 py-1 text-[11.5px]">
      {children}
    </div>
  );
}

/** An on/off option such as Timestamps or DTR. */
export function PressButton({
  on,
  onClick,
  title,
  children,
}: {
  on: boolean;
  onClick: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onClick}
      className={cn(smallButton, on && "bg-accent text-foreground")}
    >
      {children}
    </button>
  );
}

export function SmallSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        size="sm"
        aria-label={label}
        className="h-6 rounded-md px-2 text-[11.5px]"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="end"
        className="max-h-72 rounded-lg p-1"
      >
        {options.map((o) => (
          <SelectItem
            key={o.value}
            value={o.value}
            className="rounded-md text-[12px]"
          >
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Whether the monitor is connected, waiting for the board, or let go for an upload. */
export function LinkStatus() {
  const status = useSerial((s) => s.status);
  const port = useEmbeddedRun((s) => s.port);
  const text =
    status.link === "connected"
      ? `${status.port} · ${status.baud} baud`
      : status.link === "paused"
        ? `Paused for the upload · ${status.port}`
        : status.link === "waiting"
          ? (status.error ?? `Waiting for ${status.port}`)
          : port
            ? `Not connected · ${port}`
            : "Pick a port in the toolbar";
  return (
    <span
      role="status"
      title={text}
      className={cn(
        "flex min-w-0 items-center gap-1.5 truncate",
        status.link === "connected"
          ? "text-foreground"
          : "text-muted-foreground",
        status.link === "waiting" && "text-amber-700 dark:text-amber-400",
      )}
    >
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          status.link === "connected" && "bg-success",
          status.link === "closed" && "bg-muted-foreground/40",
          (status.link === "waiting" || status.link === "paused") &&
            "bg-amber-500 motion-safe:animate-pulse",
        )}
      />
      <span className="truncate">{text}</span>
    </span>
  );
}

export function ConnectButton() {
  const link = useSerial((s) => s.status.link);
  const port = useEmbeddedRun((s) => s.port);
  const open = link !== "closed";
  return (
    <button
      type="button"
      disabled={!open && !port}
      onClick={() =>
        open
          ? useSerial.getState().disconnect()
          : void useSerial.getState().connect()
      }
      className={cn(smallButton, "text-foreground")}
    >
      {open ? "Disconnect" : "Connect"}
    </button>
  );
}
