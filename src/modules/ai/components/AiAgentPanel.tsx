import { useChat, type UIMessage } from "@ai-sdk/react";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  AiNetworkIcon,
  ArrowUpRight01Icon,
  BrainIcon,
  Cancel01Icon,
  ComputerTerminal01Icon,
  Settings01Icon,
  WorkHistoryIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo, useRef } from "react";
import { MaurfLogo } from "@/components/MaurfLogo";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AgentTerminalPanel } from "@/modules/agent-terminal";
import { AgentsSection } from "@/settings/sections/AgentsSection";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import { ModelsSection } from "@/settings/sections/ModelsSection";
import { useComposer } from "../lib/composer";
import { useBoardStore } from "../store/boardStore";
import { CHAT_VIEW_THROTTLE_MS, childRoles, getOrCreateChat, missionRuns } from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import { useTaskStore } from "../store/taskStore";
import { AiComposerInput } from "./AiComposerInput";
import { Body, ContextIndicator, SessionPicker } from "./AiMiniWindow";
import { ComposerActions, ModelDropdown } from "./AiStatusBarControls";
import { ChipsRow } from "./ChipsRow";
import { ImagePreview, ImageTray, useFileDrop, VisionWarning } from "./ImageAttachments";
import { ContextUsed } from "./ContextUsed";
import { FreeProviderTip } from "./FreeProviderTip";
import { StaleContextNotice } from "./StaleContextNotice";
import { HistoryView } from "./HistoryView";
import { ProjectView } from "./ProjectView";
import { ModelSelector } from "./ModelSelector";
import { LeftoverNotice } from "./LeftoverNotice";
import { TeamNotice } from "./TeamNotice";
import { PlanBoard } from "./PlanBoard";
import { PlanDiffReview } from "./PlanDiffReview";
import { ScoreboardView } from "./ScoreboardView";
import { SpendIndicator } from "./SpendIndicator";
import { TaskIndicator } from "./TaskIndicator";
import { UsageView } from "./UsageView";

type Props = {
  /** A provider key or local model is configured, so the agent can run. */
  hasComposer: boolean;
};

/**
 * The workbench's right-hand AI panel: the conversation and its composer, the
 * first-run key setup, and AI settings (providers, keys, models, agents).
 */
