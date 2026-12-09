import type { ComponentProps, ReactNode } from "react";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { TabBar, type Tab } from "@/modules/tabs";
import { regionGapToSpaceGap } from "@/modules/tabs/lib/tabRegions";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowExpandIcon,
  ArrowShrinkIcon,
  LayoutBottomIcon,
  LayoutTwoColumnIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { useWorkbenchRegions } from "../hooks/useWorkbenchRegions";
import { PANEL_MIN_HEIGHT } from "../hooks/useWorkbenchRegions";
import { WorkspaceSurface } from "./WorkspaceSurface";

type TabBarProps = ComponentProps<typeof TabBar>;
type SurfaceProps = Omit<
  ComponentProps<typeof WorkspaceSurface>,
  "region" | "tabs" | "activeId"
>;
type Regions = ReturnType<typeof useWorkbenchRegions>;

type Props = {
  tabs: Tab[];
  spaceTabs: Tab[];
  activeId: number;
  regions: Regions;
  onSelect: (id: number) => void;
  /** Tab strip actions shared by both regions; onReorder takes a space gap. */
  tabBar: Omit<
    TabBarProps,
    "tabs" | "activeId" | "onSelect" | "compact" | "otherTabCount"
  >;
  surface: SurfaceProps;
  onSplitRight: () => void;
  onSplitDown: () => void;
  /** Rendered under both regions (block shell input, AI composer). */
  footer: ReactNode;
  /** Shown in the editor area while no document tab is open. */
  welcome: ReactNode;
  /** Right end of the editor tab strip (language server, diagnostics). */
  docStripEnd?: ReactNode;
  /** A slim bar above the editor tab strip (firmware board, port, build). */
  docToolbar?: ReactNode;
  /** Terminal panel header, before its actions (cwd, private pill). */
  termStripEnd?: ReactNode;
  compact: boolean;
};

/**
 * Editor area above, terminal panel below. Each region is its own pane with
 * its own tab strip; both stay mounted, so collapsing or resizing a region
 * never remounts a terminal or an editor.
 */
export function CenterArea({
  tabs,
  spaceTabs,
  activeId,
  regions,
  onSelect,
  tabBar,
  surface,
  onSplitRight,
  onSplitDown,
  footer,
  welcome,
  docStripEnd,
  docToolbar,
  termStripEnd,
  compact,
}: Props) {
  const {
    docTabs,
    termTabs,
    docId,
    termId,
    activeRegion,
    editorRef,
    panelRef,
    initial,
    panelMaximized,
    togglePanel,
    toggleMaximizePanel,
    onLayoutChanged,
  } = regions;

  const strip = (regionTabs: Tab[], shown: number | null, others: number) => (
    <TabBar
      {...tabBar}
      tabs={regionTabs}
      activeId={shown ?? -1}
      onSelect={onSelect}
      compact={compact}
      otherTabCount={others}
      onReorder={(fromId, gap) =>
        tabBar.onReorder(fromId, regionGapToSpaceGap(spaceTabs, regionTabs, gap))
      }
    />
  );
  // Working in a region makes its tab the focused one (shortcuts, status
  // bar, search and the AI context all follow activeId).
  const focusRegion = (id: number | null) => () => {
    if (id !== null && id !== activeId) onSelect(id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ResizablePanelGroup
        orientation="vertical"
        className="min-h-0 flex-1"
        onLayoutChanged={(_, { isUserInteraction }) =>
          onLayoutChanged(isUserInteraction)
        }
      >
        <ResizablePanel
          id="editor"
          panelRef={editorRef}
          defaultSize={initial.editor}
          minSize={`${PANEL_MIN_HEIGHT}px`}
          collapsible
          collapsedSize={0}
        >
          <section
            aria-label="Editor"
            className="h-full min-h-0 p-1"
            onPointerDownCapture={focusRegion(docId)}
            onFocusCapture={focusRegion(docId)}
          >
            <div
              className={cn(
                "maurf-pane flex h-full min-h-0 flex-col",
                activeRegion === "documents" && "maurf-pane-focused",
              )}
            >
              {docToolbar}
              <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-1.5">
                <div className="min-w-0 flex-1">
                  {strip(docTabs, docId, termTabs.length)}
                </div>
                <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                  {docStripEnd}
                </div>
              </div>
              <div className="relative min-h-0 flex-1">
                <WorkspaceSurface
                  {...surface}
                  region="documents"
                  tabs={tabs}
                  activeId={docId ?? -1}
                />
                {docTabs.length === 0 ? welcome : null}
              </div>
            </div>
          </section>
        </ResizablePanel>
        <ResizableHandle className="aria-[orientation=horizontal]:h-0 aria-[orientation=horizontal]:after:inset-x-1 aria-[orientation=horizontal]:after:h-0.5 aria-[orientation=horizontal]:after:w-auto after:rounded-full after:transition-colors after:duration-[var(--dur-fast)] data-[separator=hover]:after:bg-border data-[separator=active]:after:bg-ring/60" />
        <ResizablePanel
          id="panel"
          panelRef={panelRef}
          defaultSize={initial.panel}
          minSize={`${PANEL_MIN_HEIGHT}px`}
          collapsible
          collapsedSize={0}
        >
          <section
            aria-label="Terminal panel"
            className="h-full min-h-0 p-1"
            onPointerDownCapture={focusRegion(termId)}
            onFocusCapture={focusRegion(termId)}
          >
            <div
              className={cn(
                "maurf-pane flex h-full min-h-0 flex-col",
                activeRegion === "terminals" && "maurf-pane-focused",
              )}
            >
              <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/70 pr-1 pl-1.5">
                <div className="min-w-0 flex-1">
                  {strip(termTabs, termId, docTabs.length)}
                </div>
                <div className="flex min-w-0 shrink items-center gap-1.5 text-[11px]">
                  {termStripEnd}
                </div>
                <PanelAction
                  label="New terminal"
                  icon={Add01Icon}
                  onClick={tabBar.onNew}
                />
                <PanelAction
                  label="Split pane right"
                  icon={LayoutTwoColumnIcon}
                  onClick={onSplitRight}
                />
                <PanelAction
                  label="Split pane down"
                  icon={LayoutBottomIcon}
                  onClick={onSplitDown}
                />
                <PanelAction
                  label={panelMaximized ? "Restore panel" : "Maximize panel"}
                  icon={panelMaximized ? ArrowShrinkIcon : ArrowExpandIcon}
                  onClick={toggleMaximizePanel}
                />
                <PanelAction
                  label="Hide panel"
                  icon={ArrowDown01Icon}
                  onClick={togglePanel}
                />
              </div>
              <div className="relative min-h-0 flex-1">
                <WorkspaceSurface
                  {...surface}
                  region="terminals"
                  tabs={tabs}
                  activeId={termId ?? -1}
                />
              </div>
            </div>
          </section>
        </ResizablePanel>
      </ResizablePanelGroup>
      {footer}
    </div>
  );
}

function PanelAction({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: Parameters<typeof HugeiconsIcon>[0]["icon"];
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HugeiconsIcon icon={icon} size={15} strokeWidth={1.75} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
