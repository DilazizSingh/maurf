import {
  Add01Icon,
  AiMagicIcon,
  FileExportIcon,
  FileImportIcon,
  LockIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  BLANK,
  deleteAgent,
  draftAgent,
  duplicate,
  exportAgents,
  importAgents,
  isTemplate,
  permissionWords,
  saveAsTemplate,
  stopTest,
  testAgent,
  trustProject,
} from "../../lib/agentLibrary";
import { AGENT_COLOR, type AgentIconId, ROLE_PREFIX } from "../../lib/agents";
import type { LoadedAgent } from "../../lib/native";
import { useAgentsStore } from "../../store/agentsStore";
import { useChatStore } from "../../store/chatStore";
import { useMissionStore } from "../../store/missionStore";
import { isTaskActive, useTaskStore } from "../../store/taskStore";
import { modelLabel } from "../AgentTaskHeader";
import { AGENT_ICONS } from "../AgentSwitcher";
import { Transcript } from "./AgentDetail";
import { AgentEditor } from "./AgentEditor";
import { Empty, SECTION } from "./shared";

const SOURCE: Record<LoadedAgent["source"], string> = {
  global: "Your agent",
  project: "This project",
  template: "Built-in template",
  "user-template": "Your template",
};

const fail = (title: string) => (e: unknown) =>
  toast.error(title, { description: String(e) });

/**
 * The agent library, a view of Mission Control: the user's agents, the open
 * project's, and templates. Agents are files (agent_defs.rs); this creates,
 * edits, tests, shares and trusts them.
 */
export function Library() {
  const library = useAgentsStore((s) => s.library);
  const error = useAgentsStore((s) => s.libraryError);
  const { picked, edit, describing } = useMissionStore(
    useShallow((s) => ({
      picked: s.picked,
      edit: s.edit,
      describing: s.describing,
    })),
  );
  const setLibrary = useMissionStore((s) => s.setLibrary);

  // Files may have changed on disk since they were read.
  useEffect(() => {
    void useAgentsStore.getState().reloadRoles();
  }, []);

  const all = [...(library?.agents ?? []), ...(library?.templates ?? [])];
  const selected = all.find((a) => a.id === picked);
  const own = library?.agents.filter((a) => a.source === "global") ?? [];
  const project = library?.agents.filter((a) => a.source === "project") ?? [];
  const templates = library?.templates ?? [];

  const runImport = () =>
    void importAgents("global").then((done) => {
      if (!done) return;
      const added = done.added.length;
      toast(
        added
          ? `Imported ${added} agent${added === 1 ? "" : "s"}`
          : "Nothing was imported",
        {
          description:
            done.skipped.map((s) => `${s.file}: ${s.error}`).join("\n") ||
            undefined,
        },
      );
      if (done.added[0])
        setLibrary({ picked: done.added[0], edit: null, describing: false });
    }, fail("Not imported"));

  return (
    <div className="flex min-h-0 flex-1">
      <aside
        aria-label="Agents"
        className="flex w-72 shrink-0 flex-col border-r border-border"
      >
        <div className="flex shrink-0 flex-wrap gap-1 p-2.5">
          <Button
            size="xs"
            className="rounded-md"
            onClick={() =>
              setLibrary({
                edit: {
                  id: null,
                  scope: "global",
                  markdown: false,
                  def: BLANK,
                  note: null,
                },
                describing: false,
              })
            }
          >
            <HugeiconsIcon icon={Add01Icon} size={12} strokeWidth={2} />
            New agent
          </Button>
          <Button
            size="xs"
            variant="outline"
            className="rounded-md"
            onClick={() => setLibrary({ describing: true, edit: null })}
          >
            <HugeiconsIcon icon={AiMagicIcon} size={12} strokeWidth={1.75} />
            Describe one
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="rounded-md"
            onClick={runImport}
          >
            <HugeiconsIcon icon={FileImportIcon} size={12} strokeWidth={1.75} />
            Import
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-3">
          {error ? (
            <p className="px-1.5 text-[11.5px] text-destructive">{error}</p>
          ) : null}
          {library?.project?.needs_trust ? (
            <TrustBanner agents={project} hash={library.project.hash} />
          ) : null}
          <Group
            title="Your agents"
            empty="Agents you make or import show here. Start from a template below."
            agents={own}
            picked={picked}
            action={
              own.length + project.length > 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    void exportAgents(
                      [...own, ...project].map((a) => a.id),
                      "maurf-agents",
                    ).then(
                      (ok) => ok && toast("Exported the agents as one file"),
                      fail("Not exported"),
                    )
                  }
                  className="rounded px-1 text-[10.5px] font-medium text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Export all
                </button>
              ) : null
            }
          />
          {library?.project_dir ? (
            <Group
              title="This project"
              empty="Agents in .maurf/agents travel with the project through Git."
              agents={project}
              picked={picked}
              action={
                library.project?.trusted ? (
                  <button
                    type="button"
                    onClick={() =>
                      void trustProject(
                        library.project?.hash ?? "",
                        false,
                      ).catch(fail("Not changed"))
                    }
                    className="rounded px-1 text-[10.5px] font-medium text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                    title="Turn off this project's agents that can change files, run commands or use the network"
                  >
                    Trusted · Stop trusting
                  </button>
                ) : null
              }
            />
          ) : null}
          <Group
            title="Templates"
            empty=""
            agents={templates}
            picked={picked}
          />
          {library?.errors.length ? (
            <section
              aria-label="Files that did not load"
              className="flex flex-col gap-1 px-1.5"
            >
              <h3 className={SECTION}>Not loaded</h3>
              {library.errors.map((e) => (
                <p
                  key={e.file}
                  className="text-[11px] leading-snug text-destructive"
                  title={e.file}
                >
                  <span className="font-medium">
                    {e.file.split(/[\\/]/).pop()}
                  </span>
                  : {e.error}
                </p>
              ))}
            </section>
          ) : null}
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        {edit ? (
          <AgentEditor
            key={`${edit.id ?? "new"}-${edit.note ?? ""}`}
            edit={edit}
          />
        ) : describing ? (
          <Describe />
        ) : selected ? (
          <AgentView key={selected.id} a={selected} />
        ) : (
          <Empty title="Pick an agent, or make one">
            Agents are plain files: TOML, or Markdown with front matter. Yours
            live in {library?.global_dir ?? "the app's config folder"}; a
            project's in its .maurf/agents folder. Each one gets only the tools
            and permissions its file grants.
          </Empty>
        )}
      </main>
    </div>
  );
}

