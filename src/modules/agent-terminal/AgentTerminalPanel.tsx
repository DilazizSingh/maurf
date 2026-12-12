import {
  ArrowUpRight01Icon,
  Cancel01Icon,
  CommandLineIcon,
  Delete02Icon,
  PauseIcon,
  PlusSignIcon,
  RepeatIcon,
  StopIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useId, useMemo, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ProviderId } from "@/modules/ai/config";
import { AgentIcon } from "@/modules/agents/lib/agentIcon";
import { displayAgent } from "@/modules/agents/lib/format";
import {
  type AgentLaunchCommands,
  validateAgentLaunchCommand,
} from "@/modules/agents/lib/launcher";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { TerminalPane } from "@/modules/terminal/TerminalPane";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import { type AgentSessionRecord, agentTerminalApi, type DetectedCli } from "./lib/api";
import { type StatusTone, sessionStatus } from "./lib/status";
import {
  agentTerminalExited,
  deselectAgentSession,
  ensureAgentTerminal,
  forgetAgentSession,
  interruptAgentSession,
  liveAgentFor,
  relaunchAgentSession,
  selectAgentSession,
  setAgentPicking,
  startAgentSession,
  stopAgentSession,
  useAgentTerminalStore,
} from "./store";

/**
 * The CLIs the picker offers. Launcher ids take their start command from
 * Launch agents; the others carry their own. `install` is the CLI's official
 * install guide: Maurf never installs one itself.
 */
const CATALOG: {
  id: string;
  name: string;
  install: string;
  command?: string;
}[] = [
  { id: "claude", name: "Claude Code", install: "https://code.claude.com/docs/en/setup" },
  { id: "codex", name: "Codex", install: "https://developers.openai.com/codex/cli" },
  { id: "gemini", name: "Gemini CLI", install: "https://github.com/google-gemini/gemini-cli" },
  { id: "aider", name: "Aider", install: "https://aider.chat/docs/install.html", command: "aider" },
  { id: "opencode", name: "OpenCode", install: "https://opencode.ai/docs/" },
  { id: "pi", name: "Pi", install: "https://pi.dev" },
  { id: "grok", name: "Grok Build", install: "https://x.ai/cli" },
];

/** Brand marks from provider_logos/, for the CLIs that have one. */
const LOGO: Record<string, ProviderId> = {
  claude: "anthropic",
  codex: "openai",
  gemini: "google",
  grok: "xai",
};

const CUSTOM = "custom";

const firstWord = (command: string) => command.trim().split(/\s+/)[0] ?? "";

/** What a session is called: its CLI, or a custom command's program. */
function cliName(agent: string, command = ""): string {
  if (agent === CUSTOM) return firstWord(command) || "Custom command";
  return CATALOG.find((c) => c.id === agent)?.name ?? displayAgent(agent);
}

/** A CLI's logo on the provider-logo chip, or its glyph on a neutral one. */
function CliLogo({ agent, size = 16 }: { agent: string; size?: number }) {
  const provider = LOGO[agent];
  if (provider)
    return <ProviderLogo provider={provider} size={size} className="rounded-[4px]" />;
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className="grid shrink-0 place-items-center rounded-[4px] bg-muted text-muted-foreground ring-1 ring-border"
    >
      {agent === CUSTOM ? (
        <HugeiconsIcon icon={CommandLineIcon} size={Math.round(size * 0.66)} strokeWidth={1.75} />
      ) : (
        <AgentIcon agent={agent} size={Math.round(size * 0.66)} />
      )}
    </span>
  );
}

/** Found CLIs for this app run: the picker shows them at once and refreshes behind. */
const detected = new Map<string, DetectedCli>();

const RECENT_LIMIT = 8;

const TONE_DOT: Record<StatusTone, string> = {
  busy: "bg-state-running",
  attention: "bg-state-waiting maurf-attention-pulse",
  ok: "bg-state-done",
  danger: "bg-state-failed",
  muted: "bg-state-paused/60",
};

const folderName = (path: string | null) =>
  path
    ? (path
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() ?? path)
    : "home folder";

