import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { WindowControls } from "@/components/WindowControls";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { NotificationBell } from "@/modules/agents";
import { useShortcutLabel } from "@/modules/shortcuts";
import {
  LayoutBottomIcon,
  Search01Icon,
  SidebarLeftIcon,
  SidebarRightIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  SearchInline,
  type SearchInlineHandle,
  type SearchTarget,
} from "./SearchInline";

type IconData = Parameters<typeof HugeiconsIcon>[0]["icon"];

type Props = {
  onToggleSidebar: () => void;
  sidebarOpen: boolean;
  onTogglePanel: () => void;
  panelOpen: boolean;
  onToggleAgentPanel: () => void;
  agentPanelOpen: boolean;
  onOpenCommandPalette: () => void;
  onActivateAgent: (tabId: number, leafId: number) => void;
  onActivateLocalAgent: () => void;
  /** Windows / Linux: logo and File, Edit, View… menus. */
  menuBar?: ReactNode;
  spaceSwitcher: ReactNode;
  /** After the space switcher (Windows: workspace environment). */
  leading?: ReactNode;
  /** Before the notification bell (agent status). */
  trailing?: ReactNode;
  searchTarget: SearchTarget;
  searchRef: RefObject<SearchInlineHandle | null>;
};

const COMPACT_WIDTH = 720;

/**
 * Title bar: space switcher, command center, find-in-tab, agent
 * notifications, layout toggles and settings. Tabs live in the editor area
 * and the terminal panel.
 */
export function Header({
  onToggleSidebar,
  sidebarOpen,
  onTogglePanel,
  panelOpen,
  onToggleAgentPanel,
  agentPanelOpen,
  onOpenCommandPalette,
  onActivateAgent,
  onActivateLocalAgent,
  menuBar,
  spaceSwitcher,
  leading,
  trailing,
  searchTarget,
  searchRef,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const paletteKeys = useShortcutLabel("commandPalette.open");

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setCompact(w < COMPACT_WIDTH);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      ref={rootRef}
      data-tauri-drag-region
      className={cn(
        "relative flex h-10 shrink-0 items-center gap-1 select-none",
        IS_MAC ? "pr-2 pl-20" : "pr-0 pl-2",
      )}
      onContextMenu={(e) => {
        // Empty chrome falls through to WebKit Reload, which reloads the
        // webview and pty_close_all's every shell (#1242).
        e.preventDefault();
      }}
    >
      {menuBar}
      {spaceSwitcher}
      {leading}
      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />

      {compact ? null : (
        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label="Open command palette"
          className="absolute top-1.5 left-1/2 flex h-7 w-[min(30rem,40vw)] -translate-x-1/2 cursor-pointer items-center gap-2 rounded-md border border-border/70 bg-foreground/[0.035] pr-1.5 pl-2.5 text-xs text-subtle-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:border-border hover:bg-foreground/[0.06] hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HugeiconsIcon icon={Search01Icon} size={14} strokeWidth={1.75} />
          <span className="flex-1 truncate text-left">
            Search files, commands and agents
          </span>
          {paletteKeys ? (
            <kbd className="rounded border border-border bg-raised px-1.5 font-sans text-2xs text-muted-foreground">
              {paletteKeys}
            </kbd>
          ) : null}
        </button>
      )}

      {/* Find-in-tab stays an icon until used; the command center is the main search. */}
      <SearchInline ref={searchRef} target={searchTarget} compact />

      {trailing}
      <NotificationBell
        onActivate={onActivateAgent}
        onActivateLocal={onActivateLocalAgent}
      />
      <span className="mx-1 h-4 w-px shrink-0 bg-border" />
      <ChromeButton
        label="Toggle sidebar"
        icon={SidebarLeftIcon}
        pressed={sidebarOpen}
        onClick={onToggleSidebar}
      />
      <ChromeButton
        label="Toggle panel"
        icon={LayoutBottomIcon}
        pressed={panelOpen}
        onClick={onTogglePanel}
      />
      <ChromeButton
        label="Toggle agent panel"
        icon={SidebarRightIcon}
        pressed={agentPanelOpen}
        onClick={onToggleAgentPanel}
      />

      {USE_CUSTOM_WINDOW_CONTROLS && (
        <>
          <span className="ml-1 h-5 w-px shrink-0 bg-border/60" />
          <WindowControls />
        </>
      )}
    </div>
  );
}

function ChromeButton({
  label,
  icon,
  pressed,
  onClick,
}: {
  label: string;
  icon: IconData;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          className={cn(
            "grid size-7 shrink-0 cursor-pointer place-items-center rounded-md outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
            pressed
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <HugeiconsIcon icon={icon} size={16} strokeWidth={1.75} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
