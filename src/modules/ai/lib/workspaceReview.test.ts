import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFileReview } from "./native";

const rust = vi.hoisted(() => ({
  files: [] as unknown[],
  workspaceReview: vi.fn(),
  workspaceApply: vi.fn(),
}));
vi.mock("./native", () => ({ native: rust }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn() }) }));

import { useBoardStore } from "../store/boardStore";
import {
  acceptReviewFile,
  acceptWorkspaceDiffs,
  closeReview,
  loadReview,
  mergeWorkspace,
  rejectReviewFile,
  setReviewedListener,
  setWorkspaceTabs,
} from "./workspaceReview";

const file = (rel: string, f: Partial<WorkspaceFileReview> = {}) =>
  ({ rel, path: `/p/${rel}`, kind: "modified", conflict: false, binary: false, original: "a", proposed: "b", expect: "h", ...f }) as WorkspaceFileReview;

const tabs = { openDiff: vi.fn(() => 1), settleDiff: vi.fn((): number | null => null), openFile: vi.fn() };
const reviewed = vi.fn();
const states = () => useBoardStore.getState().reviews.w.files;

beforeEach(() => {
  vi.clearAllMocks();
  rust.files = [file("clean.ts"), file("both.ts", { conflict: true, proposed: "<<<<<<<" }), file("gone.ts", { kind: "deleted" })];
  // What is applied is no longer a difference.
  rust.workspaceReview.mockImplementation(async () => rust.files);
  rust.workspaceApply.mockImplementation(async (_ws: string, rel: string) => {
    rust.files = (rust.files as WorkspaceFileReview[]).filter((f) => f.rel !== rel);
    return `/p/${rel}`;
  });
  useBoardStore.setState({ reviews: {} });
  setWorkspaceTabs(tabs);
  setReviewedListener(reviewed);
});

describe("reviewing agents' work", () => {
  it("Merge accepts what is clean and opens conflicts for the user", async () => {
    await mergeWorkspace("w");
    expect(states()).toEqual({ "both.ts": "pending", "clean.ts": "accepted", "gone.ts": "accepted" });
    expect(tabs.openDiff).toHaveBeenCalledTimes(1);
    expect(tabs.openDiff).toHaveBeenCalledWith(expect.objectContaining({ path: "/p/both.ts", approvalId: "ws:w:both.ts" }));
    // Accepted files stay open in the editor; a deleted one has no tab.
    expect(tabs.openFile.mock.calls).toEqual([["/p/clean.ts"]]);
    expect(reviewed).not.toHaveBeenCalled();

    await acceptReviewFile("w", "both.ts");
    expect(rust.workspaceApply).toHaveBeenLastCalledWith("w", "both.ts", "<<<<<<<", "h");
    expect(reviewed).toHaveBeenCalledExactlyOnceWith("w");
  });

  it("the editor's Accept all leaves conflicts, too", async () => {
    await loadReview("w");
    await acceptWorkspaceDiffs(["ws:w:clean.ts", "ws:w:both.ts"]);
    expect(states()).toMatchObject({ "both.ts": "pending", "clean.ts": "accepted" });
    await acceptWorkspaceDiffs(["ws:w:both.ts"]);
    expect(states()["both.ts"]).toBe("accepted");
  });

  it("keeps a file pending when it changed in the project meanwhile", async () => {
    await loadReview("w");
    rust.workspaceApply.mockRejectedValueOnce("changed since");
    await acceptReviewFile("w", "clean.ts");
    expect(states()["clean.ts"]).toBe("pending");
    expect(rust.workspaceReview).toHaveBeenCalledTimes(2);
  });

  it("never writes a file that was rejected or whose copy is gone", async () => {
    await loadReview("w");
    rejectReviewFile("w", "clean.ts");
    await acceptReviewFile("w", "clean.ts");
    closeReview("w");
    await acceptReviewFile("w", "both.ts");
    expect(rust.workspaceApply).not.toHaveBeenCalled();
    expect(tabs.settleDiff).toHaveBeenCalledWith("ws:w:both.ts", false);
  });
});
