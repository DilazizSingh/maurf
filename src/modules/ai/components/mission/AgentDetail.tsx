import { type UIMessage, useChat } from "@ai-sdk/react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ToolUIPart } from "ai";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Tool } from "@/components/ai-elements/tool";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { openSession } from "../../lib/backgroundTasks";
import type { Board, Subtask } from "../../lib/native";
import { loadMessages } from "../../lib/sessions";
import { CHAT_VIEW_THROTTLE_MS } from "../../store/chatRuntime";
import { getChat, useChatStore } from "../../store/chatStore";
import { ORCHESTRATOR } from "../../store/missionStore";
import { isTaskActive, type TaskRun } from "../../store/taskStore";
import { modelLabel } from "../AgentTaskHeader";
import { AiMessageResponse, REJECTED_REASON } from "../AiChat";
import { AiToolApproval } from "../AiToolApproval";
import { AgentChanges } from "../PlanChanges";
import { LinkButton } from "../PlanDraft";
import { Controls, currentAction } from "./Roster";
import { type Row, toRows } from "./rows";
import { Empty, IconButton, StatusText, useAgentName, usage } from "./shared";
import { chatStatus, subtaskLabel, subtaskStatus } from "./status";

/** One agent of a run, docked beside it: its conversation, tool calls and
 *  command output, and the changes in its isolated copy. */
export function AgentDetail({
  board,
  session,
  agent,
  tasks,
  onClose,
}: {
  board: Board | undefined;
  session: string;
  agent: string;
  tasks: Record<string, TaskRun>;
  onClose: () => void;
}) {
  const s =
    agent === ORCHESTRATOR ? null : board?.subtasks.find((x) => x.id === agent);
  const chat = agent === ORCHESTRATOR ? session : (s?.child ?? null);
  const task = chat ? tasks[chat] : undefined;
  const role = useAgentName(s?.role ?? "");
  const exists = useChatStore(
    (st) => !!chat && st.sessions.some((x) => x.id === chat),
  );
  if (agent !== ORCHESTRATOR && !s) return null;
  const status = s ? subtaskStatus(s, task) : chatStatus(task);
  const live = s ? s.state === "running" : isTaskActive(task);

  return (
    <section
      aria-label={`${s ? role : "Orchestrator"} details`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <header className="flex shrink-0 flex-col gap-1.5 border-b border-border px-4 pt-3 pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-foreground">
            {s ? role : "Orchestrator"}
          </h3>
          <StatusText
            status={status}
            label={s ? subtaskLabel(s, status) : undefined}
          />
          <IconButton
            label="Close the details (Esc)"
            icon={Cancel01Icon}
            onClick={onClose}
          />
        </div>
        <p className="line-clamp-2 text-[12px] text-muted-foreground">
          {s
            ? s.title
            : "Plans the goal, starts the agents and merges their work."}
        </p>
        <div className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate text-[11px] tabular-nums text-muted-foreground">
            {task ? `${modelLabel(task.modelId)} · ` : ""}
            {s
              ? usage(s.tokens, s.cost)
              : task?.spent
                ? usage(task.spent.tokens, task.spent.cost, task.spent.unpriced)
                : "No usage yet"}
          </span>
          {live && chat ? (
            <Controls
              session={chat}
              task={task}
              stopLabel={s ? `Stop ${role}` : "Stop the run and every agent"}
            />
          ) : null}
          {chat && exists ? (
            <LinkButton onClick={() => openSession(chat)}>Open chat</LinkButton>
          ) : null}
        </div>
        {live && currentAction(task) ? (
          <p className="truncate text-[11.5px] text-foreground/90">
            {currentAction(task)}
          </p>
        ) : null}
      </header>
      <Tabs defaultValue="activity" className="min-h-0 flex-1 gap-0">
        <TabsList
          variant="line"
          className="h-9 w-full shrink-0 justify-start gap-3 px-4"
        >
          <TabsTrigger value="activity" className="flex-none px-0 text-[12px]">
            Activity
          </TabsTrigger>
          {s ? (
            <TabsTrigger value="changes" className="flex-none px-0 text-[12px]">
              Changes{s.files.length ? ` ${s.files.length}` : ""}
            </TabsTrigger>
          ) : null}
          {s ? (
            <TabsTrigger value="brief" className="flex-none px-0 text-[12px]">
              Brief
            </TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent
          value="activity"
          className="min-h-0 border-t border-border/60"
        >
          {chat ? (
            <Transcript key={chat} chat={chat} />
          ) : (
            <Empty title="Not started yet">
              Its conversation shows here once the agent starts.
            </Empty>
          )}
        </TabsContent>
        {s ? (
          <TabsContent
            value="changes"
            className="min-h-0 overflow-y-auto border-t border-border/60 px-3 py-2"
          >
            {s.workspace ? (
              <AgentChanges key={s.workspace} s={s} />
            ) : (
              <Empty
                title={board?.shared ? "No isolated copy" : "No changes yet"}
              >
                {board?.shared
                  ? "The agents work in the project itself, so their changes are there already."
                  : "What this agent changes in its own copy of the project shows here."}
              </Empty>
            )}
          </TabsContent>
        ) : null}
        {s ? (
          <TabsContent
            value="brief"
            className="min-h-0 overflow-y-auto border-t border-border/60 px-4 py-3"
          >
            <Brief s={s} />
          </TabsContent>
        ) : null}
      </Tabs>
    </section>
  );
}

function Brief({ s }: { s: Subtask }) {
  return (
    <div className="flex flex-col gap-3 text-[12px]">
      <Block title="Instructions" text={s.prompt} />
      {s.expected ? <Block title="Expected output" text={s.expected} /> : null}
      {s.likely_files.length ? (
        <Block
          title="Files it will likely touch"
          text={s.likely_files.join("\n")}
          mono
        />
      ) : null}
      {s.result ? <Block title="Report" text={s.result} /> : null}
    </div>
  );
}

function Block({
  title,
  text,
  mono,
}: {
  title: string;
  text: string;
  mono?: boolean;
}) {
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-[11px] font-medium text-muted-foreground">{title}</h4>
      <p
        className={cn(
          "whitespace-pre-wrap break-words leading-relaxed text-foreground/90",
          mono && "font-mono text-[11px]",
        )}
      >
        {text}
      </p>
    </section>
  );
}

/** A running agent's chat follows its stream; a finished one is read from disk. */
export function Transcript({ chat }: { chat: string }) {
  const c = getChat(chat);
  return c ? <Live chat={c} session={chat} /> : <Saved session={chat} />;
}

function Live({
  chat,
  session,
}: {
  chat: NonNullable<ReturnType<typeof getChat>>;
  session: string;
}) {
  const { messages, addToolApprovalResponse } = useChat<UIMessage>({
    chat,
    experimental_throttle: CHAT_VIEW_THROTTLE_MS * 3,
  });
  const respond = (id: string, approved: boolean) =>
    void addToolApprovalResponse({
      id,
      approved,
      ...(approved ? {} : { reason: REJECTED_REASON }),
    });
  return <Rows messages={messages} session={session} respond={respond} />;
}

function Saved({ session }: { session: string }) {
  const [messages, setMessages] = useState<UIMessage[] | null | string>(null);
  useEffect(() => {
    let on = true;
    void loadMessages(session).then(
      (m) => on && setMessages(m ?? []),
      (e) => on && setMessages(String(e)),
    );
    return () => {
      on = false;
    };
  }, [session]);
  if (messages === null)
    return (
      <p className="px-4 py-3 text-[11.5px] text-muted-foreground">
        Loading the conversation…
      </p>
    );
  if (typeof messages === "string")
    return <Empty title="The conversation can't be read">{messages}</Empty>;
  return <Rows messages={messages} session={session} />;
}

function Rows({
  messages,
  session,
  respond,
}: {
  messages: UIMessage[];
  session: string;
  respond?: (id: string, approved: boolean) => void;
}) {
  const { rows, hidden } = useMemo(() => toRows(messages), [messages]);
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 56,
    overscan: 6,
    getItemKey: (i) => rows[i]?.key ?? i,
  });
  // Follows the newest step unless the user scrolled up to read.
  useLayoutEffect(() => {
    if (pinned.current && rows.length)
      list.scrollToIndex(rows.length - 1, { align: "end" });
  }, [rows.length, list]);

  if (rows.length === 0)
    return (
      <Empty title="Nothing yet">
        The agent's messages, tool calls and command output show here.
      </Empty>
    );
  return (
    <div
      ref={scroll}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
      className="h-full min-h-0 overflow-y-auto"
    >
      {hidden ? (
        <p className="px-4 pt-2 text-[11px] text-muted-foreground">
          {hidden} earlier step{hidden === 1 ? "" : "s"} are only in the full
          chat.
        </p>
      ) : null}
      <ol
        aria-label="Activity, oldest first"
        className="relative"
        style={{ height: list.getTotalSize() }}
      >
        {list.getVirtualItems().map((v) => (
          <li
            key={v.key}
            data-index={v.index}
            ref={list.measureElement}
            className="absolute inset-x-0 top-0 px-4 py-1.5"
            style={{ transform: `translateY(${v.start}px)` }}
          >
            <RowView row={rows[v.index]} session={session} respond={respond} />
          </li>
        ))}
      </ol>
    </div>
  );
}

