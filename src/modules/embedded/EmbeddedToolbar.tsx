import { useEffect, useState, type ReactNode } from "react";
import {
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Progress } from "@/components/ui/progress";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { useShortcutHint } from "@/modules/shortcuts/lib/useShortcutLabel";
import {
  Add01Icon,
  Alert02Icon,
  ArrowDown01Icon,
  ArrowRight02Icon,
  ChartLineData01Icon,
  CheckmarkCircle02Icon,
  ChipIcon,
  ComputerTerminal01Icon,
  Search01Icon,
  StopIcon,
  Tick02Icon,
  UsbIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Command as CommandPrimitive } from "cmdk";
import type {
  Board,
  EmbeddedProject,
  Mem,
  RunAction,
  SerialPortInfo,
} from "./native";
import { samePort, useEmbeddedRun } from "./runStore";
import { useSerial } from "./serialStore";
import { useEmbeddedStore } from "./store";

type Props = {
  /** Verify or Upload: the host saves open files and shows the Output tab first. */
  onRun: (action: RunAction) => void;
  onOpenOutput: () => void;
  onOpenSerial: () => void;
  onOpenPlotter: () => void;
};

const groupClass =
  "p-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-[11px]";
const rowClass = "gap-2 rounded-md px-2 py-1.5 text-[12px] font-normal";
const triggerClass =
  "flex h-6.5 min-w-0 max-w-56 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] text-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60";

/**
 * Board, port, Verify, Upload and Serial Monitor above the editor, shown only
 * while a firmware project is open. Follows the open project either way.
 */
export function EmbeddedToolbar(props: Props) {
  const project = useEmbeddedStore((s) => s.project);
  useEffect(() => {
    useEmbeddedRun.getState().start(project);
    useSerial.getState().start(project);
  }, [project]);
  if (!project) return null;
  return <Toolbar project={project} {...props} />;
}

function Toolbar({
  project,
  onRun,
  onOpenOutput,
  onOpenSerial,
  onOpenPlotter,
}: Props & { project: EmbeddedProject }) {
  const serialHint = useShortcutHint("embedded.serialMonitor");
  const job = useEmbeddedRun((s) => s.job);
  const result = useEmbeddedRun((s) => s.result);
  const stop = useEmbeddedRun((s) => s.stop);
  const verifyHint = useShortcutHint("embedded.verify");
  const uploadHint = useShortcutHint("embedded.upload");
  const busy = job !== null;

  return (
    <div
      role="toolbar"
      aria-label="Firmware"
      className="@container flex h-8 shrink-0 items-center gap-1 border-b border-border/70 px-1.5"
    >
      {project.kind === "arduino" ? <BoardPicker disabled={busy} /> : null}
      {project.kind === "platformio" ? (
        <EnvPicker project={project} disabled={busy} />
      ) : null}
      {project.kind === "rust" ? (
        <span className="flex min-w-0 items-center gap-1.5 px-2 text-[12px] text-muted-foreground">
          <HugeiconsIcon icon={ChipIcon} size={14} strokeWidth={1.75} />
          <span className="truncate">{project.target ?? "Cargo target"}</span>
        </span>
      ) : null}
      <PortPicker disabled={busy} />
      <span className="mx-0.5 h-4 w-px shrink-0 bg-border/70" />
      <ToolButton
        label="Verify"
        hint={verifyHint}
        icon={Tick02Icon}
        disabled={busy}
        onClick={() => onRun("verify")}
      />
      <ToolButton
        label="Upload"
        hint={uploadHint}
        icon={ArrowRight02Icon}
        disabled={busy}
        onClick={() => onRun("upload")}
      />
      <ToolButton
        label="Serial Monitor"
        hint={serialHint}
        icon={ComputerTerminal01Icon}
        onClick={onOpenSerial}
      />
      <ToolButton
        label="Serial Plotter"
        icon={ChartLineData01Icon}
        onClick={onOpenPlotter}
      />
      {busy ? (
        <ToolButton label="Stop" icon={StopIcon} danger onClick={stop} />
      ) : null}
      <button
        type="button"
        onClick={onOpenOutput}
        className="ml-1 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-[11.5px] outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
        title="Show the Output tab"
      >
        {job ? <JobStatus /> : result ? <ResultStatus /> : null}
      </button>
    </div>
  );
}

