import {
  Context,
  ContextContent,
  ContextContentBody,
  ContextContentFooter,
  ContextContentHeader,
  ContextTrigger,
} from "@/components/ai-elements/context";
import { MaurfLogo } from "@/components/MaurfLogo";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useChat, type UIMessage } from "@ai-sdk/react";
import {
  Add01Icon,
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  Delete02Icon,
  ArrowRight01Icon,
  ComputerTerminal01Icon,
  FilterIcon,
  SidebarRightIcon,
  SourceCodeIcon,
  TerminalIcon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { PresenceState } from "@/lib/usePresence";
import { useEffect, useMemo } from "react";
import { useModelPrefs } from "../hooks/useModelOptions";
import { useModelCaps } from "../lib/modelCaps";
import { choiceOf, modelLabel, modelRef } from "../lib/modelOptions";
import { useRoutes } from "../lib/routing";
import type { ResizeDir } from "../lib/miniWindowGeometry";
import type { SessionMeta } from "../lib/sessions";
import { useMiniWindowGeometry } from "../lib/useMiniWindowGeometry";
import { useAgentsStore } from "../store/agentsStore";
import { useChatStore } from "../store/chatStore";
import { contextOf, useContextStore } from "../store/contextStore";
import { CHAT_VIEW_THROTTLE_MS, getOrCreateChat } from "../store/chatRuntime";
import { estimateTokens } from "./contextEstimate";
import { usePlanStore } from "../store/planStore";
import { AgentSwitcher } from "./AgentSwitcher";
import { AgentTaskHeader } from "./AgentTaskHeader";
import { AiChatView } from "./AiChat";
import { PlanDiffReview } from "./PlanDiffReview";
import { TodoStrip } from "./TodoStrip";

const SUGGESTIONS = [
  {
    label: "Explain this file",
    hint: "What the open file does",
    icon: SourceCodeIcon,
    text: "Explain what the open file does.",
  },
  {
    label: "Fix problems in this file",
    hint: "Find and fix the bugs",
    icon: Wrench01Icon,
    text: "Find and fix the problems in the open file.",
  },
  {
    label: "Explain the last error",
    hint: "Read the terminal buffer",
    icon: AlertCircleIcon,
    text: "Explain the last error in the terminal.",
  },
  {
    label: "Generate a command",
    hint: "Tell me what you want to do",
    icon: TerminalIcon,
    text: "Give me a command to ",
  },
  {
    label: "Summarize buffer",
    hint: "Recap recent activity",
    icon: FilterIcon,
    text: "Summarize what just happened in the terminal.",
  },
];

export function AiMiniWindow({ state }: { state: PresenceState }) {
  const closeMini = useChatStore((s) => s.closeMini);
  const sessionId = useChatStore((s) => s.activeSessionId);
  const openPanel = useChatStore((s) => s.openPanel);
  const expandToPanel = () => {
    closeMini();
    openPanel();
  };

  const { ref, onHeaderPointerDown, startResize } = useMiniWindowGeometry();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        closeMini();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeMini]);

  return (
    <div
      ref={ref}
      data-state={state}
      data-ai-mini-window
      className={cn(
        "no-scrollbar-deep fixed z-40 flex flex-col overflow-hidden",
        "rounded-2xl border border-border/60 bg-card text-[12px]",
        "shadow-[0_1px_0_0_rgba(255,255,255,0.04)_inset,0_24px_48px_-12px_rgba(0,0,0,0.45),0_8px_16px_-8px_rgba(0,0,0,0.3)]",
        "ring-1 ring-black/5 dark:ring-white/5",
        "duration-200 ease-out",
        "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-bottom-2",
        "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:slide-out-to-bottom-2",
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-foreground/[0.03] to-transparent"
      />
      {RESIZE_DIRS.map((dir) => (
        <ResizeHandle key={dir} dir={dir} onPointerDown={startResize(dir)} />
      ))}
      {sessionId ? (
        <Body
          sessionId={sessionId}
          onClose={closeMini}
          onExpand={expandToPanel}
          onHeaderPointerDown={onHeaderPointerDown}
        />
      ) : (
        <EmptyShell
          onClose={closeMini}
          onExpand={expandToPanel}
          onHeaderPointerDown={onHeaderPointerDown}
        />
      )}
      <PlanDiffReview />
    </div>
  );
}

const RESIZE_HANDLE_CLASS: Record<ResizeDir, string> = {
  n: "top-0 left-3 right-3 h-1.5 cursor-ns-resize",
  s: "bottom-0 left-3 right-3 h-1.5 cursor-ns-resize",
  w: "top-3 bottom-3 left-0 w-1.5 cursor-ew-resize",
  e: "top-3 bottom-3 right-0 w-1.5 cursor-ew-resize",
  nw: "top-0 left-0 size-3 cursor-nwse-resize",
  ne: "top-0 right-0 size-3 cursor-nesw-resize",
  sw: "bottom-0 left-0 size-3 cursor-nesw-resize",
  se: "bottom-0 right-0 size-3 cursor-nwse-resize",
};

const RESIZE_DIRS: ResizeDir[] = ["n", "s", "w", "e", "nw", "ne", "sw", "se"];

function ResizeHandle({
  dir,
  onPointerDown,
}: {
  dir: ResizeDir;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <div
      data-no-drag
      onPointerDown={onPointerDown}
      className={cn("absolute z-50 touch-none select-none", RESIZE_HANDLE_CLASS[dir])}
    />
  );
}

export function Body({
  sessionId,
  onClose,
  onExpand,
  onHeaderPointerDown,
  docked = false,
}: {
  docked?: boolean;
  sessionId: string;
  onClose: () => void;
  onExpand: () => void;
  onHeaderPointerDown: (e: React.PointerEvent) => void;
}) {
  const focusInput = useChatStore((s) => s.focusInput);
  const step = useChatStore((s) => s.agentMeta.step);

  const chat = useMemo(() => getOrCreateChat(sessionId), [sessionId]);
  const helpers = useChat<UIMessage>({
    chat,
    experimental_throttle: CHAT_VIEW_THROTTLE_MS,
  });
  const isBusy =
    helpers.status === "submitted" || helpers.status === "streaming";

  return (
    <>
      {docked ? null : (
        <Header
          docked={docked}
          step={step}
          isBusy={isBusy}
          onClose={onClose}
          onExpand={onExpand}
          messages={helpers.messages}
          onHeaderPointerDown={onHeaderPointerDown}
        />
      )}

      <AgentTaskHeader sessionId={sessionId} />
      <PlanModeStrip />

      <div className="flex min-h-0 flex-1 flex-col">
        {helpers.messages.length === 0 ? (
          <EmptyState onPick={focusInput} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col [&_.text-sm]:text-[12px] [&_p]:leading-relaxed">
            <AiChatView
              messages={helpers.messages}
              status={helpers.status}
              error={helpers.error}
              clearError={helpers.clearError}
              addToolApprovalResponse={helpers.addToolApprovalResponse}
              stop={helpers.stop}
            />
          </div>
        )}
      </div>

      <TodoStrip sessionId={sessionId} />
    </>
  );
}

function PlanModeStrip() {
  const active = usePlanStore((s) => s.active);
  const queueLen = usePlanStore((s) => s.queue.length);
  const disable = usePlanStore((s) => s.disable);
  if (!active) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/40 bg-muted/40 px-3 py-1.5">
      <span className="size-1.5 shrink-0 rounded-full bg-amber-500" />
      <span className="text-[11px] font-medium text-foreground">Plan mode</span>
      <span className="truncate text-[11px] text-muted-foreground">
        {queueLen > 0
          ? `· ${queueLen} queued`
          : "· read-only, approve the plan to run it"}
      </span>
      <span className="flex-1" />
      <button
        type="button"
        onClick={() => disable()}
        className="rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        Exit
      </button>
    </div>
  );
}

