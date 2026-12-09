import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { ComparePane } from "@/modules/ai/components/ComparePaneLazy";
import { MissionControl } from "@/modules/ai/components/mission/lazy";
import { AiDiffStack, EditorStack, GitDiffStack } from "@/modules/editor";
import { EmbeddedPanel } from "@/modules/embedded";
import { GitHistoryStack } from "@/modules/git-history";
import { MarkdownStack } from "@/modules/markdown";
import { PreviewStack } from "@/modules/preview";
import type { Tab } from "@/modules/tabs";
import type { TabRegion } from "@/modules/tabs/lib/tabRegions";
import { TerminalStack } from "@/modules/terminal";

type TerminalStackProps = ComponentProps<typeof TerminalStack>;
type EditorStackProps = ComponentProps<typeof EditorStack>;
type PreviewStackProps = ComponentProps<typeof PreviewStack>;
type AiDiffStackProps = ComponentProps<typeof AiDiffStack>;
type GitHistoryStackProps = ComponentProps<typeof GitHistoryStack>;

type Props = {
  /** Which tab strip this surface renders: the editor area or the panel. */
  region: TabRegion;
  tabs: Tab[];
  /** The tab this region shows (not necessarily the focused one). */
  activeId: number;
  registerTerminalHandle: TerminalStackProps["registerHandle"];
  onSearchReady: TerminalStackProps["onSearchReady"];
  onCwd: TerminalStackProps["onCwd"];
  onExit: TerminalStackProps["onExit"];
  onFocusLeaf: TerminalStackProps["onFocusLeaf"];
  registerEditorHandle: EditorStackProps["registerHandle"];
  onEditorDirtyChange: EditorStackProps["onDirtyChange"];
  onEditorCloseTab: EditorStackProps["onCloseTab"];
  registerPreviewHandle: PreviewStackProps["registerHandle"];
  onPreviewUrlChange: PreviewStackProps["onUrlChange"];
  onAiDiffAccept: AiDiffStackProps["onAccept"];
  onAiDiffReject: AiDiffStackProps["onReject"];
  onOpenCommitFile: GitHistoryStackProps["onOpenCommitFile"];
  onGitHistorySearchHandle: GitHistoryStackProps["onSearchHandle"];
  onSetMarkdownView: EditorStackProps["onSetMarkdownView"];
  onOpenFile: (path: string, pin?: boolean, fragment?: string) => void;
  pendingMarkdownFragment?: { path: string; fragment: string } | null;
  onConsumePendingMarkdownFragment?: (path: string, fragment: string) => void;
};

const LAYER = "absolute inset-0";

/**
 * Stacks every tab-kind surface of one region absolutely on top of each other
 * and toggles visibility off the region's shown tab, so panes keep their
 * mounted state (terminal buffers, editor scroll, ...) when switching tabs.
 * The terminal region never moves between containers, so terminals are
 * never remounted by layout changes.
 *
 * Layers sit flush inside the workspace pane; only the terminal layer is inset,
 * because the terminal draws glyphs right up to its container edge.
 */
export function WorkspaceSurface({
  region,
  tabs,
  activeId,
  registerTerminalHandle,
  onSearchReady,
  onCwd,
  onExit,
  onFocusLeaf,
  registerEditorHandle,
  onEditorDirtyChange,
  onEditorCloseTab,
  registerPreviewHandle,
  onPreviewUrlChange,
  onAiDiffAccept,
  onAiDiffReject,
  onOpenCommitFile,
  onGitHistorySearchHandle,
  onSetMarkdownView,
  onOpenFile,
  pendingMarkdownFragment,
  onConsumePendingMarkdownFragment,
}: Props) {
  const shown = tabs.find((t) => t.id === activeId);
  const kind = shown?.kind;
  if (region === "terminals") {
    return (
      <div className="relative h-full min-h-0">
        <div
          className={cn(
            LAYER,
            "px-3 pt-2 pb-2",
            kind === "embedded" && "invisible pointer-events-none",
          )}
          aria-hidden={kind === "embedded"}
        >
          <TerminalStack
            tabs={tabs}
            activeId={activeId}
            registerHandle={registerTerminalHandle}
            onSearchReady={onSearchReady}
            onCwd={onCwd}
            onExit={onExit}
            onFocusLeaf={onFocusLeaf}
          />
        </div>
        {shown?.kind === "embedded" ? (
          <div className={LAYER}>
            <EmbeddedPanel view={shown.view} />
          </div>
        ) : null}
      </div>
    );
  }
  const isEditorTab = kind === "editor";
  const isPreviewTab = kind === "preview";
  const isMarkdownTab = kind === "markdown";
  const isAiDiffTab = kind === "ai-diff";
  const isGitDiffTab = kind === "git-diff" || kind === "git-commit-file";
  const isGitHistoryTab = kind === "git-history";

  return (
    <div className="relative h-full min-h-0">
      <div
        className={cn(LAYER, !isEditorTab && "invisible pointer-events-none")}
        aria-hidden={!isEditorTab}
      >
        <EditorStack
          tabs={tabs}
          activeId={activeId}
          registerHandle={registerEditorHandle}
          onDirtyChange={onEditorDirtyChange}
          onCloseTab={onEditorCloseTab}
          onSetMarkdownView={onSetMarkdownView}
        />
      </div>
      <div
        className={cn(LAYER, !isPreviewTab && "invisible pointer-events-none")}
        aria-hidden={!isPreviewTab}
      >
        <PreviewStack
          tabs={tabs}
          activeId={activeId}
          registerHandle={registerPreviewHandle}
          onUrlChange={onPreviewUrlChange}
        />
      </div>
      <div
        className={cn(LAYER, !isMarkdownTab && "invisible pointer-events-none")}
        aria-hidden={!isMarkdownTab}
      >
        <MarkdownStack
          tabs={tabs}
          activeId={activeId}
          onSetMarkdownView={onSetMarkdownView}
          onOpenFile={onOpenFile}
          pendingFragment={pendingMarkdownFragment}
          onConsumePendingFragment={onConsumePendingMarkdownFragment}
        />
      </div>
      <div
        className={cn(LAYER, !isAiDiffTab && "invisible pointer-events-none")}
        aria-hidden={!isAiDiffTab}
      >
        <AiDiffStack
          tabs={tabs}
          activeId={activeId}
          onAccept={onAiDiffAccept}
          onReject={onAiDiffReject}
        />
      </div>
      <div
        className={cn(LAYER, !isGitDiffTab && "invisible pointer-events-none")}
        aria-hidden={!isGitDiffTab}
      >
        <GitDiffStack tabs={tabs} activeId={activeId} />
      </div>
      <div
        className={cn(
          LAYER,
          !isGitHistoryTab && "invisible pointer-events-none",
        )}
        aria-hidden={!isGitHistoryTab}
      >
        <GitHistoryStack
          tabs={tabs}
          activeId={activeId}
          onOpenCommitFile={onOpenCommitFile}
          onSearchHandle={onGitHistorySearchHandle}
        />
      </div>
      {kind === "compare" ? (
        <div className={LAYER}>
          <ComparePane />
        </div>
      ) : null}
      {kind === "mission" ? (
        <div className={LAYER}>
          <MissionControl />
        </div>
      ) : null}
    </div>
  );
}