export function AiAgentPanel({ hasComposer }: Props) {
  const view = useChatStore((s) => s.aiView);
  const setView = useChatStore((s) => s.setAiView);
  const sessionId = useChatStore((s) => s.activeSessionId);
  const closePanel = useChatStore((s) => s.closePanel);
  const openMini = useChatStore((s) => s.openMini);
  const settings = view === "settings";
  const history = view === "history";
  const memory = view === "memory";
  const scores = view === "scores";
  const usage = view === "usage";
  const cli = view === "cli";
  const chat = view === "chat";
  const workspaceRoot = useChatStore((s) => s.live.getWorkspaceRoot());

  return (
    <div className="no-scrollbar-deep relative flex h-full min-h-0 flex-col text-[12.5px]">
      <header className="@container flex h-11 shrink-0 items-center gap-1 border-b border-border px-2">
        {!chat ? (
          <button
            type="button"
            onClick={() => setView("chat")}
            className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 truncate whitespace-nowrap rounded-md px-1.5 text-[12.5px] font-semibold outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} size={14} strokeWidth={1.75} className="shrink-0" />
            {settings
              ? "AI settings"
              : memory
                ? "Project"
                : scores
                  ? "Model scoreboard"
                  : usage
                    ? "Usage and costs"
                    : cli
                      ? "CLI agents"
                      : "Agent history"}
          </button>
        ) : (
          // The composer carries the agent switcher; the header carries the model.
          <div className="flex min-w-12 flex-1 items-center overflow-hidden">
            {hasComposer ? (
              <ModelDropdown />
            ) : (
              <HeaderButton
                label="No model: add an API key to choose one"
                onClick={() => setView("settings")}
              >
                <span className="text-xs">No model</span>
                <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={2} className="opacity-70" />
              </HeaderButton>
            )}
          </div>
        )}
        {!chat ? <span className="flex-1" /> : null}
        {chat && hasComposer ? <SpendIndicator /> : null}
        {chat && hasComposer ? <TaskIndicator /> : null}
        {chat && hasComposer ? <MissionIndicator /> : null}
        {chat && hasComposer ? (
          <div className="flex min-w-0">
            <SessionPicker />
          </div>
        ) : null}
        <HeaderButton
          label={cli ? "Back to chat" : "CLI agents: run Claude Code, Codex and other agent CLIs in this panel"}
          pressed={cli}
          onClick={() => setView(cli ? "chat" : "cli")}
        >
          <HugeiconsIcon icon={ComputerTerminal01Icon} size={14} strokeWidth={1.75} />
        </HeaderButton>
        <HeaderButton
          label={history ? "Back to chat" : "Agent history: past tasks, tool calls and diffs"}
          pressed={history}
          onClick={() => setView(history ? "chat" : "history")}
        >
          <HugeiconsIcon icon={WorkHistoryIcon} size={14} strokeWidth={1.75} />
        </HeaderButton>
        <HeaderButton
          label={memory ? "Back to chat" : "Project: memory, team instructions, team models and shared chats"}
          pressed={memory}
          onClick={() => setView(memory ? "chat" : "memory")}
        >
          <HugeiconsIcon icon={BrainIcon} size={14} strokeWidth={1.75} />
        </HeaderButton>
        {chat ? (
          <HeaderButton
            label="Add models: API keys and providers"
            emphasized={!hasComposer}
            onClick={() => setView("settings")}
          >
            <HugeiconsIcon icon={Add01Icon} size={14} strokeWidth={2} />
            {/* Icon-only on narrow panels; the tooltip carries the label. */}
            <span
              className={cn(
                "hidden text-[11.5px] font-medium",
                hasComposer ? "@min-[34rem]:inline" : "@min-[20rem]:inline",
              )}
            >
              Add models
            </span>
          </HeaderButton>
        ) : null}
        <HeaderButton
          label={settings ? "Back to chat" : "AI settings: models, API keys and agents"}
          pressed={settings}
          onClick={() => setView(settings ? "chat" : "settings")}
        >
          <HugeiconsIcon icon={Settings01Icon} size={14} strokeWidth={1.75} />
          <span className="text-[9.5px] font-bold tracking-wide">AI</span>
        </HeaderButton>
        <HeaderButton label="Pop out to a floating window" onClick={openMini}>
          <HugeiconsIcon icon={ArrowUpRight01Icon} size={14} strokeWidth={1.75} />
        </HeaderButton>
        <HeaderButton label="Close AI panel" onClick={closePanel}>
          <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.75} />
        </HeaderButton>
      </header>

      {cli ? (
        <AgentTerminalPanel workspaceRoot={workspaceRoot} />
      ) : history ? (
        <HistoryView />
      ) : memory ? (
        <ProjectView />
      ) : scores ? (
        <ScoreboardView />
      ) : usage ? (
        <UsageView />
      ) : settings ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
          <div className="flex flex-col gap-10">
            <ModelsSection />
            <AgentsSection />
          </div>
        </div>
      ) : !hasComposer ? (
        <Onboarding />
      ) : sessionId ? (
        <ChatWithComposer sessionId={sessionId} />
      ) : (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          Loading sessions…
        </div>
      )}

      {chat && !hasComposer ? <DisabledComposer /> : null}
      <PlanDiffReview />
    </div>
  );
}

/** How many plan agents work now, and the way to Mission Control. */
function MissionIndicator() {
  const working = useBoardStore((s) =>
    Object.values(s.bySession).reduce((n, b) => n + b.subtasks.filter((x) => x.state === "running").length, 0),
  );
  const asking = useTaskStore(
    (s) =>
      Object.values(s.bySession).filter(
        (t) => t.state === "awaiting-approval" && (childRoles.has(t.sessionId) || missionRuns.has(t.sessionId)),
      ).length,
  );
  const label = asking
    ? `Mission Control: ${asking} agent${asking === 1 ? "" : "s"} waiting for your approval`
    : working
      ? `Mission Control: ${working} agent${working === 1 ? "" : "s"} working`
      : "Mission Control: run several agents on one goal";
  return (
    // Idle on a narrow panel it gives way to the chat picker; the palette opens it too.
    <span className={working || asking ? "flex shrink-0" : "hidden shrink-0 @min-[21rem]:flex"}>
      <HeaderButton label={label} onClick={() => useChatStore.getState().live.openMission()}>
        <span className={cn("flex items-center gap-1", asking ? "text-attention" : working ? "text-brand-strong" : "")}>
          <HugeiconsIcon icon={AiNetworkIcon} size={14} strokeWidth={1.75} />
          {working || asking ? <span className="text-[11px] font-medium tabular-nums">{asking || working}</span> : null}
          {asking ? <span aria-hidden className="size-1.5 rounded-full bg-attention maurf-attention-pulse" /> : null}
        </span>
      </HeaderButton>
    </span>
  );
}

