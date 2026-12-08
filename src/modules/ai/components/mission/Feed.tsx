import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { Board, BusMessage } from "../../lib/native";
import type { Team } from "../../store/teamStore";
import { nameOf } from "../PlanTeam";
import { Empty } from "./shared";

const KIND: Record<BusMessage["kind"], { label: string; tone: string }> = {
  question: { label: "Question", tone: "text-info" },
  response: { label: "Answer", tone: "text-success" },
  handoff: { label: "Handoff", tone: "text-info" },
  finding: { label: "Finding", tone: "text-foreground" },
  request: { label: "Request", tone: "text-foreground" },
  status: { label: "Status", tone: "text-muted-foreground" },
  blocker: { label: "Blocker", tone: "text-warning" },
};

const ALL = "";

/** The agents' messages and findings, newest first, for everyone or one agent.
 *  Rust keeps at most 500 a run (agent_bus.rs); only what is on screen renders. */
export const Feed = memo(function Feed({
  board,
  team,
}: {
  board: Board;
  team: Team | undefined;
}) {
  const [who, setWho] = useState(ALL);
  const all = useMemo(
    () => Object.values(team?.messages ?? {}).sort((a, b) => b.id - a.id),
    [team?.messages],
  );
  const counts = useMemo(() => {
    const n = new Map<string, number>();
    for (const m of all)
      for (const p of new Set([m.from, m.to ?? m.from]))
        n.set(p, (n.get(p) ?? 0) + 1);
    return n;
  }, [all]);
  const shown =
    who === ALL ? all : all.filter((m) => m.from === who || m.to === who);
  const scroll = useRef<HTMLDivElement>(null);
  const list = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 68,
    overscan: 8,
    getItemKey: (i) => shown[i]?.id ?? i,
  });

  if (all.length === 0)
    return (
      <Empty title="No messages yet">
        Questions, answers, handoffs and findings between the agents show up
        here while the plan runs.
      </Empty>
    );
  const people = [...counts.keys()].sort(
    (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0),
  );
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div
        role="toolbar"
        aria-label="Show messages of"
        className="flex shrink-0 flex-wrap gap-1"
      >
        <Filter on={who === ALL} onClick={() => setWho(ALL)}>
          Everyone{" "}
          <span className="tabular-nums text-muted-foreground">
            {all.length}
          </span>
        </Filter>
        {people.map((p) => (
          <Filter
            key={p}
            on={who === p}
            onClick={() => setWho(who === p ? ALL : p)}
          >
            <span className="max-w-40 truncate">{nameOf(board, p)}</span>
            <span className="tabular-nums text-muted-foreground">
              {counts.get(p)}
            </span>
          </Filter>
        ))}
      </div>
      <div
        ref={scroll}
        className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border/70 bg-card"
      >
        <ol
          aria-label="Messages, newest first"
          className="relative"
          style={{ height: list.getTotalSize() }}
        >
          {list.getVirtualItems().map((row) => {
            const m = shown[row.index];
            return (
              <li
                key={row.key}
                data-index={row.index}
                ref={list.measureElement}
                className="absolute inset-x-0 top-0 border-b border-border/60 last:border-b-0"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                <Row
                  m={m}
                  from={nameOf(board, m.from)}
                  to={m.to ? nameOf(board, m.to) : null}
                />
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
});

function Filter({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
        on
          ? "border-brand-strong/50 bg-brand-strong/10 text-foreground"
          : "border-border text-foreground/80 hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const Row = memo(function Row({
  m,
  from,
  to,
}: {
  m: BusMessage;
  from: string;
  to: string | null;
}) {
  const [open, setOpen] = useState(false);
  const long = m.text.length > 280 || m.text.split("\n").length > 3;
  return (
    <div className="flex flex-col gap-1 px-3 py-2 text-[12px]">
      <div className="flex min-w-0 items-baseline gap-2 text-[11px] text-muted-foreground">
        <span className={cn("shrink-0 font-semibold", KIND[m.kind].tone)}>
          {KIND[m.kind].label}
        </span>
        <span
          className="min-w-0 truncate"
          title={to ? `${from} to ${to}` : from}
        >
          <span className="text-foreground/90">{from}</span>
          {to ? ` → ${to}` : " → everyone"}
        </span>
        {m.stage === "user" ? (
          <span className="shrink-0 font-medium text-attention">
            waiting for you
          </span>
        ) : null}
        <span className="flex-1" />
        <time className="shrink-0 tabular-nums">{time(m.at)}</time>
      </div>
      <p
        className={cn(
          "whitespace-pre-wrap break-words leading-relaxed text-foreground/90",
          !open && "line-clamp-3",
        )}
      >
        {m.text}
      </p>
      {m.files.length ? (
        <p
          className="truncate font-mono text-[10.5px] text-muted-foreground"
          title={m.files.join(", ")}
        >
          {m.files.join(", ")}
        </p>
      ) : null}
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="self-start rounded px-1 text-[10.5px] font-medium text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </div>
  );
});
