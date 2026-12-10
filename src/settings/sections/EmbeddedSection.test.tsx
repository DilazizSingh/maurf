import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { EmbeddedPill } from "@/modules/embedded/EmbeddedPill";
import { EmbeddedSection } from "./EmbeddedSection";

const store = vi.hoisted(() => ({ project: null as unknown }));
vi.mock("@/modules/embedded/store", () => ({
  useEmbeddedStore: (selector: (s: unknown) => unknown) =>
    selector({ project: store.project }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

const pio = {
  kind: "platformio",
  root: "C:/fw",
  environments: ["uno", "esp32dev"],
  defaultEnvs: ["esp32dev"],
};

it("shows the toolchain blocks, and PlatformIO only for a PlatformIO project", () => {
  store.project = pio;
  const html = renderToStaticMarkup(createElement(EmbeddedSection));
  expect(html).toContain("PlatformIO Core");
  expect(html).toContain("esp32dev · default");
  expect(html).toContain("Arduino CLI");
  expect(html).toContain("Additional board manager URLs");
  expect(html).toContain("Show embedded toolbar");

  store.project = {
    kind: "arduino",
    root: "C:/Blink",
    sketch: "C:/Blink/Blink.ino",
    sketchYaml: false,
  };
  expect(renderToStaticMarkup(createElement(EmbeddedSection))).not.toContain(
    "PlatformIO Core",
  );
});

it("puts nothing in the header unless a firmware project is open", () => {
  store.project = null;
  expect(renderToStaticMarkup(createElement(EmbeddedPill))).toBe("");
  store.project = pio;
  expect(renderToStaticMarkup(createElement(EmbeddedPill))).toContain(
    "PlatformIO",
  );
});
