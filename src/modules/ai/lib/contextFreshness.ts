import { create } from "zustand";
import { onBufferChange } from "@/modules/codeintel/lib/buffers";
import { type ContextSnapshot, codeIntel } from "@/modules/codeintel/lib/native";
import { listenFsChanged, parentDir, watchAdd } from "@/modules/explorer/lib/watch";
import { IS_WINDOWS } from "@/lib/platform";
import { currentWorkspaceEnv } from "@/modules/workspace";

/**
 * Freshness of files attached to a chat. Each attachment remembers the content
 * hash it was sent with (Rust hashes the unsaved buffer when there is one); a
 * file whose hash moved is flagged in the chat panel and re-sent with the next
 * prompt.
 */

export type SentFile = { path: string; name: string; hash: string };

type State = {
  /** Latest known hash per tracked path (null: no longer readable). */
  current: Record<string, string | null>;
  /** Files attached in earlier messages, per chat session. */
  sent: Record<string, SentFile[]>;
};

export const useContextFreshness = create<State>(() => ({ current: {}, sent: {} }));

const MAX_SENT_PER_SESSION = 50;
/** Longest refreshed file sent inline, like a fresh attachment. */
const MAX_REFRESH_CHARS = 200_000;

// Backslashes are legal in Unix names; only Windows paths are normalized.
const key = (path: string) => (IS_WINDOWS ? path.replace(/\\/g, "/") : path);
const watched = new Set<string>();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  void listenFsChanged((paths) => {
    const hit = paths.map(key).filter((p) => watched.has(p));
    if (hit.length) void recheck(hit);
  });
  onBufferChange((path) => {
    if (watched.has(key(path))) void recheck([key(path)]);
  });
}

/** Watches each new path (its directory plus the file) for changes. */
export function track(paths: string[]) {
  listen();
  const fresh = [...new Set(paths.map(key))].filter((p) => !watched.has(p));
  if (!fresh.length) return;
  for (const p of fresh) watched.add(p);
  const windowsPaths = IS_WINDOWS && currentWorkspaceEnv().kind === "local";
  void watchAdd(
    [...new Set(fresh.map((p) => parentDir(p, windowsPaths)))],
    fresh,
  );
}

function remember(snaps: ContextSnapshot[]) {
  if (!snaps.length) return;
  useContextFreshness.setState((s) => {
    const current = { ...s.current };
    for (const snap of snaps) current[key(snap.path)] = snap.hash;
    return { current };
  });
}

async function recheck(paths: string[]) {
  remember(await codeIntel.snapshot(paths, false).catch(() => []));
}

/** Current text and hash of each path (the unsaved buffer when one is open). */
export async function snapshot(paths: string[]): Promise<Map<string, ContextSnapshot>> {
  if (!paths.length) return new Map();
  const snaps = await codeIntel.snapshot(paths, true).catch(() => []);
  remember(snaps);
  return new Map(snaps.map((s) => [key(s.path), s]));
}

/** The attached copy no longer matches the file. */
export function isStale(current: State["current"], path: string, hash: string): boolean {
  const now = current[key(path)];
  return now !== undefined && now !== hash;
}

/**
 * For the next prompt: blocks re-sending earlier attachments of this session
 * that changed since they were sent, and the new attachments recorded as sent.
 */
export async function refreshSent(
  sessionId: string,
  attached: SentFile[],
): Promise<string[]> {
  const before = useContextFreshness.getState().sent[sessionId] ?? [];
  const snaps = await snapshot(before.map((f) => f.path));
  const blocks: string[] = [];
  const kept: SentFile[] = before.map((f) => {
    const snap = snaps.get(key(f.path));
    if (!snap?.hash || snap.hash === f.hash || snap.text === null) return f;
    const text =
      snap.text.length > MAX_REFRESH_CHARS
        ? `${snap.text.slice(0, MAX_REFRESH_CHARS)}\n…(truncated)`
        : snap.text;
    blocks.push(
      `<file name="${f.name}" path="${f.path}" refreshed="changed since it was attached${snap.buffer ? "; unsaved editor buffer" : ""}">\n${text}\n</file>`,
    );
    return { ...f, hash: snap.hash };
  });
  const byPath = new Map(kept.map((f) => [key(f.path), f]));
  for (const f of attached) byPath.set(key(f.path), f);
  const sent = [...byPath.values()].slice(-MAX_SENT_PER_SESSION);
  useContextFreshness.setState((s) => ({ sent: { ...s.sent, [sessionId]: sent } }));
  track(sent.map((f) => f.path));
  return blocks;
}
