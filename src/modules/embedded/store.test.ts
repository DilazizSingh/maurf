import { beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  open: vi.fn(),
  project: vi.fn(),
  onProject: vi.fn(async () => () => {}),
  onTarget: vi.fn(async () => () => {}),
  onMode: vi.fn(async () => () => {}),
  mode: vi.fn(async (on?: boolean) => on ?? true),
}));
vi.mock("./native", () => ({ embedded: native }));

const sketch = {
  kind: "arduino" as const,
  root: "C:/Blink",
  sketch: "C:/Blink/Blink.ino",
  sketchYaml: false,
};

beforeEach(() => {
  vi.useFakeTimers();
  native.open.mockReset();
});

it("retries once when the folder is not authorized yet", async () => {
  const { useEmbeddedStore } = await import("./store");
  native.open
    .mockRejectedValueOnce("AI path is outside the authorized workspace")
    .mockResolvedValueOnce(sketch);
  useEmbeddedStore.getState().setRoot("C:/Blink");
  await vi.advanceTimersByTimeAsync(0);
  expect(useEmbeddedStore.getState().project).toBeNull();
  await vi.advanceTimersByTimeAsync(2500);
  expect(native.open).toHaveBeenCalledTimes(2);
  expect(useEmbeddedStore.getState().project).toEqual(sketch);
});

it("ignores an older folder's answer", async () => {
  const { useEmbeddedStore } = await import("./store");
  let finishOld: (v: unknown) => void = () => {};
  native.open
    .mockReturnValueOnce(new Promise((r) => (finishOld = r)))
    .mockResolvedValueOnce(null);
  useEmbeddedStore.getState().setRoot("C:/Blink");
  useEmbeddedStore.getState().setRoot("C:/web");
  await vi.advanceTimersByTimeAsync(0);
  finishOld(sketch);
  await vi.advanceTimersByTimeAsync(5000);
  expect(useEmbeddedStore.getState().project).toBeNull();
  expect(native.open).toHaveBeenCalledTimes(2);
});

it("reads the folder's embedded mode once it is open, and sets it in Rust", async () => {
  const { useEmbeddedStore } = await import("./store");
  native.open.mockResolvedValueOnce(sketch);
  native.mode.mockClear();
  useEmbeddedStore.getState().setRoot("C:/Blink");
  await vi.advanceTimersByTimeAsync(0);
  expect(native.mode).toHaveBeenCalledWith();
  expect(useEmbeddedStore.getState().mode).toBe(true);
  useEmbeddedStore.getState().setMode(false);
  expect(useEmbeddedStore.getState().mode).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(native.mode).toHaveBeenLastCalledWith(false);
  expect(useEmbeddedStore.getState().mode).toBe(false);
});