function EmptyShell({
  onClose,
  onExpand,
  onHeaderPointerDown,
  docked = false,
}: {
  docked?: boolean;
  onClose: () => void;
  onExpand: () => void;
  onHeaderPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <>
      <Header
        docked={docked}
        step={null}
        isBusy={false}
        onClose={onClose}
        onExpand={onExpand}
        onHeaderPointerDown={onHeaderPointerDown}
      />
      <div className="flex flex-1 items-center justify-center text-[11px] text-muted-foreground">
        Loading sessions…
      </div>
    </>
  );
}

function Header({
  step,
  isBusy,
  onClose,
  onExpand,
  messages,
  onHeaderPointerDown,
  docked,
}: {
  docked: boolean;
  step: string | null;
  isBusy: boolean;
  onClose: () => void;
  onExpand: () => void;
  messages?: UIMessage[];
  onHeaderPointerDown: (e: React.PointerEvent) => void;
}) {
  const customAgents = useAgentsStore((s) => s.customAgents);
  void customAgents;

  return (
    <div
      onPointerDown={onHeaderPointerDown}
      className={cn(
        "relative flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3",
        !docked && "cursor-grab active:cursor-grabbing",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <AgentSwitcher isMiniWindow />
        {messages !== undefined ? (
          <ContextIndicator messages={messages} />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {isBusy ? (
          <span className="flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
            <Spinner className="size-2.5" />
            <span className="max-w-32 truncate">{step ?? "Thinking…"}</span>
          </span>
        ) : null}
        <SessionPicker />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={onExpand}
          className="size-5"
          aria-label={docked ? "Pop out to a floating window" : "Dock to the side"}
          title={docked ? "Pop out" : "Dock to the side"}
        >
          <HugeiconsIcon
            icon={docked ? ArrowUpRight01Icon : SidebarRightIcon}
            size={11}
            strokeWidth={1.75}
          />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={onClose}
          className="size-5"
          aria-label="Close"
          title={docked ? "Close agent panel" : "Close (Esc)"}
        >
          <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={1.75} />
        </Button>
      </div>
    </div>
  );
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function ContextIndicator({ messages }: { messages: UIMessage[] }) {
  const activeId = useChatStore((s) => s.activeSessionId);
  const selected = useChatStore((s) => s.selectedModelId);
  const auto = useChatStore((s) => s.autoModel);
  const route = useRoutes((s) => s.bySession[activeId ?? ""]);
  const cost = useChatStore((s) => s.agentMeta.cost);
  const tokens = useChatStore((s) => s.agentMeta.tokens);
  const lastInput = useChatStore((s) => s.agentMeta.lastInputTokens);
  const lastCached = useChatStore((s) => s.agentMeta.lastCachedTokens);
  const usage = useContextStore((s) => contextOf(s, activeId ?? "").usage);
  // Only shown until a request was counted; skip the walk after that.
  const estimated = useMemo(
    () => (lastInput > 0 || usage ? 0 : estimateTokens(messages)),
    [messages, lastInput, usage],
  );
  const used = lastInput || usage?.total || estimated;
  const reported = tokens.inputTokens + tokens.outputTokens;
  const saved = useModelPrefs();
  const { modelId, prefs } = choiceOf((auto && route?.key) || selected, saved);
  const max = useModelCaps(modelRef(modelId, prefs))?.contextWindow ?? 128_000;
  // The last request went to a model with a larger window than the one picked now.
  const tooBig = used > max * 0.8;
  const share = used / max;
  const label = auto && !route ? "Auto" : modelLabel(modelId, prefs);
  const cacheRate =
    tokens.inputTokens > 0
      ? Math.round((tokens.cachedInputTokens / tokens.inputTokens) * 100)
      : 0;

  return (
    <Context usedTokens={used} maxTokens={max}>
      <ContextTrigger
        // In a narrow composer the ring says it alone; amber past 70%, red past 90%.
        className={cn(
          "h-7 gap-1 px-1 text-[10.5px] @max-[34rem]/composer:[&>span]:sr-only",
          share > 0.9
            ? "text-state-failed [&_span]:text-state-failed"
            : share > 0.7
              ? "text-state-waiting [&_span]:text-state-waiting"
              : "text-muted-foreground",
        )}
      />
      <ContextContent className="w-64 text-[11px]">
        <ContextContentHeader />
        <ContextContentBody>
          <div className="flex items-center justify-between text-muted-foreground">
            <span>Model</span>
            <span className="font-mono text-foreground">{label}</span>
          </div>
          <div className="mt-1 flex items-center justify-between text-muted-foreground">
            <span>{lastInput > 0 ? "Last request" : "Estimated context"}</span>
            <span className="font-mono text-foreground">
              {formatTokens(used)}
            </span>
          </div>
          {usage && (
            <div className="mt-1 mb-1.5 border-l border-border pl-2">
              {(
                [
                  ["Instructions", usage.system],
                  ["Tools", usage.tools],
                  ["Conversation", usage.conversation],
                  ["Tool results", usage.results],
                  ["Code and memory", usage.code],
                  ["Kept free for the reply", usage.reply],
                ] as const
              ).map(([label, n]) => (
                <div key={label} className="flex items-center justify-between text-muted-foreground">
                  <span>{label}</span>
                  <span className="font-mono">{formatTokens(n)}</span>
                </div>
              ))}
            </div>
          )}
          {lastCached > 0 && (
            <div className="flex items-center justify-between text-muted-foreground">
              <span>Of which cached</span>
              <span className="font-mono text-foreground">
                {formatTokens(lastCached)}
              </span>
            </div>
          )}
          {reported > 0 && (
            <>
              <div className="mt-1.5 flex items-center justify-between text-muted-foreground">
                <span>Session input</span>
                <span className="font-mono text-foreground">
                  {formatTokens(tokens.inputTokens)}
                </span>
              </div>
              <div className="flex items-center justify-between text-muted-foreground">
                <span>Session output</span>
                <span className="font-mono text-foreground">
                  {formatTokens(tokens.outputTokens)}
                </span>
              </div>
              {tokens.reasoningTokens > 0 && (
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Of which thinking</span>
                  <span className="font-mono text-foreground">
                    {formatTokens(tokens.reasoningTokens)}
                  </span>
                </div>
              )}
              {tokens.cachedInputTokens > 0 && (
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Cache hit</span>
                  <span className="font-mono text-foreground">{cacheRate}%</span>
                </div>
              )}
              {cost != null && (
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Session cost</span>
                  <span className="font-mono text-foreground">
                    ${cost.toFixed(cost < 0.01 ? 4 : cost < 1 ? 3 : 2)}
                  </span>
                </div>
              )}
            </>
          )}
          <div className="flex items-center justify-between text-muted-foreground">
            <span>Window</span>
            <span className="font-mono text-foreground">
              {formatTokens(max)}
            </span>
          </div>
        </ContextContentBody>
        <ContextContentFooter>
          <span className="text-[10px] italic text-muted-foreground">
            {tooBig
              ? "Close to this model's limit: older messages are summarized to fit. The saved chat keeps everything."
              : lastInput > 0
              ? "Last request reflects current context size; session totals are cumulative."
              : "Token count is approximate (chars / 4)."}
          </span>
        </ContextContentFooter>
      </ContextContent>
    </Context>
  );
}

export function SessionPicker() {
  const sessions = useChatStore((s) => s.sessions);
  const activeId = useChatStore((s) => s.activeSessionId);
  const switchSession = useChatStore((s) => s.switchSession);
  const newSession = useChatStore((s) => s.newSession);
  const deleteSession = useChatStore((s) => s.deleteSession);

  const active = sessions.find((s) => s.id === activeId) ?? null;
  if (!active) return null;

  const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex min-w-0 max-w-48 items-center gap-1 rounded-md px-1.5 py-1",
            "text-[11px] text-muted-foreground transition-colors",
            "hover:bg-accent hover:text-foreground",
          )}
          title="Switch session"
        >
          <span className="truncate">{active.title || "New chat"}</span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={10}
            strokeWidth={2}
            className="opacity-70"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuItem
          onSelect={() => newSession()}
          className="gap-2 text-xs"
        >
          <HugeiconsIcon icon={Add01Icon} size={12} strokeWidth={1.75} />
          New session
        </DropdownMenuItem>
        {sorted.length > 0 ? <DropdownMenuSeparator /> : null}
        {sorted.map((s) => (
          <SessionRow
            key={s.id}
            session={s}
            active={s.id === activeId}
            onSelect={() => switchSession(s.id)}
            onDelete={() => deleteSession(s.id)}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SessionRow({
  session,
  active,
  onSelect,
  onDelete,
}: {
  session: SessionMeta;
  active: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenuItem
      onSelect={(e) => {
        // Don't dismiss if user clicked the trash icon — handle below.
        const target = e.target as HTMLElement | null;
        if (target?.closest("[data-session-delete]")) {
          e.preventDefault();
          return;
        }
        onSelect();
      }}
      className={cn(
        "group flex items-center justify-between gap-2 text-xs",
        active && "bg-accent/40",
      )}
    >
      <span className="min-w-0 flex-1 truncate">
        {session.title || "New chat"}
      </span>
      <button
        type="button"
        data-session-delete
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        title="Delete session"
        className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
      >
        <HugeiconsIcon icon={Delete02Icon} size={11} strokeWidth={1.75} />
      </button>
    </DropdownMenuItem>
  );
}

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center gap-6 overflow-y-auto px-8 py-10 [justify-content:safe_center] text-center">
      <MaurfLogo alt="Maurf" className="size-14 opacity-90" />
      <div className="space-y-1.5">
        <p className="text-[14px] font-semibold tracking-tight">
          Ask Maurf anything
        </p>
        <p className="max-w-[20rem] text-[11.5px] leading-relaxed text-muted-foreground">
          Maurf brings in the open file, your selection, related code from the
          project, the active terminal and what it remembers. Add more with @.
        </p>
      </div>
      <div className="flex w-full flex-col gap-2.5">
        <button
          type="button"
          onClick={() => useChatStore.getState().openCliAgents()}
          className="group flex items-center gap-2.5 rounded-lg border border-cli/35 bg-cli/8 px-2.5 py-2 text-left transition-colors duration-[var(--dur-fast)] hover:bg-cli/14 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-cli/15 text-cli">
            <HugeiconsIcon icon={ComputerTerminal01Icon} size={14} strokeWidth={1.75} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium text-cli">Run Claude Code or Codex here</div>
            <div className="text-[10.5px] text-muted-foreground">Use your favorite agent CLI inside Maurf</div>
          </div>
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            size={13}
            strokeWidth={1.75}
            className="shrink-0 text-cli transition-transform duration-[var(--dur-fast)] group-hover:translate-x-0.5"
          />
        </button>
        {SUGGESTIONS.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => onPick(s.text)}
            className={cn(
              "group flex items-center gap-2.5 bg-card/70 rounded-lg px-2.5 py-2 border border-border text-left",
              "transition-colors hover:bg-muted/50 hover:text-foreground",
            )}
          >
            <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground transition-colors group-hover:bg-foreground/5 group-hover:text-foreground">
              <HugeiconsIcon icon={s.icon} size={13} strokeWidth={1.75} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-medium text-foreground">
                {s.label}
              </div>
              <div className="text-[10.5px] text-muted-foreground">
                {s.hint}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
