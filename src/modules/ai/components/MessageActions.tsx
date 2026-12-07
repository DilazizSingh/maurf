import { Kbd } from "@/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import {
  ArrowDown01Icon,
  CheckmarkCircle01Icon,
  CopyIcon,
  Delete02Icon,
  PencilEdit02Icon,
  RepeatIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { UIMessage } from "ai";
import { useEffect, useId, useRef, useState } from "react";
import {
  hasFileChangesFrom,
  messageText,
  replaceVisibleText,
  turnEnd,
} from "../lib/messageActions";
import type { ModelStamp } from "../lib/modelOptions";
import { pickForPrompt } from "../lib/routing";
import { costLabel, formatTokens, usageOf } from "../lib/usage";
import { getChat, useChatStore } from "../store/chatStore";
import { ModelPicker } from "./ModelSelector";

/**
 * Message frame: the toolbar sits in reserved bottom padding that the negative
 * margin takes back, so showing it never moves anything. The padding also keeps
 * it inside the box, which off-screen messages clip (content-visibility).
 */
export const ACTION_FRAME = "group/msg relative pb-5 -mb-5";

const BUSY = "Stop the agent first";
const STREAMING = "Available when the response finishes";

// ── Chat mutations (Chat from @ai-sdk/react; the message list is persisted by
// AgentRunBridge whenever it changes) ────────────────────────────────────────

function locate(id: string) {
  const messages = getChat()?.messages ?? [];
  return { messages, i: messages.findIndex((m) => m.id === id) };
}

function resetRunMeta() {
  useChatStore
    .getState()
    .patchAgentMeta({ hitStepCap: false, compactionNotice: null });
}

/** Runs the agent again from a prompt or a response, dropping what follows. */
function rerunFrom(messageId: string) {
  const chat = getChat();
  if (!chat) return;
  resetRunMeta();
  chat.regenerate({ messageId }).catch(console.error);
}

/** Replaces a prompt (and everything after it) and runs the agent again. */
function resendEdited(message: UIMessage, text: string) {
  const chat = getChat();
  if (!chat) return;
  resetRunMeta();
  const parts = [
    { type: "text" as const, text },
    ...message.parts.filter((p) => p.type !== "text"),
  ];
  chat
    .sendMessage({ parts, messageId: message.id } as Parameters<
      typeof chat.sendMessage
    >[0])
    .catch(console.error);
}

/** Removes a prompt and the agent's replies to it. */
function deleteTurn(messageId: string) {
  const chat = getChat();
  const { messages, i } = locate(messageId);
  if (!chat || i < 0) return;
  chat.messages = [
    ...messages.slice(0, i),
    ...messages.slice(turnEnd(messages, i)),
  ];
}

// ── Building blocks ────────────────────────────────────────────────────────

function MessageToolbar({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "absolute right-0 bottom-0 z-10 flex items-center gap-px rounded-lg border border-border/60 bg-popover p-px shadow-sm",
        "opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover/msg:opacity-100 focus-within:opacity-100",
      )}
    >
      {children}
    </div>
  );
}

