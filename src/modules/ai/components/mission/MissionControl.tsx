import { Add01Icon, AiNetworkIcon, StopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { openSession } from "../../lib/backgroundTasks";
import { previewExport, runSource } from "../../lib/teamSetup";
import { type Board, native, type RunSummary } from "../../lib/native";
import { costLabel, formatCost, formatTokens } from "../../lib/usage";
import { useBoardStore } from "../../store/boardStore";
import { stopRun } from "../../store/chatRuntime";
import { useChatStore } from "../../store/chatStore";
import { type MissionSection, useMissionStore } from "../../store/missionStore";
import {
  isTaskActive,
  type TaskRun,
  useTaskStore,
} from "../../store/taskStore";
import { Decision, GitQuestion } from "../PlanBoard";
import { PlanDraft } from "../PlanDraft";
import { SharedContext, TeamQuestion, useTeam } from "../PlanTeam";
import { AgentDetail } from "./AgentDetail";
import { Library } from "./Library";
import { Feed } from "./Feed";
import { NewRun } from "./NewRun";
import { Review } from "./Review";
import { Roster } from "./Roster";
import { ago, Empty, SECTION } from "./shared";
import { type AgentStatus, STATUS } from "./status";
import { TaskBoard } from "./TaskBoard";
import { useBatched } from "./useBatched";

type Outcome = RunSummary["outcome"] | "planning" | "no-plan";

const OUTCOME: Record<Outcome, { label: string; status: AgentStatus }> = {
  planning: { label: "Planning", status: "working" },
  "no-plan": { label: "No plan", status: "idle" },
  review: { label: "Plan to review", status: "approval" },
  running: { label: "Running", status: "working" },
  checking: { label: "Merging and checking", status: "working" },
  replanning: { label: "Re-planning", status: "working" },
  passed: { label: "Merged, checks pass", status: "done" },
  unchecked: { label: "Merged, not checked", status: "done" },
  "checks-failed": { label: "Checks failed", status: "failed" },
  conflicts: { label: "Merged with conflicts", status: "blocked" },
  done: { label: "Done", status: "done" },
  stopped: { label: "Stopped", status: "idle" },
  interrupted: { label: "Interrupted", status: "failed" },
};

const live = (b: Board | undefined) =>
  !!b &&
  (b.state === "running" ||
    b.state === "merging" ||
    b.state === "draft" ||
    b.state === "replan");

type RunRow = {
  session: string;
  goal: string;
  at: number;
  outcome: Outcome;
  cost: number;
  unpriced: boolean;
  done: number;
  total: number;
};

/**
 * Mission Control, a tab of the editor area: every run of several agents, the
 * one on screen with its agents, task board, messages and merged result, and
 * one agent's detail beside it. Store updates reach it batched, so ten
 * streaming agents re-render it a few times a second at most.
 */
export function MissionControl() {
  const boards = useBatched(useBoardStore, (s) => s.bySession);
  const tasks = useBatched(useTaskStore, (s) => s.bySession);
  const { run, agent, composing, starting, history, view } = useMissionStore(
    useShallow((s) => ({
      run: s.run,
      agent: s.agent,
      composing: s.composing,
      starting: s.starting,
      history: s.history,
      view: s.view,
    })),
  );

  // The history comes from Rust again when a plan starts, settles or ends.
  const shape = Object.values(boards)
    .map((b) => `${b.session}:${b.state}`)
    .sort()
    .join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` is when to read it again
  useEffect(() => {
    void useMissionStore.getState().refresh();
  }, [shape]);

  const runs = useMemo<RunRow[]>(() => {
    const rows: RunRow[] = history.map((h) => {
      const b = boards[h.session];
      return {
        session: h.session,
        goal: h.goal,
        at: h.created_ms,
        outcome: h.outcome,
        cost: b?.cost ?? h.cost,
        unpriced: b?.unpriced ?? h.unpriced,
        done: b ? b.subtasks.filter((s) => s.state === "done").length : h.done,
        total: b?.subtasks.length ?? h.subtasks,
      };
    });
    const known = new Set(rows.map((r) => r.session));
    const planning = Object.entries(starting)
      .filter(([session]) => !known.has(session) && !boards[session])
      .map(([session, s]) => ({
        session,
        goal: s.goal,
        at: s.at,
        // Its orchestrator ended without a plan: it asked something, or gave up.
        outcome:
          !tasks[session] || isTaskActive(tasks[session])
            ? ("planning" as const)
            : ("no-plan" as const),
        cost: 0,
        unpriced: false,
        done: 0,
        total: 0,
      }));
    return [...planning, ...rows].sort((a, b) => b.at - a.at);
  }, [history, boards, starting, tasks]);

  const current =
    run ??
    runs.find((r) => live(boards[r.session]) || r.outcome === "planning")
      ?.session ??
    runs[0]?.session ??
    null;
  const board = current ? boards[current] : undefined;
  const runningAgents = Object.values(boards).reduce(
    (n, b) => n + b.subtasks.filter((s) => s.state === "running").length,
    0,
  );
  const liveRuns = runs.filter(
    (r) => r.outcome === "planning" || live(boards[r.session]),
  );

  // A run of an earlier app session comes from Rust.
  useEffect(() => {
    if (
      !current ||
      useBoardStore.getState().bySession[current] ||
      useMissionStore.getState().starting[current]
    )
      return;
    void native
      .boardGet(current)
      .then((b) => b && useBoardStore.getState().set(b))
      .catch(() => {});
  }, [current]);

  const showForm = composing || !current;
  const pick = (session: string) => useMissionStore.getState().pick(session);

  return (
    <div className="@container flex h-full min-h-0 flex-col bg-background text-[12.5px]">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <HugeiconsIcon
          icon={AiNetworkIcon}
          size={15}
          strokeWidth={1.9}
          className="shrink-0 text-brand-strong"
        />
        <h2 className="shrink-0 text-[13px] font-semibold text-foreground">
          Mission Control
        </h2>
        <ViewSwitch view={view} />
        <span
          className="hidden truncate text-[11.5px] tabular-nums text-muted-foreground @[48rem]:inline"
          aria-live="polite"
        >
          {runningAgents
            ? `${runningAgents} agent${runningAgents === 1 ? "" : "s"} working`
            : "No agents working"}
        </span>
        <span className="flex-1" />
        {runs.length && view === "runs" ? (
          <div className="@[60rem]:hidden">
            <Select
              value={showForm ? "" : (current ?? "")}
              onValueChange={pick}
            >
              <SelectTrigger
                size="sm"
                aria-label="Run"
                className="h-7 max-w-56 rounded-md text-[12px]"
              >
                <SelectValue placeholder="Pick a run" />
              </SelectTrigger>
              <SelectContent
                position="popper"
                align="end"
                className="max-h-72 rounded-lg p-1"
              >
                {runs.map((r) => (
                  <SelectItem
                    key={r.session}
                    value={r.session}
                    className="rounded-md text-[12px]"
                  >
                    {r.goal || "Untitled run"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {liveRuns.length ? (
          <Button
            variant="destructive"
            size="xs"
            className="rounded-md"
            title="Stops every run, its agents and the processes they started"
            onClick={() => {
              for (const r of liveRuns) void stopRun(r.session);
            }}
          >
            <HugeiconsIcon icon={StopIcon} size={12} strokeWidth={2} />
            Stop all
          </Button>
        ) : null}
        {showForm || view !== "runs" ? null : (
          <Button
            size="xs"
            className="rounded-md"
            onClick={() => useMissionStore.getState().compose(true)}
          >
            <HugeiconsIcon icon={Add01Icon} size={12} strokeWidth={2} />
            New run
          </Button>
        )}
      </header>
      {view === "library" ? (
        <Library />
      ) : (
        <div className="relative flex min-h-0 flex-1">
          <aside
            aria-label="Runs"
            className="hidden w-64 shrink-0 flex-col border-r border-border @[60rem]:flex"
          >
            <Runs
              runs={runs}
              current={showForm ? null : current}
              onPick={pick}
            />
          </aside>
          <main className="flex min-w-0 flex-1 flex-col">
            {showForm ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <NewRun
                  onCancel={
                    current
                      ? () => useMissionStore.getState().compose(false)
                      : null
                  }
                />
              </div>
            ) : current ? (
              <RunView
                key={current}
                session={current}
                board={board}
                tasks={tasks}
                agent={agent}
              />
            ) : null}
          </main>
          {!showForm && current && agent ? (
            <aside className="absolute inset-y-0 right-0 z-10 flex w-full max-w-[30rem] flex-col border-l border-border shadow-[var(--mf-shadow-2)] @[72rem]:static @[72rem]:w-[28rem] @[72rem]:shadow-none">
              <AgentDetail
                key={agent}
                board={board}
                session={current}
                agent={agent}
                tasks={tasks}
                onClose={() => useMissionStore.getState().setAgent(null)}
              />
            </aside>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Mission Control's two views: the runs, and the agents that work in them. */
function ViewSwitch({ view }: { view: "runs" | "library" }) {
  const views = [
    ["runs", "Runs"],
    ["library", "Agent library"],
  ] as const;
  return (
    <div
      role="tablist"
      aria-label="Mission Control"
      className="ml-2 inline-flex rounded-md border border-border bg-muted/40 p-0.5"
    >
      {views.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          tabIndex={view === v ? 0 : -1}
          onClick={() => useMissionStore.getState().setView(v)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            e.preventDefault();
            const next = v === "runs" ? "library" : "runs";
            useMissionStore.getState().setView(next);
            (
              e.currentTarget.parentElement?.querySelector(
                `[data-view="${next}"]`,
              ) as HTMLElement | null
            )?.focus();
          }}
          data-view={v}
          className={cn(
            "h-6 rounded px-2.5 text-[11.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            view === v
              ? "bg-card font-medium text-foreground shadow-[var(--mf-shadow-1)]"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Past and present runs, newest first. Arrow keys move between them. */
function Runs({
  runs,
  current,
  onPick,
}: {
  runs: RunRow[];
  current: string | null;
  onPick: (session: string) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  if (runs.length === 0)
    return (
      <Empty title="No runs yet">
        Each run you start shows here with how it went and what it cost.
      </Empty>
    );
  return (
    <>
      <h3 className={cn(SECTION, "px-3 pt-3 pb-1.5")}>Runs</h3>
      <ol
        ref={list}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-2"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          const items = [
            ...(list.current?.querySelectorAll<HTMLButtonElement>(
              "button[data-run]",
            ) ?? []),
          ];
          const at = items.indexOf(document.activeElement as HTMLButtonElement);
          items[
            Math.max(
              0,
              Math.min(items.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)),
            )
          ]?.focus();
          e.preventDefault();
        }}
      >
        {runs.map((r) => {
          const o = OUTCOME[r.outcome];
          const on = r.session === current;
          return (
            <li key={r.session}>
              <button
                type="button"
                data-run
                aria-current={on ? "true" : undefined}
                onClick={() => onPick(r.session)}
                className={cn(
                  "flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  on ? "bg-accent" : "hover:bg-accent/50",
                )}
              >
                <span className="line-clamp-2 text-[12px] leading-snug font-medium text-foreground">
                  {r.goal || "Untitled run"}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground">
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      STATUS[o.status].dot,
                    )}
                  />
                  <span
                    className={cn(
                      "shrink-0 font-medium",
                      STATUS[o.status].text,
                    )}
                  >
                    {o.label}
                  </span>
                  <span className="min-w-0 truncate tabular-nums">
                    {r.total ? ` · ${r.done}/${r.total}` : ""}
                    {r.cost || r.unpriced
                      ? ` · ${costLabel(r.cost, r.unpriced)}`
                      : ""}{" "}
                    · {ago(r.at)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

const TAB_LABEL: Record<MissionSection, string> = {
  board: "Task board",
  messages: "Messages",
  shared: "Shared",
  review: "Review and merge",
};

/** One run: what holds it, its agents, and the board, messages and result in tabs. */
function RunView({
  session,
  board,
  tasks,
  agent,
}: {
  session: string;
  board: Board | undefined;
  tasks: Record<string, TaskRun>;
  agent: string | null;
}) {
  const tab = useMissionStore((s) => s.tab);
  const goal = useMissionStore((s) => s.starting[session]?.goal);
  const question = useBoardStore((s) =>
    s.gitQuestion?.session === session ? s.gitQuestion : null,
  );
  const team = useTeam(board);
  const exists = useChatStore((s) => s.sessions.some((x) => x.id === session));
  const select = (id: string) =>
    useMissionStore.getState().setAgent(agent === id ? null : id);
  const orchestrator = tasks[session];
  const running = board
    ? board.state === "running" || board.state === "merging"
    : isTaskActive(orchestrator);
  const messages = Object.keys(team?.messages ?? {}).length;
  const shared = Object.values(team?.items ?? {}).filter(
    (i) => !i.removed,
  ).length;
  const files = board?.merge?.files.length ?? 0;
  const budget = board?.limits.max_cost ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex shrink-0 flex-col gap-3 px-5 pt-4 pb-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h3 className="line-clamp-2 text-[15px] leading-snug font-semibold text-foreground">
              {board?.goal ?? goal ?? "Run"}
            </h3>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] tabular-nums text-muted-foreground">
              <RunState board={board} task={orchestrator} />
              {board ? (
                <>
                  <span>
                    {board.subtasks.filter((s) => s.state === "done").length}/
                    {board.subtasks.length} subtasks done
                  </span>
                  <span>
                    {board.steps} of {board.limits.max_total_steps} steps
                  </span>
                  <span>{formatTokens(board.tokens)} tokens</span>
                </>
              ) : null}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {exists ? (
              <Button
                variant="ghost"
                size="xs"
                className="rounded-md"
                onClick={() => openSession(session)}
              >
                Open chat
              </Button>
            ) : null}
            {board ? (
              <Button
                variant="ghost"
                size="xs"
                className="rounded-md"
                title="A Markdown file of this run with its plan, reports, diffs and outcome, to share through the project"
                onClick={() =>
                  void runSource(session)
                    .then((source) => source && previewExport(source))
                    .catch((e) =>
                      toast.error("Not exported", { description: String(e) }),
                    )
                }
              >
                Export summary
              </Button>
            ) : null}
            {running ? (
              <Button
                variant="destructive"
                size="xs"
                className="rounded-md"
                title="Stops this run, its agents and the processes they started"
                onClick={() => void stopRun(session)}
              >
                Stop run
              </Button>
            ) : null}
          </div>
        </div>
        {board ? (
          <Budget cost={board.cost} unpriced={board.unpriced} max={budget} />
        ) : null}
        {question ? <GitQuestion answer={question.answer} /> : null}
        {board?.waiting ? (
          <div className="-mx-2">
            <Decision board={board} />
          </div>
        ) : null}
        {board && team ? (
          <div className="-mx-2">
            <TeamQuestion board={board} team={team} />
          </div>
        ) : null}
        <Roster
          board={board}
          session={session}
          tasks={tasks}
          selected={agent}
          onSelect={select}
        />
      </div>
      {board ? (
        <Tabs
          value={tab}
          onValueChange={(v) =>
            useMissionStore.getState().setTab(v as MissionSection)
          }
          className="flex min-h-[26rem] flex-1 flex-col gap-0"
        >
          <TabsList
            variant="line"
            className="h-9 w-full shrink-0 justify-start gap-4 border-b border-border px-5"
          >
            {(["board", "messages", "shared", "review"] as const).map((t) => {
              const n =
                t === "messages"
                  ? messages
                  : t === "shared"
                    ? shared
                    : t === "review"
                      ? files
                      : 0;
              return (
                <TabsTrigger
                  key={t}
                  value={t}
                  className="flex-none px-0 text-[12px]"
                >
                  {t === "board" && board.state === "draft"
                    ? "Review the plan"
                    : TAB_LABEL[t]}
                  {n ? (
                    <span className="tabular-nums text-muted-foreground">
                      {n}
                    </span>
                  ) : null}
                </TabsTrigger>
              );
            })}
          </TabsList>
          <TabsContent value="board" className="flex min-h-0 flex-col p-3 px-5">
            {board.state === "draft" ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card">
                <p className="shrink-0 border-b border-border/70 px-3 py-2 text-[11.5px] text-muted-foreground">
                  The orchestrator's plan. Edit, reorder, reassign or remove
                  subtasks, then run it.
                </p>
                <PlanDraft
                  key={`${board.created_ms}-${board.replans}`}
                  board={board}
                />
              </div>
            ) : (
              <TaskBoard
                board={board}
                tasks={tasks}
                selected={agent}
                onSelect={select}
              />
            )}
          </TabsContent>
          <TabsContent
            value="messages"
            className="flex min-h-0 flex-col p-3 px-5"
          >
            <Feed board={board} team={team} />
          </TabsContent>
          <TabsContent
            value="shared"
            className="min-h-0 overflow-y-auto p-3 px-5"
          >
            <SharedContext board={board} team={team} />
          </TabsContent>
          <TabsContent
            value="review"
            className="min-h-0 overflow-y-auto p-3 px-5"
          >
            <Review board={board} />
          </TabsContent>
        </Tabs>
      ) : (
        <Planning session={session} task={orchestrator} />
      )}
    </div>
  );
}

function RunState({
  board,
  task,
}: {
  board: Board | undefined;
  task: TaskRun | undefined;
}) {
  const o: Outcome = !board
    ? "planning"
    : board.state === "draft"
      ? "review"
      : board.state === "running"
        ? "running"
        : board.state === "merging"
          ? "checking"
          : board.state === "replan"
            ? "replanning"
            : board.state === "cancelled"
              ? "stopped"
              : "done";
  const ended = !board && task && !isTaskActive(task);
  const { label, status } = ended
    ? { label: "No plan", status: "idle" as const }
    : OUTCOME[o];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 font-medium",
        STATUS[status].text,
      )}
    >
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", STATUS[status].dot)}
      />
      {label}
    </span>
  );
}

/** What the run spent against its limit. */
function Budget({
  cost,
  unpriced,
  max,
}: {
  cost: number;
  unpriced: boolean;
  max: number;
}) {
  const share = max > 0 ? Math.min(1, cost / max) : 0;
  return (
    <div className="flex items-center gap-3">
      {/* The figures beside it say the same for screen readers. */}
      <div
        aria-hidden
        className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-[var(--dur-base)]",
            share >= 0.9 ? "bg-warning" : "bg-brand-strong",
          )}
          style={{ width: `${share * 100}%` }}
        />
      </div>
      <span className="shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
        {costLabel(cost, unpriced)}
        {max > 0 ? ` of ${formatCost(max)}` : " · no budget"}
      </span>
    </div>
  );
}

/** Before the plan exists: the orchestrator reads the code and drafts it. */
function Planning({
  session,
  task,
}: {
  session: string;
  task: TaskRun | undefined;
}) {
  const done = task && !isTaskActive(task);
  return done ? (
    <Empty title="The orchestrator stopped without a plan">
      {task.error ??
        "It may have asked a question or decided the goal needs no team."}{" "}
      <button
        type="button"
        onClick={() => openSession(session)}
        className="rounded font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Open its chat
      </button>{" "}
      to answer or go on.
    </Empty>
  ) : (
    <Empty title="Drafting the plan">
      The orchestrator reads the code and splits the goal into subtasks. The
      plan shows here for your review; no agent starts before you run it.
    </Empty>
  );
}
