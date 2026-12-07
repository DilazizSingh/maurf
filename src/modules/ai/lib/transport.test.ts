import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import type { ProviderKeys } from "./keyring";
import type { ToolContext } from "../tools/tools";

const { native, runAgentStream, currentWorkspaceEnv } = vi.hoisted(() => ({
  currentWorkspaceEnv: vi.fn(() => ({ kind: "local" })),
  native: {
    canonicalize: vi.fn(),
    readProjectMemory: vi.fn(),
    readFile: vi.fn(),
  },
  runAgentStream: vi.fn(),
}));
vi.mock("@/modules/workspace", () => ({ currentWorkspaceEnv }));
vi.mock("./native", () => ({ native }));
vi.mock("./agent", () => ({ runAgentStream }));
import { createContextAwareTransport } from "./transport";

async function send(root: string) {
  await createContextAwareTransport({
    getKeys: () => ({}) as ProviderKeys,
    toolContext: {} as ToolContext,
    getModelId: () => "test",
    getCustomInstructions: () => "",
    getAgentPersona: () => null,
    getLive: () => ({
      cwd: root,
      workspaceRoot: root,
      terminalPrivate: false,
      activeFile: null,
    }),
  }).sendMessages({ messages: [] });
  return runAgentStream.mock.calls[runAgentStream.mock.calls.length - 1]?.[0]
    .projectMemory;
}

describe("automatic project memory", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    currentWorkspaceEnv.mockReturnValue({ kind: "local" });
    runAgentStream.mockResolvedValue({ toUIMessageStream: () => null });
    native.readFile.mockResolvedValue({
      kind: "text",
      content: "SYNTHETIC_SECRET_FIXTURE",
    });
  });

  it("never sends a memory symlink's protected target to the model", async () => {
    native.canonicalize.mockResolvedValue("/repo-secret/.env");
    expect(await send("/repo-secret")).toBeNull();
    expect(native.readProjectMemory).not.toHaveBeenCalled();
    expect(native.readFile).not.toHaveBeenCalled();
  });

  it("omits memory rejected by the native project boundary", async () => {
    native.canonicalize.mockResolvedValue("/outside/instructions.md");
    native.readProjectMemory.mockRejectedValue(new Error("outside project"));
    expect(await send("/repo-escape")).toBeNull();
  });

  it("passes ordinary memory bytes and rechecks the next turn", async () => {
    native.canonicalize.mockResolvedValue("/repo-normal/MAURF.md");
    native.readProjectMemory.mockResolvedValue("project instructions");
    expect(await send("/repo-normal")).toBe("project instructions");
    expect(native.readProjectMemory).toHaveBeenCalledWith(
      "/repo-normal",
      "/repo-normal/MAURF.md",
      { kind: "local" },
    );
    native.canonicalize.mockResolvedValue("/repo-normal/.env");
    expect(await send("/repo-normal")).toBeNull();
  });

  it("fails closed if canonicalization fails", async () => {
    native.canonicalize.mockRejectedValue(new Error("unavailable"));
    expect(await send("/repo-missing")).toBeNull();
    expect(native.readProjectMemory).not.toHaveBeenCalled();
  });
});

it("keeps the captured workspace when it changes during canonicalization", async () => {
  vi.resetAllMocks();
  runAgentStream.mockResolvedValue({ toUIMessageStream: () => null });
  currentWorkspaceEnv.mockReturnValue({ kind: "local" });
  native.canonicalize.mockImplementation(async () => {
    currentWorkspaceEnv.mockReturnValue({ kind: "wsl" });
    return "/repo-switch/MAURF.md";
  });
  native.readProjectMemory.mockResolvedValue("original workspace");
  expect(await send("/repo-switch")).toBe("original workspace");
  expect(native.readProjectMemory).toHaveBeenLastCalledWith(
    "/repo-switch",
    "/repo-switch/MAURF.md",
    { kind: "local" },
  );
});

describe("model stamps", () => {
  const stamp = (id: string) => ({ id, label: id.toUpperCase(), provider: "openai" as const });
  async function run(messages: UIMessage[], modelId: string) {
    runAgentStream.mockResolvedValue({
      toUIMessageStream: ({ messageMetadata }: { messageMetadata: (o: unknown) => unknown }) =>
        new ReadableStream({
          start(c) {
            c.enqueue({ type: "start", messageMetadata: messageMetadata({ part: { type: "start" } }) });
            c.enqueue({ type: "start-step", messageMetadata: messageMetadata({ part: { type: "start-step" } }) });
            c.close();
          },
        }),
    });
    const stream = await createContextAwareTransport({
      getKeys: () => ({}) as ProviderKeys,
      toolContext: {} as ToolContext,
      getModelId: () => modelId,
      describeModel: stamp,
      getCustomInstructions: () => "",
      getAgentPersona: () => null,
      getLive: () => ({ cwd: null, workspaceRoot: null, terminalPrivate: false, activeFile: null }),
    }).sendMessages({ messages });
    const chunks: unknown[] = [];
    for await (const chunk of stream as unknown as AsyncIterable<unknown>) chunks.push(chunk);
    return chunks;
  }
  const prompt: UIMessage = { id: "1", role: "user", parts: [] };
  const paused: UIMessage = { id: "2", role: "assistant", metadata: { model: stamp("a") }, parts: [] };

  it("saves the model with a new reply", async () => {
    expect(await run([prompt], "a")).toEqual([
      { type: "start", messageMetadata: { model: stamp("a") } },
      { type: "start-step" },
    ]);
  });

  it("marks where another model carries a paused reply on", async () => {
    expect(await run([prompt, paused], "b")).toEqual([
      { type: "start" },
      { type: "data-model", data: stamp("b") },
      { type: "start-step" },
    ]);
    expect(await run([prompt, paused], "a")).toEqual([{ type: "start" }, { type: "start-step" }]);
  });

  it("marks the step where Auto's next model takes over", async () => {
    let modelId = "a";
    runAgentStream.mockImplementation(async ({ nextModel }) => ({
      toUIMessageStream: () =>
        new ReadableStream({
          async start(c) {
            c.enqueue({ type: "start-step" });
            expect(await nextModel(1)).toMatchObject({ modelId: "b" });
            c.enqueue({ type: "start-step" });
            expect(await nextModel(2)).toBeNull();
            c.enqueue({ type: "start-step" });
            c.close();
          },
        }),
    }));
    const stream = await createContextAwareTransport({
      getKeys: () => ({}) as ProviderKeys,
      toolContext: {} as ToolContext,
      getModelId: () => modelId,
      describeModel: stamp,
      onNextStep: async () => {
        const changed = modelId === "a";
        modelId = "b";
        return changed;
      },
      getCustomInstructions: () => "",
      getAgentPersona: () => null,
      getLive: () => ({ cwd: null, workspaceRoot: null, terminalPrivate: false, activeFile: null }),
    }).sendMessages({ messages: [prompt] });
    const chunks: { type: string }[] = [];
    for await (const chunk of stream as unknown as AsyncIterable<{ type: string }>) chunks.push(chunk);
    expect(chunks.map((c) => c.type)).toEqual(["start-step", "data-model", "start-step", "start-step"]);
  });
});
