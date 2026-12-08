import type { ToolSet } from "ai";
import type { ModelChoice } from "../lib/modelOptions";
import { native } from "../lib/native";
import { isInsideDir } from "../lib/security";

export type ToolContext = {
  /** Active terminal tab cwd, used to resolve relative paths. Null = home. */
  getCwd: () => string | null;
  /** Workspace root (explorer root). Used by tools that operate over the project. */
  getWorkspaceRoot: () => string | null;
  /** Last N lines of the active terminal buffer (or null if not a terminal tab). */
  getTerminalContext: () => string | null;
  isActiveTerminalPrivate: () => boolean;
  /**
   * Type a string into the active terminal at the prompt — without executing.
   * Returns false if there is no active terminal tab to inject into.
   */
  injectIntoActivePty: (text: string) => boolean;
  /** Open a new preview tab (in-app iframe) at the given URL. */
  openPreview: (url: string) => boolean;
  /** Spawn a Claude Code agent in a new terminal tab, bound to this session. */
  spawnAgent: (prompt: string) => { tabId: number; leafId: number } | null;
  /** Read the terminal scrollback tail of a managed agent's leaf. */
  readAgentOutput: (leafId: number) => string | null;
  readCache: Map<string, { size: number; hash: number }>;
  /** Active chat session id — used by tools that persist per-session state (todos). */
  getSessionId: () => string | null;
  /** The model the chat runs on now. */
  getModel: () => ModelChoice;
  /** Tools only some chats get (the coordinator's `delegate_tasks`). */
  extraTools?: () => ToolSet;
  /** The chat belongs to an agent with a working copy of its own. */
  isolated?: () => boolean;
};

/** Inputs of the tools that name a file or folder. */
const PATH_INPUTS = ["path", "root", "cwd"];

/**
 * Keeps an isolated agent's tools in its working copy: Rust (agent_confine.rs)
 * checks the paths of every call. One that leaves is refused, and nobody is
 * asked to approve it. Commands are checked where they are started.
 */
export function confineTools(tools: ToolSet, ctx: ToolContext): ToolSet {
  if (!ctx.isolated?.()) return tools;
  const refusal = async (name: string, input: unknown): Promise<string | null> => {
    const given = (input ?? {}) as Record<string, unknown>;
    const paths = PATH_INPUTS.map((k) => given[k]).filter((p): p is string => typeof p === "string" && p !== "");
    if (paths.length === 0) return null;
    return native.confine(ctx.getSessionId() ?? "", name, paths).catch((e) => `Refused: ${e}`);
  };
  const confined = Object.entries(tools).map(([name, t]) => {
    const { execute, needsApproval } = t;
    return [
      name,
      {
        ...t,
        ...(needsApproval && {
          needsApproval: async (input: never, options: never) =>
            !(await refusal(name, input)) &&
            (typeof needsApproval === "function" ? needsApproval(input, options) : needsApproval),
        }),
        ...(execute && {
          execute: async (input: never, options: never) => {
            const error = await refusal(name, input);
            return error ? { error } : execute(input, options);
          },
        }),
      },
    ];
  });
  return Object.fromEntries(confined) as ToolSet;
}

/**
 * `needsApproval` for read tools: reads outside the open workspace pause for
 * the user. With no workspace open there is no project boundary to enforce.
 */
export async function isOutsideProject(
  ctx: ToolContext,
  rawPath: string,
): Promise<boolean> {
  const root = ctx.getWorkspaceRoot();
  if (!root) return false;
  let abs: string;
  try {
    abs = resolvePath(rawPath, ctx.getCwd());
  } catch {
    return true;
  }
  // Canonical forms resolve symlinks and `..`; a path that does not exist yet
  // keeps its literal form, which isInsideDir treats strictly.
  const [p, r] = await Promise.all(
    [abs, root].map((x) => native.canonicalize(x).catch(() => x)),
  );
  return !isInsideDir(p, r);
}

export function resolvePath(rawPath: string, cwd: string | null): string {
  if (rawPath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(rawPath))
    return rawPath;
  if (!cwd)
    throw new Error(
      `cannot resolve relative path "${rawPath}": no active terminal cwd. Pass an absolute path.`,
    );
  const sep = cwd.includes("\\") && !cwd.includes("/") ? "\\" : "/";
  return cwd.endsWith(sep) ? `${cwd}${rawPath}` : `${cwd}${sep}${rawPath}`;
}
