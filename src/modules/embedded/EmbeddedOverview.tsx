import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import {
  Add01Icon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  BookOpen01Icon,
  ChartLineData01Icon,
  ComputerTerminal01Icon,
  LibraryIcon,
  PackageIcon,
  Settings01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import { BoardPicker, EnvPicker, PortPicker } from "./EmbeddedToolbar";
import { Note, sectionLabel } from "./FirmwareView";
import { useFirmwareView } from "./firmwareStore";
import {
  embedded,
  errorText,
  type Library,
  type RunAction,
  usesFqbn,
} from "./native";
import { samePort, useEmbeddedRun } from "./runStore";
import { CliInstall, QuickPlatforms, SetupError } from "./SetupSteps";
import { useEmbeddedSetup } from "./setupStore";
import { useEmbeddedStore } from "./store";

type Icon = Parameters<typeof HugeiconsIcon>[0]["icon"];

export type OverviewProps = {
  /** Verify or Upload through the main window (it saves open files first). */
  onRun: (action: RunAction) => void;
  onOpenSerial: () => void;
  onOpenPlotter: () => void;
};

/** The Embedded view's first page: what to install, the board, and shortcuts. */
export function EmbeddedOverview(props: OverviewProps) {
  const target = useEmbeddedStore((s) => s.target);
  useEffect(() => {
    void useEmbeddedSetup.getState().check();
  }, []);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-3">
      <Setup arduino={usesFqbn(target) || !target} />
      <Device {...props} />
      <QuickActions />
      <UsedLibraries />
    </div>
  );
}

