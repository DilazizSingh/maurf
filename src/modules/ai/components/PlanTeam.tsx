import { Delete02Icon, Edit02Icon, PinIcon, PinOffIcon } from "@hugeicons/core-free-icons";
import { memo, useEffect, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  type Board,
  type BusMessage,
  native,
  type SharedEdit,
  type SharedItem,
  type SharedKind,
} from "../lib/native";
import { type Team, useTeamStore } from "../store/teamStore";
import { FIELD, IconButton, ITEM, LinkButton, TRIGGER } from "./PlanDraft";

/** A plan's messages and shared context, also from an earlier app session. */
export function useTeam(board: Board | undefined): Team | undefined {
  const session = board?.session;
  const run = board?.created_ms;
  const team = useTeamStore((s) => (session ? s.bySession[session] : undefined));
  useEffect(() => {
    if (!session || !run) return;
    void native
      .busGet(session)
      .then((snapshot) => useTeamStore.getState().load(session, snapshot))
      .catch(() => {});
  }, [session, run]);
  return team?.run === run ? team : undefined;
}

export const nameOf = (board: Board, who: string) =>
  who === "user" ? "You" : who === "orchestrator" ? "Orchestrator" : (board.subtasks.find((s) => s.id === who)?.title ?? who);

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// ---- questions for the user --------------------------------------------------

/** A question no agent could answer, docked until the user does. */
export function TeamQuestion({ board, team }: { board: Board; team: Team }) {
  const open = Object.values(team.messages).filter((m) => m.stage === "user");
  const q = open[0];
  return q ? <Question key={q.id} q={q} more={open.length - 1} board={board} /> : null;
}

function Question({ q, more, board }: { q: BusMessage; more: number; board: Board }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const reply = async (answer: string | null) => {
    setBusy(true);
    try {
      await native.busReply(board.session, q.id, answer);
    } catch (e) {
      toast.error("Not sent", { description: String(e) });
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !busy) void reply(text);
      }}
      className="mx-2 mb-2 shrink-0 rounded-md border border-amber-500/40 bg-amber-500/8 px-2.5 py-2 text-[11.5px]"
    >
      <p role="alert" className="font-medium text-foreground">
        “{nameOf(board, q.from)}” has a question{more ? ` (${more} more after this)` : ""}
      </p>
      <p className="mt-0.5 max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-foreground/90">{q.text}</p>
      <Textarea
        aria-label="Your answer"
        placeholder="Your answer. It gives no permissions; those are still asked one by one."
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        className={cn(FIELD, "mt-1.5 max-h-24 min-h-8 bg-card/60 py-1.5")}
      />
      <div className="mt-1.5 flex justify-end gap-1">
        <LinkButton disabled={busy} onClick={() => void reply(null)}>
          Let the agent decide
        </LinkButton>
        <LinkButton strong disabled={busy || !text.trim()} onClick={() => void reply(text)}>
          Answer
        </LinkButton>
      </div>
    </form>
  );
}

// ---- live feed ---------------------------------------------------------------

const KIND: Record<BusMessage["kind"], { label: string; tone: string }> = {
  question: { label: "Question", tone: "text-brand-strong" },
  response: { label: "Answer", tone: "text-brand-strong" },
  handoff: { label: "Handoff", tone: "text-brand-strong" },
  finding: { label: "Shared", tone: "text-foreground" },
  request: { label: "Request", tone: "text-foreground" },
  status: { label: "Status", tone: "text-muted-foreground" },
  blocker: { label: "Blocker", tone: "text-amber-700 dark:text-amber-400" },
};

const STAGE: Record<NonNullable<BusMessage["stage"]>, string> = {
  agent: "waiting for the agent",
  orchestrator: "with the orchestrator",
  user: "waiting for you",
  answered: "answered",
  dropped: "closed without an answer",
};

const PAGE = 150;

export function TeamFeed({ board, team }: { board: Board; team: Team | undefined }) {
  const [shown, setShown] = useState(PAGE);
  const all = Object.values(team?.messages ?? {});
  if (all.length === 0) return <Empty>Messages between the agents show up here while the plan runs.</Empty>;
  const rest = all.length - shown;
  return (
    <>
      <ol aria-label="Messages, newest first">
        {all
          .slice(-shown)
          .reverse()
          .map((m) => (
            <MessageRow key={m.id} m={m} from={nameOf(board, m.from)} to={m.to ? nameOf(board, m.to) : null} />
          ))}
      </ol>
      {rest > 0 ? <LinkButton onClick={() => setShown(shown + PAGE)}>Show {Math.min(rest, PAGE)} earlier</LinkButton> : null}
    </>
  );
}

const LONG = 220;

