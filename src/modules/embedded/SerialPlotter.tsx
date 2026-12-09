import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useTheme } from "@/modules/theme/ThemeProvider";
import { readTerminalTokens } from "@/styles/tokens";
import {
  ConnectButton,
  LinkStatus,
  PanelBar,
  PressButton,
  SmallSelect,
  smallButton,
} from "./panelParts";
import { decimate, formatTick, ticks, yRange } from "./plot";
import { PLOT_WINDOWS, plot, useSerial } from "./serialStore";

const PAD = { left: 48, right: 10, top: 8, bottom: 20 };

type Colors = { series: string[]; text: string; grid: string; font: string };

/** The theme's terminal palette: distinct colours that follow light and dark themes. */
function readColors(): Colors {
  const t = readTerminalTokens();
  return {
    series: [
      t.ansiBlue,
      t.ansiRed,
      t.ansiGreen,
      t.ansiMagenta,
      t.ansiCyan,
      t.ansiYellow,
      t.ansiBrightBlue,
      t.ansiBrightRed,
      t.ansiBrightGreen,
      t.ansiBrightMagenta,
      t.ansiBrightCyan,
      t.ansiBrightYellow,
    ],
    text: t.foreground,
    grid: t.foreground,
    // Canvas text can't read CSS variables.
    font:
      getComputedStyle(document.documentElement)
        .getPropertyValue("--mf-font-sans")
        .trim() || "sans-serif",
  };
}

const seriesColor = (colors: Colors, index: number) =>
  colors.series[index % colors.series.length];

function windowLabel(seconds: number): string {
  return seconds < 60 ? `${seconds} s` : `${seconds / 60} min`;
}

function draw(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  now: number,
  windowMs: number,
  hidden: string[],
  colors: Colors,
) {
  ctx.clearRect(0, 0, width, height);
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = Math.max(1, height - PAD.top - PAD.bottom);
  const from = now - windowMs;
  const shown = plot.series
    .map((s, i) => ({ s, color: seriesColor(colors, i) }))
    .filter(({ s }) => !hidden.includes(s.label));
  const range = yRange(
    shown.map(({ s }) => s),
    from,
    now,
  );
  ctx.font = `10.5px ${colors.font}`;
  ctx.textBaseline = "middle";

  // Time axis: seconds before now.
  ctx.fillStyle = colors.text;
  ctx.globalAlpha = 0.55;
  ctx.textAlign = "center";
  for (let i = 0; i <= 5; i++) {
    const x = PAD.left + (plotW * i) / 5;
    const ago = (windowMs * (5 - i)) / 5 / 1000;
    const label = i === 5 ? "now" : `-${Number(ago.toPrecision(3))}s`;
    ctx.fillText(label, x, height - PAD.bottom / 2);
  }
  if (!range) {
    ctx.globalAlpha = 1;
    return;
  }

  const y = (v: number) =>
    PAD.top + (1 - (v - range.min) / (range.max - range.min)) * plotH;
  ctx.textAlign = "right";
  for (const v of ticks(
    range.min,
    range.max,
    Math.max(2, Math.floor(plotH / 40)),
  )) {
    const ty = y(v);
    ctx.globalAlpha = 0.55;
    ctx.fillText(formatTick(v), PAD.left - 6, ty);
    ctx.globalAlpha = 0.1;
    ctx.fillStyle = colors.grid;
    ctx.fillRect(PAD.left, Math.round(ty), plotW, 1);
    ctx.fillStyle = colors.text;
  }
  ctx.globalAlpha = 1;

  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD.left, PAD.top, plotW, plotH);
  ctx.clip();
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  for (const { s, color } of shown) {
    const points = decimate(s, from, now, plotW);
    if (points.length === 0) continue;
    ctx.strokeStyle = color;
    ctx.beginPath();
    points.forEach(([col, v], i) => {
      const x = PAD.left + col;
      if (i === 0) ctx.moveTo(x, y(v));
      else ctx.lineTo(x, y(v));
    });
    if (points.length === 1)
      ctx.lineTo(PAD.left + points[0][0] + 1, y(points[0][1]));
    ctx.stroke();
  }
  ctx.restore();
}

