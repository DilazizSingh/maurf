import { MaurfLogo } from "@/components/MaurfLogo";
import { WindowControls } from "@/components/WindowControls";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { LinkedText } from "@/modules/settings/LinkedText";
import type { ThemePref } from "@/modules/settings/store";
import {
  ComputerIcon,
  Moon02Icon,
  Sun03Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useTheme } from "./ThemeProvider";
import { listBuiltinThemes } from "./themes";
import { DEFAULT_THEME_ID, type Theme } from "./types";

// Same options as Settings › General › Appearance.
const MODES: { id: ThemePref; label: string; icon: typeof ComputerIcon }[] = [
  { id: "system", label: "System", icon: ComputerIcon },
  { id: "light", label: "Light", icon: Sun03Icon },
  { id: "dark", label: "Dark", icon: Moon02Icon },
];

/**
 * First-run step: pick a theme before the workspace. Reuses the Settings
 * theme list and ThemeProvider's preview/commit, so the choice lands exactly
 * where Settings › Themes reads it.
 */
export default function ThemeWelcome({ onDone }: { onDone: () => void }) {
  const {
    themeId,
    mode,
    resolvedMode,
    customThemes,
    setMode,
    setThemeId,
    previewThemeId,
  } = useTheme();
  const themes = [...listBuiltinThemes(), ...customThemes];
  const [selected, setSelected] = useState(() =>
    themes.some((t) => t.id === themeId) ? themeId : DEFAULT_THEME_ID,
  );
  const initialMode = useRef(mode);
  const gridRef = useRef<HTMLDivElement>(null);

  // Start keyboard users on the preselected card.
  useEffect(() => {
    gridRef.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.focus();
  }, []);

  const select = (id: string) => {
    setSelected(id);
    previewThemeId(id);
  };

  const finish = (id: string, nextMode: ThemePref) => {
    // Writing both also repairs a corrupted saved mode or theme.
    setMode(nextMode);
    setThemeId(id);
    onDone();
  };

  // Radio-group keys: arrows move (and preview) across the grid, Enter confirms.
  const onCardKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(selected, mode);
      return;
    }
    const grid = gridRef.current;
    if (!grid) return;
    const cols = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: cols,
      ArrowUp: -cols,
      Home: -index,
      End: themes.length - 1 - index,
    };
    if (!(e.key in step)) return;
    e.preventDefault();
    const next = Math.min(themes.length - 1, Math.max(0, index + step[e.key]));
    select(themes[next].id);
    grid.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="theme-welcome-title"
      className="fixed inset-0 z-50 flex flex-col bg-frame text-foreground transition-colors duration-[var(--dur-base)] ease-[var(--ease-soft)] maurf-panel-in"
    >
      <div
        data-tauri-drag-region
        className={cn(
          "flex h-10 shrink-0 items-center justify-end",
          IS_MAC ? "pl-20" : "pl-2",
        )}
      >
        {USE_CUSTOM_WINDOW_CONTROLS && <WindowControls />}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-8 pt-6 pb-10">
          <header className="flex flex-col items-center gap-4 text-center">
            <MaurfLogo className="size-14 rounded-2xl" />
            <div className="flex flex-col gap-1">
              <h1
                id="theme-welcome-title"
                className="text-2xl font-semibold tracking-tight"
              >
                Choose your theme
              </h1>
              <p className="text-sm text-muted-foreground">
                <LinkedText text="You can change this anytime in Settings > Themes." />
              </p>
            </div>
            <div
              role="group"
              aria-label="Appearance"
              className="flex gap-1 rounded-lg border border-border/70 bg-background p-1"
            >
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={mode === m.id}
                  onClick={() => setMode(m.id)}
                  className={cn(
                    "flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
                    mode === m.id
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <HugeiconsIcon icon={m.icon} size={13} strokeWidth={1.75} />
                  {m.label}
                </button>
              ))}
            </div>
          </header>

          <div
            ref={gridRef}
            role="radiogroup"
            aria-label="Theme"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
          >
            {themes.map((t, i) => {
              const checked = t.id === selected;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  onClick={() => select(t.id)}
                  onKeyDown={(e) => onCardKey(e, i)}
                  className={cn(
                    "group flex cursor-pointer flex-col gap-2 rounded-lg border bg-background p-2 text-left outline-none transition-[border-color,box-shadow,background-color] duration-[var(--dur-base)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-frame",
                    checked
                      ? "border-foreground/60 ring-1 ring-foreground/20"
                      : "border-border/70 hover:border-border",
                  )}
                >
                  <ThemeMock theme={t} mode={resolvedMode} />
                  <span className="flex items-center justify-between gap-2 px-0.5">
                    <span className="truncate text-[12.5px] font-medium">
                      {t.name}
                    </span>
                    {checked ? (
                      <HugeiconsIcon
                        icon={Tick02Icon}
                        size={14}
                        strokeWidth={2}
                        className="shrink-0"
                      />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border/70 px-8 py-3">
        <button
          type="button"
          onClick={() => finish(DEFAULT_THEME_ID, initialMode.current)}
          className="h-8 cursor-pointer rounded-md px-3 text-xs text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Skip, use default
        </button>
        <button
          type="button"
          onClick={() => finish(selected, mode)}
          className="h-8 cursor-pointer rounded-md bg-primary px-4 text-xs font-semibold text-primary-foreground outline-none transition-opacity duration-[var(--dur-fast)] hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-frame"
        >
          Continue
        </button>
      </footer>
    </div>
  );
}

/** A miniature of the app (sidebar, editor, terminal) in one theme's colours. */
function ThemeMock({ theme, mode }: { theme: Theme; mode: "light" | "dark" }) {
  const c =
    (theme.variants[mode] ?? theme.variants.dark ?? theme.variants.light)
      ?.colors ?? {};
  // Unset colours fall back to the default palette, as applyTheme does; the
  // --mf-* tokens are never overridden, so they stay true while previewing.
  const bg = c.background ?? "var(--mf-pane)";
  const fg = c.foreground ?? "var(--mf-fg)";
  const muted = c.mutedForeground ?? "var(--mf-fg-muted)";
  const raised = c.card ?? "var(--mf-raised)";
  const border = `1px solid ${c.border ?? "var(--mf-border)"}`;
  const primary = c.primary ?? "var(--mf-primary)";
  const line = (width: string, color: string, opacity = 1) => (
    <span
      className="block h-[3px] rounded-full"
      style={{ width, background: color, opacity }}
    />
  );
  return (
    <div
      aria-hidden="true"
      className="flex aspect-[16/10] flex-col gap-1 overflow-hidden rounded-md p-1.5"
      style={{ background: `color-mix(in oklab, ${raised} 92%, ${fg} 8%)` }}
    >
      <div className="flex h-1.5 items-center gap-0.5">
        {[0, 1, 2].map((d) => (
          <span
            key={d}
            className="size-1 rounded-full"
            style={{ background: muted, opacity: 0.5 }}
          />
        ))}
      </div>
      <div className="flex min-h-0 flex-1 gap-1">
        <div
          className="flex w-1/4 flex-col gap-1 rounded-sm p-1"
          style={{ background: c.sidebar ?? bg, border }}
        >
          {line("80%", fg, 0.7)}
          {line("60%", muted, 0.6)}
          {line("70%", muted, 0.6)}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div
            className="flex flex-[3] flex-col gap-1 rounded-sm p-1.5"
            style={{ background: bg, border }}
          >
            {line("35%", primary)}
            {line("75%", fg, 0.8)}
            {line("55%", muted, 0.7)}
          </div>
          <div
            className="flex flex-[2] items-start gap-1 rounded-sm p-1.5"
            style={{ background: bg, border }}
          >
            <span
              className="size-[3px] shrink-0 rounded-full"
              style={{ background: primary }}
            />
            {line("45%", fg, 0.8)}
          </div>
        </div>
      </div>
    </div>
  );
}
