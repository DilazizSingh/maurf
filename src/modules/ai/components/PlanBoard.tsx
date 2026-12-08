import { ArrowDown01Icon, HierarchyIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { openSession, sessionTitle } from "../lib/backgroundTasks";
import { actOnPlan } from "../lib/coordinator";
import { type Board, type BoardAction, native, type Subtask } from "../lib/native";
import { costLabel } from "../lib/usage";
import { cleanUpWorkspace, mergeWorkspace, openWorkspaceReview } from "../lib/workspaceReview";
import { boardOfChild, useBoardStore } from "../store/boardStore";
import { stopRun } from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import { useTaskStore } from "../store/taskStore";
import { providerWaitLabel, RoleBadge } from "./AgentTaskHeader";
import { AgentSelect, LinkButton, ModelSelect, PlanDraft } from "./PlanDraft";

const STATE: Record<Subtask["state"], { label: string; dot: string }> = {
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
const act = (session: string, action: BoardAction) =>
  actOnPlan(session, action).catch((e) => toast.error("Not possible", { description: String(e) }));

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
  return (
    <section
      aria-label="Plan board"
      className={cn(
        "flex min-h-0 flex-col overflow-hidden border-t border-border bg-muted/20",
        board.state === "draft" ? "max-h-[65%]" : "max-h-[45%]",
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
            title={`${board.steps} of ${board.limits.max_total_steps} steps, ${board.tokens.toLocaleString()} of ${board.limits.max_tokens.toLocaleString()} tokens, ${board.agents} of ${board.limits.max_agents} agents started`}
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
      {!open ? null : board.state === "draft" ? (
        <PlanDraft key={`${board.created_ms}-${board.replans}`} board={board} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {board.shared ? (
            <p className="px-1.5 pb-1 text-[10.5px] text-muted-foreground">
              Agents work in the project itself, one at a time on the same files: {board.shared}.
            </p>
          ) : null}
          <Result board={board} />
          <ol>
            {board.subtasks.map((s) => (
              <SubtaskRow key={s.id} s={s} board={board} />
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

/** The plan can't go on by itself: why, and the ways forward. */
function Decision({ board }: { board: Board }) {
  const { session, hold, merge, state } = board;
  const why =
    hold ??
    (state === "merging"
      ? merge?.state === "ask"
        ? "The agents are done. These checks need your OK before they run."
        : merge?.state === "conflicts"
          ? "Agents changed the same lines, so the merged result has conflicts."
          : merge?.state === "error"
            ? "The agents' work could not be merged."
            : "The merged result did not pass its checks."
      : "Some subtasks did not finish. Retry, reassign or skip them, or choose here.");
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
              <LinkButton strong={merge?.state === "conflicts"} onClick={() => void act(session, { kind: "replan" })}>
                Ask for a new plan
              </LinkButton>
            )}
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
  checking: "Checking the merged result…",
  ask: "Checks wait for your OK",
  passed: "Merged and verified",
  unchecked: "Merged, not verified",
  failed: "Merged, checks failed",
  conflicts: "Merged with conflicts",
  error: "Not merged",
  cancelled: "Stopped",
};

/** What the agents made together, and how its checks went. */
function Result({ board }: { board: Board }) {
  const m = board.merge;
  const review = useBoardStore((s) => (m?.workspace ? s.reviews[m.workspace] : undefined));
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  if (!m) return null;
  const working = m.state === "merging" || m.state === "checking";
  const states = Object.values(review?.files ?? {});
  const applied = states.length >= m.files.length && !states.includes("pending");
  const ready = m.workspace && !working && m.files.length > 0 && !review?.closed;
  const run = (fn: () => Promise<unknown>) => () => {
    setBusy(true);
    void fn().finally(() => setBusy(false));
  };
  const cleanUp = async () => {
    const copies = board.subtasks.map((s) => s.workspace);
    const { reviews } = useBoardStore.getState();
    for (const ws of [m.workspace, ...copies]) if (ws && !reviews[ws]?.closed) await cleanUpWorkspace(ws, false);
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
        <p className="break-words text-[10.5px] text-muted-foreground">Overlapping: {m.conflicts.join(", ")}</p>
      ) : null}
      {m.state === "conflicts" ? null : (
        <ul>
          {m.checks.map((c) => (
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
      )}
      {ready && m.workspace ? (
        <div className="flex flex-wrap justify-end gap-1">
          {board.state === "done" || board.state === "cancelled" ? (
            <LinkButton disabled={busy} onClick={run(cleanUp)}>
              {applied ? "Clean up all copies" : "Discard all copies"}
            </LinkButton>
          ) : null}
          <LinkButton disabled={busy} onClick={run(() => openWorkspaceReview(m.workspace as string))}>
            Review
          </LinkButton>
          {applied ? null : (
            <LinkButton
              strong={m.state === "passed" || m.state === "unchecked"}
              disabled={busy}
              onClick={run(() => mergeWorkspace(m.workspace as string))}
            >
              Apply to project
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

function GitQuestion({ answer }: { answer: (useGit: boolean) => void }) {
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
  const open = board.state === "running" && ["pending", "blocked", "failed", "running"].includes(s.state);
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
function Reassign({ s, board, done }: { s: Subtask; board: Board; done: () => void }) {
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