function Step({
  n,
  done,
  title,
  children,
}: {
  n: number;
  done: boolean;
  title: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex gap-2.5">
      <span
        className={cn(
          "mt-px grid size-4.5 shrink-0 place-items-center rounded-full text-[10px] font-semibold tabular-nums",
          done
            ? "bg-success/15 text-success"
            : "bg-foreground/8 text-muted-foreground",
        )}
      >
        {done ? (
          <HugeiconsIcon icon={Tick02Icon} size={11} strokeWidth={2.4} />
        ) : (
          n
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span
          className={cn(
            "text-[12px] leading-snug font-medium",
            done && "text-muted-foreground line-through decoration-border",
          )}
        >
          {title}
          {done ? <span className="sr-only"> (done)</span> : null}
        </span>
        {done ? null : children}
      </div>
    </li>
  );
}

/** Shown only while something is missing: Arduino CLI, a board platform, or a board. */
function Setup({ arduino }: { arduino: boolean }) {
  const cli = useEmbeddedSetup((s) => s.cli);
  const platforms = useEmbeddedSetup((s) => s.platforms);
  const failed = useEmbeddedSetup((s) => s.error !== null);
  const boards = useEmbeddedRun((s) => s.boards.length);
  const ports = useEmbeddedRun((s) => s.ports.ports);
  const cliDone = !!cli;
  const platformDone =
    boards > 0 || !!platforms?.some((p) => p.installed !== null);
  const boardDone = ports.some((p) => p.usb);
  // Unknown until checked: no flash of the steps on every open.
  const known =
    cli !== undefined && (!cli || platforms !== null || boards > 0 || failed);
  const missing = (arduino && (!cliDone || !platformDone)) || !boardDone;
  if (!known || !missing) return null;
  let n = 0;
  return (
    <section aria-label="Setup">
      <h3 className={sectionLabel}>Setup</h3>
      <ol className="flex flex-col gap-3 px-3 pt-1 pb-2">
        {arduino ? (
          <>
            <Step n={++n} done={cliDone} title="Install Arduino CLI">
              <span className="text-[11px] leading-snug text-muted-foreground">
                Builds and uploads sketches. Maurf downloads the official
                release and checks its checksum.
              </span>
              <CliInstall />
            </Step>
            <Step n={++n} done={platformDone} title="Install a board platform">
              {cliDone ? (
                <QuickPlatforms />
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  After Arduino CLI.
                </span>
              )}
            </Step>
          </>
        ) : null}
        <Step n={++n} done={boardDone} title="Plug in your board">
          <span className="text-[11px] leading-snug text-muted-foreground">
            Use a USB cable that carries data, not only power. Maurf sees it
            within a second or two.
          </span>
        </Step>
      </ol>
      <div className="px-3 pb-1">
        <SetupError />
      </div>
    </section>
  );
}

function DriverHint({
  text,
  links,
}: {
  text: string;
  links: { label: string; url: string }[];
}) {
  return (
    <div className="flex flex-col gap-1 rounded-md bg-muted/50 px-2 py-1.5 text-[11px] leading-snug text-muted-foreground">
      <p>{text}</p>
      {links.map((l) => (
        <button
          key={l.url}
          type="button"
          onClick={() => void openExternalUrl(l.url)}
          className="cursor-pointer self-start text-left text-foreground underline decoration-border underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {l.label}
        </button>
      ))}
    </div>
  );
}

const actionButton =
  "flex h-7 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-[11.5px] font-medium outline-none transition-[background-color,filter,transform] duration-[var(--dur-fast)] select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background active:scale-[0.97] disabled:cursor-default disabled:opacity-55 disabled:active:scale-100";

function Device({ onRun, onOpenSerial, onOpenPlotter }: OverviewProps) {
  const target = useEmbeddedStore((s) => s.target);
  const job = useEmbeddedRun((s) => s.job);
  const port = useEmbeddedRun((s) => s.port);
  const { ports, hint } = useEmbeddedRun((s) => s.ports);
  const busy = job !== null;
  const project = target?.project ?? null;
  const here = ports.find((p) => samePort(p.address, port));
  const status = here
    ? `Connected on ${here.address}${here.boards[0] ? ` · ${here.boards[0].name}` : ""}`
    : port
      ? `${port} is not connected`
      : ports.length
        ? "No port selected"
        : "No board connected";
  const cantBuild = !target
    ? "Open a .ino, .cpp, or .c file to build for a board"
    : busy
      ? "A build or upload is running"
      : undefined;
  return (
    <section aria-label="Device">
      <h3 className={sectionLabel}>Device</h3>
      <div className="flex flex-col gap-2 px-3 pt-1">
        <div className="flex flex-col gap-0.5 rounded-lg border border-border/70 p-1">
          {project?.kind === "platformio" ? (
            <EnvPicker project={project} disabled={busy} />
          ) : project?.kind === "rust" ? (
            <span className="truncate px-2 py-1 text-[12px] text-muted-foreground">
              {project.target ?? "Cargo target"}
            </span>
          ) : (
            <BoardPicker disabled={busy} />
          )}
          <PortPicker disabled={busy} />
          <span
            role="status"
            className="flex items-center gap-1.5 px-2 pt-0.5 pb-1 text-[11px] text-muted-foreground"
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                here ? "bg-success" : "bg-muted-foreground/40",
              )}
            />
            <span className="truncate">{status}</span>
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={!!cantBuild}
            title={cantBuild ?? "Verify (compile)"}
            onClick={() => onRun("verify")}
            className={cn(
              actionButton,
              "border border-border/70 text-foreground hover:bg-accent disabled:hover:bg-transparent",
            )}
          >
            {job?.action === "verify" ? (
              <Spinner className="size-3.5" />
            ) : (
              <HugeiconsIcon
                icon={Tick02Icon}
                size={14}
                strokeWidth={1.9}
                className="text-verify"
              />
            )}
            Verify
          </button>
          <button
            type="button"
            disabled={!!cantBuild}
            title={cantBuild ?? "Upload to board"}
            onClick={() => onRun("upload")}
            className={cn(
              actionButton,
              "bg-upload text-upload-foreground shadow-xs hover:brightness-110 disabled:hover:brightness-100",
            )}
          >
            {job?.action === "upload" ? (
              <Spinner className="size-3.5" />
            ) : (
              <HugeiconsIcon
                icon={ArrowRight02Icon}
                size={14}
                strokeWidth={1.9}
              />
            )}
            Upload
          </button>
        </div>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={onOpenSerial}
            className={cn(
              actionButton,
              "flex-1 border border-border/70 text-foreground hover:bg-accent",
            )}
          >
            <HugeiconsIcon
              icon={ComputerTerminal01Icon}
              size={14}
              strokeWidth={1.9}
              className="shrink-0 text-serial"
            />
            <span className="truncate">Serial Monitor</span>
          </button>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Serial Plotter"
                onClick={onOpenPlotter}
                className={cn(
                  actionButton,
                  "w-8 border border-border/70 px-0 text-foreground hover:bg-accent",
                )}
              >
                <HugeiconsIcon
                  icon={ChartLineData01Icon}
                  size={14}
                  strokeWidth={1.9}
                  className="shrink-0 text-serial"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Serial Plotter</TooltipContent>
          </Tooltip>
        </div>
        {ports.length === 0 && hint ? (
          <DriverHint text={hint.text} links={hint.links} />
        ) : null}
      </div>
    </section>
  );
}

