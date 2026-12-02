const KEY = "maurf.recentFolders";
export const MAX_RECENT_FOLDERS = 8;

export function readRecentFolders(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((p): p is string => typeof p === "string").slice(0, MAX_RECENT_FOLDERS)
      : [];
  } catch {
    return [];
  }
}

/** Most recent first, no duplicates, capped. Returns the new list. */
export function pushRecentFolder(list: string[], path: string): string[] {
  const next = [path, ...list.filter((p) => p !== path)].slice(0, MAX_RECENT_FOLDERS);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // storage may fail in private mode
  }
  return next;
}
