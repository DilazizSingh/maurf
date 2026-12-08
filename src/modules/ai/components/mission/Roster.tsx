import { type UIMessage, useChat } from "@ai-sdk/react";
import { PauseIcon, PlayIcon, StopIcon } from "@hugeicons/core-free-icons";
import { getToolName, isToolUIPart, type ToolUIPart } from "ai";
import { memo } from "react";
import { cn } from "@/lib/utils";
import type { Board, Subtask } from "../../lib/native";
import { isPaused, pauseTask, resumeTask } from "../../lib/taskRuntime";
import { stopRun } from "../../store/chatRuntime";
import { getChat } from "../../store/chatStore";
import { ORCHESTRATOR } from "../../store/missionStore";
import { isTaskActive, type TaskRun } from "../../store/taskStore";
import { modelLabel, providerWaitLabel } from "../AgentTaskHeader";
import { REJECTED_REASON } from "../AiChat";
import { AiToolApproval } from "../AiToolApproval";
import {
  IconButton,
  SECTION,
  StatusText,
  useAgentName,
  useModelName,
  usage,
} from "./shared";
import {
  type AgentStatus,
  chatStatus,
  STATUS,
  subtaskLabel,
  subtaskStatus,
} from "./status";

type Tasks = Record<string, TaskRun>;

/** Every agent of a run, the orchestrator first: role, model, status, what it does now and what it used. */
export const Roster = memo(function Roster({
  board,
  session,
  tasks,
  selected,
  onSelect,
}: {
  board: Board | undefined;
  session: string;
  tasks: Tasks;
  selected: string | null;
  onSelect: (agent: string) => void;
}) {
  const working =
    board?.subtasks.filter((s) => s.state === "running").length ?? 0;
  return (
    <section aria-labelledby="mc-agents" className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h3 id="mc-agents" className={SECTION}>
          Agents
        </h3>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {board
            ? `${working} working · ${board.subtasks.length} in the plan`
            : "Planning"}
        </span>
      </div>
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(15.5rem,1fr))]">
        <Orchestrator
          session={session}
          board={board}
          task={tasks[session]}
          selected={selected === ORCHESTRATOR}
          onSelect={() => onSelect(ORCHESTRATOR)}
        />
        {board?.subtasks.map((s) => (
          <AgentCard
            key={s.id}
            s={s}
            board={board}
            task={s.child ? tasks[s.child] : undefined}
            selected={selected === s.id}
            onSelect={() => onSelect(s.id)}
          />
        ))}
      </ul>
    </section>
  );
});

/** What a working agent does right now, in one line. */
export function currentAction(task: TaskRun | undefined): string | null {
  if (!task || !isTaskActive(task)) return null;
  if (task.budgetHold) return task.budgetHold;
  if (task.state === "awaiting-approval") return "Asks before a risky action";
  if (task.state === "paused") return "Paused before its next step";
  return providerWaitLabel(task) ?? task.step ?? "Thinking";
}

function subtaskAction(
  s: Subtask,
  board: Board,
  task: TaskRun | undefined,
): string {
  if (s.state === "running") return currentAction(task) ?? "Starting";
  if (s.state === "proposed")
    return "Handed over by another agent; runs once you agree";
  if (s.state === "pending") {
    const waits = s.deps.filter(
      (d) => board.subtasks.find((x) => x.id === d)?.state !== "done",
    );
    return waits.length
      ? `Starts after ${waits.map((d) => board.subtasks.find((x) => x.id === d)?.title ?? d).join(", ")}`
      : board.state === "draft"
        ? "Starts when you run the plan"
        : "Waiting for a free slot";
  }
  if (s.state === "done")
    return s.files.length
      ? `Changed ${s.files.length} file${s.files.length === 1 ? "" : "s"}`
      : "Finished without file changes";
  return s.result?.split("\n")[0] ?? STATUS[subtaskStatus(s, task)].label;
}

