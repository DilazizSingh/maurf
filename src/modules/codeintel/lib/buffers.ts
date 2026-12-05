import { codeIntel } from "./native";

/** Typing pauses this long before the unsaved text is mirrored. */
const DELAY_MS = 500;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Per path, so a clear can never land before the set it follows. */
const queues = new Map<string, Promise<void>>();
const held = new Set<string>();
const listeners = new Set<(path: string) => void>();

function send(path: string, content: string | null) {
  const prev = queues.get(path) ?? Promise.resolve();
  const next = prev
    .then(() => codeIntel.setBuffer(path, content))
    .catch(() => {})
    .finally(() => {
      if (queues.get(path) === next) queues.delete(path);
      for (const listener of listeners) listener(path);
    });
  queues.set(path, next);
}

/**
 * Mirrors an editor's unsaved text (as it would be written) to the project
 * index and AI context, so the agent sees what is on screen; null drops it.
 * Rust refuses secret files and oversized buffers.
 */
export function publishBuffer(path: string, content: string | null) {
  const timer = timers.get(path);
  if (timer) clearTimeout(timer);
  timers.delete(path);
  if (content === null) {
    if (held.delete(path)) send(path, null);
    return;
  }
  timers.set(
    path,
    setTimeout(() => {
      timers.delete(path);
      held.add(path);
      send(path, content);
    }, DELAY_MS),
  );
}

/** Called with the path after each mirrored change lands. */
export function onBufferChange(listener: (path: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