const MessageRow = memo(function MessageRow({ m, from, to }: { m: BusMessage; from: string; to: string | null }) {
  const [open, setOpen] = useState(false);
  const long = m.text.length > LONG || m.text.split("\n").length > 3;
  return (
    <li className="flex flex-col gap-0.5 rounded-md px-1.5 py-1 text-[11.5px] hover:bg-accent/30">
      <div className="flex min-w-0 items-baseline gap-1.5 text-[10.5px] text-muted-foreground">
        <span className={cn("shrink-0 font-medium", KIND[m.kind].tone)}>{KIND[m.kind].label}</span>
        <span className="min-w-0 truncate" title={to ? `${from} → ${to}` : from}>
          {from}
          {to ? ` → ${to}` : ""}
        </span>
        {m.stage ? <span className={cn("shrink-0", m.stage === "user" && "font-medium text-foreground")}>· {STAGE[m.stage]}</span> : null}
        <span className="flex-1" />
        <time className="shrink-0 tabular-nums">{time(m.at)}</time>
      </div>
      <p className={cn("whitespace-pre-wrap break-words text-foreground/90", !open && "line-clamp-3")}>{m.text}</p>
      {long ? (
        <div>
          <LinkButton expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Less" : "More"}
          </LinkButton>
        </div>
      ) : null}
    </li>
  );
});

// ---- shared context ----------------------------------------------------------

const SHARED: Record<SharedKind, string> = {
  constraint: "Constraint",
  contract: "Contract",
  decision: "Decision",
  finding: "Finding",
  file: "File summary",
};

type Draft = { id?: string; kind: SharedKind; title: string; text: string; files?: string[] };

const outdatedFor = (board: Board, i: SharedItem) =>
  i.kind === "contract"
    ? board.subtasks.filter((s) => s.state === "done" && s.id !== i.author && (i.used[s.id] ?? i.version) < i.version)
    : [];

export const openConflicts = (team: Team | undefined) =>
  Object.values(team?.items ?? {}).filter((i) => !i.removed && i.proposals.length > 0).length;