const RowView = memo(function RowView({
  row,
  session,
  respond,
}: {
  row: Row;
  session: string;
  respond?: (id: string, approved: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  if (row.kind === "prompt")
    return (
      <div className="rounded-md border border-border/70 bg-muted/40 px-2.5 py-2 text-[12px]">
        <p className="mb-0.5 text-[10.5px] font-medium text-muted-foreground">
          Told
        </p>
        <p
          className={cn(
            "whitespace-pre-wrap break-words text-foreground/90",
            !open && "line-clamp-4",
          )}
        >
          {row.text}
        </p>
        {row.text.length > 320 ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="mt-0.5 rounded px-1 text-[10.5px] font-medium text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? "Show less" : "Show all"}
          </button>
        ) : null}
      </div>
    );
  if (row.kind === "text")
    return (
      <div className="text-[12.5px] [&_p]:leading-relaxed">
        <AiMessageResponse>{row.text}</AiMessageResponse>
      </div>
    );
  const p = row.part;
  if (p.state === "approval-requested" && respond)
    return (
      <AiToolApproval
        part={
          p as unknown as Extract<ToolUIPart, { state: "approval-requested" }>
        }
        toolName={row.name}
        sessionId={session}
        onRespond={(approved) => respond(p.approval.id, approved)}
      />
    );
  return (
    <Tool
      toolName={row.name}
      state={p.state}
      toolCallId={p.toolCallId}
      input={p.input}
      output={"output" in p ? p.output : undefined}
      errorText={"errorText" in p ? p.errorText : undefined}
    />
  );
});