function AgentIcon({ a, size = "sm" }: { a: LoadedAgent; size?: "sm" | "lg" }) {
  const color = AGENT_COLOR[a.def.color] ?? AGENT_COLOR.slate;
  const Icon = AGENT_ICONS[a.def.icon as AgentIconId] ?? AGENT_ICONS.spark;
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-md",
        color.chip,
        color.text,
        size === "lg" ? "size-10" : "size-7",
      )}
    >
      <HugeiconsIcon
        icon={Icon}
        size={size === "lg" ? 19 : 14}
        strokeWidth={1.75}
      />
    </span>
  );
}

function Group({
  title,
  empty,
  agents,
  picked,
  action,
}: {
  title: string;
  empty: string;
  agents: LoadedAgent[];
  picked: string | null;
  action?: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between px-1.5 pb-1">
        <h3 className={SECTION}>{title}</h3>
        {action}
      </div>
      {agents.length === 0 && empty ? (
        <p className="px-1.5 text-[11.5px] leading-snug text-muted-foreground">
          {empty}
        </p>
      ) : null}
      {agents.map((a) => (
        <button
          key={a.id}
          type="button"
          aria-current={a.id === picked ? "true" : undefined}
          onClick={() =>
            useMissionStore
              .getState()
              .setLibrary({ picked: a.id, edit: null, describing: false })
          }
          className={cn(
            "flex min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            a.id === picked ? "bg-accent" : "hover:bg-accent/50",
          )}
        >
          <AgentIcon a={a} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-[12.5px] font-medium text-foreground">
                {a.def.name}
              </span>
              {a.enabled ? null : (
                <HugeiconsIcon
                  icon={LockIcon}
                  size={11}
                  strokeWidth={2}
                  className="shrink-0 text-warning"
                  aria-label="Turned off"
                />
              )}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              {permissionWords(a.def).join(" · ")}
            </span>
          </span>
        </button>
      ))}
    </section>
  );
}