function ToolButton({
  label,
  hint,
  icon,
  disabled,
  danger,
  onClick,
}: {
  label: string;
  hint?: string;
  icon: Parameters<typeof HugeiconsIcon>[0]["icon"];
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            "grid size-6.5 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent",
            danger && "text-destructive hover:text-destructive",
          )}
        >
          <HugeiconsIcon icon={icon} size={15} strokeWidth={1.9} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {hint ? (
          <span className="ml-1.5 text-muted-foreground">{hint}</span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

function JobStatus() {
  const job = useEmbeddedRun((s) => s.job);
  if (!job) return null;
  const label = job.phase === "upload" ? "Uploading" : "Compiling";
  return (
    <>
      <span className="shrink-0 text-muted-foreground">
        {label}
        {job.detail ? ` · ${job.detail}` : "…"}
      </span>
      <Progress
        value={job.percent ?? 100}
        aria-label={`${label}${job.percent !== null ? ` ${job.percent}%` : ""}`}
        className={cn(
          "h-1 w-28 shrink-0",
          job.percent === null && "opacity-40 motion-safe:animate-pulse",
        )}
      />
      {job.percent !== null ? (
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {job.percent}%
        </span>
      ) : null}
    </>
  );
}

export function formatMem(name: string, mem: Mem | null): string | null {
  if (!mem) return null;
  const used = mem.used.toLocaleString();
  if (mem.max === null) return `${name} ${used} B`;
  return `${name} ${used} / ${mem.max.toLocaleString()} B (${mem.percent ?? 0}%)`;
}

function ResultStatus() {
  const result = useEmbeddedRun((s) => s.result);
  if (!result) return null;
  const usage = result.usage;
  const tone = result.ok
    ? "text-success"
    : result.cancelled
      ? "text-muted-foreground"
      : "text-destructive";
  return (
    <>
      <HugeiconsIcon
        icon={result.ok ? CheckmarkCircle02Icon : Alert02Icon}
        size={13}
        strokeWidth={1.9}
        className={cn("shrink-0", tone)}
      />
      <span className={cn("min-w-0 truncate", tone)}>{result.message}</span>
      {usage ? (
        <span
          className={cn(
            "hidden shrink-0 tabular-nums text-muted-foreground @[44rem]:inline",
            usage.ramWarning && "text-amber-700 dark:text-amber-400",
          )}
        >
          {[formatMem("Flash", usage.flash), formatMem("RAM", usage.ram)]
            .filter(Boolean)
            .join(" · ")}
        </span>
      ) : null}
    </>
  );
}

function Picker({
  icon,
  label,
  title,
  disabled,
  open,
  onOpenChange,
  width = "w-80",
  children,
}: {
  icon: Parameters<typeof HugeiconsIcon>[0]["icon"];
  label: string;
  title: string;
  disabled?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  width?: string;
  children: ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          title={title}
          className={triggerClass}
        >
          <HugeiconsIcon
            icon={icon}
            size={14}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground"
          />
          <span className="truncate">{label}</span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={12}
            strokeWidth={2}
            className="shrink-0 text-muted-foreground"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={8}
        className={cn("gap-0 overflow-hidden rounded-xl p-0", width)}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
      <HugeiconsIcon
        icon={Search01Icon}
        size={14}
        strokeWidth={1.75}
        className="shrink-0 text-muted-foreground"
      />
      <CommandPrimitive.Input
        value={value}
        onValueChange={onChange}
        placeholder={placeholder}
        aria-label={placeholder}
        className="w-full bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}

const ROW_CAP = 200;

function BoardPicker({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const boards = useEmbeddedRun((s) => s.boards);
  const boardsError = useEmbeddedRun((s) => s.boardsError);
  const board = useEmbeddedRun((s) => s.board);
  const recent = useEmbeddedRun((s) => s.recentBoards);
  const selectBoard = useEmbeddedRun((s) => s.selectBoard);
  const current = boards.find((b) => b.fqbn === board);
  const q = query.trim().toLowerCase();
  const hits = boards.filter(
    (b) =>
      !q ||
      b.name.toLowerCase().includes(q) ||
      b.fqbn.toLowerCase().includes(q),
  );
  const pinned = q
    ? []
    : recent.flatMap((f) => boards.filter((b) => b.fqbn === f));
  const groups = new Map<string, Board[]>();
  for (const b of hits.slice(0, ROW_CAP))
    groups.set(b.platform, [...(groups.get(b.platform) ?? []), b]);
  const pick = (fqbn: string) => {
    selectBoard(fqbn);
    setOpen(false);
  };
  const row = (b: Board, value: string) => (
    <CommandItem
      key={value}
      value={value}
      onSelect={() => pick(b.fqbn)}
      data-checked={b.fqbn === board}
      className={rowClass}
    >
      <span className="min-w-0 flex-1 truncate">{b.name}</span>
      <span className="max-w-36 shrink-0 truncate font-mono text-[10.5px] text-muted-foreground">
        {b.fqbn}
      </span>
    </CommandItem>
  );

  return (
    <Picker
      icon={ChipIcon}
      label={current?.name ?? board ?? "Select board"}
      title={board ?? "Select the board"}
      disabled={disabled}
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setQuery("");
        // Cores may have been installed meanwhile in Settings.
        if (o) useEmbeddedRun.getState().loadBoards();
      }}
    >
      <CommandPrimitive shouldFilter={false} loop label="Boards">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Search boards"
        />
        <CommandList className="max-h-[min(22rem,calc(var(--radix-popover-content-available-height)-3rem))] py-1">
          {pinned.length > 0 ? (
            <CommandGroup heading="Recent" className={groupClass}>
              {pinned.map((b) => row(b, `recent:${b.fqbn}`))}
            </CommandGroup>
          ) : null}
          {[...groups].map(([platform, list]) => (
            <CommandGroup
              key={platform}
              heading={platform}
              className={groupClass}
            >
              {list.map((b) => row(b, b.fqbn))}
            </CommandGroup>
          ))}
          {hits.length > ROW_CAP ? (
            <p className="px-3 py-1 text-[11px] text-muted-foreground">
              {hits.length - ROW_CAP} more. Search to narrow the list.
            </p>
          ) : null}
          {boards.length === 0 ? (
            <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">
              {boardsError ?? "No board cores are installed yet."}
            </p>
          ) : hits.length === 0 ? (
            <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">
              No boards match.
            </p>
          ) : null}
          <CommandSeparator className="my-1" />
          <CommandGroup className={groupClass}>
            <CommandItem
              value="__install"
              onSelect={() => {
                setOpen(false);
                void openSettingsWindow("embedded");
              }}
              className={rowClass}
            >
              <HugeiconsIcon icon={Add01Icon} size={13} strokeWidth={1.75} />
              <span>Install more boards</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandPrimitive>
    </Picker>
  );
}

function EnvPicker({
  project,
  disabled,
}: {
  project: Extract<EmbeddedProject, { kind: "platformio" }>;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const board = useEmbeddedRun((s) => s.board);
  const selectBoard = useEmbeddedRun((s) => s.selectBoard);
  return (
    <Picker
      icon={ChipIcon}
      label={board ?? "Select environment"}
      title="PlatformIO environment"
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
      width="w-64"
    >
      <CommandPrimitive loop label="Environments">
        <CommandList className="max-h-72 py-1">
          <CommandGroup heading="Environments" className={groupClass}>
            {project.environments.map((env) => (
              <CommandItem
                key={env}
                value={env}
                onSelect={() => {
                  selectBoard(env);
                  setOpen(false);
                }}
                data-checked={env === board}
                className={rowClass}
              >
                <span className="min-w-0 flex-1 truncate">{env}</span>
                {project.defaultEnvs.includes(env) ? (
                  <span className="shrink-0 text-[10.5px] text-muted-foreground">
                    default
                  </span>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
          {project.environments.length === 0 ? (
            <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">
              platformio.ini has no [env:…] section.
            </p>
          ) : null}
        </CommandList>
      </CommandPrimitive>
    </Picker>
  );
}

function portDetail(p: SerialPortInfo): string | null {
  return p.boards[0]?.name ?? p.chip ?? p.product;
}

function PortPicker({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const { ports, hint } = useEmbeddedRun((s) => s.ports);
  const port = useEmbeddedRun((s) => s.port);
  const selectPort = useEmbeddedRun((s) => s.selectPort);
  const current = ports.find((p) => samePort(p.address, port));
  const label = port
    ? `${port}${current ? (portDetail(current) ? ` · ${portDetail(current)}` : "") : " · not connected"}`
    : ports.length
      ? "Select port"
      : "No port";

  return (
    <Picker
      icon={UsbIcon}
      label={label}
      title="Serial port"
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
    >
      <CommandPrimitive loop label="Ports">
        <CommandList className="max-h-80 py-1">
          {ports.length ? (
            <CommandGroup heading="Ports" className={groupClass}>
              {ports.map((p) => (
                <CommandItem
                  key={p.address}
                  value={p.address}
                  onSelect={() => {
                    selectPort(p.address);
                    setOpen(false);
                  }}
                  data-checked={samePort(p.address, port)}
                  className={cn(rowClass, !p.usb && "text-muted-foreground")}
                >
                  <span className="shrink-0 font-mono text-[11.5px]">
                    {p.address}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                    {portDetail(p) ?? (p.usb ? "USB serial" : "")}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {hint ? (
            <div className="space-y-1.5 px-3 py-2.5 text-[11.5px] leading-relaxed text-muted-foreground">
              <p>{hint.text}</p>
              {hint.links.map((l) => (
                <button
                  key={l.url}
                  type="button"
                  onClick={() => void openExternalUrl(l.url)}
                  className="block cursor-pointer text-left text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
                >
                  {l.label}
                </button>
              ))}
            </div>
          ) : null}
        </CommandList>
      </CommandPrimitive>
    </Picker>
  );
}
