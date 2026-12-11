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
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import { LinkedText } from "@/modules/settings/LinkedText";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { useShortcutHint } from "@/modules/shortcuts/lib/useShortcutLabel";
import {
  Add01Icon,
  Alert02Icon,
  ArrowDown01Icon,
  ArrowRight02Icon,
  Cancel01Icon,
  ChartLineData01Icon,
  CheckmarkCircle02Icon,
  ChipIcon,
  ComputerTerminal01Icon,
  File01Icon,
  InformationCircleIcon,
  Search01Icon,
  StopIcon,
  Tick02Icon,
  UsbIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Command as CommandPrimitive } from "cmdk";
import { useFirmwareView } from "./firmwareStore";
import {
  type Board,
  type EmbeddedProject,
  type Mem,
  type RunAction,
  type SerialPortInfo,
  type Target,
  targetLabel,
} from "./native";
import { samePort, useEmbeddedRun } from "./runStore";
import { useSerial } from "./serialStore";
import { CliInstall, QuickPlatforms, SetupError } from "./SetupSteps";
import { useEmbeddedSetup } from "./setupStore";
import { useEmbeddedStore } from "./store";

type Props = {
  /** The active editor file: with no firmware project open, it decides what Verify and Upload build. */
  file: string | null;
  /** Verify or Upload: the host saves open files and shows the Output tab first. */
  onRun: (action: RunAction) => void;
  onOpenOutput: () => void;
  onOpenSerial: () => void;
  onOpenPlotter: () => void;
  /** Run File, for a desktop program. */
  onRunFile: (path: string) => void;
};

type Icon = Parameters<typeof HugeiconsIcon>[0]["icon"];

export const NO_TARGET = "Open a .ino, .cpp, or .c file to build for a board";
/** How long a finished Verify or Upload shows its green check. */
const SUCCESS_MS = 1500;

const groupClass =
  "p-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-[11px]";
const rowClass = "gap-2 rounded-md px-2 py-1.5 text-[12px] font-normal";
const triggerClass =
  "flex h-6.5 min-w-0 max-w-40 @[48rem]:max-w-56 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] text-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60";
const actionClass =
  "relative flex h-6.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[12px] font-medium outline-none transition-[background-color,filter,transform] duration-[var(--dur-fast)] select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background active:scale-[0.97] aria-disabled:cursor-default aria-disabled:opacity-55 aria-disabled:active:scale-100 @[34rem]:px-2";
/** Labels show at normal widths and fold to the coloured icon in narrow windows. */
const labelClass = "hidden @[34rem]:inline";

/**
 * Board, port, Verify, Upload and Serial Monitor above the editor, while
 * embedded mode is on for the open folder (the activity bar's Embedded view
 * turns it on; Arduino and PlatformIO projects start with it on).
 */
export function EmbeddedToolbar(props: Props) {
  const target = useEmbeddedStore((s) => s.target);
  const show = useEmbeddedStore((s) => s.mode);
  const { file } = props;
  useEffect(() => {
    void useEmbeddedStore.getState().setActive(file, show);
  }, [file, show]);
  useEffect(() => {
    useEmbeddedRun.getState().start(target);
    useSerial.getState().start(target?.key ?? "");
  }, [target]);
  if (!show) return null;
  return <Toolbar target={target} {...props} />;
}

/** Which state a Verify or Upload button shows. */
function useActionState(action: RunAction) {
  const job = useEmbeddedRun((s) => s.job);
  const result = useEmbeddedRun((s) => s.result);
  const last = useEmbeddedRun((s) => s.lastAction);
  const mine = last === action && !job;
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!mine || !result?.ok) return;
    setFresh(true);
    const t = setTimeout(() => setFresh(false), SUCCESS_MS);
    return () => clearTimeout(t);
  }, [mine, result]);
  if (job?.action === action) return "running";
  if (mine && result?.ok && fresh) return "success";
  if (mine && result && !result.ok && !result.cancelled && !result.setup)
    return "failure";
  return "idle";
}