const when = (at: number) =>
  new Date(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** Mirrors `resume_args` in src-tauri/src/modules/agent_terminal/record.rs. */
const canResume = (record: AgentSessionRecord) =>
  record.agent === "claude" && record.agentSessionId !== null;

/**
 * The AI panel's CLI agents: real agent CLIs in real terminals (the app's
 * PTY and GPU terminal), one per session. Sessions outlive the tab and the
 * panel: leaving or closing them detaches their terminals, it does not end
 * them. `visible` is false while another tab of the panel shows.
 */
export function AgentTerminalPanel({
  workspaceRoot,
  visible = true,
}: {
  workspaceRoot: string | null;
  visible?: boolean;
}) {
  useEffect(ensureAgentTerminal, []);
  const records = useAgentTerminalStore((s) => s.records);
  const loaded = useAgentTerminalStore((s) => s.loaded);
  const activeId = useAgentTerminalStore((s) => s.activeId);
  const picking = useAgentTerminalStore((s) => s.picking);

  const open = records.filter((r) => r.paneId !== null);
  const active = records.find((r) => r.id === activeId) ?? open[0] ?? null;
  const strip = records.filter((r) => r.paneId !== null || r.id === active?.id);
  const showPicker = picking || !active;

  if (!loaded) {
    return (
      <div className="flex flex-1 items-center justify-center text-muted-foreground">
        Loading agent sessions…
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {strip.length > 0 ? (
        <SessionStrip
          sessions={strip}
          activeId={showPicker ? null : (active?.id ?? null)}
          picking={showPicker}
        />
      ) : null}
      {active && !showPicker ? <SessionBar record={active} /> : null}
      <div className="relative min-h-0 flex-1">
        {open.map((record) => {
          const shown = visible && !showPicker && record.id === active?.id;
          const paneId = record.paneId as number;
          return (
            <div
              key={paneId}
              className={cn(
                "absolute inset-0 py-1 pl-2",
                !shown && "invisible",
              )}
              aria-hidden={!shown}
            >
              <TerminalPane
                leafId={paneId}
                visible={shown}
                focused={shown}
                initialCwd={record.cwd ?? undefined}
                onExit={(_, code) =>
                  agentTerminalExited(record.id, paneId, code)
                }
              />
            </div>
          );
        })}
        {showPicker ? (
          <AgentPicker
            workspaceRoot={workspaceRoot}
            records={records}
            visible={visible}
          />
        ) : active && active.paneId === null ? (
          <EndedSession record={active} />
        ) : null}
      </div>
    </div>
  );
}

function StatusDot({ tone }: { tone: StatusTone }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])}
    />
  );
}

function useStatus(record: AgentSessionRecord) {
  const live = useAgentTerminalStore((s) => liveAgentFor(record, s.live));
  return sessionStatus(record, live);
}

