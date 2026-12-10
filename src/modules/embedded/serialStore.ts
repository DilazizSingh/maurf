import { save } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";
import {
  embedded,
  errorText,
  type SerialBatch,
  type SerialCrash,
  type SerialLine,
  type SerialSettings,
  type SerialStatus,
} from "./native";
import { addSamples, clearPlot, createPlot } from "./plot";
import { useEmbeddedRun } from "./runStore";

/** Lines kept in the view; Save log writes the longer log Rust keeps. */
export const MAX_LINES = 5000;
const MAX_HISTORY = 50;
/** Incoming lines are applied at most this often, so a flood never blocks typing. */
const FLUSH_MS = 50;
/**
 * In a flood every apply lays out all visible rows again (~45 ms for garbage
 * from a wrong baud rate), so lines are applied less often then.
 */
const FLOOD_FLUSH_MS = 200;
const FLOOD_LINES = 20;

export const BAUD_RATES = [
  300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400,
  250000, 460800, 500000, 921600, 1000000, 2000000,
];
export const LINE_ENDINGS = [
  { label: "None", value: "" },
  { label: "NL", value: "\n" },
  { label: "CR", value: "\r" },
  { label: "NL+CR", value: "\r\n" },
];
export const PLOT_WINDOWS = [5, 10, 30, 60, 300];
export const DEFAULT_SETTINGS: SerialSettings = {
  baud: 115200,
  ending: "\n",
  timestamps: false,
  hex: false,
  dtr: true,
  rts: true,
  window: 10,
};

/** The plotter's points: outside React, read by its canvas on each frame. */
export const plot = createPlot();

type State = {
  root: string | null;
  status: SerialStatus;
  lines: SerialLine[];
  partial: SerialLine | null;
  /** Lines the monitor skipped because they came too fast. */
  skipped: number;
  /** Decoded crashes by the line they follow. */
  crashes: Record<number, SerialCrash>;
  settings: SerialSettings;
  /** Sent messages, newest last; memory only, as they may hold passwords. */
  history: string[];
  /** Bumped when plot data changes. */
  plotVersion: number;
  plotHidden: string[];
  /** The last action's error or result, shown in the monitor. */
  notice: string | null;
  /** Bumped when the lines are replaced rather than added to (Clear, Hex, another project). */
  epoch: number;

  /** Follows the toolbar target's settings key ("" with no target: the monitor still works). */
  start: (key: string) => void;
  connect: () => Promise<void>;
  disconnect: () => void;
  send: (text: string) => Promise<void>;
  clear: () => void;
  update: (change: Partial<SerialSettings>) => void;
  togglePlotSeries: (label: string) => void;
  saveLog: () => Promise<void>;
  exportCsv: () => Promise<void>;
};

const closed: SerialStatus = {
  port: null,
  baud: null,
  link: "closed",
  error: null,
};

export function keepLast<T>(items: T[], max: number): T[] {
  return items.length > max ? items.slice(items.length - max) : items;
}

