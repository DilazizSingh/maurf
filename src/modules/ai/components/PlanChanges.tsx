import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { type Board, native, type Subtask, type WorkspaceFileDiff, type WorkspaceFileReview } from "../lib/native";
import {
  acceptAllFiles,
  acceptReviewFile,
  cleanUpPlan,
  loadReview,
  mergeWorkspace,
  openReviewFile,
  openWorkspaceReview,
  reconsiderReviewFile,
  rejectReviewFile,
} from "../lib/workspaceReview";
import { useBoardStore } from "../store/boardStore";
import { UnifiedDiff } from "./HistoryView";
import { ITEM, LinkButton, TRIGGER } from "./PlanDraft";

/** The most lines of a file's diff that Rust sends (agent_workspace.rs). */
const MAX_DIFF_LINES = 400;

/** No subtask id: those have no spaces. */
const COMBINED = "all agents";

/** Rust is at work on the merged copy: nothing to decide yet. */
export const isWorking = (m: Board["merge"]) =>
  m?.state === "merging" || m?.state === "resolving" || m?.state === "checking";

/**
 * The review of a plan's work, docked in the plan board: the combined result
 * with a decision per file, and what each agent changed on its own.
 */
export function PlanChanges({ board }: { board: Board }) {
  const [agent, setAgent] = useState<string | null>(null);
  const agents = board.subtasks.filter((s) => s.workspace && s.files.length && s.state !== "running");
  const picked = agents.find((s) => s.id === agent);
  if (board.shared) return <Note>The agents worked in the project itself, so their changes are there already.</Note>;
  return (
    <div className="flex flex-col gap-1.5">
      <Select value={picked?.id ?? COMBINED} onValueChange={setAgent}>
        <SelectTrigger size="sm" aria-label="Whose changes" className={cn(TRIGGER, "max-w-full self-start")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-64 rounded-lg p-1">
          <SelectItem value={COMBINED} className={ITEM}>
            All agents, combined
          </SelectItem>
          {agents.map((s) => (
            <SelectItem key={s.id} value={s.id} className={ITEM}>
              {s.title} ({s.files.length} file{s.files.length === 1 ? "" : "s"})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {picked ? <AgentChanges key={picked.workspace} s={picked} /> : <Combined board={board} />}
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="px-1.5 py-1 text-[11px] leading-snug text-muted-foreground">{children}</p>;
}

function Combined({ board }: { board: Board }) {
  const m = board.merge;
  const ws = m?.workspace ?? null;
  const state = m?.state;
  const review = useBoardStore((s) => (ws ? s.reviews[ws] : undefined));
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const working = isWorking(m);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the copy can change with every state
  useEffect(() => {
    if (ws && !working && !useBoardStore.getState().reviews[ws]?.closed) void loadReview(ws);
  }, [ws, working, state]);

  if (working)
    return (
      <p className="flex items-center gap-1.5 px-1.5 py-1 text-[11px] text-muted-foreground">
        <Spinner className="size-3" /> The agents’ work is being put together and checked.
      </p>
    );
  if (!ws)
    return (
      <Note>
        {board.state === "running"
          ? "Comes once every agent is through. What finished agents changed is under their names."
          : "There is no combined result."}
      </Note>
    );

  const files = review?.list ?? [];
  const stateOf = (f: WorkspaceFileReview) => review?.files[f.rel] ?? "pending";
  const open = files.filter((f) => stateOf(f) === "pending");
  const conflicts = open.filter((f) => f.conflict).length;
  const accepted = Object.values(review?.files ?? {}).filter((s) => s === "accepted").length;
  if (review?.closed)
    return (
      <Note>
        {accepted ? `${accepted} file${accepted === 1 ? "" : "s"} accepted. ` : ""}The agents’ copies and branches are removed.
      </Note>
    );
  if (files.length === 0) return <Note>There is nothing to accept: the project has these changes.</Note>;

  const run = (fn: () => unknown) => () => {
    setBusy(true);
    void Promise.resolve(fn()).finally(() => setBusy(false));
  };
  const look = (rel: string) => setSeen((s) => new Set(s).add(rel));
  const over = board.state === "done" || board.state === "cancelled";
  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-1 pl-1.5 text-[10.5px] text-muted-foreground">
        <span className="min-w-44 flex-1 tabular-nums">
          {files.length - open.length} of {files.length} decided
          {conflicts ? (
            <span className="text-amber-700 dark:text-amber-400">
              {" "}
              · {conflicts} need{conflicts === 1 ? "s" : ""} your review
            </span>
          ) : null}
        </span>
        {open.length ? (
          <>
            <LinkButton disabled={busy} onClick={run(() => openWorkspaceReview(ws))}>
              Open all in editor
            </LinkButton>
            <LinkButton disabled={busy || conflicts === open.length} onClick={run(() => acceptAllFiles(ws))}>
              Accept all
            </LinkButton>
            <LinkButton strong disabled={busy} onClick={run(() => mergeWorkspace(ws))}>
              Merge
            </LinkButton>
          </>
        ) : over ? (
          <LinkButton strong disabled={busy} onClick={run(() => cleanUpPlan(board.session))}>
            Remove the agents’ copies
          </LinkButton>
        ) : null}
      </div>
      <ul className="flex flex-col gap-1">
        {files.map((f) => {
          const decided = stateOf(f);
          // Overlapping edits are only accepted by someone who saw them.
          const unseen = f.conflict && !seen.has(f.rel);
          return (
            <FileRow
              key={f.rel}
              f={f}
              onOpen={() => look(f.rel)}
              by={board.subtasks.filter((s) => s.state === "done" && s.files.includes(f.rel)).map((s) => s.title)}
              status={decided === "accepted" ? null : <ConflictStatus f={f} />}
            >
              {decided === "pending" ? (
                <>
                  <LinkButton
                    onClick={() => {
                      look(f.rel);
                      openReviewFile(ws, f);
                    }}
                  >
                    Open
                  </LinkButton>
                  <LinkButton disabled={busy} onClick={() => rejectReviewFile(ws, f.rel)}>
                    Reject
                  </LinkButton>
                  <span title={unseen ? "Look at the changes first" : undefined}>
                    <LinkButton strong disabled={busy || unseen} onClick={run(() => acceptReviewFile(ws, f.rel))}>
                      {f.conflicts ? "Accept with markers" : "Accept"}
                    </LinkButton>
                  </span>
                </>
              ) : (
                <>
                  <span className={cn("px-1 text-[10.5px]", decided === "accepted" ? "text-brand-strong" : "text-muted-foreground")}>
                    {decided === "accepted" ? "Accepted" : "Rejected"}
                  </span>
                  {decided === "rejected" ? <LinkButton onClick={() => reconsiderReviewFile(ws, f.rel)}>Undo</LinkButton> : null}
                </>
              )}
            </FileRow>
          );
        })}
      </ul>
    </>
  );
}

function ConflictStatus({ f }: { f: WorkspaceFileReview }) {
  if (f.conflicts)
    return (
      <span className="text-amber-700 dark:text-amber-400">
        {f.conflicts} conflict{f.conflicts === 1 ? "" : "s"} to resolve
      </span>
    );
  if (f.resolved) return <span className="text-amber-700 dark:text-amber-400">Conflicts resolved by the integrator. Check it.</span>;
  return f.conflict ? <span>Merged with changes in your project</span> : null;
}

/** What one agent did, against what it started from. */
export function AgentChanges({ s }: { s: Subtask }) {
  const closed = useBoardStore((st) => (s.workspace ? st.reviews[s.workspace]?.closed : false));
  const [files, setFiles] = useState<WorkspaceFileDiff[] | string | null>(null);
  useEffect(() => {
    if (!s.workspace || closed) return;
    let live = true;
    void native.workspaceDiffs(s.workspace).then(
      (f) => live && setFiles(f),
      (e) => live && setFiles(String(e)),
    );
    return () => {
      live = false;
    };
  }, [s.workspace, closed]);
  if (closed) return <Note>This agent’s copy is removed. It changed {s.files.join(", ")}.</Note>;
  if (files === null) return <Note>Comparing…</Note>;
  if (typeof files === "string") return <Note>Its changes can’t be shown: {files}</Note>;
  return (
    <>
      <Note>What this agent changed in its own copy. You decide on files in the combined view.</Note>
      <ul className="flex flex-col gap-1">
        {files.map((f) => (
          <FileRow key={f.rel} f={f} />
        ))}
      </ul>
    </>
  );
}

function FileRow({
  f,
  by = [],
  status,
  onOpen,
  children,
}: {
  f: WorkspaceFileDiff;
  by?: string[];
  status?: React.ReactNode;
  onOpen?: () => void;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const at = f.rel.lastIndexOf("/") + 1;
  return (
    <li className="overflow-hidden rounded-md border border-border/70 bg-card/50 text-[11px]">
      <div className="flex flex-wrap items-center justify-end gap-x-1 pr-1">
        <button
          type="button"
          aria-expanded={open}
          title={f.rel}
          onClick={() => {
            if (!open) onOpen?.();
            setOpen(!open);
          }}
          className="flex min-w-40 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={11}
            strokeWidth={2}
            className={cn("shrink-0 text-muted-foreground transition-transform", open ? "" : "-rotate-90")}
          />
          <span className="max-w-[70%] shrink-0 truncate font-mono text-foreground">{f.rel.slice(at)}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">{f.rel.slice(0, at)}</span>
          {f.kind === "modified" ? null : (
            <span className="shrink-0 text-[10px] text-muted-foreground">{f.kind === "added" ? "new" : "deleted"}</span>
          )}
          {f.binary ? (
            <span className="shrink-0 text-[10px] text-muted-foreground">binary</span>
          ) : (
            <span className="shrink-0 tabular-nums">
              <span className="text-brand-strong">+{f.added}</span> <span className="text-destructive">−{f.removed}</span>
            </span>
          )}
        </button>
        {children}
      </div>
      {by.length || status ? (
        <p className="flex flex-wrap gap-x-2 px-6 pb-1 text-[10.5px] text-muted-foreground">
          {by.length ? <span>{by.join(", ")}</span> : null}
          {status}
        </p>
      ) : null}
      {!open ? null : f.diff ? (
        <>
          <UnifiedDiff text={f.diff} />
          {f.diff.split("\n").length > MAX_DIFF_LINES ? <Note>Only the start is shown. Open the file to see all of it.</Note> : null}
        </>
      ) : (
        <Note>{f.binary ? "A binary file: Accept copies the agents’ version." : "No lines differ."}</Note>
      )}
    </li>
  );
}
