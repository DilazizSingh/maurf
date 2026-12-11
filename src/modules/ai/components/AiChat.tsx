import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  Message,
  MessageContent,
  MessageResponse,
  type MessageResponseProps,
} from "@/components/ai-elements/message";
import { MarkdownCode } from "@/components/ai-elements/markdown-code";
import {
  MarkdownLink,
  type MarkdownLinkProps,
} from "@/modules/markdown/MarkdownLink";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import { Tool } from "@/components/ai-elements/tool";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { LinkedText } from "@/modules/settings/LinkedText";
import { HugeiconsIcon } from "@hugeicons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getProvider } from "../config";
import {
  ArrowRight01Icon,
  ChipIcon,
  CodeIcon,
  File01Icon,
  HashtagIcon,
  TerminalIcon,
} from "@hugeicons/core-free-icons";
import { SLASH_COMMANDS, MAURF_CMD_RE } from "../lib/slashCommands";
import { Spinner } from "@/components/ui/spinner";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import { pickModel, usableOptions, useModelPrefs } from "../hooks/useModelOptions";
import { needsPaidPlan } from "../lib/errors";
import { useAccessStore } from "../lib/modelAccess";
import {
  describeModel,
  fallbackOption,
  type ModelStamp,
  providerOfModel,
} from "../lib/modelOptions";
import { modelOf, modelSwitches } from "../lib/modelSwitch";
import { useAgentsStore } from "../store/agentsStore";
import { type SelectionSource, useChatStore } from "../store/chatStore";
import { getOrCreateChat, roleModel, sendMessage } from "../store/chatRuntime";
import { useTaskStore } from "../store/taskStore";
import { usePlanStore } from "../store/planStore";
import type {
  ChatStatus,
  DynamicToolUIPart,
  FileUIPart,
  ToolUIPart,
  UIMessage,
  UIMessagePart,
} from "ai";
import { Fragment, memo, useCallback, useMemo } from "react";
import { isMemorySuggestion } from "../lib/memory";
import { AiToolApproval } from "./AiToolApproval";
import { ImageThumb } from "./ImageAttachments";
import { MemoryCard } from "./MemoryCard";
import {
  ACTION_FRAME,
  PromptActions,
  PromptEditor,
  ReplyUsage,
  ResponseActions,
  RoutedModel,
} from "./MessageActions";
import { estimateMessageHeight } from "./messageHeightEstimate";

function CommandSnippet({ name }: { name: string }) {
  const meta = SLASH_COMMANDS[name];
  if (!meta) {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/40 px-2 py-1 font-mono text-[11px]">
        /{name}
      </div>
    );
  }
  return (
    <div className="inline-flex max-w-full items-center gap-2 rounded-md border border-border/50 bg-muted/40 px-2 py-1">
      <HugeiconsIcon
        icon={meta.icon}
        size={12}
        strokeWidth={1.75}
        className="shrink-0 text-foreground"
      />
      <span className="font-mono text-[11px] text-foreground">
        {meta.invocation}
      </span>
      <span className="truncate text-[11px] text-muted-foreground">
        {meta.label}
      </span>
    </div>
  );
}

type AnyToolPart = ToolUIPart | DynamicToolUIPart;

type ContextChip =
  | { kind: "selection"; source: SelectionSource; lines: number }
  | { kind: "file"; name: string; lines: number }
  | { kind: "snippet"; name: string };

const SELECTION_RE =
  /<selection\s+source="(terminal|editor|serial)">\n?([\s\S]*?)\n?<\/selection>/g;
const FILE_RE =
  /<file\s+name="([^"]+)"[^>]*>\n?([\s\S]*?)\n?<\/file>/g;
const SNIPPET_RE = /<snippet\s+name="([^"]+)">\n?[\s\S]*?\n?<\/snippet>/g;

function countLines(s: string): number {
  if (!s) return 0;
  const trimmed = s.replace(/\n+$/, "");
  if (!trimmed) return 0;
  return trimmed.split("\n").length;
}

