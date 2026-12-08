import { useEffect, useState } from "react";
import { loadGitWorktreeChoice, saveGitWorktreeChoice } from "@/modules/ai/lib/agents";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { useAgentsStore } from "@/modules/ai/store/agentsStore";
import { modelLabel } from "@/modules/ai/components/AgentTaskHeader";

const WRITES = new Set(["edit", "multi_edit", "write_file", "create_directory"]);
const RUNS = new Set(["bash_run", "bash_background", "run_tests", "run_app"]);

/**
 * Specialist roles (agent-roles.toml, agent_roles.rs): what each may do, and
 * the file to edit. Pick one from the agent switcher; the main agent can also
 * hand subtasks to them.
 */
export function SpecialistsBlock() {
  const roles = useAgentsStore((s) => s.rolesFile);
  const path = useAgentsStore((s) => s.rolesPath);
  const error = useAgentsStore((s) => s.rolesError);
  const reload = useAgentsStore((s) => s.reloadRoles);

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium tracking-tight text-muted-foreground">Specialists</span>
        <span className="flex items-center gap-1">
          {path ? (
            <button
              type="button"
              onClick={() => useChatStore.getState().live.openFileAt(path, 1)}
              className="h-6 rounded px-1.5 text-[11px] font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              title={path}
            >
              Edit roles file
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void reload()}
            className="h-6 rounded px-1.5 text-[11px] font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            Reload
          </button>
        </span>
      </div>
      {error ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11px] text-destructive">{error}</p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {roles.map((r) => {
          const can = [
            "reads",
            r.tools.some((t) => WRITES.has(t)) ? "edits files" : null,
            r.tools.some((t) => RUNS.has(t)) ? "runs commands" : null,
          ].filter(Boolean);
          return (
            <li key={r.id} className="flex flex-col gap-0.5 rounded-md border border-border bg-card/60 px-2.5 py-2">
              <span className="flex items-center gap-2">
                <span className="text-[12px] font-medium text-foreground">{r.name}</span>
                <span className="text-[11px] text-muted-foreground">{r.description}</span>
              </span>
              <span className="text-[10.5px] text-muted-foreground" title={r.tools.join(", ")}>
                {`${can.join(", ")} · ${r.tools.length} tools · ${r.model ? modelLabel(r.model) : "panel model"}`}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] leading-snug text-muted-foreground">
        Writing files and running commands still ask for your approval. A running task keeps the role it started with.
      </p>
      <WorkingCopyChoice />
    </section>
  );
}

const CHOICES = [
  { value: null, label: "Ask" },
  { value: "yes", label: "Git worktrees" },
  { value: "no", label: "File copies" },
] as const;

/** How delegated agents get an isolated working copy in a Git project. */
function WorkingCopyChoice() {
  const [choice, setChoice] = useState<"yes" | "no" | null>(null);
  useEffect(() => {
    void loadGitWorktreeChoice().then(setChoice).catch(() => {});
  }, []);
  const pick = (v: "yes" | "no" | null) => {
    setChoice(v);
    // "Ask" clears the saved answer: the next plan asks again.
    void saveGitWorktreeChoice(v ?? "ask");
  };
  return (
    <div className="mt-1 flex items-center justify-between gap-3">
      <span className="flex flex-col">
        <span className="text-[12px] font-medium text-foreground">Agent working copies in Git projects</span>
        <span className="text-[11px] text-muted-foreground">Each delegated agent works in its own copy.</span>
      </span>
      <fieldset className="flex shrink-0 overflow-hidden rounded-md border border-border" aria-label="Agent working copies in Git projects">
        {CHOICES.map((c) => (
          <button
            key={c.label}
            type="button"
            aria-pressed={choice === c.value}
            onClick={() => pick(c.value)}
            className={
              choice === c.value
                ? "h-7 bg-brand-strong/15 px-2 text-[11px] font-semibold text-brand-strong outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                : "h-7 px-2 text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            }
          >
            {c.label}
          </button>
        ))}
      </fieldset>
    </div>
  );
}
