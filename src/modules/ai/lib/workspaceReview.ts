import { toast } from "sonner";
import { useBoardStore } from "../store/boardStore";
import { native, type WorkspaceFileReview } from "./native";

/**
 * Imported by the main window (diff-tab routing): keep it free of the AI
 * runtime, so the AI SDK stays out of the startup bundle.
 *
 * Reviewing an agent workspace against the project, in the plan board's list of
 * changes or one file per AI diff tab (the same Accept / Reject / Accept all
 * tabs as agent edits); both lead here. Diff tabs of a workspace carry the
 * approval id `ws:<workspace>:<path>`; the app routes those here instead of to
 * a chat approval.
 */

/** The editor's tabs, as a review uses them. */
type Tabs = {
  openDiff: (input: {
    path: string;
    originalContent: string;
    proposedContent: string;
    approvalId: string;
    isNewFile: boolean;
  }) => number | null;
  /** Turns an open diff tab into the file's tab, or closes it. Null: there is none. */
  settleDiff: (approvalId: string, accepted: boolean) => number | null;
  /** Opens the file's tab without going to it. */
  openFile: (path: string) => void;
};

let tabs: Tabs | null = null;
export function setWorkspaceTabs(t: Tabs | null): void {
  tabs = t;
}

/** Called once every file of a workspace is accepted or rejected. */
let onReviewed: (ws: string) => void = () => {};
export function setReviewedListener(fn: (ws: string) => void): void {
  onReviewed = fn;
}

/** Accepted files get a tab; after this many, only those that had one. */
const MAX_NEW_TABS = 12;

const PREFIX = "ws:";
const idOf = (ws: string, rel: string) => `${PREFIX}${ws}:${rel}`;

export function isWorkspaceDiff(approvalId: string): boolean {
  return approvalId.startsWith(PREFIX);
}

const reviewOf = (ws: string) => useBoardStore.getState().reviews[ws];

/** The file a diff tab is about, while it waits for the user's decision. */
function undecided(approvalId: string): { ws: string; file: WorkspaceFileReview } | null {
  const rest = approvalId.slice(PREFIX.length);
  const ws = rest.slice(0, rest.indexOf(":"));
  const file = reviewOf(ws)?.list.find((f) => idOf(ws, f.rel) === approvalId);
  return file && reviewOf(ws)?.files[file.rel] === "pending" ? { ws, file } : null;
}

const pendingFiles = (ws: string) => {
  const r = reviewOf(ws);
  return r?.list.filter((f) => r.files[f.rel] === "pending") ?? [];
};

function mark(ws: string, rel: string, state: "accepted" | "rejected") {
  useBoardStore.getState().setReview(ws, { files: { ...reviewOf(ws)?.files, [rel]: state } });
  if (pendingFiles(ws).length === 0) onReviewed(ws);
}

/** Writes a file into the project and leaves it open in the editor. */
async function apply(ws: string, f: WorkspaceFileReview, newTab: boolean): Promise<void> {
  await native.workspaceApply(ws, f.rel, f.conflict && !f.binary ? f.proposed : null, f.expect);
  const gone = f.kind === "deleted";
  if (tabs?.settleDiff(idOf(ws, f.rel), !gone) == null && newTab && !gone && !f.binary) tabs?.openFile(f.path);
  mark(ws, f.rel, "accepted");
}

/** Reads what a workspace would change in the project now. Decisions stay. */
export async function loadReview(ws: string): Promise<WorkspaceFileReview[] | null> {
  try {
    const list = await native.workspaceReview(ws);
    const states = reviewOf(ws)?.files ?? {};
    const files = Object.fromEntries(list.map((f) => [f.rel, states[f.rel] ?? ("pending" as const)]));
    // Accepted files are no longer a difference to the project, but stay listed.
    const accepted = reviewOf(ws)?.list.filter((f) => states[f.rel] === "accepted" && !files[f.rel]) ?? [];
    useBoardStore.getState().setReview(ws, {
      list: [...accepted, ...list].sort((a, b) => a.rel.localeCompare(b.rel)),
      conflicts: list.filter((f) => f.conflict).length,
      files: { ...Object.fromEntries(accepted.map((f) => [f.rel, "accepted" as const])), ...files },
    });
    return list;
  } catch (e) {
    toast.error("Could not open the review", { description: String(e) });
    return null;
  }
}

/** Opens one file of a loaded review as a diff tab. */
export function openReviewFile(ws: string, f: WorkspaceFileReview): void {
  tabs?.openDiff({
    path: f.path,
    originalContent: f.original,
    proposedContent: f.binary ? "(binary file: Accept copies the agent's version)" : f.proposed,
    approvalId: idOf(ws, f.rel),
    isNewFile: f.kind === "added",
  });
}

