import { useChat, type UIMessage } from "@ai-sdk/react";
import { ArrowLeft01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo, useRef, useState } from "react";
import { MaurfLogo } from "@/components/MaurfLogo";
import { cn } from "@/lib/utils";
import { AgentTerminalPanel } from "@/modules/agent-terminal";
import { AgentsSection } from "@/settings/sections/AgentsSection";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import { ModelsSection } from "@/settings/sections/ModelsSection";
import { useComposer } from "../lib/composer";
import { CHAT_VIEW_THROTTLE_MS, getOrCreateChat } from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import { AiComposerInput } from "./AiComposerInput";
import { Body, ContextIndicator } from "./AiMiniWindow";
import { ComposerActions } from "./AiStatusBarControls";
import { ChatHeader } from "./ChatHeader";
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
import { PanelTabs } from "./PanelTabs";
import { PlanBoard } from "./PlanBoard";
import { PlanDiffReview } from "./PlanDiffReview";
import { ScoreboardView } from "./ScoreboardView";
import { TasksView } from "./TasksView";
import { UsageView } from "./UsageView";

type Props = {
  /** A provider key or local model is configured, so the agent can run. */
  hasComposer: boolean;
};

const SUBVIEW_TITLE = {
  settings: "AI settings",
  scores: "Model scoreboard",
  usage: "Usage and costs",
} as const;

/**
 * The workbench's right-hand AI panel: a tab bar (Chat, CLI Agents, Tasks,
 * History, Memory) over the conversation and its composer, the first-run key
 * setup, the CLI agent sessions, and AI settings (providers, keys, models,
 * agents).
 */
export function AiAgentPanel({ hasComposer }: Props) {
  const view = useChatStore((s) => s.aiView);
  const setView = useChatStore((s) => s.setAiView);
  const sessionId = useChatStore((s) => s.activeSessionId);
  const chat = view === "chat";
  const cli = view === "cli";
  const workspaceRoot = useChatStore((s) => s.live.getWorkspaceRoot());
  // CLI sessions mount on first visit, then stay mounted behind the other
  // tabs: their terminals keep their screens and switching back is instant.
  const [cliMounted, setCliMounted] = useState(cli);
  if (cli && !cliMounted) setCliMounted(true);
  const subview = view === "settings" || view === "scores" || view === "usage" ? view : null;

  return (
    <div className="no-scrollbar-deep relative flex h-full min-h-0 flex-col text-[12.5px]">
      <PanelTabs view={view} />
      {chat ? <ChatHeader hasComposer={hasComposer} /> : null}
      {subview ? (
        <div className="flex h-10 shrink-0 items-center border-b border-border/60 px-1.5">
          <button
            type="button"
            onClick={() => setView("chat")}
            className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 truncate whitespace-nowrap rounded-md px-1.5 text-[12.5px] font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} size={14} strokeWidth={1.75} className="shrink-0" />
            {SUBVIEW_TITLE[subview]}
          </button>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {cliMounted ? (
          <div
            className={cn("absolute inset-0 flex flex-col", !cli && "invisible")}
            aria-hidden={!cli}
          >
            <AgentTerminalPanel workspaceRoot={workspaceRoot} visible={cli} />
          </div>
        ) : null}
        {cli ? null : view === "tasks" ? (
          <TasksView />
        ) : view === "history" ? (
          <HistoryView />
        ) : view === "memory" ? (
          <ProjectView />
        ) : view === "scores" ? (
          <ScoreboardView />
        ) : view === "usage" ? (
          <UsageView />
        ) : view === "settings" ? (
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
      </div>

      {chat && !hasComposer ? <DisabledComposer /> : null}
      <PlanDiffReview />
    </div>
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
          <ComposerActions context={<ContextIndicator messages={messages} />} />
        </div>
      </div>
    </>
  );
}