function stripUserContextBlocks(text: string): {
  text: string;
  chips: ContextChip[];
} {
  const chips: ContextChip[] = [];
  let out = text;
  out = out.replace(SELECTION_RE, (_m, source: string, body: string) => {
    chips.push({
      kind: "selection",
      source: source === "editor" || source === "serial" ? source : "terminal",
      lines: countLines(body),
    });
    return "";
  });
  out = out.replace(FILE_RE, (_m, name: string, body: string) => {
    chips.push({ kind: "file", name, lines: countLines(body) });
    return "";
  });
  out = out.replace(SNIPPET_RE, (_m, name: string) => {
    chips.push({ kind: "snippet", name });
    return "";
  });
  return { text: out.trim(), chips };
}

const ContextChips = memo(function ContextChips({
  chips,
}: {
  chips: ContextChip[];
}) {
  return (
    <div className="mb-1 flex flex-wrap gap-1">
      {chips.map((c, i) => (
        <span
          key={i}
          className="inline-flex items-center gap-1 rounded-md border border-border/50 bg-card/60 px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
        >
          {chipIcon(c)}
          <span className="font-medium text-foreground">{chipLabel(c)}</span>
          {"lines" in c && c.lines > 0 ? (
            <span className="opacity-70">· {c.lines}L</span>
          ) : null}
        </span>
      ))}
    </div>
  );
});

function chipIcon(c: ContextChip) {
  if (c.kind === "selection") {
    return (
      <HugeiconsIcon
        icon={c.source === "editor" ? CodeIcon : c.source === "serial" ? ChipIcon : TerminalIcon}
        size={10}
        strokeWidth={1.75}
      />
    );
  }
  if (c.kind === "file") {
    return <HugeiconsIcon icon={File01Icon} size={10} strokeWidth={1.75} />;
  }
  return <HugeiconsIcon icon={HashtagIcon} size={10} strokeWidth={1.75} />;
}

function chipLabel(c: ContextChip): string {
  if (c.kind === "selection") {
    return c.source === "editor"
      ? "Editor selection"
      : c.source === "serial"
        ? "Serial Monitor"
        : "Terminal selection";
  }
  if (c.kind === "file") return c.name;
  return `#${c.name}`;
}
type AnyPart = UIMessagePart<Record<string, never>, Record<string, never>>;

type ApprovalArg = {
  id: string;
  approved: boolean;
  reason?: string;
};

type Props = {
  messages: UIMessage[];
  status: ChatStatus;
  error: Error | undefined;
  clearError: () => void;
  addToolApprovalResponse: (arg: ApprovalArg) => void | PromiseLike<void>;
  stop: () => void | PromiseLike<void>;
};

