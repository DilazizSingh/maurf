import { homeRelativePath } from "@/lib/homeRelativePath";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/modules/ai";
import { Chip } from "@/modules/ai/components/Chip";
import { useBlockController } from "@/modules/terminal/lib/blockController";
import { focusLeafInput } from "@/modules/terminal/lib/terminalSessionApi";
import {
  AiContentGenerator02Icon,
  CommandLineIcon,
  Folder01Icon,
  GitBranchIcon,
  TerminalIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { OsIcon } from "./OsIcon";
import { useGitBranch } from "./useGitBranch";
import { useSystemInfo } from "./useSystemInfo";

const ShellInput = lazy(() => import("@/modules/terminal/block/ShellInput"));

export const TOGGLE_BLOCK_INPUT_EVENT = "maurf:toggle-block-input";

type Props = {
  isBlockTab: boolean;
  isTerminalTab: boolean;
  activeLeafId: number | null;
  cwd: string | null;
  home: string | null;
  /** A provider key or local model exists, so "AI" can jump to the panel. */
  hasComposer: boolean;
};

/**
 * The block terminal's shell input, under the editor and panel. The AI
 * composer lives in the AI panel; the Shell | AI toggle jumps to it.
 */
export function WorkspaceInputBar({
  isBlockTab,
  isTerminalTab,
  activeLeafId,
  cwd,
  home,
  hasComposer,
}: Props) {
  const { os, shell } = useSystemInfo();

  const controller = useBlockController(isBlockTab ? activeLeafId : null);
  const blockMode = controller?.blockMode ?? "prompt";

  // Re-resolve the branch chip when a command finishes (covers `git checkout`).
  const [promptNonce, setPromptNonce] = useState(0);
  const prevBlockMode = useRef(blockMode);
  useEffect(() => {
    if (prevBlockMode.current !== "prompt" && blockMode === "prompt") {
      setPromptNonce((n) => n + 1);
    }
    prevBlockMode.current = blockMode;
  }, [blockMode]);
  const branch = useGitBranch(isTerminalTab ? cwd : null, promptNonce);

  const showToggle = isBlockTab && hasComposer;
  const switchMode = (next: "shell" | "ai") => {
    if (next === "ai") useChatStore.getState().focusInput(null);
    else if (activeLeafId != null)
      requestAnimationFrame(() => focusLeafInput(activeLeafId));
  };

  const switchModeRef = useRef(switchMode);
  switchModeRef.current = switchMode;
  useEffect(() => {
    if (!showToggle) return;
    const onToggle = () => switchModeRef.current("ai");
    window.addEventListener(TOGGLE_BLOCK_INPUT_EVENT, onToggle);
    return () => window.removeEventListener(TOGGLE_BLOCK_INPUT_EVENT, onToggle);
  }, [showToggle]);

  if (!isBlockTab) return null;

  const terminalChips = isTerminalTab ? (
    <>
      {os && <Chip tone="neutral" iconNode={<OsIcon os={os} />} title={os} />}
      {cwd && (
        <Chip tone="blue" icon={Folder01Icon} title={cwd}>
          {homeRelativePath(cwd, home)}
        </Chip>
      )}
      {branch && (
        <Chip tone="violet" icon={GitBranchIcon} title={`Branch: ${branch}`}>
          {branch}
        </Chip>
      )}
      {shell && (
        <Chip tone="emerald" icon={CommandLineIcon}>
          {shell}
        </Chip>
      )}
    </>
  ) : null;

  return (
    <div
      data-ai-input-bar
      className="shrink-0 border-t border-border/60 bg-foreground/[0.02] px-3 py-2"
    >
      <div className="flex flex-col gap-2 rounded-lg px-1 py-1">
        <div className="flex flex-wrap items-center gap-1.5">{terminalChips}</div>
        <div className="flex items-end gap-2.5">
          <div className="relative min-w-0 flex-1">
            {controller && activeLeafId != null ? (
              blockMode === "plain" ? (
                <button
                  type="button"
                  className="text-sm text-muted-foreground hover:text-foreground"
                  onClick={() => focusLeafInput(activeLeafId)}
                >
                  Type directly in the terminal
                </button>
              ) : (
                <Suspense fallback={null}>
                  <ShellInput
                    leafId={activeLeafId}
                    mode={blockMode}
                    focused
                    onSubmit={controller.submitCommand}
                    onInterrupt={controller.interrupt}
                    getCwd={controller.getCwd}
                  />
                </Suspense>
              )
            ) : null}
          </div>
          {showToggle && (
            <div className="shrink-0 pb-px">
              <ModeToggle mode="shell" onChange={switchMode} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ModeToggle({
  mode,
  onChange,
}: {
  mode: "shell" | "ai";
  onChange: (next: "shell" | "ai") => void;
}) {
  return (
    <div className="relative grid shrink-0 grid-cols-2 rounded-md p-0.5 text-[10.5px] ring-1 ring-inset ring-border/35">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-[4px] bg-accent/60 transition-transform duration-200 ease-out"
        style={{
          transform: mode === "ai" ? "translateX(100%)" : "translateX(0)",
        }}
      />
      <SegButton
        active={mode === "shell"}
        icon={TerminalIcon}
        label="Shell"
        onClick={() => onChange("shell")}
      />
      <SegButton
        active={mode === "ai"}
        icon={AiContentGenerator02Icon}
        label="AI"
        onClick={() => onChange("ai")}
      />
    </div>
  );
}

function SegButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: typeof AiContentGenerator02Icon;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "relative z-10 flex items-center justify-center gap-1 rounded-[4px] px-2 py-[2.5px] font-medium transition-colors",
        active
          ? "text-foreground/90"
          : "text-muted-foreground/70 hover:text-foreground",
      )}
    >
      <HugeiconsIcon icon={icon} size={11} strokeWidth={1.75} />
      {label}
    </button>
  );
}