function Toolbar({
  target,
  onRun,
  onOpenOutput,
  onOpenSerial,
  onOpenPlotter,
  onRunFile,
}: Props & { target: Target | null }) {
  const serialHint = useShortcutHint("embedded.serialMonitor");
  const verifyHint = useShortcutHint("embedded.verify");
  const uploadHint = useShortcutHint("embedded.upload");
  const job = useEmbeddedRun((s) => s.job);
  const result = useEmbeddedRun((s) => s.result);
  const board = useEmbeddedRun((s) => s.board);
  const stop = useEmbeddedRun((s) => s.stop);
  const busy = job !== null;
  const project = target?.project ?? null;

  return (
    <>
      <div
        role="toolbar"
        aria-label="Firmware"
        className="@container flex h-8 shrink-0 items-center gap-1 border-b border-border/70 px-1.5"
      >
        {target ? (
          <span
            className="hidden max-w-44 min-w-0 shrink items-center gap-1.5 px-1.5 text-[11.5px] text-muted-foreground @[30rem]:flex"
            title={target.file ?? project?.root ?? target.name}
          >
            <HugeiconsIcon
              icon={target.file ? File01Icon : ChipIcon}
              size={13}
              strokeWidth={1.75}
              className="shrink-0"
            />
            <span className="truncate">{targetLabel(target, board)}</span>
          </span>
        ) : null}
        {project?.kind === "platformio" ? (
          <EnvPicker project={project} disabled={busy} />
        ) : project?.kind === "rust" ? (
          <span className="flex min-w-0 items-center gap-1.5 px-2 text-[12px] text-muted-foreground">
            <HugeiconsIcon icon={ChipIcon} size={14} strokeWidth={1.75} />
            <span className="truncate">{project.target ?? "Cargo target"}</span>
          </span>
        ) : (
          <BoardPicker disabled={busy} />
        )}
        <PortPicker disabled={busy} />
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border/70" />
        <RunButton
          action="verify"
          label="Verify"
          tip="Verify (compile)"
          hint={verifyHint}
          icon={Tick02Icon}
          target={target}
          busy={busy}
          onRun={onRun}
        />
        <RunButton
          action="upload"
          label="Upload"
          tip="Upload to board"
          hint={uploadHint}
          icon={ArrowRight02Icon}
          target={target}
          busy={busy}
          onRun={onRun}
        />
        <ToolButton
          label="Serial Monitor"
          hint={serialHint}
          icon={ComputerTerminal01Icon}
          iconClass="text-serial"
          showLabel
          onClick={onOpenSerial}
        />
        <ToolButton
          label="Serial Plotter"
          icon={ChartLineData01Icon}
          iconClass="text-serial"
          onClick={onOpenPlotter}
        />
        {busy ? (
          <ToolButton
            label="Stop"
            icon={StopIcon}
            iconClass="text-stop"
            className="text-stop hover:bg-stop/10"
            showLabel
            onClick={stop}
          />
        ) : null}
        <button
          type="button"
          onClick={onOpenOutput}
          className="ml-1 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-[11.5px] outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
          title="Show the Output tab"
        >
          {job ? <JobStatus /> : result ? <ResultStatus /> : null}
        </button>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Hide embedded toolbar"
              onClick={() => useEmbeddedStore.getState().setMode(false)}
              className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={2} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Hide embedded toolbar</TooltipContent>
        </Tooltip>
      </div>
      {target?.hint ? (
        <TargetHint key={target.key} target={target} onRunFile={onRunFile} />
      ) : null}
    </>
  );
}

