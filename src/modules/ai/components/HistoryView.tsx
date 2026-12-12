import { ArrowLeft01Icon, Delete02Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { openSession } from "../lib/backgroundTasks";
import {
  type HistoryEntry,
  type HistoryEvent,
  type HistoryFileChange,
  type HistorySummary,
  native,
} from "../lib/native";
import { useChatStore } from "../store/chatStore";
import { useTaskStore } from "../store/taskStore";
import { AgentTaskHeader, formatDuration, modelLabel } from "./AgentTaskHeader";
import { timeAgo } from "./CheckpointTimeline";

const STATES = [
  { value: "", label: "All" },
  { value: "done", label: "Done" },
  { value: "failed", label: "Failed" },
  { value: "stopped", label: "Stopped" },
  { value: "awaiting-approval", label: "Needs approval" },
] as const;

const DAY = 24 * 60 * 60 * 1000;
const RANGES = [
  { value: 0, label: "Any time" },
  { value: DAY, label: "24h" },
  { value: 7 * DAY, label: "7 days" },
  { value: 30 * DAY, label: "30 days" },
] as const;

const STATE_TEXT: Record<string, string> = {
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  "awaiting-approval": "Needs approval",
  interrupted: "Interrupted",
};

const DOT: Record<string, string> = {
  done: "bg-brand-strong",
  failed: "bg-destructive",
  "awaiting-approval": "bg-amber-500",
};

function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

/** The History tab: past chats, and what agents did (with this chat's last task). */
export function HistoryView() {
  const [part, setPart] = useState<"chats" | "actions">("chats");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" aria-label="History" className="flex shrink-0 gap-1 border-b border-border/60 px-3 pt-2 pb-1.5">
        <Chip on={part === "chats"} onClick={() => setPart("chats")}>
          Chats
        </Chip>
        <Chip on={part === "actions"} onClick={() => setPart("actions")}>
          Agent actions
        </Chip>
      </div>
      {part === "chats" ? <ChatsHistory /> : <AgentActions />}
    </div>
  );
}

