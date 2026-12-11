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

it("shows every block in any project, and environments only for a PlatformIO project", () => {
  store.project = pio;
  const html = renderToStaticMarkup(createElement(EmbeddedSection));
  expect(html).toContain("PlatformIO Core");
  expect(html).toContain("esp32dev · default");
  expect(html).toContain("Arduino CLI");
  expect(html).toContain("Additional board manager URLs");
  expect(html).toContain("Serial Monitor defaults");
  expect(html).toContain(
    "Turn on automatically for Arduino and PlatformIO projects",
  );
  // "Install more boards" scrolls here.
  expect(html).toContain('id="settings-boards"');
  // Order follows the spec: CLI, board platforms, PlatformIO, serial, mode.
  const at = (t: string) => html.indexOf(t);
  expect(at("Arduino CLI")).toBeLessThan(at("Additional board manager URLs"));
  expect(at("Additional board manager URLs")).toBeLessThan(
    at("PlatformIO Core"),
  );
  expect(at("PlatformIO Core")).toBeLessThan(at("Serial Monitor defaults"));

  store.project = null;
  const plain = renderToStaticMarkup(createElement(EmbeddedSection));
  expect(plain).toContain("PlatformIO Core");
  expect(plain).not.toContain("esp32dev");
});

it("puts nothing in the header unless a firmware project is open", () => {
  store.project = null;
  expect(renderToStaticMarkup(createElement(EmbeddedPill))).toBe("");
  store.project = pio;
  expect(renderToStaticMarkup(createElement(EmbeddedPill))).toContain(
    "PlatformIO",
  );
});
