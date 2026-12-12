import {
  AiNetworkIcon,
  Settings01Icon,
  TaskDaily01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "@/lib/utils";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { openSession, sessionTitle } from "../lib/backgroundTasks";
import { isPaused, pauseTask, resumeTask } from "../lib/taskRuntime";
import { useBoardStore } from "../store/boardStore";
import {
  childRoles,
  missionRuns,
  stopAllRuns,
  stopRun,
} from "../store/chatRuntime";
import { delegateName, useAgentsStore } from "../store/agentsStore";
import { useChatStore } from "../store/chatStore";
import { useMissionStore } from "../store/missionStore";
import { isTaskActive, type TaskRun, useTaskStore } from "../store/taskStore";
import { AGENT_ICONS } from "./AgentSwitcher";
import { modelLabel, providerWaitLabel, STATE_LABEL } from "./AgentTaskHeader";

const SECTION = "text-[11px] font-medium text-muted-foreground";

/**
 * The Tasks tab: Maurf's own agents at work across chats (Open, Pause and
 * Stop for each, so work goes on in the background), the plans running
 * parallel agents with the way to Mission Control, and the specialists.
 */
export function TasksView() {
  const tasks = useTaskStore(
    useShallow((s) =>
      Object.values(s.bySession).filter((t) => isTaskActive(t)),
    ),
  );
  const activeId = useChatStore((s) => s.activeSessionId);
  // Titles only matter while the list renders; read them fresh each render.
  useChatStore((s) => s.sessions);
  const sorted = useMemo(
    () => [...tasks].sort((a, b) => a.startedAt - b.startedAt),
    [tasks],
  );

  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        <section
          aria-labelledby="tasks-running"
          className="flex flex-col gap-1"
        >
          <div className="flex items-center justify-between">
            <h2 id="tasks-running" className={SECTION}>
              Running now{tasks.length ? ` · ${tasks.length}` : ""}
            </h2>
            {tasks.length > 1 ? (
              <RowButton destructive onClick={() => void stopAllRuns()}>
                Stop all agents
              </RowButton>
            ) : null}
          </div>
          {sorted.length === 0 ? (
            <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-[12px] text-muted-foreground">
              No Maurf task is running. Ask for a change in Agent mode, or plan
              a bigger goal for several agents.
              <RowButton onClick={() => useChatStore.getState().focusInput()}>
                Go to Chat
              </RowButton>
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-border/60 rounded-lg border border-border bg-card">
              {sorted.map((t) => (
                <li key={t.sessionId}>
                  <TaskRow task={t} current={t.sessionId === activeId} />
                </li>
              ))}
            </ul>
          )}
        </section>
        <Plans />
        <Specialists />
      </div>
    </div>
  );
}