export function AiChatView({
  messages,
  status,
  error,
  clearError,
  addToolApprovalResponse,
}: Props) {
  const isBusy = status === "submitted" || status === "streaming";
  const lastMessage = messages[messages.length - 1];
  const showSpinner = isBusy && lastMessage?.role === "user";
  const streamingMessageId =
    status === "streaming" && lastMessage?.role === "assistant"
      ? lastMessage.id
      : null;
  const step = useChatStore((s) => s.agentMeta.step);
  const hitStepCap = useChatStore((s) => s.agentMeta.hitStepCap);
  const compactionNotice = useChatStore((s) => s.agentMeta.compactionNotice);
  const patchAgentMeta = useChatStore((s) => s.patchAgentMeta);
  const showContinue =
    !isBusy && hitStepCap && lastMessage?.role === "assistant";
  const planMode = usePlanStore((s) => s.mode === "plan");
  const awaiting = useChatStore(
    (s) => s.agentMeta.status === "awaiting-approval",
  );
  const showPlanApprove =
    planMode &&
    !isBusy &&
    !awaiting &&
    !error &&
    lastMessage?.role === "assistant";
  const editingId = useChatStore((s) => s.editingMessageId);
  let lastPromptId: string | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") {
      lastPromptId = messages[i].id;
      break;
    }
  }

  const nextModel = useNextModel();
  const switches = modelSwitches(messages, nextModel);

  const onApproval = useCallback(
    (id: string, approved: boolean) =>
      addToolApprovalResponse({
        id,
        approved,
        // The model sees this and carries on another way instead of failing.
        ...(approved ? {} : { reason: REJECTED_REASON }),
      }),
    [addToolApprovalResponse],
  );

  if (messages.length === 0) {
    return (
      <Conversation>
        <ConversationContent>
          <ConversationEmptyState
            title="Ask Maurf anything"
            description="Explain command output, fix errors, generate snippets, or run a task."
          />
        </ConversationContent>
      </Conversation>
    );
  }

  return (
    <Conversation>
      <ConversationContent className="gap-5 p-3">
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            <ModelSwitch model={switches.before.get(m.id)} />
            <RenderedMessage
              message={m}
              onApproval={onApproval}
              streaming={m.id === streamingMessageId}
              deferOffscreen={i < messages.length - LIVE_TAIL_MESSAGES}
              busy={isBusy}
              editing={m.id === editingId}
              lastPrompt={m.id === lastPromptId}
            />
          </Fragment>
        ))}
        {/* A running reply finishes on the model it started with. */}
        {!isBusy && <ModelSwitch model={switches.end} />}
        {compactionNotice && (
          <CompactionNotice
            text={compactionNotice}
            onDismiss={() => patchAgentMeta({ compactionNotice: null })}
          />
        )}
        {showSpinner && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner />
            <span className="truncate">{step ?? "Thinking…"}</span>
          </div>
        )}
        {showContinue && (
          <ContinueRow
            onContinue={() => {
              patchAgentMeta({ hitStepCap: false });
              void sendMessage(
                "Continue from where you stopped. Don't recap — just keep going.",
              );
            }}
          />
        )}
        {showPlanApprove && (
          <PlanApproveRow
            onApprove={() => {
              usePlanStore.getState().setMode("agent");
              void sendMessage(PLAN_APPROVED_PROMPT);
            }}
          />
        )}
        {error && needsPaidPlan(error.message) ? (
          <PaidPlanNotice message={error.message} onDismiss={clearError} />
        ) : error && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <div className="font-medium">Request failed.</div>
            <div className="mt-0.5 leading-relaxed opacity-90">
              <LinkedText text={error.message} />
            </div>
            <button
              type="button"
              onClick={clearError}
              className="mt-1 underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}

/** `modelForChat` of the visible chat, as a hook; null when Auto has yet to
 *  choose. */
function useNextModel(): ModelStamp | null {
  const sessionId = useChatStore((s) => s.activeSessionId) ?? "";
  const selected = useChatStore((s) => s.selectedModelId);
  const apiKeys = useChatStore((s) => s.apiKeys);
  const roleId = useTaskStore((s) => s.bySession[sessionId]?.role);
  const role = useAgentsStore((s) => s.roles.find((r) => r.id === roleId));
  const auto = useChatStore((s) => s.autoModel);
  const prefs = useModelPrefs();
  const pinned = roleModel(role, apiKeys);
  return auto && !pinned ? null : describeModel(pinned ?? selected, prefs);
}

/** A request refused for want of credits: says so and offers a free model. */
function PaidPlanNotice({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  // Rust marks the refused model as the error goes out; the chat may already
  // have moved to another model.
  useAccessStore((s) => s.reports);
  const refused = useAccessStore((s) => s.refused);
  const selected = useChatStore((s) => s.selectedModelId);
  const free = fallbackOption(usableOptions(), { free: true });
  const provider = refused ?? providerOfModel(selected);
  const billing = provider && (getProvider(provider).billingUrl ?? getProvider(provider).consoleUrl);
  const retry = () => {
    const sessionId = useChatStore.getState().activeSessionId;
    if (!free || !sessionId) return;
    pickModel(free);
    onDismiss();
    getOrCreateChat(sessionId).regenerate().catch(console.error);
  };
  const link = "cursor-pointer rounded underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div role="alert" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
      <div className="font-medium text-foreground">This model needs a paid plan.</div>
      <div className="mt-0.5 leading-relaxed text-muted-foreground">
        {message.replace(/^Quota exceeded: /, "")}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        {free ? (
          <button
            type="button"
            onClick={retry}
            className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-2 font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ProviderLogo provider={free.provider} size={12} className="rounded-[3px]" />
            Retry with {free.label}
          </button>
        ) : null}
        {billing ? (
          <button type="button" onClick={() => void openUrl(billing)} className={cn(link, "text-brand-strong")}>
            Add credits
          </button>
        ) : null}
        <button type="button" onClick={onDismiss} className={cn(link, "text-muted-foreground")}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

function ModelSwitch({ model }: { model?: ModelStamp | null }) {
  if (!model) return null;
  return (
    <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border/70" />
      <span className="flex min-w-0 items-center gap-1.5">
        <ProviderLogo provider={model.provider} size={14} className="rounded-[4px]" />
        <span className="truncate" title={model.reason}>
          Switched to {model.label}
          {model.reason ? ` · ${model.reason}` : null}
        </span>
      </span>
      <span aria-hidden className="h-px flex-1 bg-border/70" />
    </div>
  );
}

const CompactionNotice = memo(function CompactionNotice({
  text,
  onDismiss,
}: {
  text: string;
  onDismiss: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border/40 bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground">
      <span className="size-1.5 shrink-0 rounded-full bg-amber-500/80" />
      <span className="min-w-0 flex-1" title="The saved chat keeps everything; only what is sent to the model is shorter.">
        Shortened to fit the model's context: {text}.
      </span>
      <button
        type="button"
        onClick={onDismiss}
        className="text-[10.5px] underline opacity-70 hover:opacity-100"
      >
        Dismiss
      </button>
    </div>
  );
});

export const REJECTED_REASON =
  "The user rejected this action. Do not retry it. Continue the task another way if one exists, otherwise explain what is blocked and ask the user.";

const PLAN_APPROVED_PROMPT =
  "I approve the plan above. Implement it now: follow the steps in order, keep a todo list of them, and finish with the verification steps.";

const PlanApproveRow = memo(function PlanApproveRow({
  onApprove,
}: {
  onApprove: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border/50 bg-card/60 px-2.5 py-1.5 text-[11px]">
      <span className="flex-1 text-muted-foreground">
        Happy with the plan? Reply to revise it, or run it.
      </span>
      <button
        type="button"
        onClick={onApprove}
        className="rounded-md bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Approve and run in Agent mode
      </button>
    </div>
  );
});

const ContinueRow = memo(function ContinueRow({
  onContinue,
}: {
  onContinue: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border/50 bg-card/60 px-2.5 py-1.5 text-[11px]">
      <span className="flex-1 text-muted-foreground">
        Hit the step limit. Continue to keep going.
      </span>
      <button
        type="button"
        onClick={onContinue}
        className="rounded-md border border-border/60 bg-background px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
      >
        Continue
      </button>
    </div>
  );
});

/**
 * Newest messages stay fully laid out: the stream, the stick-to-bottom
 * measurement and approval prompts all live there. Older ones let the browser
 * skip layout and paint while off screen (`content-visibility: auto`), so a
 * chat with hundreds of messages costs only what is near the viewport.
 */
const LIVE_TAIL_MESSAGES = 2;

const RenderedMessage = memo(function RenderedMessage({
  message,
  onApproval,
  streaming,
  deferOffscreen,
  busy,
  editing,
  lastPrompt,
}: {
  message: UIMessage;
  onApproval: (id: string, approved: boolean) => void;
  streaming: boolean;
  deferOffscreen: boolean;
  /** The agent is running (actions that change the conversation wait). */
  busy: boolean;
  editing: boolean;
  lastPrompt: boolean;
}) {
  const frameClass = cn(ACTION_FRAME, deferOffscreen && "maurf-chat-item");
  const frameStyle = deferOffscreen
    ? { containIntrinsicSize: `auto ${estimateMessageHeight(message)}px` }
    : undefined;
  // Index of the trailing text part — only that one is "live" mid-stream.
  // Earlier text parts (separated by tool calls) are already finalized.
  let lastTextIdx = -1;
  for (let i = message.parts.length - 1; i >= 0; i -= 1) {
    if (message.parts[i]?.type === "text") {
      lastTextIdx = i;
      break;
    }
  }
  // Hooks must run unconditionally (Rules of Hooks) even though user messages
  // render without groups; grouping is cheap so this stays out of the way.
  const groups = useMemo(() => buildPartGroups(message.parts as AnyPart[]), [
    message.parts,
  ]);

  if (message.role === "user") {
    const rawText = message.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("\n");

    const cmdMatch = rawText.match(MAURF_CMD_RE);
    const commandName = cmdMatch?.[1] ?? null;
    const withoutCmd = cmdMatch ? rawText.slice(cmdMatch[0].length) : rawText;
    const stripped = stripUserContextBlocks(withoutCmd);
    const images = message.parts.filter(
      (p): p is FileUIPart => p.type === "file" && p.mediaType.startsWith("image/"),
    );

    if (editing) {
      return (
        <Message from="user" className={cn(frameClass, "max-w-full")} style={frameStyle}>
          <PromptEditor
            message={message}
            rawText={rawText}
            visibleText={stripped.text}
            busy={busy}
          />
        </Message>
      );
    }

    return (
      <Message from="user" className={frameClass} style={frameStyle}>
        <MessageContent>
          {commandName ? <CommandSnippet name={commandName} /> : null}
          {stripped.chips.length > 0 ? (
            <ContextChips chips={stripped.chips} />
          ) : null}
          {images.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {images.map((p, i) => {
                // Only stored images have a thumbnail; older chats hold the full image.
                const id = (p.providerMetadata?.maurf as { image?: string } | undefined)?.image;
                return (
                  <ImageThumb
                    // biome-ignore lint/suspicious/noArrayIndexKey: a sent prompt's images never reorder
                    key={`${i}-${id ?? ""}`}
                    name={p.filename ?? "Image"}
                    thumb={id ? p.url : undefined}
                    id={id}
                  />
                );
              })}
            </div>
          ) : null}
          {stripped.text ? (
            <p className="whitespace-pre-wrap wrap-break-word">
              {stripped.text}
            </p>
          ) : null}
        </MessageContent>
        <PromptActions
          message={message}
          copyText={stripped.text || rawText}
          busy={busy}
          lastPrompt={lastPrompt}
        />
      </Message>
    );
  }

  const model = modelOf(message);
  return (
    <Message from={message.role} className={frameClass} style={frameStyle}>
      {model?.reason ? (
        <RoutedModel message={message} model={model} busy={busy} />
      ) : model ? (
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <ProviderLogo provider={model.provider} size={14} className="rounded-[4px]" />
          <span className="truncate">{model.label}</span>
        </div>
      ) : null}
      <MessageContent>
        <div className="flex flex-col gap-3">
          {groups.map((g) => {
            if (g.kind === "reads") {
              return (
                <PartAppear key={`${message.id}-${g.key}`}>
                  <ReadGroup parts={g.parts} />
                </PartAppear>
              );
            }
            const isReadSingle =
              partType(g.part) === "tool-read_file" &&
              ((g.part as { state?: string }).state ?? "") !==
                "approval-requested";
            if (isReadSingle) {
              return (
                <PartAppear key={`${message.id}-${g.key}`}>
                  <ReadRow part={g.part} />
                </PartAppear>
              );
            }
            // A stopped reply leaves its last part marked as streaming.
            const thinking =
              partType(g.part) === "reasoning" &&
              streaming &&
              (g.part as { state?: string }).state === "streaming";
            // Some thinking is only a signature for the provider.
            if (
              partType(g.part) === "reasoning" &&
              !thinking &&
              !(g.part as { text?: string }).text?.trim()
            )
              return null;
            return (
              <PartAppear key={`${message.id}-${g.key}`}>
                <RenderedPart
                  part={g.part}
                  onApproval={onApproval}
                  streaming={thinking || (streaming && g.idx === lastTextIdx)}
                />
              </PartAppear>
            );
          })}
        </div>
      </MessageContent>
      <ReplyUsage message={message} />
      <ResponseActions message={message} streaming={streaming} busy={busy} />
    </Message>
  );
});

type Group =
  | { kind: "single"; part: AnyPart; idx: number; key: string }
  | { kind: "reads"; parts: AnyPart[]; key: string };

function partType(p: AnyPart): string {
  return (p as { type?: string }).type ?? "";
}

function isReadFilePart(p: AnyPart): boolean {
  if (partType(p) !== "tool-read_file") return false;
  const state = (p as { state?: string }).state ?? "";
  return state !== "approval-requested";
}

function partKey(p: AnyPart, idx: number): string {
  const tc = (p as { toolCallId?: string }).toolCallId;
  if (tc) return tc;
  const id = (p as { approval?: { id?: string } }).approval?.id;
  if (id) return id;
  return `i-${idx}`;
}

function buildPartGroups(parts: AnyPart[]): Group[] {
  const out: Group[] = [];
  let run: { parts: AnyPart[]; startIdx: number } | null = null;
  const flushRun = () => {
    if (!run) return;
    if (run.parts.length >= 2) {
      out.push({
        kind: "reads",
        parts: run.parts,
        key: `reads-${partKey(run.parts[0], run.startIdx)}`,
      });
    } else {
      run.parts.forEach((p, k) => {
        const idx = run!.startIdx + k;
        out.push({ kind: "single", part: p, idx, key: partKey(p, idx) });
      });
    }
    run = null;
  };
  parts.forEach((p, i) => {
    if (isReadFilePart(p)) {
      if (!run) run = { parts: [], startIdx: i };
      run.parts.push(p);
      return;
    }
    flushRun();
    out.push({ kind: "single", part: p, idx: i, key: partKey(p, i) });
  });
  flushRun();
  return out;
}

function readPathFromPart(p: AnyPart): string | null {
  const input = (p as { input?: { path?: unknown } }).input;
  const path = input?.path;
  return typeof path === "string" && path.length > 0 ? path : null;
}

function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

const ReadGroup = memo(function ReadGroup({ parts }: { parts: AnyPart[] }) {
  const paths = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of parts) {
      const path = readPathFromPart(p);
      if (!path) continue;
      if (seen.has(path)) continue;
      seen.add(path);
      out.push(path);
    }
    return out;
  }, [parts]);
  const count = paths.length || parts.length;
  const preview = paths.map(basename).join(", ");

  return (
    <Collapsible className="group/read overflow-hidden rounded-md border border-border/50 bg-card/50">
      <CollapsibleTrigger
        className={cn(
          "flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12px]",
          "transition-colors hover:bg-muted/50",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        )}
      >
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          size={11}
          strokeWidth={2}
          className={cn(
            "shrink-0 text-muted-foreground transition-transform",
            "group-data-[state=open]/read:rotate-90",
          )}
        />
        <HugeiconsIcon
          icon={File01Icon}
          size={13}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <span className="shrink-0 font-medium text-foreground">Read</span>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {count} file{count === 1 ? "" : "s"}
        </span>
        {paths.length > 0 ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground/80 group-data-[state=open]/read:invisible">
            · {preview}
          </span>
        ) : null}
      </CollapsibleTrigger>
      <CollapsibleContent className="maurf-collapsible-content border-t border-border/30">
        <ul className="flex flex-col gap-0.5 px-2 py-1.5">
          {paths.map((path) => (
            <li
              key={path}
              className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
            >
              <HugeiconsIcon
                icon={File01Icon}
                size={10}
                strokeWidth={1.75}
                className="shrink-0 opacity-60"
              />
              <span className="truncate text-foreground">
                {basename(path)}
              </span>
              <span className="truncate opacity-60">{path}</span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
});

const PartAppear = memo(function PartAppear({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="animate-in fade-in-0 slide-in-from-bottom-1 duration-200 ease-out">
      {children}
    </div>
  );
});

const ReadRow = memo(function ReadRow({ part }: { part: AnyPart }) {
  const path = readPathFromPart(part);
  const state = (part as { state?: string }).state ?? "";
  const isError = state === "output-error";
  return (
    <div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px]">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          isError
            ? "bg-destructive"
            : "border border-muted-foreground/40 bg-transparent",
        )}
      />
      <HugeiconsIcon
        icon={File01Icon}
        size={13}
        strokeWidth={1.75}
        className="shrink-0 text-muted-foreground"
      />
      <span className="shrink-0 font-medium text-foreground">Read</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
        {path ?? ""}
      </span>
    </div>
  );
});

