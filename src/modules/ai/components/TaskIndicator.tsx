import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { openSession, sessionTitle } from "../lib/backgroundTasks";
import { isPaused, pauseTask, resumeTask } from "../lib/taskRuntime";
import { stopAllRuns, stopRun } from "../store/chatRuntime";
import { delegateName, useAgentsStore } from "../store/agentsStore";
import { useChatStore } from "../store/chatStore";
import { isTaskActive, type TaskRun, useTaskStore } from "../store/taskStore";
import { modelLabel, providerWaitLabel, STATE_LABEL } from "./AgentTaskHeader";

/**
 * Running agent tasks, across chats, in the AI panel header: their state, and
 * Open / Pause / Stop for each, so work can go on in the background.
 */
export function TaskIndicator() {
  const tasks = useTaskStore(
    useShallow((s) => Object.values(s.bySession).filter((t) => isTaskActive(t))),
  );
  const activeId = useChatStore((s) => s.activeSessionId);
  // Titles only matter while the menu renders; read them fresh each render.
  useChatStore((s) => s.sessions);
  const needsYou = tasks.filter((t) => t.state === "awaiting-approval").length;
  const sorted = useMemo(
    () => [...tasks].sort((a, b) => a.startedAt - b.startedAt),
    [tasks],
  );
  if (tasks.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${tasks.length} agent task${tasks.length === 1 ? "" : "s"} running`}
          title="Agent tasks"
          className={cn(
            "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            needsYou > 0
              ? "bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {needsYou > 0 ? (
            <span className="size-1.5 rounded-full bg-amber-500 maurf-attention-pulse" />
          ) : (
            <Spinner className="size-3" />
          )}
          <span className="tabular-nums">{tasks.length}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="flex items-center justify-between text-[11px] text-muted-foreground">
          Agent tasks
          {tasks.length > 1 ? (
            <RowButton destructive onClick={() => void stopAllRuns()}>
              Stop all agents
            </RowButton>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {sorted.map((t) => (
          <TaskRow key={t.sessionId} task={t} current={t.sessionId === activeId} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TaskRow({ task, current }: { task: TaskRun; current: boolean }) {
  const paused = isPaused(task.sessionId);
  const roleName = useAgentsStore((s) => (task.role ? delegateName(s, task.role) : null));
  const wait = providerWaitLabel(task);
  return (
    <div className="flex flex-col gap-1 rounded-sm px-2 py-1.5 text-[11.5px]">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            task.state === "awaiting-approval" || task.state === "paused"
              ? "bg-amber-500"
              : task.state === "queued"
                ? "bg-muted-foreground/60"
                : "bg-brand-strong",
          )}
        />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {sessionTitle(task.sessionId)}
        </span>
        <span className="shrink-0 text-[10.5px] text-muted-foreground">
          {STATE_LABEL[task.state]}
        </span>
      </div>
      <div className="truncate pl-3 text-[10.5px] text-muted-foreground">
        {roleName ? `${roleName} · ` : ""}
        {modelLabel(task.modelId)}
      </div>
      {task.step || task.waitingFor || wait ? (
        <div className="truncate pl-3 text-[10.5px] text-muted-foreground">
          {task.state === "queued" && task.waitingFor
            ? `Waiting for “${task.waitingFor}”`
            : (wait ?? task.step)}
        </div>
      ) : null}
      <div className="flex items-center justify-end gap-1">
        {!current ? (
          <RowButton onClick={() => openSession(task.sessionId)}>Open</RowButton>
        ) : null}
        {task.state !== "queued" ? (
          <RowButton
            onClick={() =>
              paused ? resumeTask(task.sessionId) : pauseTask(task.sessionId)
            }
          >
            {paused ? "Resume" : "Pause"}
          </RowButton>
        ) : null}
        <RowButton destructive onClick={() => void stopRun(task.sessionId)}>
          Stop
        </RowButton>
      </div>
    </div>
  );
}

function RowButton({
  onClick,
  destructive,
  children,
}: {
  onClick: () => void;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded px-1.5 py-0.5 text-[10.5px] font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
        destructive
          ? "text-destructive hover:bg-destructive/10"
          : "text-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}