/** Every chat's plan board, and Mission Control for all of them. */
function Plans() {
  const boards = useBoardStore((s) => s.bySession);
  useChatStore((s) => s.sessions);
  const asking = useTaskStore(
    (s) =>
      Object.values(s.bySession).filter(
        (t) =>
          t.state === "awaiting-approval" &&
          (childRoles.has(t.sessionId) || missionRuns.has(t.sessionId)),
      ).length,
  );
  const list = Object.values(boards)
    .filter((b) => b.subtasks.length > 0)
    .sort((a, b) => b.created_ms - a.created_ms);
  const working = list.reduce(
    (n, b) => n + b.subtasks.filter((x) => x.state === "running").length,
    0,
  );
  return (
    <section aria-labelledby="tasks-plans" className="flex flex-col gap-1">
      <h2 id="tasks-plans" className={SECTION}>
        Plans and parallel agents
      </h2>
      {list.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/60 rounded-lg border border-border bg-card">
          {list.map((b) => {
            const done = b.subtasks.filter((x) => x.state === "done").length;
            const running = b.subtasks.filter(
              (x) => x.state === "running",
            ).length;
            return (
              <li
                key={b.session}
                className="flex items-center gap-2 px-2.5 py-2 text-[12px]"
              >
                <HugeiconsIcon
                  icon={TaskDaily01Icon}
                  size={14}
                  strokeWidth={1.75}
                  className="shrink-0 text-tab-tasks"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium" title={b.goal}>
                    {b.goal || sessionTitle(b.session)}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {done} of {b.subtasks.length} done
                    {running ? ` · ${running} running` : ""}
                  </span>
                </span>
                <RowButton onClick={() => openSession(b.session)}>
                  Open board
                </RowButton>
              </li>
            );
          })}
        </ul>
      ) : null}
      <button
        type="button"
        onClick={() => useChatStore.getState().live.openMission()}
        className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-2.5 py-2 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HugeiconsIcon
          icon={AiNetworkIcon}
          size={15}
          strokeWidth={1.75}
          className="shrink-0 text-tab-tasks"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] font-medium">
            Open Mission Control
          </span>
          <span
            className={cn(
              "block truncate text-[11px]",
              asking ? "text-state-waiting" : "text-muted-foreground",
            )}
          >
            {asking
              ? `${asking} agent${asking === 1 ? "" : "s"} waiting for your approval`
              : working
                ? `${working} agent${working === 1 ? "" : "s"} working`
                : "Run several agents on one goal, with a task board"}
          </span>
        </span>
      </button>
    </section>
  );
}

/** The built-in specialists: pick one for the chat, or manage them. */
function Specialists() {
  useAgentsStore((s) => s.roles);
  useAgentsStore((s) => s.customAgents);
  const activeId = useAgentsStore((s) => s.activeId);
  const list = useAgentsStore
    .getState()
    .all()
    .filter((a) => a.roleId || !a.builtIn);
  const use = (id: string) => {
    useAgentsStore.getState().setActiveId(id);
    useChatStore.getState().focusInput();
  };
  return (
    <section
      aria-labelledby="tasks-specialists"
      className="flex flex-col gap-1"
    >
      <div className="flex items-center justify-between">
        <h2 id="tasks-specialists" className={SECTION}>
          Specialist agents
        </h2>
        <span className="flex gap-0.5">
          <RowButton onClick={() => useMissionStore.getState().openLibrary()}>
            Agent library
          </RowButton>
          <RowButton onClick={() => useChatStore.getState().openAiSettings()}>
            <HugeiconsIcon
              icon={Settings01Icon}
              size={11}
              strokeWidth={1.75}
              className="mr-1 inline"
            />
            Manage
          </RowButton>
        </span>
      </div>
      {list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-[12px] text-muted-foreground">
          No specialists yet. Add them in the agent library, or set them up in
          Manage.
        </p>
      ) : null}
      <ul className="grid grid-cols-1 gap-1 @min-[30rem]:grid-cols-2">
        {list.map((a) => {
          const Icon = AGENT_ICONS[a.icon] ?? AiNetworkIcon;
          const on = a.id === activeId;
          return (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => use(a.id)}
                aria-pressed={on}
                title={a.description}
                className={cn(
                  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
                  on ? "bg-accent text-foreground" : "hover:bg-accent/60",
                )}
              >
                <HugeiconsIcon
                  icon={Icon}
                  size={13}
                  strokeWidth={1.75}
                  className="shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                {on ? (
                  <span className="shrink-0 text-[10.5px] text-muted-foreground">
                    In use
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TaskRow({ task, current }: { task: TaskRun; current: boolean }) {
  const paused = isPaused(task.sessionId);
  const roleName = useAgentsStore((s) =>
    task.role ? delegateName(s, task.role) : null,
  );
  const wait = providerWaitLabel(task);
  return (
    <div className="flex flex-col gap-1 px-2.5 py-2 text-[12px]">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            task.state === "awaiting-approval"
              ? "bg-state-waiting maurf-attention-pulse"
              : task.state === "paused" || task.state === "queued"
                ? "bg-state-paused/60"
                : "bg-state-running",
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
          <RowButton onClick={() => openSession(task.sessionId)}>
            Open
          </RowButton>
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