const aiStreamdownComponents = {
  a: (props: MarkdownLinkProps) => (
    <MarkdownLink {...props} onSettled={useChatStore.getState().focusInput} />
  ),
  code: MarkdownCode,
};

export function AiMessageResponse(props: Omit<MessageResponseProps, "components">) {
  return (
    <MessageResponse
      {...props}
      components={aiStreamdownComponents}
    />
  );
}

const RenderedPart = memo(function RenderedPart({
  part,
  onApproval,
  streaming,
}: {
  part: AnyPart;
  onApproval: (id: string, approved: boolean) => void;
  streaming: boolean;
}) {
  if (part.type === "text") {
    return (
      <AiMessageResponse streaming={streaming}>
        {(part as unknown as { text: string }).text}
      </AiMessageResponse>
    );
  }

  if (part.type === "data-model") {
    return <ModelSwitch model={(part as unknown as { data: ModelStamp }).data} />;
  }

  if (part.type === "reasoning") {
    return (
      <Reasoning isStreaming={streaming}>
        <ReasoningTrigger />
        <ReasoningContent>
          {(part as unknown as { text: string }).text}
        </ReasoningContent>
      </Reasoning>
    );
  }

  if (
    part.type === "dynamic-tool" ||
    (typeof part.type === "string" && part.type.startsWith("tool-"))
  ) {
    return (
      <RenderedTool
        part={part as unknown as AnyToolPart}
        onApproval={onApproval}
      />
    );
  }

  return null;
});

const RenderedTool = memo(function RenderedTool({
  part,
  onApproval,
}: {
  part: AnyToolPart;
  onApproval: (id: string, approved: boolean) => void;
}) {
  const toolName =
    part.type === "dynamic-tool"
      ? part.toolName
      : part.type.replace(/^tool-/, "");

  if (part.state === "approval-requested") {
    return (
      <AiToolApproval
        part={part as Extract<ToolUIPart, { state: "approval-requested" }>}
        toolName={toolName}
        onRespond={(approved) => onApproval(part.approval.id, approved)}
      />
    );
  }

  if (part.state === "output-available" && isMemorySuggestion(toolName, part.output)) {
    return <MemoryCard toolCallId={part.toolCallId} suggestion={part.output} />;
  }

  return (
    <Tool
      toolName={toolName}
      state={part.state}
      toolCallId={part.toolCallId}
      input={part.input}
      output={"output" in part ? part.output : undefined}
      errorText={"errorText" in part ? part.errorText : undefined}
      defaultOpen={toolName === "list_directory"}
    />
  );
});
