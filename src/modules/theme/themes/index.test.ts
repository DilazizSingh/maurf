import { describe, expect, it } from "vitest";
import { DEFAULT_THEME_ID } from "@/modules/theme/types";
import {
  getBuiltinTheme,
  getDefaultTheme,
  listBuiltinThemes,
} from "@/modules/theme/themes/index";

describe("builtin theme registry", () => {
  it("exposes a non-empty list of themes", () => {
    expect(listBuiltinThemes().length).toBeGreaterThan(0);
  });

  it("has a unique id per theme", () => {
    const ids = listBuiltinThemes().map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("resolves every listed theme by its id", () => {
    for (const theme of listBuiltinThemes()) {
      expect(getBuiltinTheme(theme.id)).toBe(theme);
    }
  });

  it("returns undefined for an unknown id", () => {
    expect(getBuiltinTheme("no-such-theme")).toBeUndefined();
  });

  it("resolves the default theme through the registered-theme lookup", () => {
    expect(getDefaultTheme()).toBe(getBuiltinTheme(DEFAULT_THEME_ID));
  });

  it("falls back to the first registered theme if the default is missing", () => {
    const ids = listBuiltinThemes().map((t) => t.id);
    expect(ids).not.toContain("__fallback__");
    expect(getBuiltinTheme("__fallback__")).toBeUndefined();
    expect(getDefaultTheme()).toBe(listBuiltinThemes()[0]);
  });
});

/** WCAG 2.x contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe("firmware toolbar colours", () => {
  it("every built-in theme variant defines them, readable (WCAG AA) on its surfaces", () => {
    for (const theme of listBuiltinThemes()) {
      // The default theme's colours live in globals.css (Maurf tokens checked by design/contrast.mjs).
      if (theme.id === DEFAULT_THEME_ID) continue;
      for (const [mode, variant] of Object.entries(theme.variants)) {
        const c = variant?.colors ?? {};
        const where = `${theme.id} ${mode}`;
        const { upload, uploadForeground, verify, serial, stop } = c;
        expect([upload, uploadForeground, verify, serial, stop].every(Boolean), where).toBe(true);
        expect(contrast(uploadForeground!, upload!), `${where} upload label`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(upload!, c.background!), `${where} upload fill`).toBeGreaterThanOrEqual(3);
        for (const surface of [c.background!, c.card!])
          for (const [name, color] of Object.entries({ verify, serial, stop }))
            expect(contrast(color!, surface), `${where} ${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
