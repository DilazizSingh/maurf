import { describe, expect, it } from "vitest";
import { COLUMN_OF, chatStatus, subtaskLabel, subtaskStatus } from "./status";

describe("Mission Control status", () => {
  it("reads a running agent from its chat's task", () => {
    expect(
      subtaskStatus({ state: "running" }, { state: "awaiting-approval" }),
    ).toBe("approval");
    expect(subtaskStatus({ state: "running" }, { state: "paused" })).toBe(
      "paused",
    );
    expect(subtaskStatus({ state: "running" }, { state: "tool" })).toBe(
      "working",
    );
    expect(subtaskStatus({ state: "running" }, undefined)).toBe("working");
  });

  it("reads a settled one from the plan, whatever its old task says", () => {
    expect(
      subtaskStatus({ state: "done" }, { state: "awaiting-approval" }),
    ).toBe("done");
    expect(subtaskStatus({ state: "cancelled" }, undefined)).toBe("failed");
    expect(subtaskStatus({ state: "proposed" }, undefined)).toBe("idle");
    expect(subtaskLabel({ state: "cancelled" }, "failed")).toBe("Stopped");
    expect(subtaskLabel({ state: "skipped" }, "done")).toBe("Skipped");
    expect(subtaskLabel({ state: "running" }, "approval")).toBe(
      "Waiting for approval",
    );
  });

  it("puts every subtask state in one of the five columns", () => {
    expect(new Set(Object.values(COLUMN_OF))).toEqual(
      new Set(["queued", "running", "blocked", "done", "failed"]),
    );
    expect(COLUMN_OF.skipped).toBe("done");
  });

  it("lets a finished orchestrator wait for the user", () => {
    expect(chatStatus({ state: "done" })).toBe("idle");
    expect(chatStatus({ state: "thinking" })).toBe("working");
    expect(chatStatus(undefined)).toBe("idle");
  });
});

describe("agent activity rows", () => {
  it("keeps only the newest rows and says how many are hidden", async () => {
    const { toRows } = await import("./rows");
    const messages = Array.from({ length: 5 }, (_, i) => ({
      id: `m${i}`,
      role: i === 0 ? "user" : "assistant",
      parts: [
        { type: "text", text: `step ${i}` },
        { type: "text", text: "  " },
        {
          type: "tool-bash_run",
          toolCallId: `t${i}`,
          state: "output-available",
          input: {},
          output: "ok",
        },
      ],
    })) as unknown as Parameters<typeof toRows>[0];
    const all = toRows(messages);
    expect(all.hidden).toBe(0);
    expect(all.rows.map((r) => r.kind).slice(0, 3)).toEqual([
      "prompt",
      "tool",
      "text",
    ]);
    const capped = toRows(messages, 4);
    expect(capped.hidden).toBe(6);
    expect(capped.rows[capped.rows.length - 1]).toMatchObject({
      kind: "tool",
      name: "bash_run",
    });
  });
});

describe("batched store updates", () => {
  it("turns a burst of changes into one render, and none after unmount", async () => {
    const { vi } = await import("vitest");
    const { batched } = await import("./useBatched");
    vi.useFakeTimers();
    let change = () => {};
    const flush = vi.fn();
    const stop = batched(
      (fn) => {
        change = fn;
        return () => {};
      },
      flush,
      100,
    );
    for (let i = 0; i < 50; i++) change();
    vi.advanceTimersByTime(100);
    expect(flush).toHaveBeenCalledTimes(1);
    change();
    stop();
    vi.advanceTimersByTime(100);
    expect(flush).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
