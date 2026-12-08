import { ArrowDown01Icon, HierarchyIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { openSession, sessionTitle } from "../lib/backgroundTasks";
import { actOnPlan, checkProject, resolveConflicts } from "../lib/coordinator";
import { type Board, type BoardAction, type BoardMerge, gigabytes, native, type Subtask } from "../lib/native";
import { costLabel } from "../lib/usage";
import { cleanUpPlan, cleanUpWorkspace, mergeWorkspace, openWorkspaceReview } from "../lib/workspaceReview";
import { boardOfChild, useBoardStore } from "../store/boardStore";
import { stopRun } from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import { useMissionStore } from "../store/missionStore";
import { useTaskStore } from "../store/taskStore";
import { providerWaitLabel, RoleBadge } from "./AgentTaskHeader";
import { Chip } from "./HistoryView";
import { AgentSelect, LinkButton, ModelSelect, PlanDraft } from "./PlanDraft";
import { isWorking, PlanChanges } from "./PlanChanges";
import { openConflicts, SharedContext, TeamFeed, TeamQuestion, useTeam } from "./PlanTeam";

const STATE: Record<Subtask["state"], { label: string; dot: string }> = {
  proposed: { label: "Needs your OK", dot: "bg-amber-500" },
  pending: { label: "Waiting", dot: "bg-muted-foreground/50" },
  running: { label: "Running", dot: "" },
  done: { label: "Done", dot: "bg-brand-strong" },
  failed: { label: "Failed", dot: "bg-destructive" },
  blocked: { label: "Blocked", dot: "bg-amber-500" },
  skipped: { label: "Skipped", dot: "bg-muted-foreground/50" },
  cancelled: { label: "Stopped", dot: "bg-muted-foreground/50" },
};

const BOARD_STATE: Partial<Record<Board["state"], string>> = {
  draft: "Review before it runs",
  merging: "Checking",
  replan: "Asking for a new plan",
  cancelled: "Stopped",
};

/** The user's decisions; a refusal (limits, attempts) is Rust's to explain. */
export const orSay = (work: Promise<unknown>) => work.catch((e) => toast.error("Not possible", { description: String(e) }));
export const act = (session: string, action: BoardAction) => orSay(actOnPlan(session, action));

type Tab = "tasks" | "changes" | "messages" | "shared";

/**
 * The coordinator's plan board, docked under the chat: the plan to review,
 * then every subtask with its agent, state and dependencies, what the user can
 * do about it, and the merged result. In a subtask's own chat, a one-line link
 * back to the plan.
 */
export function PlanBoard({ sessionId }: { sessionId: string }) {
  const board = useBoardStore((s) => s.bySession[sessionId]);
  const question = useBoardStore((s) => (s.gitQuestion?.session === sessionId ? s.gitQuestion : null));
  const boards = useBoardStore((s) => s.bySession);
  // biome-ignore lint/correctness/useExhaustiveDependencies: recomputed when any board changes
  const parent = useMemo(() => boardOfChild(sessionId), [boards, sessionId]);
  const [open, setOpen] = useState(true);
  // Each plan, and each new version of it, starts with its tasks.
  const plan = `${sessionId} ${board?.created_ms} ${board?.replans}`;
  const [picked, setPicked] = useState<{ plan: string; tab: Tab }>({ plan, tab: "tasks" });
  const tab = picked.plan === plan ? picked.tab : "tasks";
  const setTab = (tab: Tab) => setPicked({ plan, tab });
  const team = useTeam(board);
  useChatStore((s) => s.sessions); // titles

  // A plan from an earlier app session comes back from Rust.
  useEffect(() => {
    if (useBoardStore.getState().bySession[sessionId]) return;
    void native
      .boardGet(sessionId)
      .then((b) => b && useBoardStore.getState().set(b))
      .catch(() => {});
  }, [sessionId]);

  if (parent && !board) {
    return (
      <div className="flex shrink-0 items-center gap-2 border-t border-border bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground">
        <HugeiconsIcon icon={HierarchyIcon} size={12} strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate">
          Subtask “{parent.subtask.title}” of “{sessionTitle(parent.board.session)}”{parent.board.shared ? "" : ", in an isolated copy"}
        </span>
        <RoleBadge roleId={parent.subtask.role} />
        <LinkButton onClick={() => openSession(parent.board.session)}>Plan board</LinkButton>
      </div>
    );
  }
  if (!board) return null;

  const finished = board.subtasks.filter((s) => s.state === "done").length;
  const live = board.state === "running" || board.state === "merging";
  const messages = Object.keys(team?.messages ?? {}).length;
  const items = Object.values(team?.items ?? {}).filter((i) => !i.removed).length;
  const conflicts = openConflicts(team);
  return (
    <section
      aria-label="Plan board"
      className={cn(
        "flex min-h-0 flex-col overflow-hidden border-t border-border bg-muted/20",
        board.state === "draft" || tab === "changes" ? "max-h-[65%]" : "max-h-[45%]",
      )}
    >
      <div className="flex shrink-0 items-center pr-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-[11px] outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <HugeiconsIcon icon={HierarchyIcon} size={12} strokeWidth={1.75} className="text-muted-foreground" />
          <span className="font-medium text-foreground">Plan</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{board.goal}</span>
          <span
            className="max-w-[70%] shrink-0 truncate tabular-nums text-muted-foreground"
            title={`${board.steps} of ${board.limits.max_total_steps} steps, ${board.tokens.toLocaleString()} of ${board.limits.max_tokens.toLocaleString()} tokens, ${board.agents} of ${board.limits.max_agents} agents started, ${gigabytes(board.disk)} of ${board.limits.max_disk_gb} GB for agent copies`}
          >
            {BOARD_STATE[board.state] ?? `${finished}/${board.subtasks.length} done`}
            {board.steps ? ` · ${board.steps} steps · ${costLabel(board.cost, board.unpriced)}` : ""}
          </span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={11}
            strokeWidth={2}
            className={cn("shrink-0 text-muted-foreground transition-transform", open ? "" : "-rotate-90")}
          />
        </button>
        <button
          type="button"
          onClick={() => {
            useMissionStore.getState().pick(sessionId);
            useChatStore.getState().live.openMission();
          }}
          title="Watch and steer this plan's agents in Mission Control"
          className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          Mission Control
        </button>
        {live ? (
          <button
            type="button"
            onClick={() => void stopRun(sessionId)}
            title="Stops every agent of this plan and the processes they started"
            className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-destructive outline-none transition-colors hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-ring"
          >
            Stop all
          </button>
        ) : null}
      </div>
      {question ? <GitQuestion answer={question.answer} /> : null}
      {board.waiting ? <Decision board={board} /> : null}
      {team ? <TeamQuestion board={board} team={team} /> : null}
      {open ? (
        <div className="flex shrink-0 flex-wrap gap-1 px-2 pb-1 *:shrink-0 *:whitespace-nowrap">
          <Chip on={tab === "tasks"} onClick={() => setTab("tasks")}>
            Tasks
          </Chip>
          <Chip on={tab === "changes"} onClick={() => setTab("changes")}>
            Changes{board.merge?.files.length ? ` ${board.merge.files.length}` : ""}
          </Chip>
          <Chip on={tab === "messages"} onClick={() => setTab("messages")}>
            Messages{messages ? ` ${messages}` : ""}
          </Chip>
          <Chip on={tab === "shared"} onClick={() => setTab("shared")}>
            Shared{items ? ` ${items}` : ""}
            {conflicts ? (
              <span className="text-amber-700 dark:text-amber-400">
                {" "}
                · {conflicts} conflict{conflicts === 1 ? "" : "s"}
              </span>
            ) : null}
          </Chip>
        </div>
      ) : null}
      {!open ? null : tab !== "tasks" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {tab === "changes" ? (
            <>
              <Verified board={board} />
              <PlanChanges key={board.created_ms} board={board} />
            </>
          ) : tab === "messages" ? (
            <TeamFeed board={board} team={team} />
          ) : (
            <SharedContext board={board} team={team} />
          )}
        </div>
      ) : board.state === "draft" ? (
        <PlanDraft key={`${board.created_ms}-${board.replans}`} board={board} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {board.shared ? (
            <p className="px-1.5 pb-1 text-[10.5px] text-muted-foreground">
              Agents work in the project itself, one at a time on the same files: {board.shared}.
            </p>
          ) : null}
          <Verified board={board} />
          <Result board={board} review={() => setTab("changes")} />
          <ol>
            {board.subtasks.map((s) => (
              <SubtaskRow key={s.id} s={s} board={board} />
            ))}
          </ol>
          {board.disk && (board.state === "running" || board.state === "merging") ? (
            <p className="px-1.5 text-[10.5px] tabular-nums text-muted-foreground">
              Agent copies take up {gigabytes(board.disk)} of {board.limits.max_disk_gb} GB.
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** The plan can't go on by itself: why, and the ways forward. */
export function Decision({ board }: { board: Board }) {
  const { session, hold, merge, state } = board;
  const why =
    hold ??
    (state === "merging"
      ? merge?.state === "ask"
        ? "The agents are done. These checks need your OK before they run."
        : merge?.state === "conflicts"
          ? "Agents changed the same lines. A model can propose how they go together; you review it either way."
          : merge?.state === "error"
            ? "The agents' work could not be merged."
            : "The merged result did not pass its checks."
      : board.subtasks.some((s) => s.state === "failed" || s.state === "blocked")
        ? "Some subtasks did not finish. Retry, reassign or skip them, or choose here."
        : "An agent handed work over. Let it run or skip it below.");
  return (
    <div role="alert" className="mx-2 mb-2 rounded-md border border-amber-500/40 bg-amber-500/8 px-2.5 py-2 text-[11.5px]">
      <p className="font-medium text-foreground">{why}</p>
      <div className="mt-1.5 flex flex-wrap justify-end gap-1">
        {hold ? (
          <LinkButton strong onClick={() => void act(session, { kind: "raise" })}>
            Allow 50% more
          </LinkButton>
        ) : (
          <>
            <LinkButton onClick={() => void act(session, { kind: "finish" })}>
              {state === "merging" ? "Finish as it is" : "Go on without them"}
            </LinkButton>
            {merge?.state === "ask" ? null : (
              <LinkButton onClick={() => void act(session, { kind: "replan" })}>Ask for a new plan</LinkButton>
            )}
            {state === "merging" && merge?.state === "conflicts" ? (
              <LinkButton strong onClick={() => void orSay(resolveConflicts(session))}>
                Propose a resolution
              </LinkButton>
            ) : null}
            {state === "merging" ? (
              <LinkButton
                strong={merge?.state !== "conflicts"}
                onClick={() => void act(session, { kind: "recheck" })}
              >
                {merge?.state === "ask" ? "Run checks" : "Merge and check again"}
              </LinkButton>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

const RESULT: Record<NonNullable<Board["merge"]>["state"], string> = {
  merging: "Merging the agents' work…",
  resolving: "Working out a resolution for the conflicts…",
  checking: "Checking the merged result…",
  ask: "Checks wait for your OK",
  passed: "Merged and verified",
  unchecked: "Merged, not verified",
  failed: "Merged, checks failed",
  conflicts: "Merged with conflicts",
  error: "Not merged",
  cancelled: "Stopped",
};

function Checks({ checks }: { checks: BoardMerge["checks"] }) {
  const [shown, setShown] = useState<string | null>(null);
  return (
    <ul>
      {checks.map((c) => (
        <li key={c.command} className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
            <code className="min-w-0 flex-1 truncate font-mono" title={c.command}>
              {c.command}
            </code>
            {c.output ? (
              <LinkButton expanded={shown === c.command} onClick={() => setShown(shown === c.command ? null : c.command)}>
                Output
              </LinkButton>
            ) : null}
            <span className={cn("shrink-0", c.state === "failed" && "text-destructive")}>
              {c.state}
              {c.ms ? ` · ${(c.ms / 1000).toFixed(1)}s` : ""}
            </span>
          </div>
          {shown === c.command ? (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded border border-border/60 bg-card/60 px-2 py-1.5 font-mono text-[10.5px] text-foreground/90">
              {c.output}
            </pre>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const VERIFIED: Partial<Record<BoardMerge["state"], string>> = {
  ask: "Run these checks in your project?",
  checking: "Checking your project…",
  passed: "Your project passes its checks",
  failed: "Your project's checks fail",
  error: "The checks could not run in your project",
  cancelled: "Project checks stopped",
};

/** The checks in the project, after the user accepted changes. */
export function Verified({ board }: { board: Board }) {
  const v = board.verified;
  if (!v || !VERIFIED[v.state]) return null;
  const stop = () =>
    void orSay(native.boardVerifyStop(board.session).then((b) => useBoardStore.getState().set(b)));
  return (
    <div className="mb-1 flex flex-col gap-1 rounded-md border border-border/60 bg-card/50 px-2 py-1.5 text-[11.5px]">
      <div className="flex items-center gap-1.5">
        {v.state === "checking" ? (
          <Spinner className="size-3 shrink-0" />
        ) : (
          <span className={cn("size-1.5 shrink-0 rounded-full", DOT[v.state] ?? "bg-muted-foreground/50")} />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{VERIFIED[v.state]}</span>
        {v.state === "checking" ? <LinkButton onClick={stop}>Stop</LinkButton> : null}
        {v.state === "ask" ? (
          <>
            <LinkButton onClick={stop}>Skip</LinkButton>
            <LinkButton strong onClick={() => void orSay(checkProject(board.session, true))}>
              Run checks
            </LinkButton>
          </>
        ) : null}
      </div>
      {v.error ? <p className="text-destructive">{v.error}</p> : null}
      <Checks checks={v.checks} />
    </div>
  );
}

/** What the agents made together, and how its checks went. */
export function Result({ board, review: openReview }: { board: Board; review: () => void }) {
  const m = board.merge;
  const review = useBoardStore((s) => (m?.workspace ? s.reviews[m.workspace] : undefined));
  const [busy, setBusy] = useState(false);
  if (!m) return null;
  const working = isWorking(m);
  const states = Object.values(review?.files ?? {});
  const applied = states.length >= m.files.length && !states.includes("pending");
  const ready = m.workspace && !working && m.files.length > 0 && !review?.closed;
  const run = (fn: () => Promise<unknown>) => () => {
    setBusy(true);
    void fn().finally(() => setBusy(false));
  };
  return (
    <div className="mb-1 flex flex-col gap-1 rounded-md border border-border/60 bg-card/50 px-2 py-1.5 text-[11.5px]">
      <div className="flex items-center gap-1.5">
        {working ? <Spinner className="size-3 shrink-0" /> : <span className={cn("size-1.5 shrink-0 rounded-full", DOT[m.state] ?? "bg-muted-foreground/50")} />}
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{RESULT[m.state]}</span>
        <span className="shrink-0 text-[10.5px] text-muted-foreground">
          {review?.closed ? "cleaned up" : m.files.length ? `${m.files.length} file${m.files.length === 1 ? "" : "s"}` : ""}
        </span>
      </div>
      {m.error ? <p className="text-destructive">{m.error}</p> : null}
      {m.conflicts.length ? (
        <p className="break-words text-[10.5px] text-muted-foreground">
          Overlapping: {m.conflicts.map((f) => (m.resolved.includes(f) ? `${f} (resolution proposed)` : f)).join(", ")}
        </p>
      ) : null}
      {m.state === "conflicts" ? null : <Checks checks={m.checks} />}
      {ready && m.workspace ? (
        <div className="flex flex-wrap justify-end gap-1">
          {board.state === "done" || board.state === "cancelled" ? (
            <LinkButton disabled={busy} onClick={run(() => cleanUpPlan(board.session))}>
              {applied ? "Clean up all copies" : "Discard all copies"}
            </LinkButton>
          ) : null}
          <LinkButton strong={m.conflicts.length > 0} onClick={openReview}>
            Review
          </LinkButton>
          {applied ? null : (
            <LinkButton
              strong={m.state === "passed" || m.state === "unchecked"}
              disabled={busy}
              onClick={run(() => mergeWorkspace(m.workspace as string))}
            >
              Merge into project
            </LinkButton>
          )}
        </div>
      ) : null}
    </div>
  );
}

const DOT: Partial<Record<NonNullable<Board["merge"]>["state"], string>> = {
  passed: "bg-brand-strong",
  failed: "bg-destructive",
  error: "bg-destructive",
  conflicts: "bg-amber-500",
  ask: "bg-amber-500",
};

export function GitQuestion({ answer }: { answer: (useGit: boolean) => void }) {
  return (
    <div className="mx-2 mb-2 rounded-md border border-amber-500/40 bg-amber-500/8 px-2.5 py-2 text-[11.5px]">
      <p className="font-medium text-foreground">How should agents get their own working copy?</p>
      <p className="mt-0.5 leading-snug text-muted-foreground">
        This project is a Git repository. A Git worktree gives each agent a new branch (maurf/agent-…) and runs
        git worktree and git branch commands. File copies run no Git commands. Asked once; you can change it in
        AI settings → Agents.
      </p>
      <div className="mt-1.5 flex justify-end gap-1">
        <LinkButton onClick={() => answer(false)}>Use file copies</LinkButton>
        <LinkButton strong onClick={() => answer(true)}>
          Use Git worktrees
        </LinkButton>
      </div>
    </div>
  );
}

function SubtaskRow({ s, board }: { s: Subtask; board: Board }) {
  const all = board.subtasks;
  const running = s.state === "running";
  const task = useTaskStore((st) => (running && s.child ? st.bySession[s.child] : undefined));
  const [assigning, setAssigning] = useState(false);
  const open = board.state === "running" && ["proposed", "pending", "blocked", "failed", "running"].includes(s.state);
  const review = useBoardStore((st) => (s.workspace ? st.reviews[s.workspace] : undefined));
  const ws = useBoardStore((st) => (s.workspace ? st.workspaces[s.workspace] : undefined));
  const [busy, setBusy] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const deps = s.deps.map((d) => all.find((x) => x.id === d)?.title ?? d);
  const settled = review ? Object.values(review.files) : [];
  const left = settled.filter((v) => v === "pending").length;
  // While the plan runs, later agents and the merge still build on the copy.
  const over = board.state === "done" || board.state === "cancelled";
  const canReview = s.workspace && !running && s.state !== "pending" && !review?.closed;
  const now = task?.state === "paused" ? "paused" : (providerWaitLabel(task) ?? task?.step);
  const run = (fn: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-1 rounded-md px-1.5 py-1.5 text-[11.5px] hover:bg-accent/30">
      <div className="flex min-w-0 items-center gap-1.5">
        {running ? (
          <Spinner className="size-3 shrink-0" />
        ) : (
          <span className={cn("size-1.5 shrink-0 rounded-full", STATE[s.state].dot)} />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={s.title}>
          {s.title}
        </span>
        <RoleBadge roleId={s.role} />
        <span className="shrink-0 text-[10.5px] text-muted-foreground">{STATE[s.state].label}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-3 text-[10.5px] text-muted-foreground">
        {deps.length ? <span>after {deps.join(", ")}</span> : null}
        {s.from ? <span>handed over by {all.find((x) => x.id === s.from)?.title ?? s.from}</span> : null}
        {s.state === "proposed" ? (
          <p className="max-h-32 basis-full overflow-y-auto whitespace-pre-wrap break-words text-foreground/90">{s.prompt}</p>
        ) : null}
        {s.attempts > 1 ? (
          <span>
            attempt {s.attempts} of {board.limits.max_attempts}
          </span>
        ) : null}
        {running ? (
          <span className="min-w-0 truncate">
            step {s.steps}
            {now ? ` · ${now}` : ""}
          </span>
        ) : null}
        {s.state === "failed" || s.state === "blocked" ? (
          <span className={cn("line-clamp-2 basis-full", s.state === "failed" && "text-destructive")}>{s.result}</span>
        ) : null}
        {s.files.length ? <span>{s.files.length} file{s.files.length === 1 ? "" : "s"} changed</span> : null}
        {review && settled.length ? (
          <span>
            {settled.length - left}/{settled.length} reviewed
            {review.conflicts ? ` · ${review.conflicts} conflict${review.conflicts === 1 ? "" : "s"}` : ""}
          </span>
        ) : null}
        {review?.closed ? <span>cleaned up</span> : null}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1">
        {s.result && s.state !== "blocked" ? (
          <LinkButton expanded={showReport} onClick={() => setShowReport((v) => !v)}>
            {showReport ? "Hide report" : "Report"}
          </LinkButton>
        ) : null}
        {open ? (
          <>
            <LinkButton onClick={() => void act(board.session, { kind: "skip", id: s.id })}>Skip</LinkButton>
            <LinkButton expanded={assigning} onClick={() => setAssigning((v) => !v)}>
              Reassign
            </LinkButton>
          </>
        ) : null}
        {open && s.state === "proposed" ? (
          <LinkButton strong onClick={() => void act(board.session, { kind: "accept", id: s.id })}>
            Let it run
          </LinkButton>
        ) : null}
        {open && s.state === "failed" ? (
          <LinkButton strong onClick={() => void act(board.session, { kind: "retry", id: s.id })}>
            Retry
          </LinkButton>
        ) : null}
        {s.child ? (
          <LinkButton strong={task?.state === "awaiting-approval"} onClick={() => openSession(s.child as string)}>
            {task?.state === "awaiting-approval" ? "Needs your approval" : "Open chat"}
          </LinkButton>
        ) : null}
        {canReview && s.files.length ? (
          <>
            <LinkButton disabled={busy} onClick={run(() => openWorkspaceReview(s.workspace as string))}>
              Review
            </LinkButton>
            <LinkButton strong={!board.merge} disabled={busy} onClick={run(() => mergeWorkspace(s.workspace as string))}>
              Merge
            </LinkButton>
          </>
        ) : null}
        {canReview && over ? (
          <>
            {ws?.mode === "git" ? (
              <LinkButton disabled={busy} onClick={run(() => cleanUpWorkspace(s.workspace as string, true))}>
                Clean up, keep branch
              </LinkButton>
            ) : null}
            <LinkButton disabled={busy} onClick={run(() => cleanUpWorkspace(s.workspace as string, false))}>
              {left > 0 || (!review && s.files.length) ? "Discard" : "Clean up"}
            </LinkButton>
          </>
        ) : null}
      </div>
      {assigning && open ? <Reassign s={s} board={board} done={() => setAssigning(false)} /> : null}
      {showReport && s.result ? (
        <p className="ml-3 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-border/60 bg-card/60 px-2 py-1.5 text-[11px] text-foreground/90">
          {s.result}
        </p>
      ) : null}
    </li>
  );
}

/** Another agent or model for a subtask; a running one starts over. */
export function Reassign({ s, board, done }: { s: Subtask; board: Board; done: () => void }) {
  const [role, setRole] = useState(s.role);
  const [model, setModel] = useState(s.model);
  return (
    <div className="flex flex-wrap items-center gap-1 pl-3">
      <AgentSelect value={role} onChange={setRole} />
      <ModelSelect value={model} onChange={setModel} />
      <span className="flex-1" />
      <LinkButton
        strong
        disabled={s.state !== "failed" && role === s.role && model === s.model}
        onClick={() => {
          done();
          void act(board.session, { kind: "assign", id: s.id, role, model });
        }}
      >
        {s.state === "running" ? "Stop and hand over" : "Assign"}
      </LinkButton>
    </div>
  );
}
