import { describe, expect, it } from "vitest";
import { runHiddenFor } from "./hidden";

describe("runHiddenFor", () => {
  it("hides sketches and files of an open Arduino or PlatformIO project", () => {
    expect(runHiddenFor("C:/x/Blink.ino", null)).toBe(true);
    const pio = {
      kind: "platformio" as const,
      root: "C:\\fw",
      environments: [],
      defaultEnvs: [],
    };
    expect(runHiddenFor("c:/FW/src/main.cpp", pio)).toBe(true);
    expect(runHiddenFor("C:/fwx/main.cpp", pio)).toBe(false);
    const rust = {
      kind: "rust" as const,
      root: "C:/r",
      target: null,
      runner: null,
    };
    expect(runHiddenFor("C:/r/src/main.rs", rust)).toBe(false);
    expect(runHiddenFor("C:/x/a.py", null)).toBe(false);
  });
});
