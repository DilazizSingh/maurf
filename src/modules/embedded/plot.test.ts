import { describe, expect, it } from "vitest";
import {
  addSamples,
  createPlot,
  decimate,
  formatTick,
  MAX_SERIES,
  ticks,
  yRange,
} from "./plot";

const sample = (t: number, values: [string, number][]) => ({ t, values });

describe("plot data", () => {
  it("keeps series in first-seen order and caps their number", () => {
    const plot = createPlot();
    addSamples(plot, [
      sample(1, [
        ["temp", 20],
        ["hum", 40],
      ]),
      sample(2, [["temp", 21]]),
    ]);
    expect(plot.series.map((s) => [s.label, s.v])).toEqual([
      ["temp", [20, 21]],
      ["hum", [40]],
    ]);
    addSamples(
      plot,
      Array.from({ length: 40 }, (_, i) => sample(3, [[`n${i}`, i]])),
    );
    expect(plot.series.length).toBe(MAX_SERIES);
  });

  it("drops points older than the longest window", () => {
    const plot = createPlot();
    addSamples(plot, [sample(0, [["a", 1]]), sample(1000, [["a", 2]])]);
    addSamples(plot, [sample(11 * 60_000, [["a", 3]])]);
    expect(plot.series[0].t).toEqual([11 * 60_000]);
  });

  it("scales Y to the visible window", () => {
    const plot = createPlot();
    addSamples(plot, [
      sample(0, [["a", -100]]),
      sample(10, [["a", 0]]),
      sample(20, [["a", 10]]),
    ]);
    // The point just before the window is included so the line enters from the edge.
    expect(yRange(plot.series, 15, 30)).toEqual({ min: -0.5, max: 10.5 });
    expect(yRange(plot.series, 100, 200)).toEqual({ min: 9, max: 11 });
    expect(yRange([], 0, 1)).toBeNull();
  });

  it("picks round ticks", () => {
    expect(ticks(0, 100)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(ticks(-1.3, 1.3)).toEqual([-1, 0, 1]);
    expect(ticks(5, 5)).toEqual([5]);
    expect(formatTick(12500)).toBe("12.5k");
    expect(formatTick(0.25)).toBe("0.25");
    expect(formatTick(0.0001)).toBe("1.0e-4");
  });

  it("draws a flood as a few points per pixel and keeps spikes", () => {
    const plot = createPlot();
    const flood = Array.from({ length: 100_000 }, (_, i) =>
      sample(i, [["a", i === 50_000 ? 999 : i % 7]]),
    );
    addSamples(plot, flood);
    const points = decimate(plot.series[0], 0, 100_000, 400);
    expect(points.length).toBeLessThanOrEqual(401 * 4);
    expect(Math.max(...points.map(([, v]) => v))).toBe(999);
    const few = createPlot();
    addSamples(few, [sample(0, [["a", 1]]), sample(50, [["a", 2]])]);
    expect(decimate(few.series[0], 0, 100, 100)).toEqual([
      [0, 1],
      [50, 2],
    ]);
  });
});
