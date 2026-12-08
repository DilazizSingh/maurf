import { memo, useState } from "react";
import type { Board, Subtask } from "../../lib/native";
import {
  acceptAllFiles,
  cleanUpWorkspace,
  mergeWorkspace,
  openWorkspaceReview,
} from "../../lib/workspaceReview";
import { useBoardStore } from "../../store/boardStore";
import { orSay, Result, Verified } from "../PlanBoard";
import { PlanChanges } from "../PlanChanges";
import { LinkButton } from "../PlanDraft";
import { Empty, SECTION, useAgentName } from "./shared";

/** The agents' work: the combined result with a decision per file, and each agent's copy. */
export const Review = memo(function Review({ board }: { board: Board }) {
  if (board.shared)
    return (
      <Empty title="Nothing to merge">
        The agents worked in the project itself ({board.shared}), so their
        changes are there already.
      </Empty>
    );
  const agents = board.subtasks.filter(
    (s) => s.workspace && s.files.length && s.state !== "running",
  );
  if (!board.merge && agents.length === 0)
    return (
      <Empty title="No changes to review yet">
        Each agent's changes show here when it finishes; the combined result
        once every agent is through.
      </Empty>
    );
  const ws = board.merge?.workspace;
  return (
    <div className="flex flex-col gap-4">
      <Verified board={board} />
      <Result
        board={board}
        review={() => ws && void orSay(openWorkspaceReview(ws))}
      />
      {agents.length ? (
        <section
          aria-labelledby="mc-by-agent"
          className="flex flex-col gap-1.5"
        >
          <h4 id="mc-by-agent" className={SECTION}>
            By agent
          </h4>
          <ul className="flex flex-col divide-y divide-border/70 rounded-lg border border-border/70 bg-card">
            {agents.map((s) => (
              <AgentRow
                key={s.id}
                s={s}
                over={board.state === "done" || board.state === "cancelled"}
              />
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="mc-files" className="flex flex-col gap-1.5">
        <h4 id="mc-files" className={SECTION}>
          Files
        </h4>
        <PlanChanges key={board.created_ms} board={board} />
      </section>
    </div>
  );
});

/** One agent's copy, as a whole: accept or merge it into the project, or reject it. */
function AgentRow({ s, over }: { s: Subtask; over: boolean }) {
  const name = useAgentName(s.role);
  const ws = s.workspace as string;
  const review = useBoardStore((st) => st.reviews[ws]);
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<unknown>) => () => {
    setBusy(true);
    void orSay(fn()).finally(() => setBusy(false));
  };
  const decided = Object.values(review?.files ?? {});
  const accepted = decided.filter((d) => d === "accepted").length;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[12px]">
      <div className="flex min-w-48 flex-1 flex-col">
        <span className="truncate font-medium text-foreground">
          {name}{" "}
          <span className="font-normal text-muted-foreground">· {s.title}</span>
        </span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {review?.closed
            ? "Copy removed"
            : `${s.files.length} file${s.files.length === 1 ? "" : "s"}${decided.length ? ` · ${accepted} of ${decided.length} accepted` : ""}`}
        </span>
      </div>
      {review?.closed ? null : (
        <div className="flex flex-wrap items-center gap-0.5">
          <LinkButton
            disabled={busy}
            onClick={run(() => openWorkspaceReview(ws))}
          >
            Open diffs
          </LinkButton>
          <span
            title={
              over
                ? undefined
                : "Later agents build on this copy: reject it once the run is over"
            }
          >
            <LinkButton
              disabled={busy || !over}
              onClick={run(() => cleanUpWorkspace(ws, false))}
            >
              Reject
            </LinkButton>
          </span>
          <LinkButton disabled={busy} onClick={run(() => acceptAllFiles(ws))}>
            Accept
          </LinkButton>
          <LinkButton
            strong
            disabled={busy}
            onClick={run(() => mergeWorkspace(ws))}
          >
            Merge
          </LinkButton>
        </div>
      )}
    </li>
  );
}
