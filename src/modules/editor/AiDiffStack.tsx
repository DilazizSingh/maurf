import type { AiDiffTab, Tab } from "@/modules/tabs";
import { AiDiffPane } from "./AiDiffPane";

type Props = {
  tabs: Tab[];
  activeId: number;
  /** One id for Accept; every pending diff in the space, in tab order, for Accept all. */
  onAccept: (approvalIds: string[]) => void;
  onReject: (approvalId: string) => void;
};

export function AiDiffStack({ tabs, activeId, onAccept, onReject }: Props) {
  const active = tabs.find(
    (t): t is AiDiffTab => t.kind === "ai-diff" && t.id === activeId,
  );
  if (!active) return null;
  const pending = tabs.filter(
    (t): t is AiDiffTab =>
      t.kind === "ai-diff" &&
      t.status === "pending" &&
      t.spaceId === active.spaceId,
  );
  return (
    <div className="h-full w-full">
      <AiDiffPane
        key={active.id}
        path={active.path}
        originalContent={active.originalContent}
        proposedContent={active.proposedContent}
        status={active.status}
        isNewFile={active.isNewFile}
        pendingCount={pending.length}
        onAccept={() => onAccept([active.approvalId])}
        onAcceptAll={() => onAccept(pending.map((t) => t.approvalId))}
        onReject={() => onReject(active.approvalId)}
      />
    </div>
  );
}
