import { beforeEach, expect, it, vi } from "vitest";
import type { SerialBatch } from "./native";

const api = vi.hoisted(() => ({
  batch: null as ((b: SerialBatch) => void) | null,
  write: vi.fn(async (_data: string) => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => null }));
vi.mock("./native", async (original) => ({
  ...(await original<typeof import("./native")>()),
  embedded: {
    onSerial: async (cb: (b: SerialBatch) => void) => {
      api.batch = cb;
      return () => {};
    },
    onSerialState: async () => () => {},
    onSerialCrash: async () => () => {},
    serialSettings: async () => ({
      baud: 9600,
      ending: "\r\n",
      timestamps: false,
      hex: false,
      dtr: true,
      rts: true,
      window: 10,
    }),
    serialSnapshot: async () => ({
      lines: [],
      partial: null,
      crashes: [],
      samples: [],
    }),
    serialStatus: async () => ({
      port: "COM3",
      baud: 9600,
      link: "connected",
      error: null,
    }),
    setSerialSettings: async () => {},
    serialWrite: api.write,
  },
}));

import { crashText, monitorItems } from "./SerialMonitor";
import { MAX_LINES, plot, useSerial } from "./serialStore";

const project = {
  kind: "arduino" as const,
  root: "C:/Blink",
  sketch: "C:/Blink/Blink.ino",
  sketchYaml: true,
};

beforeEach(async () => {
  useSerial.getState().start(project.root);
  await vi.waitFor(() =>
    expect(useSerial.getState().status.link).toBe("connected"),
  );
});

it("keeps up with a flood: bounded lines, batched updates, plot data", async () => {
  let seq = 0;
  const renders = vi.fn();
  const stop = useSerial.subscribe(renders);
  for (let b = 0; b < 300; b++)
    api.batch?.({
      lines: Array.from({ length: 100 }, () => ({
        seq: seq++,
        t: 1000 + seq,
        text: `${seq},${seq % 7}`,
      })),
      partial: { seq, t: 0, text: "Enter SSID: " },
      skipped: 3,
      samples: [{ t: 1000 + seq, values: [["Value 1", seq]] }],
    });
  await vi.waitFor(() =>
    expect(useSerial.getState().lines.length).toBe(MAX_LINES),
  );
  stop();
  const s = useSerial.getState();
  expect(s.lines[s.lines.length - 1]?.seq).toBe(seq - 1);
  expect(s.partial?.text).toBe("Enter SSID: ");
  expect(s.skipped).toBe(900);
  expect(plot.series[0].v.length).toBe(300);
  // 300 events, one store update.
  expect(renders.mock.calls.length).toBeLessThan(5);
});

it("sends with the line ending and remembers what was sent", async () => {
  const { send } = useSerial.getState();
  await send("help");
  await send("status");
  await send("help");
  expect(api.write).toHaveBeenLastCalledWith("help\r\n");
  expect(useSerial.getState().history).toEqual(["status", "help"]);
});

it("shows a decoded crash under its line and the line still arriving last", () => {
  const line = (seq: number) => ({ seq, t: 0, text: `l${seq}` });
  const items = monitorItems([line(1), line(2)], line(3), {
    1: { after: 1, frames: [], note: "stale" },
  });
  expect(items.map((i) => i.key)).toEqual(["l1", "c1", "l2", "partial"]);
});

it("a crash for the chat is the lines up to it, then its frames", () => {
  const line = (seq: number) => ({ seq, t: 0, text: `l${seq}` });
  const text = crashText(
    {
      after: 2,
      note: null,
      frames: [
        { address: "0x400d1234", function: "loop()", file: "a.ino", line: 9, inlined: false },
        { address: "0x400d2000", function: null, file: null, line: null, inlined: false },
      ],
    },
    [line(1), line(2), line(3)],
  );
  expect(text.split("\n")).toEqual([
    "l1",
    "l2",
    "--- Decoded crash ---",
    "0x400d1234: loop() at a.ino:9",
    "0x400d2000: ??",
  ]);
});
