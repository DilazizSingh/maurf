import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  Alert02Icon,
  ArrowDown01Icon,
  Clock01Icon,
  File01Icon,
  PauseIcon,
  StopIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { usePresence } from "@/lib/usePresence";
import { memo, useEffect, useState } from "react";
import {
  getCompatModelInfo,
  getModel,
  isCompatModelId,
  type ModelId,
} from "../config";
import type { Todo } from "../lib/todos";
import { delegateName, useAgentsStore } from "../store/agentsStore";
import { useChatStore } from "../store/chatStore";
import {
  isTaskActive,
  type TaskRun,
  type TaskState,
  taskElapsedMs,
  useTaskStore,
} from "../store/taskStore";
import { useTodosStore } from "../store/todoStore";
import { CheckpointTimeline, useCheckpoints } from "./CheckpointTimeline";
import { overrideBudget, pauseTask, resumeTask } from "../lib/taskRuntime";
import { costLabel } from "../lib/usage";
import { toast } from "sonner";
import type { FileDrift } from "../lib/native";
import { checkBeforeResume, RESUMABLE } from "../lib/taskResume";
import { resumeRun, stopRun } from "../store/chatRuntime";
import { PanelDivider } from "./PanelChrome";

export const STATE_LABEL: Record<TaskState, string> = {
  queued: "Queued",
  thinking: "Thinking",
  tool: "Running a tool",
  "awaiting-approval": "Waiting for approval",
  paused: "Paused",
  failed: "Failed",
  done: "Done",
  stopped: "Stopped",
  interrupted: "Interrupted",
};

/** Each state's colour (tinted strip, chip) and icon: never colour alone. */
type Tone = { chip: string; strip: string; icon: IconSvgElement | null };
const RUNNING: Tone = { chip: "text-state-running bg-state-running/12", strip: "bg-state-running/[0.05]", icon: null };
const WAITING: Tone = { chip: "text-state-waiting bg-state-waiting/14", strip: "bg-state-waiting/[0.07]", icon: Alert02Icon };
const PAUSED: Tone = { chip: "text-state-paused bg-state-paused/14", strip: "bg-muted/40", icon: PauseIcon };
const TONE: Record<TaskState, Tone> = {
  queued: { ...PAUSED, icon: Clock01Icon },
  thinking: RUNNING,
  tool: RUNNING,
  "awaiting-approval": WAITING,
  paused: PAUSED,
  failed: { chip: "text-state-failed bg-state-failed/12", strip: "bg-state-failed/[0.06]", icon: Alert02Icon },
  done: { chip: "text-state-done bg-state-done/14", strip: "bg-state-done/[0.06]", icon: Tick02Icon },
  stopped: { ...PAUSED, icon: StopIcon },
  interrupted: { ...WAITING, icon: PauseIcon },
};

/** How long a finished task's strip stays before it fades. */
const DONE_SHOWN_MS = 4000;

const EMPTY_TODOS: Todo[] = [];

/**
 * The chat's agent status strip: state, plan step, elapsed time, cost and
 * model, Pause / Stop, and the files changed and checkpoints so far. Shown
 * while a task runs, waits or is paused, after it fails or stops, and for a
 * few seconds once it is done; `always` keeps it (History's current task).
 * Reads only the task store, so streamed tokens never re-render it.
 */
export const AgentTaskHeader = memo(function AgentTaskHeader({
  sessionId,
  always = false,
}: {
  sessionId: string;
  always?: boolean;
}) {
  const task = useTaskStore((s) => s.bySession[sessionId]);
  const recent = useRecentlyDone(task);
  const [pinned, setPinned] = useState(false);
  const shown = !!task && (always || task.state !== "done" || recent || pinned);
  const presence = usePresence(shown, 250);
  if (!task || !presence.mounted) return null;
  return (
    <div data-state={presence.state} className="maurf-reveal shrink-0">
      <div>
        <TaskHeader task={task} onSection={setPinned} />
      </div>
    </div>
  );
});