/** Stays focusable when unavailable (aria-disabled) so its tooltip can say why. */
function ActionButton({
  label,
  reason,
  shortcut,
  onClick,
  children,
}: {
  label: string;
  reason?: string | null;
  shortcut?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const disabled = !!reason;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-disabled={disabled || undefined}
          onClick={disabled ? undefined : onClick}
          className={cn(
            "grid size-6 place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
            disabled
              ? "cursor-not-allowed opacity-50"
              : "cursor-pointer hover:bg-accent hover:text-foreground",
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {reason ?? label}
        {shortcut && !reason ? <Kbd>{shortcut}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  );
}

function CopyAction({
  text,
  label,
  reason,
}: {
  text: string;
  label: string;
  reason?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  return (
    <>
      <ActionButton
        label={copied ? "Copied" : label}
        reason={reason}
        onClick={copy}
      >
        <HugeiconsIcon
          icon={copied ? CheckmarkCircle01Icon : CopyIcon}
          size={13}
          strokeWidth={1.75}
        />
      </ActionButton>
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
}

const btn =
  "h-6 cursor-pointer rounded-md px-2 text-[11px] font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const quietBtn = cn(
  btn,
  "border border-border/60 bg-background text-foreground hover:bg-accent",
);

/** The small in-place confirmation (Esc cancels). */
function InlineConfirm({
  text,
  confirmLabel,
  destructive,
  onConfirm,
  onCancel,
}: {
  text: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    onCancel();
  };
  return (
    <div className="flex w-full flex-wrap items-center gap-2 rounded-md border border-border/50 bg-card/60 px-2.5 py-1.5 text-[11px]">
      <span className="min-w-0 flex-1 text-muted-foreground">{text}</span>
      <button
        type="button"
        onClick={onCancel}
        onKeyDown={onKeyDown}
        className={quietBtn}
      >
        Cancel
      </button>
      <button
        type="button"
        // biome-ignore lint/a11y/noAutofocus: the user just asked for this action
        autoFocus
        onClick={onConfirm}
        onKeyDown={onKeyDown}
        className={cn(
          btn,
          destructive
            ? "border border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/15"
            : "bg-primary text-primary-foreground hover:bg-primary/90",
        )}
      >
        {confirmLabel}
      </button>
    </div>
  );
}

const DISCARD_NOTE =
  "This discards later messages in which the agent changed files. Those changes stay on disk.";

// ── Prompt (user message) ──────────────────────────────────────────────────

export function PromptActions({
  message,
  copyText,
  busy,
  lastPrompt,
}: {
  message: UIMessage;
  copyText: string;
  busy: boolean;
  /** ↑ in an empty input edits this one. */
  lastPrompt: boolean;
}) {
  const [pending, setPending] = useState<"retry" | "delete" | null>(null);
  const setEditing = useChatStore((s) => s.setEditingMessageId);
  const reason = busy ? BUSY : null;

  if (pending === "delete") {
    const { messages, i } = locate(message.id);
    const files =
      i >= 0 && hasFileChangesFrom(messages.slice(0, turnEnd(messages, i)), i);
    return (
      <InlineConfirm
        text={`Delete this prompt and its reply?${files ? " Files the agent changed stay as they are." : ""}`}
        confirmLabel="Delete"
        destructive
        onCancel={() => setPending(null)}
        onConfirm={() => {
          setPending(null);
          deleteTurn(message.id);
        }}
      />
    );
  }
  if (pending === "retry") {
    return (
      <InlineConfirm
        text={DISCARD_NOTE}
        confirmLabel="Discard & retry"
        onCancel={() => setPending(null)}
        onConfirm={() => {
          setPending(null);
          rerunFrom(message.id);
        }}
      />
    );
  }

  const retry = () => {
    const { messages, i } = locate(message.id);
    if (i < 0) return;
    if (hasFileChangesFrom(messages, i + 1)) setPending("retry");
    else rerunFrom(message.id);
  };

  return (
    <MessageToolbar>
      <CopyAction text={copyText} label="Copy prompt" />
      <ActionButton
        label="Edit"
        reason={busy ? "Stop the agent to edit this prompt" : null}
        shortcut={lastPrompt ? "↑" : undefined}
        onClick={() => setEditing(message.id)}
      >
        <HugeiconsIcon icon={PencilEdit02Icon} size={13} strokeWidth={1.75} />
      </ActionButton>
      <ActionButton label="Retry" reason={reason} onClick={retry}>
        <HugeiconsIcon icon={RepeatIcon} size={13} strokeWidth={1.75} />
      </ActionButton>
      <ActionButton
        label="Delete"
        reason={reason}
        onClick={() => setPending("delete")}
      >
        <HugeiconsIcon icon={Delete02Icon} size={13} strokeWidth={1.75} />
      </ActionButton>
    </MessageToolbar>
  );
}

/** Inline editor that replaces the prompt bubble: Enter saves & resends, Esc cancels. */
export function PromptEditor({
  message,
  rawText,
  visibleText,
  busy,
}: {
  message: UIMessage;
  rawText: string;
  visibleText: string;
  busy: boolean;
}) {
  const [value, setValue] = useState(visibleText);
  const [confirming, setConfirming] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    fitHeight(el);
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const close = () => {
    const s = useChatStore.getState();
    s.setEditingMessageId(null);
    s.focusInput();
  };
  const send = () => {
    close();
    resendEdited(
      message,
      replaceVisibleText(rawText, visibleText, value.trim()),
    );
  };
  const canSave = !busy && value.trim().length > 0;
  const save = () => {
    if (!canSave) return;
    const { messages, i } = locate(message.id);
    if (i < 0) return close();
    if (hasFileChangesFrom(messages, i + 1)) setConfirming(true);
    else send();
  };

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex flex-col gap-2 rounded-2xl rounded-br-sm bg-muted/70 px-3 py-2 ring-1 ring-ring/40">
        <label htmlFor={id} className="sr-only">
          Edit prompt
        </label>
        <textarea
          id={id}
          ref={ref}
          value={value}
          rows={1}
          onChange={(e) => {
            setValue(e.target.value);
            fitHeight(e.target);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              save();
            }
          }}
          className="w-full resize-none bg-transparent text-[12px] leading-relaxed text-foreground outline-none"
        />
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={close}
            aria-keyshortcuts="Escape"
            title="Cancel (Esc)"
            className={quietBtn}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={!canSave}
            aria-keyshortcuts="Enter"
            title={busy ? "Stop the agent to resend" : "Save & Resend (Enter)"}
            className={cn(
              btn,
              "bg-primary text-primary-foreground hover:bg-primary/90",
            )}
          >
            Save &amp; Resend
          </button>
        </div>
      </div>
      {confirming ? (
        <InlineConfirm
          text={DISCARD_NOTE}
          confirmLabel="Discard & resend"
          onCancel={() => {
            setConfirming(false);
            ref.current?.focus();
          }}
          onConfirm={send}
        />
      ) : null}
    </div>
  );
}

function fitHeight(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
}

// ── Response (assistant message) ───────────────────────────────────────────

export function ResponseActions({
  message,
  streaming,
  busy,
}: {
  message: UIMessage;
  streaming: boolean;
  busy: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const text = messageText(message);

  if (confirming) {
    return (
      <InlineConfirm
        text={DISCARD_NOTE}
        confirmLabel="Discard & regenerate"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          rerunFrom(message.id);
        }}
      />
    );
  }

  const regenerate = () => {
    const { messages, i } = locate(message.id);
    if (i < 0) return;
    if (hasFileChangesFrom(messages, i)) setConfirming(true);
    else rerunFrom(message.id);
  };

  return (
    <MessageToolbar>
      {text ? (
        <CopyAction
          text={text}
          label="Copy response"
          reason={streaming ? STREAMING : null}
        />
      ) : null}
      <ActionButton
        label="Regenerate"
        reason={streaming ? STREAMING : busy ? BUSY : null}
        onClick={regenerate}
      >
        <HugeiconsIcon icon={RepeatIcon} size={13} strokeWidth={1.75} />
      </ActionButton>
    </MessageToolbar>
  );
}

/** What the reply used, in small print, priced by Rust (usage.rs). */
export function ReplyUsage({ message }: { message: UIMessage }) {
  const u = usageOf(message.metadata);
  if (!u) return null;
  const about = u.estimated ? "~" : "";
  const title = [
    `${u.input.toLocaleString()} input tokens${u.cached ? `, ${u.cached.toLocaleString()} read from cache` : ""}`,
    `${u.output.toLocaleString()} output tokens${u.reasoning ? `, ${u.reasoning.toLocaleString()} reasoning` : ""}`,
    u.estimated ? "Estimated by Maurf: the provider did not report every count." : null,
    u.unpriced ? "Price unknown: set one in Usage → Prices." : null,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <p title={title} className="-mt-1 text-[10.5px] text-muted-foreground/70 tabular-nums">
      {about}
      {formatTokens(u.input)} in · {about}
      {formatTokens(u.output)} out · {costLabel(u.cost, u.unpriced)}
    </p>
  );
}

/** Which model Auto chose for a reply and why. Picking another one answers the
 *  prompt again with it; Auto stays on. */
export function RoutedModel({
  message,
  model,
  busy,
}: {
  message: UIMessage;
  model: ModelStamp;
  busy: boolean;
}) {
  /** The model waiting for the user to accept losing file-changing replies. */
  const [pending, setPending] = useState<string | null>(null);

  const answerWith = (key: string) => {
    const { messages, i } = locate(message.id);
    const prompt = messages.slice(0, i).filter((m) => m.role === "user").pop();
    const sessionId = useChatStore.getState().activeSessionId;
    if (!prompt || !sessionId) return;
    pickForPrompt(sessionId, prompt.id, key);
    rerunFrom(message.id);
  };
  const pick = (key: string) => {
    const { messages, i } = locate(message.id);
    if (i >= 0 && hasFileChangesFrom(messages, i)) setPending(key);
    else answerWith(key);
  };

  const content = (
    <>
      <ProviderLogo provider={model.provider} size={14} className="rounded-[4px]" />
      <span className="shrink-0">{model.label}</span>
      <span className="truncate text-muted-foreground/80">{model.reason}</span>
    </>
  );
  const row = "flex min-w-0 max-w-full items-center gap-1.5 text-[11px] text-muted-foreground";
  const told = `${model.label}: ${model.reason}`;
  if (busy)
    return (
      <div title={`${told}. ${BUSY} to change it`} className={row}>
        {content}
      </div>
    );
  return (
    <>
      <ModelPicker
        align="start"
        selectedKey={model.id}
        onPick={(o) => pick(o.key)}
        trigger={
          <button
            type="button"
            title={`${told}. Answer with another model`}
            aria-label={`${told}. Answer with another model`}
            className={cn(
              row,
              "-mx-1 cursor-pointer rounded-md px-1 outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground",
            )}
          >
            {content}
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              size={11}
              strokeWidth={2}
              className="shrink-0 opacity-70"
            />
          </button>
        }
      />
      {pending ? (
        <InlineConfirm
          text={DISCARD_NOTE}
          confirmLabel="Discard & answer again"
          onCancel={() => setPending(null)}
          onConfirm={() => {
            setPending(null);
            answerWith(pending);
          }}
        />
      ) : null}
    </>
  );
}