function SessionStrip({
  sessions,
  activeId,
  picking,
}: {
  sessions: AgentSessionRecord[];
  activeId: string | null;
  picking: boolean;
}) {
  return (
    <div className="@container/strip flex h-9 shrink-0 items-center gap-1 border-b border-border/60 px-1.5">
      <div
        role="tablist"
        aria-label="Agent sessions"
        className="no-scrollbar flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
      >
        {sessions.map((record) => (
          <SessionTab
            key={record.id}
            record={record}
            active={record.id === activeId}
          />
        ))}
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-pressed={picking}
            aria-label="New session"
            onClick={() => setAgentPicking(!picking)}
            className={cn(
              "flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[12px] font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
              picking
                ? "bg-cli/15 text-cli"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={2} />
            <span className="hidden @min-[22rem]/strip:inline">New session</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Start another CLI agent</TooltipContent>
      </Tooltip>
    </div>
  );
}

function SessionTab({
  record,
  active,
}: {
  record: AgentSessionRecord;
  active: boolean;
}) {
  const status = useStatus(record);
  const name = cliName(record.agent, record.command);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!confirm) return;
    const timer = setTimeout(() => setConfirm(false), 3000);
    return () => clearTimeout(timer);
  }, [confirm]);
  const close = () => {
    if (record.paneId === null) return deselectAgentSession();
    if (status.running && !confirm) return setConfirm(true);
    setConfirm(false);
    void stopAgentSession(record.id);
  };
  return (
    <div
      className={cn(
        "flex h-7 max-w-48 min-w-16 shrink items-center rounded-md transition-colors duration-[var(--dur-fast)]",
        active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        title={`${name} in ${record.cwd ?? "home folder"}: ${status.label}`}
        onClick={() => selectAgentSession(record.id)}
        className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md pr-1 pl-1.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CliLogo agent={record.agent} size={14} />
        <span className="truncate">{name}</span>
        <StatusDot tone={status.tone} />
        <span className="sr-only">, {status.label}</span>
      </button>
      <button
        type="button"
        onClick={close}
        aria-label={
          confirm
            ? `Click again to stop ${name}`
            : status.running
              ? `Stop ${name} and close its terminal`
              : `Close ${name}`
        }
        title={confirm ? `Click again to stop ${name}` : "Close"}
        className={cn(
          "mr-0.5 flex h-5 shrink-0 cursor-pointer items-center justify-center rounded px-0.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
          confirm
            ? "bg-destructive/12 px-1 text-destructive"
            : "text-muted-foreground/80 hover:bg-foreground/10 hover:text-foreground",
        )}
      >
        {confirm ? <span className="text-[10.5px] font-medium">Stop?</span> : null}
        <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={2} />
      </button>
    </div>
  );
}

function SessionBar({ record }: { record: AgentSessionRecord }) {
  const status = useStatus(record);
  const [confirmStop, setConfirmStop] = useState(false);
  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 3000);
    return () => clearTimeout(timer);
  }, [confirmStop]);
  const hasTerminal = record.paneId !== null;
  const resume = canResume(record);

  return (
    <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border/60 px-3 text-[11.5px]">
      <span
        className="min-w-0 truncate font-medium text-foreground"
        title={record.command}
      >
        {cliName(record.agent, record.command)}
      </span>
      <span
        className="min-w-0 truncate text-muted-foreground"
        title={record.cwd ?? undefined}
      >
        {folderName(record.cwd)}
      </span>
      <span
        role="status"
        className="flex min-w-0 shrink items-center gap-1 text-muted-foreground"
      >
        <StatusDot tone={status.tone} />
        <span className="truncate">{status.label}</span>
      </span>
      <span className="flex-1" />
      {hasTerminal && status.running ? (
        <IconButton
          label={
            record.agent === "claude" ? "Interrupt (Esc)" : "Interrupt (Ctrl+C)"
          }
          onClick={() => interruptAgentSession(record)}
        >
          <HugeiconsIcon icon={PauseIcon} size={13} strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {!status.running ? (
        <IconButton
          label={
            resume
              ? "Resume this conversation in a new terminal"
              : "Restart the agent in a new terminal"
          }
          onClick={() => void relaunchAgentSession(record.id)}
        >
          <HugeiconsIcon icon={RepeatIcon} size={13} strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {hasTerminal ? (
        <IconButton
          label={
            !status.running
              ? "Close this terminal"
              : confirmStop
                ? `Click again to stop ${cliName(record.agent, record.command)}`
                : "Stop the agent and close its terminal"
          }
          danger={confirmStop}
          onClick={() => {
            if (status.running && !confirmStop) {
              setConfirmStop(true);
              return;
            }
            setConfirmStop(false);
            void stopAgentSession(record.id);
          }}
        >
          <HugeiconsIcon icon={StopIcon} size={13} strokeWidth={1.75} />
          {confirmStop ? (
            <span className="text-[11px] font-medium">Stop?</span>
          ) : null}
        </IconButton>
      ) : null}
    </div>
  );
}

function EndedSession({ record }: { record: AgentSessionRecord }) {
  const status = useStatus(record);
  const resume = canResume(record);
  return (
    <div className="absolute inset-0 overflow-y-auto px-4 py-6">
      <div className="mx-auto flex max-w-sm flex-col gap-3">
        <CliLogo agent={record.agent} size={24} />
        <div>
          <h2 className="text-[14px] font-semibold">
            {cliName(record.agent, record.command)} session
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            {status.label}. Started {when(record.startedAt)} in{" "}
            {record.cwd ?? "your home folder"}.
            {record.status === "app-closed"
              ? " Its process ended when Maurf closed."
              : ""}
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            {resume
              ? `Resume starts ${cliName(record.agent, record.command)} again on the same conversation.`
              : "Restart runs its start command again in a new terminal."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void relaunchAgentSession(record.id)}
            className="flex h-8 cursor-pointer whitespace-nowrap items-center gap-1.5 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <HugeiconsIcon icon={RepeatIcon} size={13} strokeWidth={2} />
            {resume ? "Resume conversation" : "Restart agent"}
          </button>
          <button
            type="button"
            onClick={() => void forgetAgentSession(record.id)}
            className="flex h-8 cursor-pointer whitespace-nowrap items-center gap-1.5 rounded-md px-3 text-[12px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HugeiconsIcon icon={Delete02Icon} size={13} strokeWidth={1.75} />
            Remove from list
          </button>
        </div>
      </div>
    </div>
  );
}

function AgentPicker({
  workspaceRoot,
  records,
  visible,
}: {
  workspaceRoot: string | null;
  records: AgentSessionRecord[];
  visible: boolean;
}) {
  const commands = usePreferencesStore((s) => s.agentLaunchCommands);
  const hydrated = usePreferencesStore((s) => s.hydrated);
  const entries = useMemo(
    () =>
      CATALOG.map((c) => {
        const command =
          c.command ?? commands[c.id as keyof AgentLaunchCommands] ?? c.id;
        return { ...c, command, program: firstWord(command) };
      }),
    [commands],
  );
  const programs = entries.map((e) => e.program).join(" ");
  const [found, setFound] = useState(() => new Map(detected));
  // Asked again each time the picker shows: a CLI may have been installed since.
  useEffect(() => {
    if (!visible) return;
    let current = true;
    const list = programs.split(" ");
    agentTerminalApi.detect(list).then(
      (result) => {
        for (const [i, program] of list.entries()) {
          if (result[i]) detected.set(program, result[i]);
        }
        if (current) setFound(new Map(detected));
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [programs, visible]);
  const recent = records
    .filter((r) => r.paneId === null)
    .slice(0, RECENT_LIMIT);
  const where = workspaceRoot ? folderName(workspaceRoot) : "your home folder";

  return (
    <div className="@container/picker absolute inset-0 overflow-y-auto bg-background px-4 py-5">
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight">
            Run an agent CLI here
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            Each one runs in a real terminal in {where}, and keeps running when
            you switch tabs or close this panel. Sign in inside the CLI as you
            normally do: Maurf never reads or stores its credentials.
          </p>
        </div>
        <ul className="grid grid-cols-1 gap-1.5 @min-[34rem]/picker:grid-cols-2">
          {entries.map((entry) => (
            <CliCard
              key={entry.id}
              entry={entry}
              detected={found.get(entry.program)}
              disabled={!hydrated}
              onStart={() =>
                void startAgentSession(entry.id, workspaceRoot, entry.command)
              }
            />
          ))}
          <CustomCard workspaceRoot={workspaceRoot} />
        </ul>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Start commands come from Launch agents in the new tab menu. A CLI
          Maurf can't find may still be an alias or shell function: Start
          tries it anyway.
        </p>
        {recent.length > 0 ? (
          <section
            aria-labelledby="agent-recent"
            className="flex flex-col gap-1"
          >
            <h3
              id="agent-recent"
              className="text-[11px] font-medium text-muted-foreground"
            >
              Recent sessions
            </h3>
            {recent.map((record) => (
              <RecentRow key={record.id} record={record} />
            ))}
          </section>
        ) : null}
      </div>
    </div>
  );
}

const startClass =
  "flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[12px] font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
const startStrong = "bg-cli/12 text-cli ring-1 ring-inset ring-cli/30 hover:bg-cli/20";
const startQuiet = "text-muted-foreground hover:bg-accent hover:text-foreground";

function CliCard({
  entry,
  detected,
  disabled,
  onStart,
}: {
  entry: { id: string; name: string; install: string; command: string };
  detected: DetectedCli | undefined;
  disabled: boolean;
  onStart: () => void;
}) {
  const missing = detected?.found === false;
  return (
    <li className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5">
      <CliLogo agent={entry.id} size={24} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12.5px] font-medium" title={entry.command}>
          {entry.name}
        </div>
        <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
          {!detected ? (
            "Checking…"
          ) : missing ? (
            "Not installed"
          ) : (
            <>
              <HugeiconsIcon icon={Tick02Icon} size={11} strokeWidth={2} className="shrink-0 text-state-done" />
              <span className="truncate">
                Installed{detected.version ? ` · ${detected.version}` : ""}
              </span>
            </>
          )}
        </div>
      </div>
      {missing ? (
        <>
          <button
            type="button"
            onClick={() => void openUrl(entry.install)}
            className={cn(startClass, "text-cli hover:bg-cli/10")}
          >
            Install guide
            <HugeiconsIcon icon={ArrowUpRight01Icon} size={12} strokeWidth={2} />
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onStart}
            title={`Start anyway: ${entry.command}`}
            className={cn(startClass, startQuiet, "px-1.5")}
          >
            Start
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={onStart}
          aria-label={`Start ${entry.name}`}
          className={cn(startClass, startStrong)}
        >
          Start
        </button>
      )}
    </li>
  );
}

/** Any other agent CLI: the user's own start command, typed into the shell. */
function CustomCard({ workspaceRoot }: { workspaceRoot: string | null }) {
  const [command, setCommand] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const start = () => {
    const checked = validateAgentLaunchCommand(command);
    if (!checked.ok) return setError(checked.error);
    setError(null);
    void startAgentSession(CUSTOM, workspaceRoot, checked.command);
  };
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-lg border border-dashed border-border bg-card/60 px-3 py-2.5 @min-[34rem]/picker:col-span-2">
      <div className="flex items-center gap-2.5">
        <CliLogo agent={CUSTOM} size={24} />
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="block text-[12.5px] font-medium">
            Custom command
          </label>
          <p className="truncate text-[11px] text-muted-foreground">
            Any other agent CLI, started from your shell
          </p>
        </div>
      </div>
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <input
          id={id}
          value={command}
          onChange={(e) => {
            setCommand(e.target.value);
            if (error) setError(null);
          }}
          placeholder="e.g. amp, or npx my-agent --flag"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11.5px] outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        <button type="submit" disabled={!command.trim()} className={cn(startClass, startStrong)}>
          Start
        </button>
      </form>
      {error ? (
        <p id={`${id}-error`} className="text-[11px] text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function RecentRow({ record }: { record: AgentSessionRecord }) {
  const status = useStatus(record);
  return (
    <div className="group flex h-9 items-center gap-2 rounded-md px-2 hover:bg-accent/50">
      <button
        type="button"
        onClick={() => selectAgentSession(record.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CliLogo agent={record.agent} size={14} />
        <span className="truncate text-[12px]">
          {cliName(record.agent, record.command)}
          <span className="text-muted-foreground"> · {folderName(record.cwd)}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
          <StatusDot tone={status.tone} />
          {when(record.endedAt ?? record.updatedAt)}
        </span>
      </button>
      <IconButton
        label={canResume(record) ? "Resume conversation" : "Restart agent"}
        onClick={() => void relaunchAgentSession(record.id)}
      >
        <HugeiconsIcon icon={RepeatIcon} size={13} strokeWidth={1.75} />
      </IconButton>
      <IconButton
        label="Remove from list"
        onClick={() => void forgetAgentSession(record.id)}
      >
        <HugeiconsIcon icon={Delete02Icon} size={13} strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}

function IconButton({
  label,
  pressed,
  danger,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  danger?: boolean;
  onClick: () => void;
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
            danger
              ? "bg-destructive/12 text-destructive hover:bg-destructive/20"
              : pressed
                ? "bg-brand-strong/15 text-brand-strong"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