/** True for a few seconds after the task finished. */
function useRecentlyDone(task: TaskRun | undefined): boolean {
  const ended = task?.state === "done" ? (task.endedAt ?? 0) : 0;
  const [, rerender] = useState(0);
  const left = ended + DONE_SHOWN_MS - Date.now();
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => rerender((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [left]);
  return left > 0;
}

type Section = "files" | "checkpoints" | null;

function TaskHeader({ task, onSection }: { task: TaskRun; onSection: (open: boolean) => void }) {
  const sessionId = task.sessionId;
  const todos =
    useTodosStore((s) => s.bySession[sessionId]) ?? EMPTY_TODOS;
  const [section, setSection] = useState<Section>(null);
  const [restored, setRestored] = useState(0);
  const running = isTaskActive(task);
  const checkpoints = useCheckpoints(
    sessionId,
    `${task.checkpointId}:${running}:${restored}`,
  );
  const step = planStep(todos);
  const files = task.filesChanged;
  const toggle = (s: Section) => setSection((cur) => (cur === s ? null : s));
  // An open list keeps a finished task's strip from fading under the pointer.
  useEffect(() => onSection(section !== null), [section, onSection]);
  const capped = useChatStore(
    (s) => s.activeSessionId === sessionId && s.agentMeta.hitStepCap && task.state === "done",
  );
  /** Files changed outside the task since it stopped, awaiting the user's go. */
  const [drift, setDrift] = useState<{ files: FileDrift[]; unchecked: boolean } | null>(null);
  const [resuming, setResuming] = useState(false);
  const resumable = RESUMABLE.has(task.state);

  const resume = async (files: FileDrift[]) => {
    setResuming(true);
    setDrift(null);
    try {
      if (!(await resumeRun(sessionId, files)))
        toast.error("Could not resume the task", {
          description: "Wait for the current reply to finish and check a model is selected, then try again.",
        });
    } finally {
      setResuming(false);
    }
  };
  const startResume = async () => {
    setResuming(true);
    let files: FileDrift[] | null = null;
    try {
      files = await checkBeforeResume(sessionId);
    } catch {
      // Unknown: say so rather than assume nothing changed.
    }
    setResuming(false);
    if (files && files.length === 0) void resume([]);
    else setDrift({ files: files ?? [], unchecked: files === null });
  };

  const tone = capped ? WAITING : TONE[task.state];
  const label = capped
    ? "Step limit reached"
    : task.state === "thinking" || task.state === "tool"
      ? "Running"
      : STATE_LABEL[task.state];
  const spinning = running && task.state !== "awaiting-approval" && task.state !== "paused" && task.state !== "queued";
  const note = detail(task);
  return (
    <div className={cn("@container/strip border-b border-border/60 text-[11px]", tone.strip)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5">
        <span
          role="status"
          className={cn("flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 font-medium", tone.chip)}
        >
          {spinning ? (
            <Spinner className="size-3" />
          ) : tone.icon ? (
            <HugeiconsIcon icon={tone.icon} size={13} strokeWidth={2} />
          ) : null}
          {label}
        </span>
        {task.role ? <RoleBadge roleId={task.role} /> : null}
        {step ? <StepProgress step={step} /> : null}
        <span className="flex min-w-0 flex-1 basis-40 items-center text-muted-foreground">
          <Elapsed task={task} />
          {task.spent ? (
            <>
              <PanelDivider />
              <span
                className="shrink-0 tabular-nums"
                title={`What this task's model requests cost so far (${task.spent.tokens.toLocaleString()} tokens)`}
              >
                {costLabel(task.spent.cost, task.spent.unpriced)}
              </span>
            </>
          ) : null}
          <PanelDivider />
          <span className="max-w-40 shrink-0 truncate" title={`Model: ${modelLabel(task.modelId)}`}>
            {modelLabel(task.modelId)}
          </span>
          {note ? (
            <>
              <PanelDivider />
              <span className="min-w-0 truncate" title={note}>
                {note}
              </span>
            </>
          ) : null}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {files.length > 0 ? (
            <Toggle
              open={section === "files"}
              onClick={() => toggle("files")}
              title="Review the files this task changed"
            >
              <HugeiconsIcon icon={File01Icon} size={12} strokeWidth={1.75} />
              {files.length} file{files.length === 1 ? "" : "s"} changed
            </Toggle>
          ) : null}
          {checkpoints.length > 0 ? (
            <Toggle
              open={section === "checkpoints"}
              onClick={() => toggle("checkpoints")}
              title="Checkpoints: restore files to an earlier point"
            >
              <HugeiconsIcon icon={Clock01Icon} size={12} strokeWidth={1.75} />
              {checkpoints.length} checkpoint{checkpoints.length === 1 ? "" : "s"}
            </Toggle>
          ) : null}
          {running && task.state !== "queued" ? (
            <StripButton
              onClick={() =>
                task.state === "paused" ? resumeTask(sessionId) : pauseTask(sessionId)
              }
              title={
                task.state === "paused"
                  ? "Continue the task"
                  : "Hold the task before its next step"
              }
            >
              {task.state === "paused" ? "Resume" : "Pause"}
            </StripButton>
          ) : null}
          {resumable ? (
            <StripButton
              disabled={resuming || drift !== null}
              onClick={() => void startResume()}
              title="Continue from the last completed step"
            >
              {resuming ? "Checking…" : "Resume"}
            </StripButton>
          ) : null}
          {running ? (
            <StripButton danger onClick={() => void stopRun(sessionId)} title="Stop the task">
              Stop
            </StripButton>
          ) : null}
        </span>
      </div>
      {drift && resumable ? (
        <DriftNotice
          drift={drift}
          onContinue={() => void resume(drift.files)}
          onCancel={() => setDrift(null)}
        />
      ) : null}
      {task.budgetHold && task.state === "paused" ? (
        <BudgetNotice reason={task.budgetHold} onOverride={() => overrideBudget(sessionId)} />
      ) : null}
      {section === "files" && files.length > 0 ? <FilesChanged files={files} /> : null}
      {section === "checkpoints" ? (
        <CheckpointTimeline
          sessionId={sessionId}
          checkpoints={checkpoints}
          busy={running && task.state !== "paused" && task.state !== "awaiting-approval"}
          onRestored={() => setRestored((n) => n + 1)}
        />
      ) : null}
    </div>
  );
}

/** A hard budget limit paused the task before its next model request. */
function BudgetNotice({ reason, onOverride }: { reason: string; onOverride: () => void }) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/40 px-3 py-2" role="alert">
      <p className="text-foreground">{reason}</p>
      <p className="text-muted-foreground">
        Paused before the next request. Raise the limit and resume, or let this task go on.
      </p>
      <div className="flex justify-end gap-1">
        <button
          type="button"
          onClick={() => useChatStore.getState().openUsage()}
          className="rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          Open usage
        </button>
        <button
          type="button"
          onClick={onOverride}
          className="rounded bg-primary px-2 py-0.5 font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          Override for this task
        </button>
      </div>
    </div>
  );
}

