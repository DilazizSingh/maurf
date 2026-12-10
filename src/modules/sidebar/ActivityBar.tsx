import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ShortcutId } from "@/modules/shortcuts";
import { useShortcutLabel } from "@/modules/shortcuts";
import {
  AiChat02Icon,
  FlowConnectionIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GitCommitIcon,
  HierarchySquare01Icon,
  LibraryIcon,
  Search01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { SidebarViewId } from "./types";

type IconData = Parameters<typeof HugeiconsIcon>[0]["icon"];

type Props = {
  activeView: SidebarViewId;
  sidebarCollapsed: boolean;
  /** Opens the view, or collapses the sidebar when it is already showing. */
  onSelectView: (view: SidebarViewId) => void;
  onSearchFiles: () => void;
  onOpenGitGraph: () => void;
  agentPanelOpen: boolean;
  onToggleAgents: () => void;
  onOpenSettings: () => void;
  changedCount: number;
  /** Libraries and examples: shown while a sketch or PlatformIO project is open. */
  showFirmware?: boolean;
};

/** The workbench's left edge: one button per sidebar view or tool. */
export function ActivityBar({
  activeView,
  sidebarCollapsed,
  onSelectView,
  onSearchFiles,
  onOpenGitGraph,
  agentPanelOpen,
  onToggleAgents,
  onOpenSettings,
  changedCount,
  showFirmware = false,
}: Props) {
  const showing = (view: SidebarViewId) =>
    !sidebarCollapsed && activeView === view;
  return (
    <nav
      aria-label="Activity bar"
      className="flex w-12 shrink-0 flex-col items-center gap-1 pt-1 pb-1"
    >
      <ActivityButton
        label="Files"
        icon={FolderTreeIcon}
        shortcut="explorer.focus"
        active={showing("explorer")}
        onClick={() => onSelectView("explorer")}
      />
      <ActivityButton
        label="Search files"
        icon={Search01Icon}
        shortcut="explorer.search"
        onClick={onSearchFiles}
      />
      <ActivityButton
        label="Source control"
        icon={GitBranchIcon}
        shortcut="pane.source"
        active={showing("source-control")}
        onClick={() => onSelectView("source-control")}
        badge={changedCount}
      />
      <ActivityButton
        label="References and imports"
        icon={FlowConnectionIcon}
        active={showing("references")}
        onClick={() => onSelectView("references")}
      />
      <ActivityButton
        label="Project architecture"
        icon={HierarchySquare01Icon}
        active={showing("project")}
        onClick={() => onSelectView("project")}
      />
      {showFirmware || activeView === "firmware" ? (
        <ActivityButton
          label="Libraries and examples"
          icon={LibraryIcon}
          active={showing("firmware")}
          onClick={() => onSelectView("firmware")}
        />
      ) : null}
      <ActivityButton
        label="Git graph"
        icon={GitCommitIcon}
        onClick={onOpenGitGraph}
      />
      <ActivityButton
        label="AI panel"
        icon={AiChat02Icon}
        shortcut="ai.toggle"
        active={agentPanelOpen}
        onClick={onToggleAgents}
      />
      <span className="flex-1" />
      <ActivityButton
        label="Settings"
        icon={Settings01Icon}
        shortcut="settings.open"
        onClick={onOpenSettings}
      />
    </nav>
  );
}

function ActivityButton({
  label,
  icon,
  shortcut,
  active = false,
  badge = 0,
  onClick,
}: {
  label: string;
  icon: IconData;
  shortcut?: ShortcutId;
  active?: boolean;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={badge > 0 ? `${label}, ${badge} changes` : label}
          aria-pressed={active}
          onClick={onClick}
          className={cn(
            "relative grid size-9 cursor-pointer place-items-center rounded-lg outline-none transition-colors duration-[var(--dur-fast)]",
            "focus-visible:ring-2 focus-visible:ring-ring",
            active
              ? "bg-brand-strong/15 text-brand-strong"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <HugeiconsIcon icon={icon} size={20} strokeWidth={1.75} />
          {badge > 0 ? (
            <span className="absolute top-0.5 right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-hover px-1 text-2xs font-semibold tabular-nums text-foreground ring-2 ring-frame">
              {badge > 99 ? "99+" : badge}
            </span>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">
        <TooltipLabel label={label} shortcut={shortcut} />
      </TooltipContent>
    </Tooltip>
  );
}

function TooltipLabel({
  label,
  shortcut,
}: {
  label: string;
  shortcut?: ShortcutId;
}) {
  return shortcut ? (
    <ShortcutTooltip label={label} id={shortcut} />
  ) : (
    <span>{label}</span>
  );
}

function ShortcutTooltip({ label, id }: { label: string; id: ShortcutId }) {
  const keys = useShortcutLabel(id);
  return (
    <span className="flex items-center gap-2">
      {label}
      {keys ? <span className="opacity-70">{keys}</span> : null}
    </span>
  );
}
