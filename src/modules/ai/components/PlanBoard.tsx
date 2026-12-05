import { ArrowDown01Icon, HierarchyIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { openSession, sessionTitle } from "../lib/backgroundTasks";
import { native, type Subtask } from "../lib/native";
import { cleanUpWorkspace, mergeWorkspace, openWorkspaceReview } from "../lib/workspaceReview";
import { boardOfChild, useBoardStore } from "../store/boardStore";
import { useChatStore } from "../store/chatStore";
import { RoleBadge } from "./AgentTaskHeader";

const STATE: Record<Subtask["state"], { label: string; dot: string }> = {
  pending: { label: "Waiting", dot: "bg-muted-foreground/50" },
  running: { label: "Running", dot: "" },
  done: { label: "Done", dot: "bg-brand-strong" },
  failed: { label: "Failed", dot: "bg-destructive" },
  skipped: { label: "Skipped", dot: "bg-muted-foreground/50" },
  cancelled: { label: "Stopped", dot: "bg-muted-foreground/50" },
};

/**
 * The coordinator's plan board, docked under the chat: every subtask, its
 * specialist, state and dependencies, and the review of its isolated
 * workspace. In a subtask's own chat, a one-line link back to the plan.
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
          Subtask “{parent.subtask.title}” of “{sessionTitle(parent.board.session)}”, in an isolated copy
        </span>
        <RoleBadge roleId={parent.subtask.role} />
        <LinkButton onClick={() => openSession(parent.board.session)}>Plan board</LinkButton>
      </div>
    );
  }
  if (!board) return null;

  const finished = board.subtasks.filter((s) => s.state === "done").length;
  return (
    <section aria-label="Plan board" className="flex max-h-[45%] shrink-0 flex-col border-t border-border bg-muted/20">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-left text-[11px] outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <HugeiconsIcon icon={HierarchyIcon} size={12} strokeWidth={1.75} className="text-muted-foreground" />
        <span className="font-medium text-foreground">Plan</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{board.goal}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {finished}/{board.subtasks.length} done · {board.steps}/{board.limits.max_total_steps} tool calls
        </span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={11}
          strokeWidth={2}
          className={cn("shrink-0 text-muted-foreground transition-transform", open ? "" : "-rotate-90")}
        />
      </button>
      {question ? <GitQuestion answer={question.answer} /> : null}
      {open ? (
        <ol className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {board.subtasks.map((s) => (
            <SubtaskRow key={s.id} s={s} all={board.subtasks} />
          ))}
        </ol>
      ) : null}
    </section>
  );
}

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

function SubtaskRow({ s, all }: { s: Subtask; all: Subtask[] }) {
  const review = useBoardStore((st) => (s.workspace ? st.reviews[s.workspace] : undefined));
  const ws = useBoardStore((st) => (s.workspace ? st.workspaces[s.workspace] : undefined));
  const [busy, setBusy] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const deps = s.deps.map((d) => all.find((x) => x.id === d)?.title ?? d);
  const settled = review ? Object.values(review.files) : [];
  const left = settled.filter((v) => v === "pending").length;
  const canReview = s.workspace && s.state !== "running" && s.state !== "pending" && !review?.closed;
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
        {s.state === "running" ? (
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
        {s.result ? (
          <LinkButton onClick={() => setShowReport((v) => !v)}>{showReport ? "Hide report" : "Report"}</LinkButton>
        ) : null}
        {s.child ? <LinkButton onClick={() => openSession(s.child as string)}>Open chat</LinkButton> : null}
        {canReview && s.files.length ? (
          <>
            <LinkButton disabled={busy} onClick={run(() => openWorkspaceReview(s.workspace as string))}>
              Review
            </LinkButton>
            <LinkButton strong disabled={busy} onClick={run(() => mergeWorkspace(s.workspace as string))}>
              Merge
            </LinkButton>
          </>
        ) : null}
        {canReview ? (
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
      {showReport && s.result ? (
        <p className="ml-3 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-border/60 bg-card/60 px-2 py-1.5 text-[11px] text-foreground/90">
          {s.result}
        </p>
      ) : null}
    </li>
  );
}

function LinkButton({
  onClick,
  strong,
  disabled,
  children,
}: {
  onClick: () => void;
  strong?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        strong ? "bg-brand-strong/15 text-brand-strong hover:bg-brand-strong/25" : "text-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}
