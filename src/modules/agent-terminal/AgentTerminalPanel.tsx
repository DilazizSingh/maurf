import {
  Delete02Icon,
  PauseIcon,
  PlusSignIcon,
  RepeatIcon,
  StopIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AgentIcon } from "@/modules/agents/lib/agentIcon";
import { displayAgent } from "@/modules/agents/lib/format";
import { AGENT_LAUNCHERS } from "@/modules/agents/lib/launcher";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { TerminalPane } from "@/modules/terminal/TerminalPane";
import { type AgentSessionRecord, agentTerminalApi } from "./lib/api";
import { type StatusTone, sessionStatus } from "./lib/status";
import {
  agentTerminalExited,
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

const RECENT_LIMIT = 8;

const TONE_DOT: Record<StatusTone, string> = {
  busy: "bg-brand-strong",
  attention: "bg-attention maurf-attention-pulse",
  ok: "bg-success",
  danger: "bg-destructive",
  muted: "bg-muted-foreground/50",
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
 * PTY and GPU terminal), one per session. Sessions outlive the panel: closing
 * it detaches their terminals, it does not end them.
 */
export function AgentTerminalPanel({
  workspaceRoot,
}: {
  workspaceRoot: string | null;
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
          const shown = !showPicker && record.id === active?.id;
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
          <AgentPicker workspaceRoot={workspaceRoot} records={records} />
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
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2">
      <div
        role="tablist"
        aria-label="Agent sessions"
        className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        {sessions.map((record) => (
          <SessionChip
            key={record.id}
            record={record}
            active={record.id === activeId}
          />
        ))}
      </div>
      <IconButton
        label="New agent session"
        pressed={picking}
        onClick={() => setAgentPicking(!picking)}
      >
        <HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={2} />
      </IconButton>
    </div>
  );
}

function SessionChip({
  record,
  active,
}: {
  record: AgentSessionRecord;
  active: boolean;
}) {
  const status = useStatus(record);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      title={`${displayAgent(record.agent)} in ${record.cwd ?? "home folder"}: ${status.label}`}
      onClick={() => selectAgentSession(record.id)}
      className={cn(
        "flex h-7 max-w-44 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <AgentIcon agent={record.agent} size={13} className="shrink-0" />
      <span className="truncate">{folderName(record.cwd)}</span>
      <StatusDot tone={status.tone} />
    </button>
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
        {displayAgent(record.agent)}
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
                ? `Click again to stop ${displayAgent(record.agent)}`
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
        <AgentIcon
          agent={record.agent}
          size={24}
          className="text-muted-foreground"
        />
        <div>
          <h2 className="text-[14px] font-semibold">
            {displayAgent(record.agent)} session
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
              ? `Resume starts ${displayAgent(record.agent)} again on the same conversation.`
              : "Restart runs its start command again in a new terminal."}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void relaunchAgentSession(record.id)}
            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <HugeiconsIcon icon={RepeatIcon} size={13} strokeWidth={2} />
            {resume ? "Resume conversation" : "Restart agent"}
          </button>
          <button
            type="button"
            onClick={() => void forgetAgentSession(record.id)}
            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-[12px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
}: {
  workspaceRoot: string | null;
  records: AgentSessionRecord[];
}) {
  const commands = usePreferencesStore((s) => s.agentLaunchCommands);
  const hydrated = usePreferencesStore((s) => s.hydrated);
  const programs = useMemo(
    () =>
      AGENT_LAUNCHERS.map(
        ({ id }) => commands[id].trim().split(/\s+/)[0] ?? "",
      ),
    [commands],
  );
  const [found, setFound] = useState<boolean[] | null>(null);
  useEffect(() => {
    let current = true;
    agentTerminalApi.detect(programs).then(
      (result) => current && setFound(result),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [programs]);
  const recent = records
    .filter((r) => r.paneId === null)
    .slice(0, RECENT_LIMIT);

  return (
    <div className="absolute inset-0 overflow-y-auto bg-background px-4 py-5">
      <div className="mx-auto flex max-w-md flex-col gap-5">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight">
            Run a CLI agent here
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            It runs in{" "}
            {workspaceRoot ? folderName(workspaceRoot) : "your home folder"}{" "}
            through your shell, and keeps running when you close this panel.
            Start commands come from Launch agents in the new tab menu.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {AGENT_LAUNCHERS.map((agent, index) => {
            const missing = found?.[index] === false;
            return (
              <button
                key={agent.id}
                type="button"
                disabled={!hydrated}
                onClick={() => void startAgentSession(agent.id, workspaceRoot)}
                title={commands[agent.id]}
                className="flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-lg border border-border bg-card px-3 py-2.5 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <span className="flex items-center gap-2 text-[12.5px] font-medium">
                  <AgentIcon agent={agent.id} size={15} className="shrink-0" />
                  {displayAgent(agent.id)}
                </span>
                <span className="max-w-full truncate font-mono text-[10.5px] text-muted-foreground">
                  {missing ? "Not found on PATH" : commands[agent.id]}
                </span>
              </button>
            );
          })}
        </div>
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

function RecentRow({ record }: { record: AgentSessionRecord }) {
  const status = useStatus(record);
  return (
    <div className="group flex h-9 items-center gap-2 rounded-md px-2 hover:bg-accent/50">
      <button
        type="button"
        onClick={() => selectAgentSession(record.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <AgentIcon
          agent={record.agent}
          size={13}
          className="shrink-0 text-muted-foreground"
        />
        <span className="truncate text-[12px]">{folderName(record.cwd)}</span>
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