let listening = false;
let seq = 0;
let pending: SerialBatch[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flooded = false;
let samplesArrived = false;

export const useSerial = create<State>((set, get) => {
  const flush = () => {
    flushTimer = null;
    const batches = pending;
    pending = [];
    if (batches.length === 0) return;
    let lines = get().lines;
    let skipped = get().skipped;
    let partial = get().partial;
    let added = 0;
    for (const b of batches) {
      lines = lines.concat(b.lines);
      added += b.lines.length + b.skipped;
      skipped += b.skipped;
      partial = b.partial;
    }
    flooded = added > FLOOD_LINES;
    const samples = samplesArrived;
    samplesArrived = false;
    set({
      lines: keepLast(lines, MAX_LINES),
      skipped,
      partial,
      ...(samples ? { plotVersion: get().plotVersion + 1 } : {}),
    });
  };

  const listen = () => {
    if (listening) return;
    listening = true;
    void embedded.onSerial((batch) => {
      // The plot draws from this on its own frames, so it stays live in a flood.
      if (batch.samples.length) {
        addSamples(plot, batch.samples);
        samplesArrived = true;
      }
      pending.push(batch);
      if (!flushTimer)
        flushTimer = setTimeout(flush, flooded ? FLOOD_FLUSH_MS : FLUSH_MS);
    });
    void embedded.onSerialState((status) => set({ status }));
    void embedded.onSerialCrash((crash) =>
      set({ crashes: { ...get().crashes, [crash.after]: crash } }),
    );
  };

  /** Replaces what is shown with Rust's log, in text or hex. */
  const reload = async (hex: boolean) => {
    const snap = await embedded.serialSnapshot(hex);
    pending = [];
    clearPlot(plot);
    addSamples(plot, snap.samples);
    set({
      lines: snap.lines,
      epoch: get().epoch + 1,
      partial: snap.partial,
      skipped: 0,
      crashes: Object.fromEntries(snap.crashes.map((c) => [c.after, c])),
      plotVersion: get().plotVersion + 1,
    });
  };

  return {
    root: null,
    status: closed,
    lines: [],
    partial: null,
    skipped: 0,
    crashes: {},
    settings: DEFAULT_SETTINGS,
    history: [],
    plotVersion: 0,
    plotHidden: [],
    notice: null,
    epoch: 0,

    start: (key) => {
      listen();
      const root = key;
      if (root === get().root) return;
      const mine = ++seq;
      set({ root, notice: null });
      void (async () => {
        try {
          const settings = await embedded.serialSettings();
          if (mine !== seq) return;
          set({ settings });
          await reload(settings.hex);
          set({ status: await embedded.serialStatus() });
        } catch (e) {
          set({ notice: errorText(e) });
        }
      })();
    },

    connect: async () => {
      const port = useEmbeddedRun.getState().port;
      if (!port) {
        set({ notice: "Pick a port in the toolbar first." });
        return;
      }
      const { baud, dtr, rts } = get().settings;
      try {
        set({
          status: await embedded.serialOpen(port, { baud, dtr, rts }),
          notice: null,
        });
      } catch (e) {
        set({ notice: errorText(e) });
      }
    },

    disconnect: () => void embedded.serialClose(),

    send: async (text) => {
      const history = get().history.filter((h) => h !== text);
      set({ history: keepLast([...history, text], MAX_HISTORY) });
      try {
        await embedded.serialWrite(text + get().settings.ending);
      } catch (e) {
        set({ notice: errorText(e) });
      }
    },

    clear: () => {
      void embedded.serialClear();
      pending = pending.map((b) => ({ ...b, lines: [] }));
      set({
        lines: [],
        partial: null,
        skipped: 0,
        crashes: {},
        notice: null,
        epoch: get().epoch + 1,
      });
    },

    update: (change) => {
      const before = get().settings;
      const settings = { ...before, ...change };
      set({ settings });
      void embedded
        .setSerialSettings(settings)
        .catch((e) => set({ notice: errorText(e) }));
      if (settings.hex !== before.hex) void reload(settings.hex);
      // A new baud rate needs a new connection; DTR and RTS apply on the next connect.
      if (settings.baud !== before.baud && get().status.link !== "closed")
        void get().connect();
    },

    togglePlotSeries: (label) => {
      const hidden = get().plotHidden;
      set({
        plotHidden: hidden.includes(label)
          ? hidden.filter((h) => h !== label)
          : [...hidden, label],
      });
    },

    saveLog: async () => {
      const port = (get().status.port ?? "serial").replace(/[^\w.-]+/g, "-");
      const path = await save({
        defaultPath: `${port}.log`,
        filters: [{ name: "Log", extensions: ["log", "txt"] }],
      });
      if (!path) return;
      try {
        await embedded.serialSaveLog(path, get().settings.timestamps);
        set({ notice: `Saved the log to ${path}` });
      } catch (e) {
        set({ notice: errorText(e) });
      }
    },

    exportCsv: async () => {
      const path = await save({
        defaultPath: "serial-plot.csv",
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!path) return;
      try {
        await embedded.serialExportCsv(path);
        set({ notice: `Exported the plot data to ${path}` });
      } catch (e) {
        set({ notice: errorText(e) });
      }
    },
  };
});
