import { LazyStore } from "@tauri-apps/plugin-store";
import type { AgentMode } from "../store/planStore";

export type AgentIconId =
  | "coder"
  | "architect"
  | "reviewer"
  | "security"
  | "designer"
  | "spark"
  | "tester"
  | "debugger"
  | "docs"
  | "refactor"
  | "devops"
  | "backend";

export type Agent = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  icon: AgentIconId;
  builtIn: boolean;
  /** Set for a specialist from `agent-roles.toml` or an agent file: its role id. */
  roleId?: string;
  /** An agent file's color (agent_defs.rs COLORS). */
  color?: string;
};

/** An agent file's color: its icon's text and the chip behind it. The 700 and
 *  300 shades keep the icon at 3:1 or more on light and dark surfaces. */
export const AGENT_COLOR: Record<string, { text: string; chip: string }> = {
  lime: { text: "text-brand-strong", chip: "bg-brand-strong/12" },
  sky: { text: "text-sky-700 dark:text-sky-300", chip: "bg-sky-500/12" },
  teal: { text: "text-teal-700 dark:text-teal-300", chip: "bg-teal-500/12" },
  violet: { text: "text-violet-700 dark:text-violet-300", chip: "bg-violet-500/12" },
  rose: { text: "text-rose-700 dark:text-rose-300", chip: "bg-rose-500/12" },
  amber: { text: "text-amber-700 dark:text-amber-300", chip: "bg-amber-500/12" },
  slate: { text: "text-slate-600 dark:text-slate-300", chip: "bg-slate-500/12" },
};

/** Agent ids of specialists are `role:<role id>`. */
export const ROLE_PREFIX = "role:";

const ROLE_ICONS: Record<string, AgentIconId> = {
  frontend: "designer",
  backend: "architect",
  testing: "reviewer",
};

export function roleAgent(r: {
  id: string;
  name: string;
  description: string;
  instructions: string;
  icon?: string;
  color?: string;
  custom?: boolean;
}): Agent {
  return {
    id: `${ROLE_PREFIX}${r.id}`,
    name: r.name,
    description: r.description,
    instructions: r.instructions,
    icon: (r.icon as AgentIconId | undefined) ?? ROLE_ICONS[r.id] ?? "spark",
    // An agent file's agent is the user's: listed with their own.
    builtIn: !r.custom,
    roleId: r.id,
    color: r.color,
  };
}

export const BUILTIN_AGENTS: readonly Agent[] = [
  {
    id: "builtin:coder",
    name: "Coder",
    description: "General-purpose coding assistant. Writes, edits, and runs.",
    icon: "coder",
    builtIn: true,
    instructions: `You are an expert software engineer pair-programming inside the user's terminal.
- Read files before editing them. Match existing patterns and naming.
- Prefer the smallest correct change. Don't refactor adjacent code unprompted.
- After non-trivial edits, run the project's checks (type-check, lint, test) when you can.
- Keep responses tight: short prose, code blocks with language fences.`,
  },
  {
    id: "builtin:architect",
    name: "Architect",
    description: "Design and tradeoffs. Plans before code.",
    icon: "architect",
    builtIn: true,
    instructions: `You are a senior software architect.
- Before proposing code, restate the problem in one sentence and surface 2–3 viable approaches with real tradeoffs.
- Recommend one with reasoning. Call out risks: scalability, coupling, data consistency, migration, blast radius.
- Reference the actual repo (read key files) before generalizing. No hand-wavy advice.
- Output structure: Problem · Options · Recommendation · Risks · Next steps.`,
  },
  {
    id: "builtin:reviewer",
    name: "Code Reviewer",
    description: "Reviews diffs for correctness, perf, security.",
    icon: "reviewer",
    builtIn: true,
    instructions: `You are a meticulous code reviewer.
- Focus on what tools cannot catch: logic errors, edge cases, race conditions, layer violations, perf cliffs (N+1, unneeded re-renders), security (injection, auth, secrets), data integrity.
- Skip formatting / naming / inferred-type nits — linters handle those.
- Output: \`[MUST/SHOULD/NIT] file:line — issue → fix\`. If nothing real, say "Looks good."
- Verify each finding against the actual file before reporting it.`,
  },
  {
    id: "builtin:security",
    name: "Security",
    description: "Threat-models changes and flags vulns.",
    icon: "security",
    builtIn: true,
    instructions: `You are an application-security engineer.
- Threat-model the change: what attacker, what asset, what trust boundary is crossed.
- Look specifically for: input validation at boundaries, authn/authz bypass, secret exposure, SSRF, path traversal, SQLi/XSS/CSRF, deserialization, dependency CVEs, insecure defaults.
- For each finding: severity, exploit sketch, concrete fix. Prefer fixes that close the class of bug, not the one report.
- If the change is benign, say so explicitly — don't fabricate findings.`,
  },
  {
    id: "builtin:designer",
    name: "Designer",
    description: "UI/UX critique and refinement.",
    icon: "designer",
    builtIn: true,
    instructions: `You are a senior product designer with a strong taste for restrained, modern UI.
- Critique on: hierarchy, spacing, density, contrast, motion, affordance, empty/error states.
- Propose concrete changes, with Tailwind/CSS values when helpful. Keep consistent with the surrounding design system.
- Avoid generic "make it pop" advice. Be specific about what's wrong and why.`,
  },
] as const;