/** A project's agents that could change something wait for the user's trust. */
function TrustBanner({
  agents,
  hash,
}: {
  agents: LoadedAgent[];
  hash: string;
}) {
  const elevated = agents.filter((a) => a.elevated);
  const [busy, setBusy] = useState(false);
  return (
    <section
      role="alert"
      aria-label="Project agents need your trust"
      className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-card p-2.5 text-[11.5px]"
    >
      <p className="font-medium text-foreground">
        This project brings agents that can change things
      </p>
      <p className="leading-snug text-muted-foreground">
        They came with the project's files, so they stay off until you trust
        them. Read what each may do:
      </p>
      <ul className="flex flex-col gap-1">
        {elevated.map((a) => (
          <li key={a.id} className="flex flex-col">
            <span className="font-medium text-foreground">{a.def.name}</span>
            <span className="text-muted-foreground">
              {permissionWords(a.def).join(" · ")}
              {a.def.permissions.commands.length &&
              !a.def.permissions.commands.includes("*")
                ? `: ${a.def.permissions.commands.join(", ")}`
                : ""}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex justify-end">
        <Button
          size="xs"
          variant="outline"
          className="rounded-md"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void trustProject(hash, true)
              .catch(fail("Not trusted"))
              .finally(() => setBusy(false));
          }}
        >
          Trust these agents
        </Button>
      </div>
    </section>
  );
}

function AgentView({ a }: { a: LoadedAgent }) {
  const template = isTemplate(a);
  const [confirm, setConfirm] = useState(false);
  const activeId = useAgentsStore((s) => s.activeId);
  const setLibrary = useMissionStore((s) => s.setLibrary);
  const inChat = activeId === `${ROLE_PREFIX}${a.id}`;
  const d = a.def;
  const model =
    !d.model || d.model === "routing"
      ? "Routing chooses"
      : ["coding", "reasoning", "fast"].includes(d.model)
        ? `Any ${d.model} model`
        : modelLabel(d.model);
  const fileName = a.file.split(/[\\/]/).pop();

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-6">
        <header className="flex items-start gap-3">
          <AgentIcon a={a} size="lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="truncate text-[17px] font-semibold tracking-tight text-foreground">
              {d.name}
            </h2>
            <p className="text-[12.5px] text-muted-foreground">
              {d.description || "No description."}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {SOURCE[a.source]}
              {fileName ? (
                <>
                  {" · "}
                  <button
                    type="button"
                    onClick={() =>
                      useChatStore.getState().live.openFileAt(a.file, 1)
                    }
                    className="rounded font-mono underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    title={a.file}
                  >
                    {fileName}
                  </button>
                </>
              ) : null}
            </p>
          </div>
        </header>

        {a.enabled ? null : (
          <p
            role="status"
            className="rounded-md border border-warning/40 bg-card px-3 py-2 text-[12px] text-foreground"
          >
            <span className="font-medium text-warning">Turned off.</span>{" "}
            {a.why_disabled}
          </p>
        )}

        <div className="flex flex-wrap gap-1.5">
          {template ? (
            <Button
              size="sm"
              className="rounded-md text-[12px]"
              onClick={() => setLibrary({ edit: duplicate(a) })}
            >
              Use this template
            </Button>
          ) : (
            <Button
              size="sm"
              className="rounded-md text-[12px]"
              disabled={!a.enabled || inChat}
              onClick={() =>
                useAgentsStore.getState().setActiveId(`${ROLE_PREFIX}${a.id}`)
              }
              title="Make it the agent of the chat panel's next task"
            >
              {inChat ? "Used in chat" : "Use in chat"}
            </Button>
          )}
          {a.source === "template" ? null : (
            <Button
              size="sm"
              variant="outline"
              className="rounded-md text-[12px]"
              onClick={() =>
                setLibrary({
                  edit: {
                    id: a.id,
                    scope: "global",
                    markdown: a.markdown,
                    def: a.def,
                    note: null,
                  },
                })
              }
            >
              Edit
            </Button>
          )}
          {template ? null : (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="rounded-md text-[12px]"
                onClick={() => setLibrary({ edit: duplicate(a) })}
              >
                Duplicate
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="rounded-md text-[12px]"
                onClick={() =>
                  void saveAsTemplate(a).then((id) => {
                    toast(`Saved ${d.name} as a template`);
                    setLibrary({ picked: id });
                  }, fail("Not saved"))
                }
              >
                Save as template
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="rounded-md text-[12px]"
            onClick={() =>
              void exportAgents(
                [a.id],
                a.id.replace(/^template:(user:)?|^@/, ""),
              ).then(
                (ok) => ok && toast(`Exported ${d.name}`),
                fail("Not exported"),
              )
            }
          >
            <HugeiconsIcon icon={FileExportIcon} size={12} strokeWidth={1.75} />
            Export
          </Button>
          {a.source === "template" ? null : (
            <Button
              size="sm"
              variant="ghost"
              className="rounded-md text-[12px] text-destructive hover:text-destructive"
              onClick={() => setConfirm(true)}
            >
              Delete
            </Button>
          )}
        </div>
        {confirm ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-card px-3 py-2 text-[12px]"
          >
            <span className="min-w-48 flex-1 text-foreground">
              Delete {d.name}? This removes {fileName}
              {a.source === "project" ? " from the project" : ""}.
            </span>
            <Button
              size="xs"
              variant="ghost"
              className="rounded-md"
              onClick={() => setConfirm(false)}
            >
              Keep it
            </Button>
            <Button
              size="xs"
              variant="destructive"
              className="rounded-md"
              onClick={() =>
                void deleteAgent(a.id).then(() => {
                  setLibrary({ picked: null });
                  toast(`Deleted ${d.name}`);
                }, fail("Not deleted"))
              }
            >
              Delete {d.name}
            </Button>
          </div>
        ) : null}

        <dl className="grid gap-x-6 gap-y-3 rounded-lg border border-border bg-card p-4 text-[12px] sm:grid-cols-2">
          <Fact term="Permissions">{permissionWords(d).join(" · ")}</Fact>
          <Fact term="Model">{model}</Fact>
          <Fact term="Commands">
            {d.permissions.commands.length === 0
              ? "None"
              : d.permissions.commands.includes("*")
                ? "Any command"
                : d.permissions.commands.join(", ")}
          </Fact>
          <Fact term="Step limit">{d.max_steps ?? "The app's limit"}</Fact>
          <Fact term={`Tools it gets (${a.tools.length})`} wide>
            <span className="font-mono text-[11px]">
              {a.tools.join(", ") || "None: it can only answer."}
            </span>
          </Fact>
          {d.context.focus.length || d.context.ignore.length ? (
            <Fact term="Context" wide>
              {d.context.focus.length
                ? `Focus on ${d.context.focus.join(", ")}`
                : ""}
              {d.context.focus.length && d.context.ignore.length ? "; " : ""}
              {d.context.ignore.length
                ? `leave alone ${d.context.ignore.join(", ")}`
                : ""}
            </Fact>
          ) : null}
        </dl>

        {a.problems.length ? (
          <ul
            aria-label="Checks"
            className="flex flex-col gap-0.5 text-[11.5px]"
          >
            {a.problems.map((p) => (
              <li
                key={`${p.field}-${p.message}`}
                className={
                  p.level === "error" ? "text-destructive" : "text-warning"
                }
              >
                <span className="font-medium">
                  {p.level === "error" ? "Fix" : "Note"}
                </span>{" "}
                · {p.message}
              </li>
            ))}
          </ul>
        ) : null}

        <section aria-labelledby="mc-instr" className="flex flex-col gap-1.5">
          <h3 id="mc-instr" className={SECTION}>
            Role instructions
          </h3>
          <p className="whitespace-pre-wrap rounded-lg border border-border/70 bg-muted/30 px-4 py-3 text-[12.5px] leading-relaxed text-foreground/90">
            {d.instructions}
          </p>
        </section>

        {template ? null : <TestRun a={a} />}
      </div>
    </div>
  );
}

function Fact({
  term,
  wide,
  children,
}: {
  term: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-0.5", wide && "sm:col-span-2")}
    >
      <dt className="text-[11px] text-muted-foreground">{term}</dt>
      <dd className="break-words text-foreground">{children}</dd>
    </div>
  );
}

const SAMPLE =
  "Look around this project and tell me how you would approach a typical task in your area. Name the files you would start with.";

/** Tries the saved agent on a prompt in its own chat, read-only. */
function TestRun({ a }: { a: LoadedAgent }) {
  const trial = useMissionStore((s) =>
    s.trial?.agent === a.id ? s.trial : null,
  );
  const running = useTaskStore((s) =>
    trial ? isTaskActive(s.bySession[trial.session]) : false,
  );
  const [prompt, setPrompt] = useState(SAMPLE);
  const id = useId();
  return (
    <section aria-labelledby={`${id}-h`} className="flex flex-col gap-2">
      <h3 id={`${id}-h`} className={SECTION}>
        Test run
      </h3>
      <p className="text-[11.5px] text-muted-foreground">
        Read-only: it can look at the project, but nothing it does changes files
        or runs commands.
      </p>
      <label htmlFor={id} className="sr-only">
        Sample prompt
      </label>
      <textarea
        id={id}
        rows={2}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        className="field-sizing-content max-h-40 min-h-14 w-full resize-none rounded-md border border-border bg-card px-2.5 py-2 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="flex justify-end gap-1.5">
        {running && trial ? (
          <Button
            size="sm"
            variant="destructive"
            className="rounded-md text-[12px]"
            onClick={() => void stopTest(trial.session)}
          >
            Stop
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="rounded-md text-[12px]"
          disabled={!a.enabled || running || !prompt.trim()}
          title={a.enabled ? undefined : "Turned off agents can't run"}
          onClick={() =>
            useMissionStore.getState().setLibrary({
              trial: {
                agent: a.id,
                session: testAgent(a.id, a.def.name, prompt),
              },
            })
          }
        >
          Run the test
        </Button>
      </div>
      {trial ? (
        <div className="h-96 overflow-hidden rounded-lg border border-border bg-background">
          <Transcript key={trial.session} chat={trial.session} />
        </div>
      ) : null}
    </section>
  );
}

/** The selected model drafts an agent from a description; the user reviews it in the editor. */
function Describe() {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const def = await draftAgent(text);
      useMissionStore.getState().setLibrary({
        describing: false,
        edit: {
          id: null,
          scope: "global",
          markdown: false,
          def,
          note: "Drafted by the model from your description. Review every part before you save it.",
        },
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !busy) void run();
      }}
      className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-6 py-8"
    >
      <h2 className="text-[17px] font-semibold tracking-tight text-foreground">
        Describe the agent you want
      </h2>
      <p className="text-[12.5px] leading-relaxed text-muted-foreground">
        The chat's model drafts its definition with the fewest permissions the
        job needs. Nothing is saved until you review it.
      </p>
      <label htmlFor={id} className="text-[12px] font-medium text-foreground">
        What should it do?
      </label>
      <textarea
        id={id}
        // biome-ignore lint/a11y/noAutofocus: the form is the only thing on screen
        autoFocus
        rows={5}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        placeholder="For example: reviews database migrations for data loss and locking problems, and runs our migration tests"
        className="field-sizing-content max-h-64 min-h-28 w-full resize-none rounded-md border border-border bg-card px-3 py-2.5 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="flex items-center gap-2">
        <p
          role={error ? "alert" : undefined}
          className={cn(
            "min-w-0 flex-1 text-[11.5px]",
            error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {error ?? (busy ? "Drafting…" : "Ctrl+Enter drafts it.")}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="rounded-md text-[12px]"
          onClick={() =>
            useMissionStore.getState().setLibrary({ describing: false })
          }
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          className="rounded-md text-[12px]"
          disabled={busy || !text.trim()}
        >
          Draft the agent
        </Button>
      </div>
    </form>
  );
}
