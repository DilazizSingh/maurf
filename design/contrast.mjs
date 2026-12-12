// WCAG 2.2 contrast check for src/styles/theme.css. Exits 1 on any failure.
// Usage: node design/contrast.mjs [--json]
import { readdirSync, readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles/theme.css", import.meta.url), "utf8");

function block(selector) {
  // Merge every `selector { ... }` block; later declarations win, like the cascade.
  const out = {};
  const re = new RegExp(`(^|\\n)${selector.replace(".", "\\.")}(?:,\\s*\\.light)? \\{([^}]*)\\}`, "g");
  for (const m of css.matchAll(re))
    for (const [, k, v] of m[2].matchAll(/--(mf-[\w-]+):\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}
const root = block(":root");
const modes = { light: root, dark: { ...root, ...block(".dark") } };

const resolve = (t, v) => {
  for (let i = 0; i < 5 && v?.startsWith("var("); i++) v = t[v.slice(6, -1)];
  return v;
};
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const SURFACES = ["frame", "pane", "raised", "hover"];
const TEXT = ["fg", "fg-muted", "fg-subtle", "attention", "danger", "warning", "info", "brand-strong"];
/* The AI panel's tab, state and mode colours: text on any surface, label on a fill. */
const PANEL = ["cli", "tab-chat", "tab-tasks", "tab-history", "tab-memory", "state-running", "state-waiting", "state-paused", "state-failed", "state-done", "mode-ask", "mode-plan", "mode-debug"];
const FILLED = ["cli", "mode-ask", "mode-plan", "mode-debug"];
const rows = [];
for (const [mode, t] of Object.entries(modes)) {
  for (const s of SURFACES)
    for (const f of [...TEXT, ...PANEL]) rows.push({ mode, fg: f, bg: s, min: 4.5, value: ratio(resolve(t, t[`mf-${f}`]), resolve(t, t[`mf-${s}`])) });
  for (const f of FILLED) rows.push({ mode, fg: "on-mode", bg: f, min: 4.5, value: ratio(resolve(t, t["mf-on-mode"]), resolve(t, t[`mf-${f}`])) });
  for (const s of ["pane", "raised"]) {
    rows.push({ mode, fg: "control", bg: s, min: 3, value: ratio(resolve(t, t["mf-control"]), resolve(t, t[`mf-${s}`])) });
    rows.push({ mode, fg: "focus (brand-strong)", bg: s, min: 3, value: ratio(resolve(t, t["mf-brand-strong"]), resolve(t, t[`mf-${s}`])) });
  }
  rows.push({ mode, fg: "primary-fg", bg: "primary", min: 4.5, value: ratio(resolve(t, t["mf-primary-fg"]), resolve(t, t["mf-primary"])) });
}

// The panel colours are Maurf-wide per light or dark, so they must also hold on
// every built-in theme's own surfaces (text on page, cards and menus; 3:1 on hover fills).
const themesDir = new URL("../src/modules/theme/themes/", import.meta.url);
for (const file of readdirSync(themesDir).filter((f) => f.endsWith(".ts") && !f.includes(".test.") && f !== "index.ts")) {
  const src = readFileSync(new URL(file, themesDir), "utf8");
  for (const mode of ["dark", "light"]) {
    const at = src.indexOf(`    ${mode}: {`);
    if (at < 0) continue;
    const chunk = src.slice(at, at + 2500);
    const t = modes[mode];
    for (const [bg, min] of [["background", 4.5], ["card", 4.5], ["popover", 4.5], ["muted", 3]]) {
      const hex = chunk.match(new RegExp(`\\b${bg}: "(#[0-9a-fA-F]{6})"`))?.[1];
      if (!hex) continue;
      for (const f of PANEL) rows.push({ mode, fg: f, bg: `${file.slice(0, -3)} ${bg}`, min, value: ratio(resolve(t, t[`mf-${f}`]), hex) });
    }
  }
}

const failed = rows.filter((r) => r.value < r.min);
if (process.argv.includes("--json")) console.log(JSON.stringify(rows));
else {
  for (const r of rows) console.log(`${r.value >= r.min ? "ok  " : "FAIL"} ${r.mode.padEnd(5)} ${r.fg.padEnd(22)} on ${r.bg.padEnd(7)} ${r.value.toFixed(2)}:1 (min ${r.min})`);
  console.log(`\n${rows.length - failed.length}/${rows.length} pass`);
}
process.exit(failed.length ? 1 : 0);
