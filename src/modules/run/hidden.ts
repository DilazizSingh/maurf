import type { EmbeddedProject } from "@/modules/embedded/native";

const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();

/**
 * Arduino and PlatformIO files build and flash with the firmware toolbar's
 * Verify and Upload, so Run File stays out of their way.
 */
export function runHiddenFor(
  path: string,
  project: EmbeddedProject | null,
): boolean {
  if (/\.(ino|pde)$/i.test(path)) return true;
  if (project?.kind !== "arduino" && project?.kind !== "platformio")
    return false;
  return norm(path).startsWith(`${norm(project.root).replace(/\/$/, "")}/`);
}
