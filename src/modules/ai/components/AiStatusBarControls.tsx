import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { Add01Icon, ArrowUpIcon, Mic01Icon, StopCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useLayoutEffect, useRef, useState } from "react";
import { STT_PROVIDER_LABELS } from "../config";
import { ATTACH_EXTENSIONS, useComposer } from "../lib/composer";
import { useChatStore } from "../store/chatStore";
import { ModeSwitcher } from "./AgentModeControls";
import { AgentSwitcher } from "./AgentSwitcher";
import { ModelSelector } from "./ModelSelector";
import { PanelDivider } from "./PanelChrome";
import { ReasoningEffort } from "./ReasoningEffort";

type Fit = "wide" | "medium" | "narrow";

/** How much of the toolbar fits in one row of `width` px. */
const fitOf = (width: number): Fit => (width >= 460 ? "wide" : width >= 370 ? "medium" : "narrow");

/**
 * The composer's toolbar for the AI panel, in four groups: add (attach,
 * voice), mode, model (specialist, reasoning effort, model) and send
 * (context used, send or stop). Narrower, the specialist and effort move into
 * the model menu; narrowest, the toolbar takes two rows.
 */
export function ComposerActions({ context }: { context?: React.ReactNode }) {
  const c = useComposer();
  // A run paused on approval is still a run: offer Stop, not Send.
  const awaiting = useChatStore(
    (s) => s.agentMeta.status === "awaiting-approval",
  );
  const rowRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<Fit>("wide");
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    setFit(fitOf(el.clientWidth));
    const observer = new ResizeObserver(([entry]) => setFit(fitOf(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const attach = async () => {
    const picked = await openDialog({
      multiple: true,
      filters: [
        { name: "Images and text files", extensions: ATTACH_EXTENSIONS },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (picked) void c.attachPaths(picked);
  };

  const add = (
    <div className="flex shrink-0 items-center gap-0.5">
      <IconBtn
        title="Attach file or image"
        onClick={() => void attach()}
        disabled={c.isBusy}
      >
        <HugeiconsIcon icon={Add01Icon} size={14} strokeWidth={2} />
      </IconBtn>
      {c.voice.supported && (
        <IconBtn
          title={
            !c.voice.hasKey
              ? `Voice needs a ${STT_PROVIDER_LABELS[c.voice.sttProvider]} key`
              : c.voice.recording
                ? "Stop & transcribe"
                : c.voice.transcribing
                  ? "Transcribing…"
                  : "Voice input"
          }
          onClick={() =>
            c.voice.recording ? c.voice.stop() : void c.voice.start()
          }
          disabled={c.isBusy || c.voice.transcribing || !c.voice.hasKey}
          className={cn(
            c.voice.recording &&
              "bg-destructive/10 text-destructive hover:bg-destructive/15",
          )}
        >
          {c.voice.recording ? (
            <span className="size-2 maurf-blink rounded-full bg-destructive" />
          ) : c.voice.transcribing ? (
            <Spinner className="size-3" />
          ) : (
            <HugeiconsIcon icon={Mic01Icon} size={14} strokeWidth={1.75} />
          )}
        </IconBtn>
      )}
    </div>
  );
  // Specialist and effort sit in the model menu once the row is too narrow for them.
  const extras =
    fit === "wide" ? undefined : (
      <>
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          Specialist
          <AgentSwitcher />
        </span>
        <ReasoningEffort labeled />
      </>
    );
  const model = (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      {fit === "wide" ? <AgentSwitcher /> : null}
      {fit === "wide" ? <ReasoningEffort /> : null}
      <ModelSelector anchorRef={rowRef} onCompare={c.compare} extras={extras} />
    </div>
  );
  const send = (
    <div className="flex shrink-0 items-center gap-0.5">
      {context}
      {c.isBusy || awaiting ? (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={c.stop}
          className="size-7 text-destructive hover:bg-destructive/10 hover:text-destructive"
          aria-label="Stop"
          title="Stop"
        >
          <HugeiconsIcon icon={StopCircleIcon} size={15} strokeWidth={1.75} />
        </Button>
      ) : (
        <Button
          type="button"
          size="icon"
          onClick={() => c.submit()}
          disabled={!c.canSend}
          className="size-7 rounded-full"
          aria-label="Send"
          title="Send (Enter)"
        >
          <HugeiconsIcon icon={ArrowUpIcon} size={14} strokeWidth={2} />
        </Button>
      )}
    </div>
  );

  return (
    <div ref={rowRef} className="@container/composer flex flex-col gap-1">
      {fit === "narrow" ? (
        <>
          <div className="flex items-center">
            {add}
            <PanelDivider />
            <ModeSwitcher />
          </div>
          <div className="flex items-center">
            {model}
            <PanelDivider />
            {send}
          </div>
        </>
      ) : (
        <div className="flex items-center">
          {add}
          <PanelDivider />
          <ModeSwitcher />
          <PanelDivider />
          {model}
          <PanelDivider />
          {send}
        </div>
      )}
    </div>
  );
}

function IconBtn({
  title,
  onClick,
  disabled,
  className,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "size-6 rounded-md text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      {children}
    </Button>
  );
}