/** Every saved chat, newest first, searchable by name. */
function ChatsHistory() {
  const sessions = useChatStore((s) => s.sessions);
  const activeId = useChatStore((s) => s.activeSessionId);
  const deleteSession = useChatStore((s) => s.deleteSession);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const list = sessions
    .filter((s) => !q || (s.title || "New chat").toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border px-3 py-2.5">
        <label className="flex h-8 items-center gap-2 rounded-md border border-border bg-card/60 px-2 focus-within:ring-2 focus-within:ring-ring">
          <HugeiconsIcon icon={Search01Icon} size={13} strokeWidth={1.75} className="text-muted-foreground" />
          <span className="sr-only">Search chats</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats"
            className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {list.length === 0 ? (
          <li className="px-3 py-6 text-center text-[12px] text-muted-foreground">
            {q ? "No chats match." : "No chats yet."}
          </li>
        ) : (
          list.map((s) => (
            <li key={s.id} className="group flex items-center border-b border-border/60 hover:bg-accent/60">
              <button
                type="button"
                onClick={() => openSession(s.id)}
                aria-current={s.id === activeId ? "true" : undefined}
                className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left outline-none focus-visible:bg-accent"
              >
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-[12px]",
                    s.id === activeId ? "font-medium text-foreground" : "text-foreground/90",
                  )}
                >
                  {s.title || "New chat"}
                </span>
                <span className="shrink-0 text-[10.5px] text-muted-foreground">{timeAgo(s.updatedAt)}</span>
              </button>
              <button
                type="button"
                onClick={() => deleteSession(s.id)}
                aria-label={`Delete chat ${s.title || "New chat"}`}
                title="Delete chat"
                className="mr-2 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
              >
                <HugeiconsIcon icon={Delete02Icon} size={12} strokeWidth={1.75} />
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

/**
 * Agent action history (agent_history.rs): past tasks, searchable and
 * filtered by state, date and file, with each task's steps, tool calls,
 * approvals and diffs. Above them, this chat's last task with its changed
 * files and checkpoints, after its strip left the chat.
 */
function AgentActions() {
  const current = useChatStore((s) => s.activeSessionId);
  const [query, setQuery] = useState("");
  const [file, setFile] = useState("");
  const [state, setState] = useState("");
  const [range, setRange] = useState(0);
  const [items, setItems] = useState<HistorySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  // Bumped when a task settles, so a new record shows up.
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useTaskStore.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setTick((t) => t + 1), 1500);
    });
    return () => {
      clearTimeout(timer);
      unsub();
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` re-runs the query when a task settles
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      native
        .historyList({
          query: query.trim() || undefined,
          file: file.trim() || undefined,
          state: state || undefined,
          since: range ? Date.now() - range : undefined,
        })
        .then((r) => {
          if (!live) return;
          setItems(r);
          setError(null);
        })
        .catch((e) => live && setError(String(e)));
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, file, state, range, tick]);

  if (openId) return <HistoryDetail id={openId} onBack={() => setOpenId(null)} />;

  const clear = async () => {
    setConfirmClear(false);
    try {
      await native.historyClear();
      setItems([]);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {current ? <AgentTaskHeader sessionId={current} always /> : null}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5">
        <label className="flex h-8 items-center gap-2 rounded-md border border-border bg-card/60 px-2 focus-within:ring-2 focus-within:ring-ring">
          <HugeiconsIcon icon={Search01Icon} size={13} strokeWidth={1.75} className="text-muted-foreground" />
          <span className="sr-only">Search history</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search goals, models, files, errors"
            className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div className="flex flex-wrap items-center gap-1">
          {STATES.map((s) => (
            <Chip key={s.value} on={state === s.value} onClick={() => setState(s.value)}>
              {s.label}
            </Chip>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {RANGES.map((r) => (
            <Chip key={r.value} on={range === r.value} onClick={() => setRange(r.value)}>
              {r.label}
            </Chip>
          ))}
          <label className="ml-auto flex h-6 min-w-0 items-center rounded-md border border-border bg-card/60 px-1.5 focus-within:ring-2 focus-within:ring-ring">
            <span className="sr-only">File touched</span>
            <input
              value={file}
              onChange={(e) => setFile(e.target.value)}
              placeholder="File touched"
              className="w-28 bg-transparent text-[11px] outline-none placeholder:text-muted-foreground"
            />
          </label>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? <p className="px-3 py-3 text-[12px] text-destructive">{error}</p> : null}
        {items === null ? (
          <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">Loading…</p>
        ) : items.length === 0 ? (
          <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">
            No agent tasks recorded{query || file || state || range ? " for these filters" : " yet"}.
          </p>
        ) : (
          <ul className="flex flex-col">
            {items.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(s.id)}
                  className="flex w-full flex-col gap-0.5 border-b border-border/60 px-3 py-2 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={cn("size-1.5 shrink-0 rounded-full", DOT[s.state] ?? "bg-muted-foreground/60")} />
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
                      {s.goal || "Agent task"}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-muted-foreground">{timeAgo(s.started_at)}</span>
                  </span>
                  <span className="truncate pl-3 text-[10.5px] text-muted-foreground">
                    {[
                      STATE_TEXT[s.state] ?? s.state,
                      s.role,
                      modelLabel(s.model_id),
                      s.ended_at ? formatDuration(s.ended_at - s.started_at) : null,
                      `${s.tools} tool call${s.tools === 1 ? "" : "s"}`,
                      s.files.length ? `${s.files.length} file${s.files.length === 1 ? "" : "s"}` : null,
                      s.rejected ? `${s.rejected} rejected` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
        <span>Kept locally, secrets redacted. Newest 500 tasks, 90 days.</span>
        {confirmClear ? (
          <span className="flex items-center gap-1">
            <span className="text-foreground">Clear all history?</span>
            <SmallButton destructive onClick={() => void clear()}>Clear</SmallButton>
            <SmallButton onClick={() => setConfirmClear(false)}>Cancel</SmallButton>
          </span>
        ) : (
          <SmallButton onClick={() => setConfirmClear(true)}>Clear history</SmallButton>
        )}
      </div>
    </div>
  );
}

function HistoryDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [entry, setEntry] = useState<HistoryEntry | null | undefined>(undefined);
  const hasSession = useChatStore((s) => !!entry && s.sessions.some((x) => x.id === entry.session));

  useEffect(() => {
    let live = true;
    native
      .historyGet(id)
      .then((e) => live && setEntry(e))
      .catch(() => live && setEntry(null));
    return () => {
      live = false;
    };
  }, [id]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <SmallButton onClick={onBack}>
          <HugeiconsIcon icon={ArrowLeft01Icon} size={12} strokeWidth={2} className="mr-0.5 inline" />
          All tasks
        </SmallButton>
        <span className="flex-1" />
        {entry && hasSession ? (
          <SmallButton onClick={() => openSession(entry.session)}>Open conversation</SmallButton>
        ) : entry ? (
          <span className="text-[10.5px] text-muted-foreground">Conversation deleted</span>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {entry === undefined ? (
          <p className="text-[12px] text-muted-foreground">Loading…</p>
        ) : entry === null ? (
          <p className="text-[12px] text-muted-foreground">This record is gone (cleared or past retention).</p>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h3 className="text-[13px] font-semibold leading-snug text-foreground">{entry.goal || "Agent task"}</h3>
              <p className="text-[11px] text-muted-foreground">
                {[
                  STATE_TEXT[entry.state] ?? entry.state,
                  entry.role,
                  modelLabel(entry.model_id),
                  new Date(entry.started_at).toLocaleString(),
                  entry.ended_at ? formatDuration(entry.ended_at - entry.started_at) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {entry.root ? <p className="truncate font-mono text-[10.5px] text-muted-foreground">{entry.root}</p> : null}
            </div>
            {entry.error ? (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11.5px] text-destructive">
                {entry.error}
              </p>
            ) : null}
            {entry.outcome ? (
              <Section title="Outcome">
                <p className="line-clamp-[12] whitespace-pre-wrap text-[11.5px] leading-relaxed text-foreground">{entry.outcome}</p>
              </Section>
            ) : null}
            <Section title={`Files changed (${entry.files.length})`}>
              {entry.files.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">None.</p>
              ) : (
                entry.files.map((f) => <FileDiff key={f.path} file={f} />)
              )}
            </Section>
            <Section title={`Steps (${entry.events.length})`}>
              <ol className="flex flex-col gap-1.5">
                {entry.events.map((ev, i) => (
                  // Events never reorder; the index is their identity.
                  // biome-ignore lint/suspicious/noArrayIndexKey: append-only log
                  <EventRow key={i} ev={ev} />
                ))}
              </ol>
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}

function EventRow({ ev }: { ev: HistoryEvent }) {
  if (ev.kind === "text") {
    return <li className="line-clamp-3 whitespace-pre-wrap text-[11px] text-muted-foreground">{ev.text}</li>;
  }
  return (
    <li className="flex flex-col gap-0.5 rounded-md border border-border/70 bg-card/50 px-2 py-1.5">
      <span className="flex items-center gap-1.5 text-[11px]">
        <span className={cn("size-1.5 shrink-0 rounded-full", ev.ok ? "bg-brand-strong" : "bg-destructive")} />
        <span className="font-mono font-medium text-foreground">{ev.name}</span>
        {ev.approval ? (
          <span
            className={cn(
              "rounded px-1 text-[10px]",
              ev.approval === "approved" ? "bg-brand-strong/10 text-brand-strong" : "bg-destructive/10 text-destructive",
            )}
          >
            {ev.approval === "approved" ? "Approved" : "Rejected"}
          </span>
        ) : null}
        {ev.exit_code !== undefined ? <span className="text-[10px] text-muted-foreground">exit {ev.exit_code}</span> : null}
        <span className="flex-1" />
        {ev.ms !== undefined ? <span className="text-[10px] tabular-nums text-muted-foreground">{ev.ms} ms</span> : null}
      </span>
      {ev.args ? <code className="line-clamp-2 break-all text-[10.5px] text-muted-foreground">{ev.args}</code> : null}
      {ev.result ? <code className="line-clamp-3 break-all text-[10.5px] text-foreground/80">{ev.result}</code> : null}
    </li>
  );
}

function FileDiff({ file }: { file: HistoryFileChange }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-1.5 rounded-md border border-border/70">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        disabled={!file.diff}
        className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-[11px] outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
        title={file.path}
      >
        <span className="min-w-0 flex-1 truncate font-mono text-foreground">{basename(file.path)}</span>
        {file.diff ? (
          <span className="shrink-0 tabular-nums">
            <span className="text-brand-strong">+{file.added}</span>{" "}
            <span className="text-destructive">−{file.removed}</span>
          </span>
        ) : null}
        {file.note ? <span className="shrink-0 text-[10px] text-muted-foreground">{file.note}</span> : null}
      </button>
      {open && file.diff ? <UnifiedDiff text={file.diff} /> : null}
    </div>
  );
}

export function UnifiedDiff({ text }: { text: string }) {
  return (
    <pre className="max-h-80 overflow-auto border-t border-border/70 py-1 font-mono text-[10.5px] leading-[1.45]">
      {text.split("\n").map((line, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: static diff text
          key={i}
          className={cn(
            "px-2 whitespace-pre",
            line.startsWith("+")
              ? "bg-brand-strong/10 text-foreground"
              : line.startsWith("-")
                ? "bg-destructive/10 text-foreground"
                : line.startsWith("@@")
                  ? "text-muted-foreground"
                  : "text-foreground/80",
          )}
        >
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h4 className="text-[11px] font-medium tracking-tight text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

export function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "h-6 rounded-md px-2 text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        on ? "bg-brand-strong/15 font-medium text-brand-strong" : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

export function SmallButton({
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
        "rounded px-1.5 py-0.5 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        destructive ? "text-destructive hover:bg-destructive/10" : "text-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}
