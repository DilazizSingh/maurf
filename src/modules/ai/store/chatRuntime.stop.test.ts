import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  chat: null as unknown,
  patch: vi.fn(),
}));
vi.mock("./chatStore", () => ({
  chats: new Map(),
  getChat: () => h.chat,
  getActiveProviderKey: () => null,
  seedMessages: new Map(),
  touchChat: () => {},
  useChatStore: { getState: () => ({ patchAgentMeta: h.patch }) },
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: { getState: () => ({}) },
}));
vi.mock("./agentsStore", () => ({
  useAgentsStore: { getState: () => ({}) },
}));
vi.mock("../lib/transport", () => ({
  createContextAwareTransport: () => ({}),
}));

import { stopRun } from "./chatRuntime";

it("Stop closes calls paused on approval, then stops the stream", async () => {
  const calls: string[] = [];
  const chat = {
    messages: [
      {
        role: "assistant",
        parts: [
          {
            type: "tool-write_file",
            toolCallId: "a",
            state: "approval-requested",
            input: {},
            approval: { id: "x" },
          },
          {
            type: "tool-bash_run",
            toolCallId: "b",
            state: "approval-responded",
            input: {},
            approval: { id: "y", approved: true },
          },
          {
            type: "tool-read_file",
            toolCallId: "c",
            state: "output-available",
            input: {},
            output: {},
          },
        ],
      },
    ],
    addToolOutput: vi.fn(async (o: { toolCallId: string }) => {
      calls.push(o.toolCallId);
    }),
    stop: vi.fn(async () => {
      calls.push("stop");
    }),
  };
  h.chat = chat;

  await stopRun("s1");

  // Finished calls are left alone; open ones get a result before the stop.
  expect(calls).toEqual(["a", "b", "stop"]);
  expect(chat.addToolOutput).toHaveBeenCalledWith(
    expect.objectContaining({ tool: "write_file", state: "output-error" }),
  );
  expect(h.patch).toHaveBeenCalledWith({ lastOutcome: "stopped" });
});