function HeaderButton({
  label,
  pressed,
  emphasized,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  /** Accent fill: the one action the user should take next. */
  emphasized?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-pressed={pressed}
          className={cn(
            "flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded-md px-1.5 outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
            emphasized
              ? "gap-1 bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              : pressed
                ? "bg-brand-strong/15 text-brand-strong"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

const FREE_START = [
  { id: "nvidia", label: "NVIDIA NIM" },
  { id: "openrouter", label: "OpenRouter" },
] as const;

/** First run: the two providers with free models, each one click from its key field. */
function Onboarding() {
  const open = useChatStore((s) => s.openAiSettings);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto flex max-w-sm flex-col gap-5">
        <MaurfLogo className="size-11 rounded-xl" />
        <div>
          <h2 className="text-[17px] font-semibold tracking-tight">Start free: connect NVIDIA NIM or OpenRouter</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            Both have free models with generous limits. Get a free API key, paste it, and Maurf picks a model that works
            with it. Takes a minute.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          {FREE_START.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => open(p.id)}
              className="flex h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-card px-3 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ProviderLogo provider={p.id} />
              <span className="flex-1 text-[13px] font-medium">Connect {p.label}</span>
              <span className="shrink-0 rounded-full bg-success/12 px-2 py-0.5 text-[11px] font-medium text-success">
                Free models
              </span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => open()}
          className="self-start rounded text-[12px] text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          Use another provider
        </button>
      </div>
    </div>
  );
}

function DisabledComposer() {
  return (
    <div className="shrink-0 border-t border-border p-3">
      <label className="sr-only" htmlFor="ai-disabled-input">Message</label>
      <textarea
        id="ai-disabled-input"
        disabled
        rows={2}
        placeholder="Add an API key in Settings to start prompting."
        className="w-full resize-none rounded-md border border-border bg-muted/50 px-3 py-2 text-[13px] text-muted-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed"
      />
      <div className="mt-1.5 flex justify-end">
        <ModelSelector />
      </div>
    </div>
  );
}

function ChatWithComposer({ sessionId }: { sessionId: string }) {
  const c = useComposer();
  const chat = useMemo(() => getOrCreateChat(sessionId), [sessionId]);
  const { messages } = useChat<UIMessage>({
    chat,
    experimental_throttle: CHAT_VIEW_THROTTLE_MS,
  });
  const dropRef = useRef<HTMLDivElement>(null);
  const dragging = useFileDrop(dropRef, (paths) => void c.attachPaths(paths));
  return (
    <>
      {/* The whole panel takes dropped files; it lights up while a drag is over it. */}
      <div
        ref={dropRef}
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 z-30 rounded-md border-2 border-dashed transition-colors duration-[var(--dur-fast)]",
          dragging ? "border-brand-strong/60 bg-brand-strong/5" : "border-transparent",
        )}
      />
      <ImagePreview />
      <div className="flex min-h-24 flex-1 flex-col">
        <Body
          docked
          sessionId={sessionId}
          onClose={() => {}}
          onExpand={() => {}}
          onHeaderPointerDown={() => {}}
        />
      </div>
      <PlanBoard sessionId={sessionId} />
      <div className="shrink-0 border-t border-border px-3 pt-2 pb-2.5">
        <div className="flex flex-col gap-2">
          <FreeProviderTip />
          <LeftoverNotice />
          <TeamNotice />
          <StaleContextNotice sessionId={sessionId} />
          <ContextUsed sessionId={sessionId} />
          <ChipsRow
            files={c.files}
            onRemoveFile={c.removeFile}
            snippets={c.pickedSnippets}
            onRemoveSnippet={(id) => {
              const snip = c.pickedSnippets.find((s) => s.id === id);
              c.removeSnippet(id);
              if (!snip) return;
              const re = new RegExp(`(^|\\s)#${snip.handle}\\b ?`);
              c.setValue((v) => v.replace(re, (_m, lead: string) => lead));
            }}
            commands={c.pickedCommands}
            onRemoveCommand={(name) => c.removeCommand(name)}
          />
          <VisionWarning sessionId={sessionId} />
          <ImageTray />
          <AiComposerInput />
          <div className="@container/composer flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <ComposerActions />
            </div>
            <ContextIndicator messages={messages} />
          </div>
        </div>
      </div>
    </>
  );
}
