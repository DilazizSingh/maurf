import { memo, useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { Board, Subtask } from "../../lib/native";
import type { TaskRun } from "../../store/taskStore";
import { act, Reassign } from "../PlanBoard";
import { FIELD, LinkButton } from "../PlanDraft";
import { currentAction } from "./Roster";
import { SECTION, StatusDot, useAgentName } from "./shared";
import { COLUMN_OF, COLUMNS, subtaskLabel, subtaskStatus } from "./status";

/** The plan's subtasks in five columns, with what each waits for and what the user can do about it. */
export const TaskBoard = memo(function TaskBoard({
  board,
  tasks,
  selected,
  onSelect,
}: {
  board: Board;
  tasks: Record<string, TaskRun>;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="h-full min-h-0 overflow-x-auto">
      <div className="grid h-full min-h-0 grid-cols-[repeat(5,minmax(10.5rem,1fr))] gap-2">
        {COLUMNS.map((c) => {
          const items = board.subtasks.filter(
            (s) => COLUMN_OF[s.state] === c.id,
          );
          return (
            <section
              key={c.id}
              aria-label={`${c.label}, ${items.length}`}
              className="flex min-h-0 flex-col rounded-lg border border-border/70 bg-muted/30"
            >
              <header className="flex items-center gap-2 px-2.5 pt-2 pb-1.5">
                <h4 className={SECTION}>{c.label}</h4>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {items.length}
                </span>
              </header>
              <ol className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5">
                {items.length ? (
                  items.map((s) => (
                    <TaskCard
                      key={s.id}
                      s={s}
                      board={board}
                      task={s.child ? tasks[s.child] : undefined}
                      selected={selected === s.id}
                      onSelect={() => onSelect(s.id)}
                    />
                  ))
                ) : (
                  <li className="px-1.5 py-3 text-center text-[11px] text-muted-foreground">
                    {c.empty}
                  </li>
                )}
              </ol>
            </section>
          );
        })}
      </div>
    </div>
  );
});

const TaskCard = memo(function TaskCard({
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
  const [open, setOpen] = useState<"edit" | "assign" | null>(null);
  const status = subtaskStatus(s, task);
  const live = board.state === "running";
  const can = {
    edit:
      live && ["pending", "blocked", "proposed", "failed"].includes(s.state),
    assign:
      live &&
      ["pending", "blocked", "proposed", "failed", "running"].includes(s.state),
    skip:
      live &&
      ["pending", "blocked", "proposed", "failed", "running"].includes(s.state),
    retry: live && s.state === "failed",
    accept: live && s.state === "proposed",
  };
  const deps = s.deps
    .map((d) => board.subtasks.find((x) => x.id === d))
    .filter((d): d is Subtask => !!d);
  const now =
    s.state === "running"
      ? currentAction(task)
      : s.state === "failed" || s.state === "blocked"
        ? s.result
        : null;
  return (
    <li
      className={cn(
        "flex flex-col gap-1.5 rounded-md border bg-card px-2.5 py-2 text-[11.5px] shadow-[var(--mf-shadow-1)]",
        selected ? "border-brand-strong/60" : "border-border",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`${s.title}, ${name}, ${subtaskLabel(s, status)}. Show the agent`}
        className="-m-1 flex min-w-0 flex-col gap-1 rounded p-1 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="line-clamp-2 font-medium text-foreground">
          {s.title}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground">
          <StatusDot status={status} className="size-1.5" />
          <span className="truncate">
            {name} · {subtaskLabel(s, status)}
            {s.attempts > 1 ? ` · attempt ${s.attempts}` : ""}
          </span>
        </span>
      </button>
      {deps.length ? (
        <p className="flex flex-wrap items-center gap-1 text-[10.5px] text-muted-foreground">
          <span>After</span>
          {deps.map((d) => (
            <span
              key={d.id}
              title={`${d.title}: ${subtaskLabel(d, subtaskStatus(d, undefined))}`}
              className="inline-flex max-w-full items-center gap-1 rounded border border-border/70 px-1 py-px"
            >
              <StatusDot
                status={subtaskStatus(d, undefined)}
                className="size-1.5"
              />
              <span className="truncate">{d.title}</span>
            </span>
          ))}
        </p>
      ) : null}
      {now ? (
        <p
          className={cn(
            "line-clamp-2 text-[10.5px]",
            s.state === "failed" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {now}
        </p>
      ) : null}
      {can.edit || can.assign || can.skip ? (
        <div className="-mx-1 flex flex-wrap items-center gap-0.5">
          {can.accept ? (
            <LinkButton
              strong
              onClick={() =>
                void act(board.session, { kind: "accept", id: s.id })
              }
            >
              Let it run
            </LinkButton>
          ) : null}
          {can.retry ? (
            <LinkButton
              strong
              onClick={() =>
                void act(board.session, { kind: "retry", id: s.id })
              }
            >
              Retry
            </LinkButton>
          ) : null}
          {can.edit ? (
            <LinkButton
              expanded={open === "edit"}
              onClick={() => setOpen(open === "edit" ? null : "edit")}
            >
              Edit
            </LinkButton>
          ) : null}
          {can.assign ? (
            <LinkButton
              expanded={open === "assign"}
              onClick={() => setOpen(open === "assign" ? null : "assign")}
            >
              Reassign
            </LinkButton>
          ) : null}
          {can.skip ? (
            <LinkButton
              onClick={() =>
                void act(board.session, { kind: "skip", id: s.id })
              }
            >
              Skip
            </LinkButton>
          ) : null}
        </div>
      ) : null}
      {open === "edit" && can.edit ? (
        <Revise s={s} session={board.session} done={() => setOpen(null)} />
      ) : null}
      {open === "assign" && can.assign ? (
        <div className="-ml-3">
          <Reassign s={s} board={board} done={() => setOpen(null)} />
        </div>
      ) : null}
    </li>
  );
});

/** New title and instructions for a subtask that waits or failed. Rust checks them again. */
function Revise({
  s,
  session,
  done,
}: {
  s: Subtask;
  session: string;
  done: () => void;
}) {
  const [title, setTitle] = useState(s.title);
  const [prompt, setPrompt] = useState(s.prompt);
  const id = useId();
  const ready =
    title.trim() && prompt.trim() && (title !== s.title || prompt !== s.prompt);
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        done();
        void act(session, { kind: "revise", id: s.id, title, prompt });
      }}
    >
      <div className="flex flex-col gap-0.5">
        <label
          htmlFor={`${id}-t`}
          className="text-[10.5px] text-muted-foreground"
        >
          Title
        </label>
        <Input
          id={`${id}-t`}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={cn(FIELD, "h-7")}
        />
      </div>
      <div className="flex flex-col gap-0.5">
        <label
          htmlFor={`${id}-p`}
          className="text-[10.5px] text-muted-foreground"
        >
          Instructions
        </label>
        <Textarea
          id={`${id}-p`}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          className={cn(FIELD, "max-h-48 min-h-20 py-1.5")}
        />
      </div>
      <div className="flex justify-end gap-1">
        <LinkButton onClick={done}>Cancel</LinkButton>
        <button
          type="submit"
          disabled={!ready}
          className="shrink-0 rounded bg-brand-strong/15 px-1.5 py-0.5 text-[10.5px] font-medium text-brand-strong outline-none transition-colors hover:bg-brand-strong/25 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          Save changes
        </button>
      </div>
    </form>
  );
}
