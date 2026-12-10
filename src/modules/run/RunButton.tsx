import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useEmbeddedStore } from "@/modules/embedded/store";
import { useShortcutHint } from "@/modules/shortcuts/lib/useShortcutLabel";
import {
  ArrowDown01Icon,
  PlayIcon,
  Settings02Icon,
  StopIcon,
  TerminalIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import { runHiddenFor } from "./hidden";
import { configureRunCommands, useRunStore } from "./store";

const buttonClass =
  "grid size-6.5 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function extension(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : name;
}

/**
 * Run (or Stop) and its menu, at the right end of the editor tab strip, for
 * the editor file shown there.
 */
export function RunButton({ path }: { path: string | null }) {
  const check = useRunStore((s) => (s.path === path ? s.check : null));
  const running = useRunStore((s) => s.running);
  const argsOpen = useRunStore((s) => path !== null && s.argsFor === path);
  const project = useEmbeddedStore((s) => s.project);
  const runHint = useShortcutHint("run.file");
  const openArgsAfterMenu = useRef(false);

  useEffect(() => {
    useRunStore.getState().refresh(path);
  }, [path]);

  if (!path || runHiddenFor(path, project)) return null;
  const store = useRunStore.getState();
  // Until the check answers, look runnable: Run checks again anyway.
  const runnable = check?.runnable ?? true;
  const label = check?.browser ? "Open in Browser" : "Run File";

  return (
    <Popover
      open={argsOpen}
      onOpenChange={(open) => {
        if (!open) store.closeArgs();
      }}
    >
      <PopoverAnchor asChild>
        <div className="flex shrink-0 items-center">
          {running ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="Stop"
                  onClick={() => store.stop()}
                  className={cn(
                    buttonClass,
                    "text-destructive hover:text-destructive",
                  )}
                >
                  <HugeiconsIcon icon={StopIcon} size={15} strokeWidth={1.9} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Stop {running.label}
              </TooltipContent>
            </Tooltip>
          ) : runnable ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={label}
                  onClick={() => void store.runFile(path)}
                  className={cn(buttonClass, "text-foreground/80")}
                >
                  <HugeiconsIcon icon={PlayIcon} size={15} strokeWidth={1.9} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {/* Says where it runs, apart from the firmware toolbar's Upload to board. */}
                {check?.browser ? label : "Run on this computer"}
                {runHint ? (
                  <span className="ml-1.5 text-muted-foreground">
                    {runHint}
                  </span>
                ) : null}
              </TooltipContent>
            </Tooltip>
          ) : (
            <HoverCard openDelay={150} closeDelay={150}>
              <HoverCardTrigger asChild>
                <button
                  type="button"
                  aria-label="Run File (no run command)"
                  aria-disabled
                  className={cn(
                    buttonClass,
                    "cursor-default opacity-45 hover:bg-transparent hover:text-muted-foreground",
                  )}
                >
                  <HugeiconsIcon icon={PlayIcon} size={15} strokeWidth={1.9} />
                </button>
              </HoverCardTrigger>
              <HoverCardContent
                side="bottom"
                align="end"
                className="w-64 p-3 text-[12px]"
              >
                <p className="text-foreground">
                  No run command for {extension(path)} files.
                </p>
                <button
                  type="button"
                  onClick={configureRunCommands}
                  className="mt-1.5 cursor-pointer text-primary underline-offset-2 hover:underline"
                >
                  Configure Run Commands
                </button>
              </HoverCardContent>
            </HoverCard>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Run options"
                className={cn(buttonClass, "w-4")}
              >
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  size={12}
                  strokeWidth={2}
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-auto min-w-60 rounded-2xl p-1"
              onCloseAutoFocus={(event) => {
                if (!openArgsAfterMenu.current) return;
                event.preventDefault();
                openArgsAfterMenu.current = false;
                requestAnimationFrame(() => store.openArgs(path));
              }}
            >
              <DropdownMenuItem
                className="gap-2 rounded-xl px-2.5 py-1.5 text-xs"
                disabled={!runnable}
                onSelect={() => void store.runFile(path)}
              >
                <HugeiconsIcon icon={PlayIcon} size={14} strokeWidth={1.75} />
                <span className="flex-1">{label}</span>
                <span className="text-muted-foreground">{runHint}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                className="gap-2 rounded-xl px-2.5 py-1.5 text-xs"
                disabled={!runnable || check?.browser}
                onSelect={() => {
                  openArgsAfterMenu.current = true;
                }}
              >
                <HugeiconsIcon icon={PlayIcon} size={14} strokeWidth={1.75} />
                <span className="flex-1">Run File with Arguments…</span>
              </DropdownMenuItem>
              {check?.project ? (
                <DropdownMenuItem
                  className="gap-2 rounded-xl px-2.5 py-1.5 text-xs"
                  onSelect={() => void store.runProject()}
                >
                  <HugeiconsIcon
                    icon={TerminalIcon}
                    size={14}
                    strokeWidth={1.75}
                  />
                  <span className="flex-1">Run Project</span>
                  <span className="max-w-40 truncate font-mono text-[11px] text-muted-foreground">
                    {check.project}
                  </span>
                </DropdownMenuItem>
              ) : null}
              {running ? (
                <DropdownMenuItem
                  className="gap-2 rounded-xl px-2.5 py-1.5 text-xs"
                  variant="destructive"
                  onSelect={() => store.stop()}
                >
                  <HugeiconsIcon icon={StopIcon} size={14} strokeWidth={1.75} />
                  <span className="flex-1">Stop</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="gap-2 rounded-xl px-2.5 py-1.5 text-xs"
                onSelect={configureRunCommands}
              >
                <HugeiconsIcon
                  icon={Settings02Icon}
                  size={14}
                  strokeWidth={1.75}
                />
                <span className="flex-1">Configure Run Commands</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="end"
        className="w-80 rounded-2xl p-2.5"
        // Opened from a menu or the palette, whose closing hands focus back.
        onFocusOutside={(e) => e.preventDefault()}
      >
        {argsOpen ? (
          <ArgsField path={path} initial={check?.args ?? ""} />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** Run File with Arguments: arguments typed in place, remembered per file. */
function ArgsField({ path, initial }: { path: string; initial: string }) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const store = useRunStore.getState();
        store.closeArgs();
        void store.runFile(path, value);
      }}
    >
      <label
        htmlFor="maurf-run-args"
        className="text-[11px] text-muted-foreground"
      >
        Arguments for <span className="text-foreground">{basename(path)}</span>
      </label>
      <div className="flex items-center gap-1.5">
        <Input
          id="maurf-run-args"
          ref={input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          placeholder="--verbose input.txt"
          className="h-7 flex-1 font-mono text-[12px]"
        />
        <Button type="submit" size="sm" className="h-7 px-3 text-[12px]">
          Run
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Remembered for this file.
      </p>
    </form>
  );
}
