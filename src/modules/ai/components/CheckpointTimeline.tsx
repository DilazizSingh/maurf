import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  type CheckpointChange,
  type CheckpointSummary,
  native,
} from "../lib/native";

const ACTION_LABEL: Record<CheckpointChange["action"], string> = {
  revert: "revert",
  recreate: "bring back",
  delete: "delete",
  unchanged: "unchanged",
  unavailable: "not saved",
};

/** The session's checkpoints, newest first; `refresh` changes whenever one may have been added. */
export function useCheckpoints(sessionId: string, refresh: string): CheckpointSummary[] {
  const [list, setList] = useState<CheckpointSummary[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` is the refetch trigger
  useEffect(() => {
    let cancelled = false;
    native
      .checkpointList(sessionId)
      .then((l) => {
        if (!cancelled) setList([...l].reverse());
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sessionId, refresh]);
  return list;
}

/**
 * Checkpoints as a timeline. Restore first shows exactly which files change
 * and how, then writes them back; open editor tabs reload in place.
 */
export function CheckpointTimeline({
  sessionId,
  checkpoints,
  busy,
  onRestored,
}: {
  sessionId: string;
  checkpoints: CheckpointSummary[];
  /** The task is running: restoring now would race its writes. */
  busy: boolean;
  onRestored: () => void;
}) {
  const [previewing, setPreviewing] = useState<string | null>(null);
  return (
    <ol className="flex max-h-64 flex-col overflow-y-auto px-3 pb-2">
      {checkpoints.map((c, i) => (
        <li key={c.id} className="relative flex flex-col gap-1 pl-4">
          <span
            aria-hidden
            className={cn(
              "absolute left-[3px] top-2 size-1.5 rounded-full",
              i === 0 ? "bg-brand-strong" : "bg-muted-foreground/50",
            )}
          />
          {i < checkpoints.length - 1 ? (
            <span aria-hidden className="absolute bottom-0 left-[5px] top-4 w-px bg-border" />
          ) : null}
          <div className="flex min-w-0 items-center gap-2 py-1">
            <span className="min-w-0 flex-1 truncate text-foreground" title={c.label}>
              {c.label}
            </span>
            <span className="shrink-0 text-[10.5px] text-muted-foreground" title={new Date(c.created_ms).toLocaleString()}>
              {timeAgo(c.created_ms)} · {c.paths.length} file{c.paths.length === 1 ? "" : "s"}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPreviewing(previewing === c.id ? null : c.id)}
              title={busy ? "Stop or pause the task before restoring" : "Restore files to how they were before this point"}
              className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              Restore
            </button>
          </div>
          {previewing === c.id ? (
            <RestorePreview
              sessionId={sessionId}
              checkpoint={c}
              onClose={() => setPreviewing(null)}
              onRestored={() => {
                setPreviewing(null);
                onRestored();
              }}
            />
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function RestorePreview({
  sessionId,
  checkpoint,
  onClose,
  onRestored,
}: {
  sessionId: string;
  checkpoint: CheckpointSummary;
  onClose: () => void;
  onRestored: () => void;
}) {
  const [changes, setChanges] = useState<CheckpointChange[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` is the refetch trigger
  useEffect(() => {
    let cancelled = false;
    native
      .checkpointPreview(sessionId, checkpoint.id)
      .then((c) => !cancelled && setChanges(c))
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
    };
  }, [sessionId, checkpoint.id]);

  const effective = (changes ?? []).filter(
    (c) => c.action !== "unchanged",
  );
  const applicable = effective.filter((c) => c.action !== "unavailable");

  const apply = async () => {
    setApplying(true);
    try {
      const r = await native.checkpointRestore(sessionId, checkpoint.id);
      const n = r.written.length + r.deleted.length;
      if (r.failed.length > 0) {
        toast.error(`Restored ${n} file${n === 1 ? "" : "s"}, ${r.failed.length} failed`, {
          description: r.failed.map(([p, e]) => `${basename(p)}: ${e}`).join("\n"),
        });
      } else {
        toast.success(`Restored ${n} file${n === 1 ? "" : "s"}`, {
          description: "The files as they were before the restore are kept as a new checkpoint.",
        });
      }
      onRestored();
    } catch (e) {
      setError(String(e));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="mb-1.5 rounded-md border border-border/60 bg-card px-2 py-1.5">
      {error ? (
        <div className="text-[11px] text-destructive">{error}</div>
      ) : changes === null ? (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Spinner className="size-3" /> Checking what would change…
        </div>
      ) : effective.length === 0 ? (
        <div className="text-muted-foreground">Nothing to restore: the files already match this point.</div>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {effective.map((c) => (
            <li key={c.path} className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px]" title={c.path}>
              <span
                className={cn(
                  "shrink-0 rounded px-1 font-sans text-[9.5px] font-medium uppercase tracking-wide",
                  c.action === "delete"
                    ? "bg-destructive/10 text-destructive"
                    : c.action === "unavailable"
                      ? "bg-muted text-muted-foreground"
                      : "bg-brand-strong/10 text-brand-strong",
                )}
              >
                {ACTION_LABEL[c.action]}
              </span>
              <span className="truncate text-foreground">{basename(c.path)}</span>
              {c.added + c.removed > 0 ? (
                <span className="ml-auto shrink-0 tabular-nums">
                  <span className="text-success">+{c.added}</span>{" "}
                  <span className="text-destructive">−{c.removed}</span>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1.5 flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={onClose}
          className="rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          Cancel
        </button>
        {applicable.length > 0 ? (
          <button
            type="button"
            disabled={applying}
            onClick={() => void apply()}
            className="rounded bg-primary px-2 py-0.5 text-[10.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {applying ? "Restoring…" : `Restore ${applicable.length} file${applicable.length === 1 ? "" : "s"}`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}