/** Opens every changed file of the workspace as a diff tab. */
export async function openWorkspaceReview(ws: string): Promise<void> {
  const files = await loadReview(ws);
  if (!files) return;
  if (files.length === 0) {
    toast("There is nothing left to review: the project has these changes.");
    return;
  }
  const open = pendingFiles(ws);
  for (const f of open) openReviewFile(ws, f);
  const conflicts = open.filter((f) => f.conflict).length;
  if (conflicts)
    toast.warning(`${conflicts} file${conflicts === 1 ? " needs" : "s need"} a closer look`, {
      description:
        "Changed by several agents, or in your project too. Shown merged; overlapping edits are marked <<<<<<< and >>>>>>>. Nothing is overwritten until you accept.",
    });
  if (open.length === 0) toast("Every file of this workspace is already reviewed.");
}

/** Accept, from a diff tab or the list. False: the file was not applied. */
export async function acceptWorkspaceDiff(approvalId: string): Promise<boolean> {
  const item = undecided(approvalId);
  if (!item) return false;
  try {
    await apply(item.ws, item.file, true);
    return true;
  } catch (e) {
    toast.error(`Not applied: ${item.file.rel}`, { description: String(e) });
    // Shows what is there now.
    await loadReview(item.ws);
    return false;
  }
}

/** Accept all in the editor: files with conflicts are only accepted one by one. */
export async function acceptWorkspaceDiffs(approvalIds: string[]): Promise<void> {
  const left = approvalIds.length > 1 ? approvalIds.filter((id) => undecided(id)?.file.conflict) : [];
  for (const id of approvalIds) if (!left.includes(id)) await acceptWorkspaceDiff(id);
  if (left.length)
    toast.warning(`${left.length} file${left.length === 1 ? " has" : "s have"} conflicts`, {
      description: "Look at each of them and accept it on its own.",
    });
}

export function rejectWorkspaceDiff(approvalId: string): void {
  const item = undecided(approvalId);
  if (!item) return;
  tabs?.settleDiff(approvalId, false);
  mark(item.ws, item.file.rel, "rejected");
}

/** Takes a rejection back while the workspace is still there. */
export function reconsiderReviewFile(ws: string, rel: string): void {
  useBoardStore.getState().setReview(ws, { files: { ...reviewOf(ws)?.files, [rel]: "pending" } });
}

export const acceptReviewFile = (ws: string, rel: string) => acceptWorkspaceDiff(idOf(ws, rel));
export const rejectReviewFile = (ws: string, rel: string) => rejectWorkspaceDiff(idOf(ws, rel));

/**
 * Accept all: applies every file that has no conflict. The others wait for the
 * user's own look at them. Returns how many were applied.
 */
export async function acceptAllFiles(ws: string): Promise<number> {
  if (!(await loadReview(ws))) return 0;
  const clean = pendingFiles(ws).filter((f) => !f.conflict);
  const failed: string[] = [];
  let applied = 0;
  for (const f of clean) {
    try {
      await apply(ws, f, applied < MAX_NEW_TABS);
      applied++;
    } catch {
      failed.push(f.rel);
    }
  }
  const left = pendingFiles(ws).filter((f) => f.conflict).length;
  if (failed.length) await loadReview(ws);
  toast(`Accepted ${applied} file${applied === 1 ? "" : "s"}`, {
    description:
      [
        left ? `${left} with overlapping changes ${left === 1 ? "needs" : "need"} your review.` : "",
        failed.length ? `Not applied: ${failed.join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join(" ") || undefined,
  });
  return applied;
}

/** Merge: accepts all, and opens the conflicting files as diff tabs. */
export async function mergeWorkspace(ws: string): Promise<number> {
  const applied = await acceptAllFiles(ws);
  for (const f of pendingFiles(ws)) openReviewFile(ws, f);
  return applied;
}

/** A removed workspace: what is left of its review goes too. */
export function closeReview(ws: string): void {
  for (const f of pendingFiles(ws)) tabs?.settleDiff(idOf(ws, f.rel), false);
  useBoardStore.getState().setReview(ws, { closed: true, list: [] });
}

/**
 * Removes the workspace folder (and its branch unless kept). Its chat keeps
 * pointing at the removed copy, so it can never fall back to the project.
 */
export async function cleanUpWorkspace(ws: string, keepBranch: boolean): Promise<void> {
  try {
    await native.workspaceDiscard(ws, keepBranch);
    closeReview(ws);
  } catch (e) {
    toast.error("Clean-up was not complete", { description: String(e) });
  }
}

/** Removes every copy of an ended plan, and their branches. */
export async function cleanUpPlan(session: string): Promise<void> {
  try {
    for (const ws of await native.workspaceDiscardPlan(session)) closeReview(ws);
  } catch (e) {
    toast.error("Clean-up was not complete", { description: String(e) });
  }
}