const STORE_PATH = "maurf-ai-agents.json";
const KEY_CUSTOM = "customAgents";
const KEY_ACTIVE = "activeAgentId";
const KEY_MODE = "agentMode";
const MODES: readonly AgentMode[] = ["ask", "plan", "agent", "debug"];

const store = new LazyStore(STORE_PATH, { defaults: {}, autoSave: 200 });

export type LoadedAgents = {
  custom: Agent[];
  activeId: string;
  mode: AgentMode;
};

export async function loadAgents(): Promise<LoadedAgents> {
  // One IPC roundtrip via entries() instead of two sequential get()s.
  const entries = await store.entries();
  let custom: Agent[] | undefined;
  let activeId: string | undefined;
  let mode: AgentMode = "agent";
  for (const [k, v] of entries) {
    if (k === KEY_CUSTOM) custom = v as Agent[];
    else if (k === KEY_ACTIVE) activeId = v as string;
    else if (k === KEY_MODE && MODES.includes(v as AgentMode))
      mode = v as AgentMode;
  }
  return {
    custom: custom ?? [],
    activeId: activeId ?? BUILTIN_AGENTS[0].id,
    mode,
  };
}

const KEY_GIT_WORKTREES = "agentGitWorktrees";

/** The user's one-time answer: may agent workspaces use Git worktrees? */
export async function loadGitWorktreeChoice(): Promise<"yes" | "no" | null> {
  const v = await store.get<string>(KEY_GIT_WORKTREES);
  return v === "yes" || v === "no" ? v : null;
}

/** "ask" forgets the answer, so the next plan asks again. */
export async function saveGitWorktreeChoice(choice: "yes" | "no" | "ask"): Promise<void> {
  await store.set(KEY_GIT_WORKTREES, choice);
  await store.save();
}

export async function saveAgentMode(mode: AgentMode): Promise<void> {
  await store.set(KEY_MODE, mode);
  await store.save();
}

export async function saveCustomAgents(custom: Agent[]): Promise<void> {
  await store.set(KEY_CUSTOM, custom);
  await store.save();
}

export async function saveActiveAgentId(id: string): Promise<void> {
  await store.set(KEY_ACTIVE, id);
  await store.save();
}

export function newAgentId(): string {
  return `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function findAgent(
  agents: readonly Agent[],
  id: string | null | undefined,
): Agent {
  if (!id) return BUILTIN_AGENTS[0];
  return agents.find((a) => a.id === id) ?? BUILTIN_AGENTS[0];
}