function RunButton({
  action,
  label,
  tip,
  hint,
  icon,
  target,
  busy,
  onRun,
}: {
  action: RunAction;
  label: string;
  tip: string;
  hint?: string;
  icon: Icon;
  target: Target | null;
  busy: boolean;
  onRun: (action: RunAction) => void;
}) {
  const state = useActionState(action);
  const percent = useEmbeddedRun((s) =>
    s.job?.action === action ? s.job.percent : null,
  );
  const disabled = !target || busy;
  const upload = action === "upload";
  const glyph =
    state === "running" ? (
      <Spinner className="size-[15px]" aria-label={`${label} running`} />
    ) : (
      <HugeiconsIcon
        icon={
          state === "success"
            ? CheckmarkCircle02Icon
            : state === "failure"
              ? Alert02Icon
              : icon
        }
        size={15}
        strokeWidth={1.9}
        className={cn(
          "shrink-0",
          !upload && "text-verify",
          state === "failure" && !upload && "text-stop",
        )}
      />
    );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-disabled={disabled || undefined}
          data-state-run={state}
          onClick={() => {
            if (!disabled) onRun(action);
          }}
          className={cn(
            actionClass,
            upload
              ? "bg-upload text-upload-foreground shadow-xs hover:brightness-110 active:brightness-95 aria-disabled:hover:brightness-100"
              : "text-foreground hover:bg-accent aria-disabled:hover:bg-transparent",
            // A failed upload keeps its fill and gets a red ring, one click from the Output tab.
            upload && state === "failure" && "ring-2 ring-stop ring-offset-1 ring-offset-background",
          )}
        >
          {glyph}
          <span className={labelClass}>
            {label}
            {state === "running" && percent !== null ? (
              <span className="ml-1 tabular-nums">{percent}%</span>
            ) : null}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {target ? (
          <>
            {tip}
            {hint ? (
              <span className="ml-1.5 text-muted-foreground">{hint}</span>
            ) : null}
          </>
        ) : (
          NO_TARGET
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function ToolButton({
  label,
  hint,
  icon,
  iconClass,
  className,
  showLabel,
  onClick,
}: {
  label: string;
  hint?: string;
  icon: Icon;
  iconClass?: string;
  className?: string;
  /** Show the label next to the icon at normal widths. */
  showLabel?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          className={cn(
            actionClass,
            "text-foreground hover:bg-accent",
            !showLabel && "w-6.5 justify-center px-0 @[34rem]:px-0",
            className,
          )}
        >
          <HugeiconsIcon
            icon={icon}
            size={15}
            strokeWidth={1.9}
            className={cn("shrink-0", iconClass)}
          />
          {showLabel ? <span className={labelClass}>{label}</span> : null}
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

/** Code that looks meant for this computer or for ESP-IDF, said once under the toolbar. */
function TargetHint({
  target,
  onRunFile,
}: {
  target: Target;
  onRunFile: (path: string) => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const desktop = target.hint === "desktop";
  const actionClassName =
    "shrink-0 cursor-pointer rounded-md px-2 py-0.5 font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div
      role="note"
      className="flex shrink-0 items-center gap-2 border-b border-border/70 bg-muted/40 px-2.5 py-1 text-[11.5px]"
    >
      <HugeiconsIcon
        icon={InformationCircleIcon}
        size={14}
        strokeWidth={1.9}
        className="shrink-0 text-serial"
      />
      <span className="min-w-0 flex-1 text-foreground">
        {desktop
          ? "This looks like a desktop program. Use Run File to run it on this computer, or add setup() and loop() to run it on a board."
          : "This looks like ESP-IDF code (app_main without Arduino). Start a new PlatformIO project with the ESP-IDF framework to build it."}
      </span>
      {desktop && target.file ? (
        <button
          type="button"
          className={actionClassName}
          onClick={() => target.file && onRunFile(target.file)}
          title="Run on this computer"
        >
          Run File
        </button>
      ) : null}
      {!desktop ? (
        <button
          type="button"
          className={actionClassName}
          onClick={() =>
            useFirmwareView
              .getState()
              .show("new", { kind: "platformio", framework: "espidf" })
          }
        >
          New PlatformIO Project
        </button>
      ) : null}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={2} />
      </button>
    </div>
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
          "hidden h-1 w-28 shrink-0 @[40rem]:block",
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
    ? "text-verify"
    : result.cancelled || result.setup
      ? "text-muted-foreground"
      : "text-stop";
  return (
    <>
      <HugeiconsIcon
        icon={
          result.ok
            ? CheckmarkCircle02Icon
            : result.setup
              ? InformationCircleIcon
              : Alert02Icon
        }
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

/** The board selector's empty state: installs what is missing in place. */
function NoBoards({ error }: { error: string | null }) {
  const cli = useEmbeddedSetup((s) => s.cli);
  return (
    <div className="flex flex-col gap-2.5 px-3 py-3 text-[11.5px] leading-relaxed text-muted-foreground">
      {cli === null ? (
        <>
          <p>
            Arduino CLI builds and uploads sketches. Maurf downloads the
            official release for this computer and checks its checksum.
          </p>
          <CliInstall />
        </>
      ) : cli ? (
        <>
          <p>No board platform is installed yet. Pick one to install:</p>
          <QuickPlatforms />
          {error ? (
            <p>
              <LinkedText text={error} />
            </p>
          ) : null}
        </>
      ) : (
        <p>Checking for Arduino CLI…</p>
      )}
      <SetupError />
    </div>
  );
}

export function BoardPicker({ disabled }: { disabled: boolean }) {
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
        if (o) {
          useEmbeddedRun.getState().loadBoards();
          void useEmbeddedSetup.getState().check();
        }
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
            <NoBoards error={boardsError} />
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
                void openSettingsWindow("embedded", "boards");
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

export function EnvPicker({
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

export function PortPicker({ disabled }: { disabled: boolean }) {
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
