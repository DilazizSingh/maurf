// WCAG 2.2 contrast check for src/styles/theme.css. Exits 1 on any failure.
// Usage: node design/contrast.mjs [--json]
import { readFileSync } from "node:fs";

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
const rows = [];
for (const [mode, t] of Object.entries(modes)) {
  for (const s of SURFACES)
    for (const f of TEXT) rows.push({ mode, fg: f, bg: s, min: 4.5, value: ratio(resolve(t, t[`mf-${f}`]), resolve(t, t[`mf-${s}`])) });
  for (const s of ["pane", "raised"]) {
    rows.push({ mode, fg: "control", bg: s, min: 3, value: ratio(resolve(t, t["mf-control"]), resolve(t, t[`mf-${s}`])) });
    rows.push({ mode, fg: "focus (brand-strong)", bg: s, min: 3, value: ratio(resolve(t, t["mf-brand-strong"]), resolve(t, t[`mf-${s}`])) });
  }
  rows.push({ mode, fg: "primary-fg", bg: "primary", min: 4.5, value: ratio(resolve(t, t["mf-primary-fg"]), resolve(t, t["mf-primary"])) });
}

const failed = rows.filter((r) => r.value < r.min);
if (process.argv.includes("--json")) console.log(JSON.stringify(rows));
else {
  for (const r of rows) console.log(`${r.value >= r.min ? "ok  " : "FAIL"} ${r.mode.padEnd(5)} ${r.fg.padEnd(22)} on ${r.bg.padEnd(7)} ${r.value.toFixed(2)}:1 (min ${r.min})`);
  console.log(`\n${rows.length - failed.length}/${rows.length} pass`);
}
process.exit(failed.length ? 1 : 0);
