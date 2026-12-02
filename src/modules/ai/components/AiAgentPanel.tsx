import { useChat, type UIMessage } from "@ai-sdk/react";
import {
  ArrowLeft01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { AgentsSection } from "@/settings/sections/AgentsSection";
import { ModelsSection } from "@/settings/sections/ModelsSection";
import { useComposer } from "../lib/composer";
import { getOrCreateChat } from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import { AiComposerInput } from "./AiComposerInput";
import { Body, ContextIndicator, SessionPicker } from "./AiMiniWindow";
import { ComposerActions, ModelDropdown } from "./AiStatusBarControls";
import { ChipsRow } from "./ChipsRow";
import { PlanDiffReview } from "./PlanDiffReview";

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

  return (
    <div className="no-scrollbar-deep relative flex h-full min-h-0 flex-col text-[12.5px]">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-2">
        {settings ? (
          <button
            type="button"
            onClick={() => setView("chat")}
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[12.5px] font-semibold outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} size={14} strokeWidth={1.75} />
            AI settings
          </button>
        ) : (
          // The composer carries the agent switcher; the header carries the model.
          <div className="flex min-w-0 flex-1 items-center overflow-hidden">
            {hasComposer ? <ModelDropdown /> : null}
          </div>
        )}
        {settings ? <span className="flex-1" /> : null}
        {!settings && hasComposer ? (
          <div className="shrink-0">
            <SessionPicker />
          </div>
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

      {settings ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
          <div className="flex flex-col gap-10">
            <ModelsSection />
            <AgentsSection />
          </div>
        </div>
      ) : !hasComposer ? (
        <Onboarding onOpenSettings={() => setView("settings")} />
      ) : sessionId ? (
        <ChatWithComposer sessionId={sessionId} />
      ) : (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          Loading sessions…
        </div>
      )}

      {!settings && !hasComposer ? <DisabledComposer /> : null}
      <PlanDiffReview />
    </div>
  );
}

function HeaderButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className={cn(
        "flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded-md px-1.5 outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
        pressed
          ? "bg-brand-strong/15 text-brand-strong"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

const STEPS = [
  "Choose a provider",
  "Paste your API key",
  "Pick a model and start prompting",
];

function Onboarding({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto flex max-w-sm flex-col gap-5">
        <img src="/logo.png" alt="" className="size-11 rounded-xl" draggable={false} />
        <div>
          <h2 className="text-[17px] font-semibold tracking-tight">Add an API key to start</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            Maurf needs a model provider key to run the agent. It takes less than a minute.
          </p>
        </div>
        <ol className="flex flex-col gap-2">
          {STEPS.map((step, i) => (
            <li key={step} className="flex items-center gap-2.5 text-[13px]">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-strong/15 text-[11px] font-semibold text-brand-strong">
                {i + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
        <button
          type="button"
          onClick={onOpenSettings}
          className="h-9 cursor-pointer rounded-md bg-primary px-4 text-[13px] font-semibold text-primary-foreground outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          Add API Key
        </button>
        <div className="flex flex-col gap-2">
          <p className="text-[12px] font-medium text-muted-foreground">Or paste a key here</p>
          <ModelsSection variant="onboarding" />
          <button
            type="button"
            onClick={onOpenSettings}
            className="self-start rounded text-[12px] text-brand-strong underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            More providers and local models
          </button>
        </div>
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
    </div>
  );
}

function ChatWithComposer({ sessionId }: { sessionId: string }) {
  const c = useComposer();
  const chat = useMemo(() => getOrCreateChat(sessionId), [sessionId]);
  const { messages } = useChat<UIMessage>({ chat });
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col">
        <Body
          docked
          sessionId={sessionId}
          onClose={() => {}}
          onExpand={() => {}}
          onHeaderPointerDown={() => {}}
        />
      </div>
      <div className="shrink-0 border-t border-border px-3 pt-2 pb-2.5">
        <div className="flex flex-col gap-2">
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
          <AiComposerInput />
          <div className="flex items-center gap-1">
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
