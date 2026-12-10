import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Tab } from "./useTabs";

type Result = {
  explorerRoot: string | null;
  inheritedCwdForNewTab: () => string | undefined;
};

// Run File's tab runs in the file's folder; the explorer stays put.
const shellCwd = (t: Tab | undefined) =>
  t?.kind === "terminal" && !t.run ? t.cwd : undefined;

export function useWorkspaceCwd(
  activeTab: Tab | undefined,
  tabs: Tab[],
  home: string | null,
): Result {
  const lastTerminalCwd = useRef<string | null>(null);

  useEffect(() => {
    const cwd = shellCwd(activeTab);
    if (cwd) lastTerminalCwd.current = cwd;
  }, [activeTab]);

  const explorerRoot = useMemo<string | null>(() => {
    const active = shellCwd(activeTab);
    if (active) return active;
    if (lastTerminalCwd.current) return lastTerminalCwd.current;
    return tabs.map(shellCwd).find(Boolean) ?? home;
  }, [activeTab, tabs, home]);

  const inheritedCwdForNewTab = useCallback((): string | undefined => {
    const active = shellCwd(activeTab);
    if (active) return active;
    // Editor tabs inherit the last terminal's cwd (or workspace home), not
    // the file's folder — opening a new terminal from a file shouldn't
    // hijack the user's working directory context.
    return lastTerminalCwd.current ?? home ?? undefined;
  }, [activeTab, home]);

  return { explorerRoot, inheritedCwdForNewTab };
}
