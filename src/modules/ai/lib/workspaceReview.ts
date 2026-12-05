import { toast } from "sonner";
import { useBoardStore } from "../store/boardStore";
import { native, type WorkspaceFileReview } from "./native";

/**
 * Imported by the main window (diff-tab routing): keep it free of the AI
 * runtime, so the AI SDK stays out of the startup bundle.
 *
 * Reviewing an agent workspace against the project, one file per AI diff tab
 * (the same Accept / Reject / Accept all tabs as agent edits). Diff tabs of a
 * workspace carry the approval id `ws:<workspace>:<path>`; the app routes those
 * here instead of to a chat approval.
 */

type DiffOpener = (input: {
  path: string;
  originalContent: string;
  proposedContent: string;
  approvalId: string;
  isNewFile: boolean;
}) => number | null;

let opener: DiffOpener | null = null;
export function setWorkspaceDiffOpener(fn: DiffOpener | null): void {
  opener = fn;
}

const PREFIX = "ws:";
const pending = new Map<string, { ws: string; file: WorkspaceFileReview }>();

export function isWorkspaceDiff(approvalId: string): boolean {
  return approvalId.startsWith(PREFIX);
}

/** Deleted files close their tab after Accept; the rest become the file's tab. */
export function isDeletion(approvalId: string): boolean {
  return pending.get(approvalId)?.file.kind === "deleted";
}

function mark(ws: string, rel: string, state: "pending" | "accepted" | "rejected") {
  const cur = useBoardStore.getState().reviews[ws];
  useBoardStore.getState().setReview(ws, { files: { ...cur?.files, [rel]: state } });
}

async function apply(ws: string, f: WorkspaceFileReview): Promise<void> {
  await native.workspaceApply(ws, f.rel, f.conflict && !f.binary ? f.proposed : null, f.expect);
  mark(ws, f.rel, "accepted");
}

/** Opens every changed file of the workspace as a diff tab. */
export async function openWorkspaceReview(ws: string): Promise<void> {
  let files: WorkspaceFileReview[];
  try {
    files = await native.workspaceReview(ws);
  } catch (e) {
    toast.error("Could not open the review", { description: String(e) });
    return;
  }
  if (files.length === 0) {
    toast("This agent changed no files.");
    return;
  }
  const states = useBoardStore.getState().reviews[ws]?.files ?? {};
  useBoardStore.getState().setReview(ws, {
    conflicts: files.filter((f) => f.conflict).length,
    files: Object.fromEntries(files.map((f) => [f.rel, states[f.rel] ?? "pending"])),
  });
  let opened = 0;
  for (const f of files) {
    if (states[f.rel] && states[f.rel] !== "pending") continue;
    const approvalId = `${PREFIX}${ws}:${f.rel}`;
    pending.set(approvalId, { ws, file: f });
    opener?.({
      path: f.path,
      originalContent: f.original,
      proposedContent: f.binary ? "(binary file: Accept copies the agent's version)" : f.proposed,
      approvalId,
      isNewFile: f.kind === "added",
    });
    opened++;
  }
  const conflicts = files.filter((f) => f.conflict).length;
  if (conflicts)
    toast.warning(`${conflicts} file${conflicts === 1 ? "" : "s"} also changed in your project`, {
      description: "Shown merged. Overlapping edits are marked <<<<<<< project / >>>>>>> agent; nothing is overwritten until you accept.",
    });
  if (opened === 0) toast("Every file of this workspace is already reviewed.");
}

/** Accept from a diff tab. False keeps the tab open (the apply was refused). */
export async function acceptWorkspaceDiff(approvalId: string): Promise<boolean> {
  const item = pending.get(approvalId);
  if (!item) return false;
  try {
    await apply(item.ws, item.file);
    pending.delete(approvalId);
    return true;
  } catch (e) {
    toast.error(`Not applied: ${item.file.rel}`, { description: String(e) });
    return false;
  }
}

export function rejectWorkspaceDiff(approvalId: string): void {
  const item = pending.get(approvalId);
  if (!item) return;
  pending.delete(approvalId);
  mark(item.ws, item.file.rel, "rejected");
}

/**
 * Merge: applies every file that does not conflict, and opens the
 * conflicting ones for review. Returns how many were applied.
 */
export async function mergeWorkspace(ws: string): Promise<number> {
  let files: WorkspaceFileReview[];
  try {
    files = await native.workspaceReview(ws);
  } catch (e) {
    toast.error("Could not merge", { description: String(e) });
    return 0;
  }
  const states = useBoardStore.getState().reviews[ws]?.files ?? {};
  let applied = 0;
  const failed: string[] = [];
  for (const f of files) {
    if (f.conflict || (states[f.rel] && states[f.rel] !== "pending")) continue;
    try {
      await apply(ws, f);
      applied++;
    } catch {
      failed.push(f.rel);
    }
  }
  const conflicts = files.filter((f) => f.conflict && (states[f.rel] ?? "pending") === "pending");
  useBoardStore.getState().setReview(ws, { conflicts: conflicts.length });
  if (conflicts.length) {
    await openWorkspaceReview(ws);
  }
  toast(`Merged ${applied} file${applied === 1 ? "" : "s"}`, {
    description: [
      conflicts.length ? `${conflicts.length} conflicting file${conflicts.length === 1 ? "" : "s"} opened for review.` : "",
      failed.length ? `Not applied: ${failed.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ") || undefined,
  });
  return applied;
}

/**
 * Removes the workspace folder (and its branch unless kept). Its chat keeps
 * pointing at the removed copy, so it can never fall back to the project.
 */
export async function cleanUpWorkspace(ws: string, keepBranch: boolean): Promise<void> {
  try {
    await native.workspaceDiscard(ws, keepBranch);
    for (const id of [...pending.keys()]) if (pending.get(id)?.ws === ws) pending.delete(id);
    useBoardStore.getState().setReview(ws, { closed: true });
  } catch (e) {
    toast.error("Clean-up was not complete", { description: String(e) });
  }
}