function ActionRow({
  icon,
  label,
  onClick,
}: {
  icon: Icon;
  label: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="group flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[12px] outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HugeiconsIcon
          icon={icon}
          size={14}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground group-hover:text-foreground"
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          size={12}
          strokeWidth={2}
          className="shrink-0 text-muted-foreground/60"
        />
      </button>
    </li>
  );
}

function QuickActions() {
  const view = useFirmwareView.getState;
  return (
    <section aria-label="Quick actions">
      <h3 className={sectionLabel}>Quick actions</h3>
      <ul className="flex flex-col px-1.5">
        <ActionRow
          icon={Add01Icon}
          label="New Sketch"
          onClick={() => view().show("new", { kind: "arduino" })}
        />
        <ActionRow
          icon={BookOpen01Icon}
          label="Open Example"
          onClick={() => view().show("examples")}
        />
        <ActionRow
          icon={PackageIcon}
          label="Board Manager"
          onClick={() => void openSettingsWindow("embedded", "boards")}
        />
        <ActionRow
          icon={LibraryIcon}
          label="Library Manager"
          onClick={() => view().show("libraries")}
        />
        <ActionRow
          icon={Settings01Icon}
          label="Embedded Settings"
          onClick={() => void openSettingsWindow("embedded")}
        />
      </ul>
    </section>
  );
}

/** The libraries the open project includes, from the same list as the Libraries tab. */
function UsedLibraries() {
  const target = useEmbeddedStore((s) => s.target);
  const cli = useEmbeddedSetup((s) => s.cli);
  const key = target?.key ?? "";
  const [used, setUsed] = useState<Library[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!key || cli === null) return;
    let live = true;
    setUsed(null);
    setError(null);
    embedded
      .libraries()
      .then((l) => live && setUsed(l.libraries.filter((x) => x.used)))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [key, cli]);
  return (
    <section aria-label="Libraries used">
      <div className="flex items-center justify-between pr-1.5">
        <h3 className={sectionLabel}>Libraries used</h3>
        <button
          type="button"
          onClick={() => useFirmwareView.getState().show("libraries")}
          className="mt-2 cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-strong outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          Library Manager
        </button>
      </div>
      <div className="px-3 pt-1">
        {!key ? (
          <Note>
            Open a sketch or a .ino, .cpp, or .c file to see its libraries.
          </Note>
        ) : cli === null ? (
          <Note>Install Arduino CLI to read the libraries.</Note>
        ) : error ? (
          <Note error>{error}</Note>
        ) : used === null ? (
          <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <Spinner className="size-3" /> Reading libraries…
          </span>
        ) : used.length === 0 ? (
          <Note>This project includes no libraries.</Note>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {used.map((l) => (
              <li
                key={`${l.owner ?? ""}/${l.name}`}
                className="flex items-baseline gap-2 text-[12px]"
              >
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span
                  className={cn(
                    "shrink-0 font-mono text-[10.5px]",
                    l.installed ? "text-muted-foreground" : "text-warning",
                  )}
                >
                  {l.installed ?? "not installed"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