function DriftNotice({
  drift,
  onContinue,
  onCancel,
}: {
  drift: { files: FileDrift[]; unchecked: boolean };
  onContinue: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/40 px-3 py-2" role="alert">
      <p className="text-foreground">
        {drift.unchecked
          ? "Could not check whether files changed since the task stopped."
          : `${drift.files.length} file${drift.files.length === 1 ? "" : "s"} changed since the task stopped. The agent will re-read ${drift.files.length === 1 ? "it" : "them"} and keep these changes.`}
      </p>
      {drift.files.length > 0 ? (
        <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto">
          {drift.files.map((d) => (
            <li key={d.path} className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <span className="shrink-0 rounded bg-amber-500/15 px-1 text-[10px] text-amber-700 dark:text-amber-300">
                {d.change}
              </span>
              <span className="truncate" title={d.path}>
                {basename(d.path)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex justify-end gap-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onContinue}
          className="rounded bg-primary px-2 py-0.5 font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          Resume anyway
        </button>
      </div>
    </div>
  );
}

function Toggle({
  open,
  onClick,
  title,
  children,
}: {
  open: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      title={title}
      className={cn(
        "flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 tabular-nums outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        open ? "border-border bg-accent text-foreground" : "border-border/70 text-muted-foreground",
      )}
    >
      {children}
      <HugeiconsIcon
        icon={ArrowDown01Icon}
        size={10}
        strokeWidth={2}
        className={cn("transition-transform", open && "rotate-180")}
      />
    </button>
  );
}

/** Pause and Resume as secondary buttons; Stop in red. */
function StripButton({
  onClick,
  title,
  danger,
  disabled,
  children,
}: {
  onClick: () => void;
  title: string;
  danger?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      disabled={disabled}
      className={cn(
        "h-6 shrink-0 cursor-pointer rounded-md px-2 font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        danger
          ? "bg-state-failed/12 text-state-failed hover:bg-state-failed/20"
          : "border border-border bg-background/60 text-foreground hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}

/** "Step 2 of 4", a thin bar, and the step's name. */
function StepProgress({ step }: { step: NonNullable<PlanStep> }) {
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5" title={step.title || undefined}>
      <span className="shrink-0 font-medium tabular-nums text-foreground">
        Step {step.index} of {step.total}
      </span>
      <span aria-hidden className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-foreground/10">
        <span
          className="block h-full rounded-full bg-state-running transition-[width] duration-[var(--dur-base)]"
          style={{ width: `${Math.round((step.index / Math.max(1, step.total)) * 100)}%` }}
        />
      </span>
      {step.title ? <span className="min-w-0 max-w-48 truncate text-muted-foreground">{step.title}</span> : null}
    </span>
  );
}

function FilesChanged({ files }: { files: string[] }) {
  const openFileAt = useChatStore((s) => s.live.openFileAt);
  return (
    <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto px-3 pb-1.5">
      {files.map((path) => (
        <li key={path}>
          <button
            type="button"
            onClick={() => openFileAt(path, 1)}
            className="flex w-full min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-left font-mono text-[10.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <HugeiconsIcon icon={File01Icon} size={10} strokeWidth={1.75} className="shrink-0 opacity-60" />
            <span className="shrink-0 text-foreground">{basename(path)}</span>
            <span className="truncate opacity-60">{path}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Ticks once a second while the task runs; only this span re-renders. */
function Elapsed({ task }: { task: TaskRun }) {
  const active = isTaskActive(task);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return (
    <span className="shrink-0 font-mono tabular-nums text-muted-foreground" title="Elapsed">
      {formatDuration(taskElapsedMs(task, now))}
    </span>
  );
}

type PlanStep = { index: number; total: number; title: string } | null;

function planStep(todos: Todo[]): PlanStep {
  if (todos.length === 0) return null;
  const i = todos.findIndex((t) => t.status === "in_progress");
  if (i >= 0) return { index: i + 1, total: todos.length, title: todos[i].title };
  const done = todos.filter((t) => t.status === "completed").length;
  return { index: done, total: todos.length, title: "" };
}

/** What the chip and step leave out: the tool, a wait, an error, what a stop left. */
function detail(task: TaskRun): string {
  const parts: string[] = [];
  const wait = providerWaitLabel(task);
  if (wait) parts.push(wait);
  if (task.state === "tool" && task.step) parts.push(task.step);
  if (task.state === "failed" && task.error) parts.push(task.error);
  if (task.state === "queued" && task.waitingFor) parts.push(`waiting for “${task.waitingFor}”`);
  if (task.state === "stopped" || task.state === "interrupted") {
    const n = task.filesChanged.length;
    parts.push(n === 0 ? "no files changed" : `changed ${n} file${n === 1 ? "" : "s"} before it stopped`);
  }
  return parts.join(" · ");
}

/** Its next request waits because of the provider's limits. */
export function providerWaitLabel(task: TaskRun | undefined): string | null {
  const wait = task?.providerWait;
  if (!wait || !isTaskActive(task)) return null;
  return wait.seconds > 0
    ? `${wait.label} is limiting requests, waiting ${wait.seconds}s`
    : `waiting its turn at ${wait.label}`;
}

/** Which specialist is acting in this task. */
export function RoleBadge({ roleId }: { roleId: string }) {
  const name = useAgentsStore((s) => delegateName(s, roleId));
  return (
    <span
      className="shrink-0 rounded bg-brand-strong/15 px-1.5 py-px text-[10px] font-medium text-brand-strong"
      title={`${name} specialist is acting in this task`}
    >
      {name}
    </span>
  );
}

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function modelLabel(id: string): string {
  if (isCompatModelId(id))
    return getCompatModelInfo(id, usePreferencesStore.getState().customEndpoints).label;
  try {
    return getModel(id as ModelId).label;
  } catch {
    // Auto's choice at a gateway: "openrouter:vendor/model".
    return id.slice(id.lastIndexOf("/") + 1);
  }
}

function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}
