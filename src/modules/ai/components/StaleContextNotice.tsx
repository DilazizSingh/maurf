import { Refresh01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { isStale, useContextFreshness } from "../lib/contextFreshness";

/** Files attached earlier in this chat that changed since; they are re-sent with the next message. */
export function StaleContextNotice({ sessionId }: { sessionId: string }) {
  const sent = useContextFreshness((s) => s.sent[sessionId]);
  const current = useContextFreshness((s) => s.current);
  const stale = (sent ?? []).filter((f) => isStale(current, f.path, f.hash));
  if (stale.length === 0) return null;
  const names = stale.map((f) => f.name).join(", ");
  return (
    <div
      role="status"
      title={names}
      className="maurf-pill-in flex items-center gap-1.5 px-0.5 text-[11px] leading-snug text-muted-foreground"
    >
      <HugeiconsIcon icon={Refresh01Icon} size={11} strokeWidth={1.9} className="shrink-0 text-warning" />
      <span className="min-w-0 truncate">
        {stale.length === 1 ? names : `${stale.length} attached files`} changed since attached · the current
        version goes with your next message
      </span>
    </div>
  );
}
