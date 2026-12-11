import { beforeEach, expect, it, vi } from "vitest";
import type { Outcome, Ports } from "./native";

const api = vi.hoisted(() => ({
  ports: null as ((p: Ports) => void) | null,
  setChoice: vi.fn(async (board: string | null, port: string | null) => ({
    board,
    port,
    recentBoards: board ? [board] : [],
  })),
  run: vi.fn(),
}));

vi.mock("./native", async (original) => ({
  ...(await original<typeof import("./native")>()),
  embedded: {
    onPorts: async (cb: (p: Ports) => void) => {
      api.ports = cb;
      return () => {};
    },
    onJob: async () => () => {},
    onProject: async () => () => {},
    onTarget: async () => () => {},
    onMode: async () => () => {},
    focus: async () => null,
    onOutput: async () => () => {},
    choice: async () => ({
      board: "arduino:avr:uno",
      port: null,
      recentBoards: [],
    }),
    ports: async () => ({ ports: [], hint: null }),
    boards: async () => [],
    setChoice: api.setChoice,
    run: api.run,
  },
}));

import { useEmbeddedRun } from "./runStore";

const usb = (address: string) => ({
  address,
  product: null,
  vid: 0x1a86,
  pid: 0x7523,
  usb: true,
  chip: "CH340",
  boards: [],
});
const sketch = {
  project: {
    kind: "arduino" as const,
    root: "C:/Blink",
    sketch: "C:/Blink/Blink.ino",
    sketchYaml: true,
  },
  file: null,
  name: "Blink",
  key: "C:/Blink",
  hint: null,
};

beforeEach(async () => {
  api.setChoice.mockClear();
  useEmbeddedRun.getState().start(sketch);
  await vi.waitFor(() =>
    expect(useEmbeddedRun.getState().board).toBe("arduino:avr:uno"),
  );
});

it("picks the only connected board's port and remembers it, but never overrides a choice", async () => {
  api.ports?.({ ports: [usb("COM5")], hint: null });
  expect(useEmbeddedRun.getState().port).toBe("COM5");
  expect(api.setChoice).toHaveBeenCalledWith("arduino:avr:uno", "COM5");

  // Two boards: the chosen one stays.
  api.ports?.({ ports: [usb("COM5"), usb("COM7")], hint: null });
  expect(useEmbeddedRun.getState().port).toBe("COM5");
  // The chosen board unplugged while another is there: switch to it.
  api.ports?.({ ports: [usb("COM7")], hint: null });
  expect(useEmbeddedRun.getState().port).toBe("COM7");
});

it("runs one job at a time and keeps how it ended", async () => {
  let finish: (o: Outcome) => void = () => {};
  api.run.mockImplementation(() => new Promise<Outcome>((r) => (finish = r)));
  const first = useEmbeddedRun.getState().run("upload");
  expect(useEmbeddedRun.getState().job?.phase).toBe("compile");
  await useEmbeddedRun.getState().run("verify");
  expect(api.run).toHaveBeenCalledTimes(1);

  finish({
    ok: false,
    cancelled: false,
    message: "The port is busy",
    problems: [],
    usage: null,
  });
  await first;
  expect(useEmbeddedRun.getState().job).toBeNull();
  expect(useEmbeddedRun.getState().result?.message).toBe("The port is busy");
});

it("shares one board load when the toolbar and a menu start the same file", async () => {
  const file = {
    project: null,
    file: "C:/fw/main.cpp",
    name: "main.cpp",
    key: "C:/fw/main.cpp",
    hint: null,
  };
  const menu = useEmbeddedRun.getState().start(file);
  const toolbar = useEmbeddedRun.getState().start(file);
  expect(toolbar).toBe(menu);
  await menu;
  expect(useEmbeddedRun.getState().board).toBe("arduino:avr:uno");
});