const AgentCard = memo(function AgentCard({
  s,
  board,
  task,
  selected,
  onSelect,
}: {
  s: Subtask;
  board: Board;
  task: TaskRun | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  const name = useAgentName(s.role);
  const own = useModelName(s.model);
  const status = subtaskStatus(s, task);
  const running = s.state === "running" && !!s.child;
  return (
    <Card
      status={status}
      selected={selected}
      onSelect={onSelect}
      name={name}
      title={s.title}
      statusLabel={subtaskLabel(s, status)}
      action={subtaskAction(s, board, task)}
      model={
        running && task ? modelLabel(task.modelId) : (own ?? "Agent's model")
      }
      used={usage(s.tokens, s.cost)}
      controls={
        running && s.child ? (
          <Controls session={s.child} task={task} stopLabel={`Stop ${name}`} />
        ) : null
      }
      approval={
        status === "approval" && s.child ? (
          <InlineApproval session={s.child} />
        ) : null
      }
    />
  );
});

const Orchestrator = memo(function Orchestrator({
  session,
  board,
  task,
  selected,
  onSelect,
}: {
  session: string;
  board: Board | undefined;
  task: TaskRun | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = chatStatus(task);
  const spent = task?.spent;
  const live = isTaskActive(task);
  return (
    <Card
      status={status}
      selected={selected}
      onSelect={onSelect}
      name="Orchestrator"
      title={
        board
          ? "Plans, coordinates and merges"
          : "Reading the code and drafting a plan"
      }
      statusLabel={
        status === "idle" &&
        board &&
        board.state !== "done" &&
        board.state !== "cancelled"
          ? "Coordinating"
          : undefined
      }
      action={currentAction(task) ?? (board ? null : "Waiting to start")}
      model={task ? modelLabel(task.modelId) : "Chat's model"}
      used={
        spent ? usage(spent.tokens, spent.cost, spent.unpriced) : "No usage yet"
      }
      controls={
        live ? (
          <Controls
            session={session}
            task={task}
            stopLabel="Stop the run and every agent"
          />
        ) : null
      }
      approval={
        status === "approval" ? <InlineApproval session={session} /> : null
      }
    />
  );
});

function Card({
  status,
  selected,
  onSelect,
  name,
  title,
  statusLabel,
  action,
  model,
  used,
  controls,
  approval,
}: {
  status: AgentStatus;
  selected: boolean;
  onSelect: () => void;
  name: string;
  title: string;
  statusLabel?: string;
  action: string | null;
  model: string;
  used: string;
  controls: React.ReactNode;
  approval: React.ReactNode;
}) {
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col rounded-lg border bg-card shadow-[var(--mf-shadow-1)] transition-colors duration-[var(--dur-fast)]",
        selected
          ? "border-brand-strong/60"
          : "border-border hover:border-border hover:bg-accent/30",
        approval && "col-span-full border-attention/50",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`${name}, ${statusLabel ?? STATUS[status].label}: ${title}. Show details`}
        className="flex min-w-0 flex-col gap-1 rounded-t-lg px-3 pt-2.5 pb-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-foreground">
            {name}
          </span>
          <StatusText status={status} label={statusLabel} />
        </span>
        <span
          className="truncate text-[11.5px] text-muted-foreground"
          title={title}
        >
          {title}
        </span>
        <span
          className={cn(
            "truncate text-[11.5px]",
            action ? "text-foreground/90" : "text-muted-foreground",
          )}
          title={action ?? undefined}
        >
          {action ?? " "}
        </span>
      </button>
      <div className="flex min-w-0 items-center gap-1 px-3 pb-2">
        <span
          className="min-w-0 flex-1 truncate text-[10.5px] tabular-nums text-muted-foreground"
          title={`${model} · ${used}`}
        >
          {model} · {used}
        </span>
        {controls}
      </div>
      {approval ? (
        <div className="flex flex-col gap-2 border-t border-border/70 p-2">
          {approval}
        </div>
      ) : null}
    </li>
  );
}

/** Pause, Resume and Stop for one agent's chat. */
export function Controls({
  session,
  task,
  stopLabel,
}: {
  session: string;
  task: TaskRun | undefined;
  stopLabel: string;
}) {
  const paused = task?.state === "paused" || isPaused(session);
  return (
    <>
      {task?.state === "queued" ? null : (
        <IconButton
          label={paused ? "Resume" : "Pause before its next step"}
          icon={paused ? PlayIcon : PauseIcon}
          onClick={() => (paused ? resumeTask(session) : pauseTask(session))}
        />
      )}
      <IconButton
        label={stopLabel}
        icon={StopIcon}
        tone="danger"
        onClick={() => void stopRun(session)}
      />
    </>
  );
}

type Asking = Extract<ToolUIPart, { state: "approval-requested" }>;

/** The risky actions an agent waits on, answered right where it shows. */
export function InlineApproval({ session }: { session: string }) {
  const chat = getChat(session);
  return chat ? <Approvals session={session} chat={chat} /> : null;
}

function Approvals({
  session,
  chat,
}: {
  session: string;
  chat: NonNullable<ReturnType<typeof getChat>>;
}) {
  const { messages, addToolApprovalResponse } = useChat<UIMessage>({
    chat,
    experimental_throttle: 250,
  });
  const last = messages[messages.length - 1];
  const asking =
    last?.role === "assistant"
      ? last.parts.filter(
          (p): p is Asking =>
            isToolUIPart(p) && p.state === "approval-requested",
        )
      : [];
  return asking.map((p) => (
    <AiToolApproval
      key={p.approval.id}
      part={p}
      toolName={getToolName(p)}
      sessionId={session}
      onRespond={(approved) =>
        void addToolApprovalResponse({
          id: p.approval.id,
          approved,
          ...(approved ? {} : { reason: REJECTED_REASON }),
        })
      }
    />
  ));
}