/** The Serial Plotter tab: numbers the board prints, drawn live from the monitor's connection. */
export function SerialPlotter() {
  const version = useSerial((s) => s.plotVersion);
  const hidden = useSerial((s) => s.plotHidden);
  const windowSec = useSerial((s) => s.settings.window);
  const { update, togglePlotSeries, exportCsv } = useSerial.getState();
  const [paused, setPaused] = useState<number | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();
  const [colors, setColors] = useState(readColors);

  // After the theme provider applied the new tokens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a theme change is what re-reads them.
  useEffect(() => {
    const id = requestAnimationFrame(() => setColors(readColors()));
    return () => cancelAnimationFrame(id);
  }, [theme.activeTheme, theme.resolvedMode]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: Math.floor(entry.contentRect.width),
        height: Math.floor(entry.contentRect.height),
      }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx || size.width === 0 || size.height === 0) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = size.width * dpr;
    el.height = size.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const windowMs = windowSec * 1000;
    const msPerPixel =
      windowMs / Math.max(1, size.width - PAD.left - PAD.right);
    let frame = 0;
    let drawn = "";
    // Redraws when data arrived or time moved a pixel, never more than once a frame.
    const tick = () => {
      const now = paused ?? Date.now();
      const key = `${useSerial.getState().plotVersion}:${Math.floor(now / msPerPixel)}`;
      if (key !== drawn) {
        drawn = key;
        draw(ctx, size.width, size.height, now, windowMs, hidden, colors);
      }
      if (paused === null) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [size, windowSec, hidden, colors, paused]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelBar>
        <LinkStatus />
        <span className="flex-1" />
        <SmallSelect
          label="Time window"
          value={String(windowSec)}
          options={[...new Set([...PLOT_WINDOWS, windowSec])].map((w) => ({
            value: String(w),
            label: windowLabel(w),
          }))}
          onChange={(v) => update({ window: Number(v) })}
        />
        <PressButton
          on={paused !== null}
          title="Freeze the plot; data keeps arriving"
          onClick={() => setPaused(paused === null ? Date.now() : null)}
        >
          {paused === null ? "Pause" : "Paused"}
        </PressButton>
        <button
          type="button"
          onClick={() => void exportCsv()}
          className={smallButton}
        >
          Export CSV
        </button>
        <ConnectButton />
      </PanelBar>
      <Legend
        version={version}
        hidden={hidden}
        colors={colors}
        onToggle={togglePlotSeries}
      />
      <div ref={wrap} className="relative min-h-0 flex-1">
        <canvas
          ref={canvas}
          aria-label="Serial Plotter chart"
          role="img"
          className="absolute inset-0"
          style={{ width: size.width, height: size.height }}
        />
        {plot.series.length === 0 ? (
          <p className="pointer-events-none absolute inset-x-6 top-1/3 text-center text-[12px] text-muted-foreground">
            Print numbers on their own lines to plot them, for example{" "}
            <code className="font-mono">Serial.println(value)</code> or{" "}
            <code className="font-mono">temp:21.5,hum:40</code>.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function Legend({
  version,
  hidden,
  colors,
  onToggle,
}: {
  version: number;
  hidden: string[];
  colors: Colors;
  onToggle: (label: string) => void;
}) {
  if (plot.series.length === 0) return null;
  return (
    <div
      role="toolbar"
      aria-label="Series"
      data-version={version}
      className="flex shrink-0 flex-wrap gap-1 px-3 pt-1.5"
    >
      {plot.series.map((s, i) => {
        const off = hidden.includes(s.label);
        const last = s.v[s.v.length - 1];
        return (
          <button
            key={s.label}
            type="button"
            aria-pressed={!off}
            title={off ? `Show ${s.label}` : `Hide ${s.label}`}
            onClick={() => onToggle(s.label)}
            className={cn(
              smallButton,
              "flex items-center gap-1.5 text-foreground",
              off && "text-muted-foreground opacity-60",
            )}
          >
            <span
              className="size-2 shrink-0 rounded-full"
              style={{
                background: off ? "transparent" : seriesColor(colors, i),
                boxShadow: `inset 0 0 0 1.5px ${seriesColor(colors, i)}`,
              }}
            />
            <span className="max-w-40 truncate">{s.label}</span>
            {last !== undefined ? (
              <span className="tabular-nums text-muted-foreground">
                {formatTick(last)}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
