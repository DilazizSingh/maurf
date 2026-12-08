import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { ArrowDown01Icon, Clock01Icon, File01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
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
import { resumeRun } from "../store/chatRuntime";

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

const DOT: Partial<Record<TaskState, string>> = {
  "awaiting-approval": "bg-amber-500 maurf-attention-pulse",
  paused: "bg-amber-500",
  queued: "bg-muted-foreground/60",
  failed: "bg-destructive",
  done: "bg-success",
  stopped: "bg-muted-foreground/60",
  interrupted: "bg-amber-500",
};

const EMPTY_TODOS: Todo[] = [];

/**
 * Compact live status of the chat's agent task: state, plan step, elapsed
 * time, model and the files changed so far. Reads only the task store, so
 * streamed tokens never re-render it.
 */
export const AgentTaskHeader = memo(function AgentTaskHeader({
  sessionId,
}: {
  sessionId: string;
}) {
  const task = useTaskStore((s) => s.bySession[sessionId]);
  if (!task) return null;
  return <TaskHeader task={task} />;
});

type Section = "files" | "checkpoints" | null;

function TaskHeader({ task }: { task: TaskRun }) {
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

  return (
    <div className="@container shrink-0 border-b border-border/40 bg-muted/40 text-[11px]">
      <div className="flex items-center gap-2 px-3 py-1.5">
        {running && task.state !== "awaiting-approval" && task.state !== "paused" && task.state !== "queued" ? (
          <Spinner className="size-3 shrink-0" />
        ) : (
          <span className={cn("size-1.5 shrink-0 rounded-full", DOT[task.state])} />
        )}
        <span className="shrink-0 font-medium text-foreground">
          {STATE_LABEL[task.state]}
        </span>
        {task.role ? <RoleBadge roleId={task.role} /> : null}
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {detail(task, step)}
        </span>
        <Elapsed task={task} />
        {task.spent ? (
          <span
            className="shrink-0 tabular-nums text-muted-foreground"
            title={`What this task's model requests cost so far (${task.spent.tokens.toLocaleString()} tokens)`}
          >
            {costLabel(task.spent.cost, task.spent.unpriced)}
          </span>
        ) : null}
        <span
          className="hidden max-w-28 shrink-0 truncate text-muted-foreground @min-[22rem]:inline"
          title="Model in use"
        >
          {modelLabel(task.modelId)}
        </span>
        {running && task.state !== "queued" ? (
          <button
            type="button"
            onClick={() =>
              task.state === "paused" ? resumeTask(sessionId) : pauseTask(sessionId)
            }
            title={
              task.state === "paused"
                ? "Continue the task"
                : "Hold the task before its next step"
            }
            className="shrink-0 rounded px-1.5 py-0.5 font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {task.state === "paused" ? "Resume" : "Pause"}
          </button>
        ) : null}
        {resumable ? (
          <button
            type="button"
            disabled={resuming || drift !== null}
            onClick={() => void startResume()}
            title="Continue from the last completed step"
            className="shrink-0 rounded px-1.5 py-0.5 font-medium text-brand-strong transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          >
            {resuming ? "Checking…" : "Resume"}
          </button>
        ) : null}
        {files.length > 0 ? (
          <Toggle
            open={section === "files"}
            onClick={() => toggle("files")}
            title="Files changed by this task"
          >
            {files.length} file{files.length === 1 ? "" : "s"}
          </Toggle>
        ) : null}
        {checkpoints.length > 0 ? (
          <Toggle
            open={section === "checkpoints"}
            onClick={() => toggle("checkpoints")}
            title="Checkpoints: restore files to an earlier point"
          >
            <HugeiconsIcon icon={Clock01Icon} size={11} strokeWidth={1.75} />
            {checkpoints.length}
          </Toggle>
        ) : null}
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
        "flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        open ? "bg-muted text-foreground" : "text-muted-foreground",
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

function detail(task: TaskRun, step: PlanStep): string {
  const parts: string[] = [];
  if (step) parts.push(`Step ${step.index}/${step.total}${step.title ? ` · ${step.title}` : ""}`);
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
