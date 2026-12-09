import type { SerialSample } from "./native";

/** More series than this on one board is noise, not signals. */
export const MAX_SERIES = 16;
/** Longest plotter window; older points are dropped. */
const MAX_AGE_MS = 10 * 60_000;
const MAX_POINTS = 60_000;

export type Series = { label: string; t: number[]; v: number[] };
/** Plot data lives outside React state: it changes many times a second. */
export type Plot = { series: Series[]; byLabel: Map<string, Series> };

export function createPlot(): Plot {
  return { series: [], byLabel: new Map() };
}

export function clearPlot(plot: Plot) {
  plot.series.length = 0;
  plot.byLabel.clear();
}

export function addSamples(plot: Plot, samples: SerialSample[]) {
  let latest = 0;
  for (const s of samples) {
    latest = Math.max(latest, s.t);
    for (const [label, value] of s.values) {
      let series = plot.byLabel.get(label);
      if (!series) {
        if (plot.series.length >= MAX_SERIES) continue;
        series = { label, t: [], v: [] };
        plot.series.push(series);
        plot.byLabel.set(label, series);
      }
      series.t.push(s.t);
      series.v.push(value);
    }
  }
  for (const series of plot.series) {
    const old = firstAtOrAfter(series.t, latest - MAX_AGE_MS);
    const drop = Math.max(old, series.t.length - MAX_POINTS);
    if (drop > 0) {
      series.t.splice(0, drop);
      series.v.splice(0, drop);
    }
  }
}

/** Index of the first time at or after `t` (times only grow). */
export function firstAtOrAfter(times: number[], t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The visible values' range with a little room, or null with nothing visible. */
export function yRange(
  series: Series[],
  from: number,
  to: number,
): { min: number; max: number } | null {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const s of series) {
    // One point before the window too, so a line enters from the left edge.
    for (
      let i = Math.max(0, firstAtOrAfter(s.t, from) - 1);
      i < s.t.length && s.t[i] <= to;
      i++
    ) {
      min = Math.min(min, s.v[i]);
      max = Math.max(max, s.v[i]);
    }
  }
  if (min > max) return null;
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    return { min: min - pad, max: max + pad };
  }
  const pad = (max - min) * 0.05;
  return { min: min - pad, max: max + pad };
}

/** About `count` round tick values covering [min, max]. */
export function ticks(min: number, max: number, count = 5): number[] {
  const raw = (max - min) / Math.max(1, count);
  if (!(raw > 0) || !Number.isFinite(raw)) return [min];
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step)
    out.push(Number(v.toPrecision(12)));
  return out;
}

/**
 * Points to draw a series in a window of `width` pixels: every point when
 * few, otherwise first, min, max and last per pixel column, so a flood of
 * data draws as fast as a few points and keeps its spikes.
 */
export function decimate(
  s: Series,
  from: number,
  to: number,
  width: number,
): [number, number][] {
  const out: [number, number][] = [];
  const start = Math.max(0, firstAtOrAfter(s.t, from) - 1);
  const span = to - from || 1;
  let column = Number.NaN;
  let first = 0;
  let lo = 0;
  let hi = 0;
  let last = 0;
  const flush = () => {
    if (Number.isNaN(column)) return;
    out.push([column, first]);
    if (lo !== first && lo !== last) out.push([column, lo]);
    if (hi !== first && hi !== last && hi !== lo) out.push([column, hi]);
    if (last !== first) out.push([column, last]);
  };
  for (let i = start; i < s.t.length; i++) {
    const x = Math.round(((s.t[i] - from) / span) * width);
    const v = s.v[i];
    if (x !== column) {
      flush();
      column = x;
      first = lo = hi = last = v;
    } else {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
      last = v;
    }
    if (s.t[i] > to) break;
  }
  flush();
  return out;
}

/** `12`, `1.5k`, `0.25`, `-3e-6`: short labels for the Y axis. */
export function formatTick(v: number): string {
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(1);
  if (a >= 1e4) return `${Number((v / 1000).toPrecision(3))}k`;
  return String(Number(v.toPrecision(4)));
}