/** What the agents know together. The user's changes reach the running agents. */
export function SharedContext({ board, team }: { board: Board; team: Team | undefined }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const items = Object.values(team?.items ?? {})
    .filter((i) => !i.removed)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
  const edit = async (change: SharedEdit) => {
    setBusy(true);
    try {
      await native.busEdit(board.session, change);
      return true;
    } catch (e) {
      toast.error("Not saved", { description: String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (draft && (await edit({ op: "save", ...draft }))) setDraft(null);
  };
  const form = draft ? (
    <DraftForm draft={draft} busy={busy} change={setDraft} save={() => void save()} cancel={() => setDraft(null)} />
  ) : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-start gap-2 px-1.5 text-[10.5px] text-muted-foreground">
        <p className="min-w-0 flex-1 break-words">
          <span className="font-medium text-foreground">Goal:</span> {board.goal}
        </p>
        {draft ? null : (
          <LinkButton strong onClick={() => setDraft({ kind: "constraint", title: "", text: "" })}>
            Add
          </LinkButton>
        )}
      </div>
      <Editing board={board} team={team} />
      {draft && !draft.id ? form : null}
      {items.length === 0 && !draft ? (
        <Empty>Nothing shared yet. Add a constraint or a decision, and every agent gets it when it starts.</Empty>
      ) : null}
      <ul className="flex flex-col gap-1">
        {items.map((i) =>
          draft?.id === i.id ? (
            <li key={i.id}>{form}</li>
          ) : (
            <ItemRow
              key={i.id}
              i={i}
              board={board}
              busy={busy}
              edit={(c) => void edit(c)}
              open={() => setDraft({ id: i.id, kind: i.kind, title: i.title, text: i.text, files: i.files })}
            />
          ),
        )}
      </ul>
    </div>
  );
}

/** Files the running agents change, and where they overlap. */
function Editing({ board, team }: { board: Board; team: Team | undefined }) {
  const running = new Set(board.subtasks.filter((s) => s.state === "running").map((s) => s.id));
  const files = new Map<string, { file: string; who: string[] }>();
  for (const c of Object.values(team?.claims ?? {})) {
    if (!running.has(c.task)) continue;
    const key = c.file.toLowerCase();
    const at = files.get(key) ?? { file: c.file, who: [] };
    at.who.push(nameOf(board, c.task));
    files.set(key, at);
  }
  if (files.size === 0) return null;
  const list = [...files.values()].sort((a, b) => b.who.length - a.who.length);
  return (
    <div className="rounded-md border border-border/60 bg-card/50 px-2 py-1.5 text-[10.5px]">
      <p className="font-medium text-foreground">Being edited</p>
      <ul className="max-h-24 overflow-y-auto">
        {list.map((f) => (
          <li
            key={f.file}
            className={cn("flex gap-2", f.who.length > 1 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}
          >
            <code className="min-w-0 flex-1 truncate font-mono" title={f.file}>
              {f.file}
            </code>
            <span className="max-w-[60%] shrink-0 truncate" title={f.who.join(", ")}>
              {f.who.join(" and ")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ItemRow({
  i,
  board,
  busy,
  edit,
  open,
}: {
  i: SharedItem;
  board: Board;
  busy: boolean;
  edit: (c: SharedEdit) => void;
  open: () => void;
}) {
  const [full, setFull] = useState(false);
  const outdated = outdatedFor(board, i);
  const code = i.kind === "contract";
  const text = cn("whitespace-pre-wrap break-words text-foreground/90", code && "font-mono text-[10.5px]");
  return (
    <li className="flex flex-col gap-1 rounded-md border border-border/60 bg-card/50 px-2 py-1.5 text-[11.5px]">
      <div className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={i.title}>
          {i.title}
        </span>
        <IconButton
          label={i.pinned ? "Unpin" : "Pin: send to every agent, and only you can change it"}
          pressed={i.pinned}
          disabled={busy}
          onClick={() => edit({ op: "pin", id: i.id, on: !i.pinned })}
          icon={i.pinned ? PinOffIcon : PinIcon}
        />
        <IconButton label="Edit" disabled={busy} onClick={open} icon={Edit02Icon} />
        <IconButton label="Remove" disabled={busy} onClick={() => edit({ op: "remove", id: i.id })} icon={Delete02Icon} />
      </div>
      <p className="text-[10.5px] text-muted-foreground">
        {i.pinned ? <span className="font-medium text-brand-strong">Pinned · </span> : null}
        {SHARED[i.kind]} · version {i.version} by {nameOf(board, i.author)} · {time(i.at)}
      </p>
      <p className={cn(text, !full && "line-clamp-3")}>{i.text}</p>
      {full && i.files.length ? <p className="break-words text-[10.5px] text-muted-foreground">Files: {i.files.join(", ")}</p> : null}
      {full
        ? i.history
            .map((v) => (
              <div key={v.version} className="border-l border-border/60 pl-2 text-muted-foreground">
                <p className="text-[10.5px]">
                  Version {v.version} by {nameOf(board, v.author)} · {time(v.at)}
                </p>
                <p className={cn(text, "text-muted-foreground")}>{v.text}</p>
              </div>
            ))
            .reverse()
        : null}
      <div>
        <LinkButton expanded={full} onClick={() => setFull((f) => !f)}>
          {full ? "Less" : i.history.length ? `More, with ${i.history.length} earlier version${i.history.length === 1 ? "" : "s"}` : "More"}
        </LinkButton>
      </div>
      {outdated.length ? (
        <p className="text-[10.5px] text-amber-700 dark:text-amber-400">
          Finished with an older version: {outdated.map((s) => s.title).join(", ")}
        </p>
      ) : null}
      {i.proposals.length ? (
        <div className="flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/8 px-2 py-1.5">
          {i.proposals.map((p, n) => (
            <div key={`${p.author}-${p.at}`} className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 truncate font-medium text-foreground">{nameOf(board, p.author)} wrote something else</p>
                <LinkButton strong disabled={busy} onClick={() => edit({ op: "resolve", id: i.id, take: n })}>
                  Use this
                </LinkButton>
              </div>
              <p className={cn(text, "max-h-32 overflow-y-auto")}>{p.text}</p>
            </div>
          ))}
          <div className="flex justify-end">
            <LinkButton disabled={busy} onClick={() => edit({ op: "resolve", id: i.id, take: null })}>
              Keep version {i.version}
            </LinkButton>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function DraftForm({
  draft,
  busy,
  change,
  save,
  cancel,
}: {
  draft: Draft;
  busy: boolean;
  change: (d: Draft) => void;
  save: () => void;
  cancel: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-card/50 p-1.5">
      <div className="flex gap-1">
        <Select value={draft.kind} onValueChange={(kind) => change({ ...draft, kind: kind as SharedKind })}>
          <SelectTrigger size="sm" aria-label="Kind" className={TRIGGER}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="rounded-lg p-1">
            {Object.entries(SHARED).map(([kind, label]) => (
              <SelectItem key={kind} value={kind} className={ITEM}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          aria-label="Title"
          placeholder="What it is about"
          maxLength={160}
          value={draft.title}
          onChange={(e) => change({ ...draft, title: e.target.value })}
          className={cn(FIELD, "h-6 flex-1 font-medium")}
        />
      </div>
      <Textarea
        aria-label="Text"
        placeholder="What the agents should know. No passwords or keys."
        value={draft.text}
        onChange={(e) => change({ ...draft, text: e.target.value })}
        className={cn(FIELD, "max-h-48 min-h-16 py-1.5", draft.kind === "contract" && "font-mono text-[11px] md:text-[11px]")}
      />
      <div className="flex justify-end gap-1">
        <LinkButton onClick={cancel}>Cancel</LinkButton>
        <LinkButton strong disabled={busy || !draft.title.trim() || !draft.text.trim()} onClick={save}>
          Save
        </LinkButton>
      </div>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-1.5 py-2 text-[11px] text-muted-foreground">{children}</p>;
}
