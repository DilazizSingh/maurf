import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { PROVIDERS } from "../config";
import { modelLabel } from "../lib/modelOptions";
import type { InstructionSource, TeamChoice } from "../lib/native";
import {
  chooseModels,
  connectedProviders,
  exportOwnConfig,
  importConfig,
  keyOf,
  loadProject,
  saveInstructions,
  shareOwnConfig,
  trustInstructions,
} from "../lib/teamSetup";
import { formatCost, formatTokens } from "../lib/usage";
import { useChatStore } from "../store/chatStore";
import { type ProjectTab, useProjectStore } from "../store/projectStore";
import { Chip } from "./HistoryView";
import { MemoryView } from "./MemoryView";
import { SharedChats } from "./SharedChats";

export const providerLabel = (id: string) =>
  PROVIDERS.find((p) => p.id === id)?.label ?? id;
const fail = (title: string) => (e: unknown) =>
  toast.error(title, { description: String(e) });
const waiting = (s: InstructionSource) =>
  s.status === "new" || s.status === "changed";

/** Providers the user can run now, kept fresh as keys change. */
export function useConnected(): string[] {
  useChatStore((s) => s.apiKeys);
  useChatStore((s) => s.invalidProviders);
  usePreferencesStore((s) => s.customEndpoints);
  return connectedProviders();
}

/**
 * What the open project shares about AI, docked in the AI panel: the agent's
 * memory, the team's instructions and model config, and shared conversations.
 * All of it lives in the project's files (team.rs, share.rs, memory.rs).
 */
export function ProjectView() {
  const tab = useProjectStore((s) => s.tab);
  const instructions = useProjectStore((s) => s.instructions);
  const models = useProjectStore((s) => s.models);
  const set = useProjectStore((s) => s.set);

  // The files may have changed since they were read.
  useEffect(() => {
    void loadProject();
  }, []);

  const tabs: [ProjectTab, string, number][] = [
    ["memory", "Memory", 0],
    [
      "instructions",
      "Instructions",
      instructions?.sources.filter(waiting).length ?? 0,
    ],
    ["models", "Team models", models?.pending && !models.error ? 1 : 0],
    ["chats", "Shared chats", 0],
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap gap-1 border-b border-border px-2 py-1.5">
        {tabs.map(([id, label, attention]) => (
          <Chip key={id} on={tab === id} onClick={() => set({ tab: id })}>
            <span className="flex items-center gap-1.5">
              {label}
              {attention ? (
                <>
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full bg-attention"
                  />
                  <span className="sr-only">, needs you</span>
                </>
              ) : null}
            </span>
          </Chip>
        ))}
      </div>
      {tab === "memory" ? (
        <MemoryView />
      ) : tab === "instructions" ? (
        <Instructions />
      ) : tab === "models" ? (
        <Models />
      ) : (
        <SharedChats />
      )}
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-3 py-6 text-center text-[12px] leading-relaxed text-muted-foreground">
      {children}
    </p>
  );
}

// ---- instructions --------------------------------------------------------------------

const STATUS: Record<
  InstructionSource["status"],
  { label: string; tone: string }
> = {
  missing: { label: "None yet", tone: "text-muted-foreground" },
  new: { label: "Waiting for your trust", tone: "text-attention" },
  changed: { label: "Changed since you trusted it", tone: "text-attention" },
  trusted: { label: "Applied", tone: "text-success" },
  declined: { label: "Not used", tone: "text-muted-foreground" },
};

function Instructions() {
  const root = useProjectStore((s) => s.root);
  const data = useProjectStore((s) => s.instructions);
  const error = useProjectStore((s) => s.error);
  const own = usePreferencesStore((s) => s.customInstructions);
  if (!root)
    return <Note>Open a folder to see the instructions its team shares.</Note>;
  if (!data)
    return <Note>{error ?? "Reading the project's instructions…"}</Note>;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3 text-[12px]">
      <p className="leading-relaxed text-muted-foreground">
        Every chat and agent here follows, in this order: your own instructions,
        then the project's below, then the agent's.
        {data.tokens ? (
          <>
            {" "}
            The project's add{" "}
            <span className="font-medium text-foreground tabular-nums">
              ~{formatTokens(data.tokens)} tokens
            </span>{" "}
            to every request{data.clipped ? ", shortened to fit" : ""}.
          </>
        ) : null}
      </p>
      <section className="flex flex-col gap-1 rounded-md border border-border bg-card/60 px-2.5 py-2">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 font-medium text-foreground">
            Your instructions
          </span>
          <span className="text-[11px] text-muted-foreground">
            {own.trim() ? "Applied first" : "None"}
          </span>
        </div>
        <p className="line-clamp-2 text-[11.5px] text-muted-foreground">
          {own.trim() || "Add your own in AI settings → Agents."}
        </p>
        <button
          type="button"
          onClick={() => useChatStore.getState().openAiSettings()}
          className="self-end rounded px-1.5 py-0.5 text-[11px] font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          Edit in AI settings
        </button>
      </section>
      {data.sources.map((s) => (
        <SourceCard key={s.file} s={s} />
      ))}
    </div>
  );
}

function SourceCard({ s }: { s: InstructionSource }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [shown, setShown] = useState(waiting(s));
  const [busy, setBusy] = useState(false);
  const id = useId();
  const run = (work: Promise<unknown>, after?: () => void) => {
    setBusy(true);
    void work.then(after, fail("Not changed")).finally(() => setBusy(false));
  };
  const st = STATUS[s.status];
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex flex-col gap-2 rounded-md border bg-card/60 px-2.5 py-2",
        waiting(s) ? "border-attention/50" : "border-border",
      )}
    >
      <div className="flex items-center gap-2">
        <h3
          id={id}
          className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium text-foreground"
          title={s.path}
        >
          {s.file}
        </h3>
        <span className={cn("shrink-0 text-[11px] font-medium", st.tone)}>
          {st.label}
        </span>
      </div>
      {s.error ? (
        <p className="text-[11.5px] text-destructive">{s.error}</p>
      ) : null}
      {waiting(s) ? (
        <p className="text-[11.5px] leading-snug text-foreground">
          It came with the project's files. Read it before it applies:
          instructions steer every chat and agent here, and a file like this can
          try to make them do what you did not ask.
        </p>
      ) : null}
      {editing !== null ? (
        <>
          <label htmlFor={`${id}-e`} className="sr-only">
            {s.file}
          </label>
          <textarea
            id={`${id}-e`}
            // biome-ignore lint/a11y/noAutofocus: the user just asked to edit it
            autoFocus
            rows={10}
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
            placeholder={
              "For example:\n- Use pnpm, never npm.\n- Every change comes with a test."
            }
            className="field-sizing-content max-h-96 min-h-32 w-full resize-none rounded-md border border-border bg-background px-2.5 py-2 font-mono text-[11.5px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <div className="flex justify-end gap-1">
            <Button
              size="xs"
              variant="ghost"
              className="rounded-md"
              onClick={() => setEditing(null)}
            >
              Cancel
            </Button>
            <Button
              size="xs"
              className="rounded-md"
              disabled={busy}
              onClick={() =>
                run(saveInstructions(s.file, editing), () => setEditing(null))
              }
            >
              Save and apply
            </Button>
          </div>
        </>
      ) : (
        <>
          {s.status !== "missing" && shown ? (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-border/70 bg-background px-2 py-1.5 font-mono text-[11px] leading-relaxed text-foreground/90">
              {s.content || "(empty)"}
            </pre>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-1">
            {s.status !== "missing" ? (
              <span className="mr-auto text-[11px] tabular-nums text-muted-foreground">
                ~{formatTokens(s.tokens)} tokens
                {s.clipped ? " · only the start is read" : ""}
              </span>
            ) : (
              <span className="mr-auto text-[11px] text-muted-foreground">
                Shared with the team through Git once you commit it.
              </span>
            )}
            {s.status !== "missing" && !waiting(s) ? (
              <Button
                size="xs"
                variant="ghost"
                className="rounded-md"
                aria-expanded={shown}
                onClick={() => setShown(!shown)}
              >
                {shown ? "Hide" : "Show"}
              </Button>
            ) : null}
            {waiting(s) ? (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  className="rounded-md"
                  disabled={busy}
                  onClick={() => run(trustInstructions(s.file, s.hash, false))}
                >
                  Don't use it
                </Button>
                <Button
                  size="xs"
                  className="rounded-md"
                  disabled={busy}
                  onClick={() => run(trustInstructions(s.file, s.hash, true))}
                >
                  Trust and apply
                </Button>
              </>
            ) : s.status === "declined" ? (
              <Button
                size="xs"
                variant="outline"
                className="rounded-md"
                disabled={busy}
                onClick={() => run(trustInstructions(s.file, s.hash, true))}
              >
                Use it
              </Button>
            ) : s.status === "trusted" ? (
              <Button
                size="xs"
                variant="ghost"
                className="rounded-md"
                disabled={busy}
                onClick={() => run(trustInstructions(s.file, s.hash, false))}
              >
                Stop using
              </Button>
            ) : null}
            {waiting(s) || s.error ? null : (
              <Button
                size="xs"
                variant="outline"
                className="rounded-md"
                onClick={() => setEditing(s.content)}
              >
                {s.status === "missing" ? "Create" : "Edit"}
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// ---- team models ---------------------------------------------------------------------------

const CHOICE: Record<TeamChoice, string> = {
  accept: "You use the team's config here.",
  merge: "Merged: your own settings win where you set them.",
  ignore: "Ignored: your own settings apply.",
};

function Models() {
  const root = useProjectStore((s) => s.root);
  const view = useProjectStore((s) => s.models);
  const connected = useConnected();
  const saved = usePreferencesStore((s) => s);
  const [busy, setBusy] = useState(false);
  const [replace, setReplace] = useState(false);
  if (!root)
    return <Note>Open a folder to see the models its team recommends.</Note>;
  if (!view) return <Note>Reading the project's model config…</Note>;
  const run = (work: Promise<unknown>, done?: string) => {
    setBusy(true);
    void work
      .then((ok) => {
        if (done && ok !== false) toast(done);
      }, fail("Not done"))
      .finally(() => setBusy(false));
  };
  const tools = (
    <div className="flex flex-wrap justify-end gap-1 border-t border-border/70 pt-2">
      <Button
        size="xs"
        variant="ghost"
        className="rounded-md"
        disabled={busy}
        onClick={() => run(importConfig(), "Imported into the project")}
      >
        Import…
      </Button>
      <Button
        size="xs"
        variant="ghost"
        className="rounded-md"
        disabled={busy}
        onClick={() => run(exportOwnConfig(), "Exported your settings")}
      >
        Export mine…
      </Button>
      <Button
        size="xs"
        variant="outline"
        className="rounded-md"
        disabled={busy}
        onClick={() =>
          view.exists
            ? setReplace(true)
            : run(shareOwnConfig(), "Saved in .maurf/models.toml")
        }
      >
        Share mine with the project
      </Button>
    </div>
  );
  const confirm = replace ? (
    <div
      role="alert"
      className="flex flex-col gap-1.5 rounded-md border border-destructive/40 bg-card px-2.5 py-2 text-[11.5px]"
    >
      <p className="text-foreground">
        Replace the project's .maurf/models.toml with your settings? Teammates
        get it on their next pull.
      </p>
      <div className="flex justify-end gap-1">
        <Button
          size="xs"
          variant="ghost"
          className="rounded-md"
          onClick={() => setReplace(false)}
        >
          Keep it
        </Button>
        <Button
          size="xs"
          variant="destructive"
          className="rounded-md"
          onClick={() => {
            setReplace(false);
            run(shareOwnConfig(), "Saved in .maurf/models.toml");
          }}
        >
          Replace the project's config
        </Button>
      </div>
    </div>
  ) : null;

  if (!view.exists || !view.config)
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3 text-[12px]">
        {view.error ? (
          <p className="rounded-md border border-destructive/40 bg-card px-2.5 py-2 text-[11.5px] text-destructive">
            .maurf/models.toml can't be used: {view.error}
          </p>
        ) : (
          <p className="leading-relaxed text-muted-foreground">
            No team model config yet. Share yours so the team gets the same
            recommended models, Auto rules, fallbacks and budgets through Git.
            It never holds keys: everyone uses their own.
          </p>
        )}
        {confirm}
        {tools}
      </div>
    );

  const c = view.config;
  const missing = [
    ...new Set(
      view.models
        .filter((m) => !connected.includes(m.provider))
        .map((m) => m.provider),
    ),
  ];
  const can = (ref: string) =>
    connected.includes(ref.split("/")[0]) && !!keyOf(ref);
  const label = (ref: string) => {
    const key = keyOf(ref);
    return key ? modelLabel(key, saved) : ref;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3 text-[12px]">
      {view.pending ? (
        <section className="flex flex-col gap-2 rounded-md border border-attention/50 bg-card/60 px-2.5 py-2">
          <p className="font-medium text-foreground">
            This project shares model settings
          </p>
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            From .maurf/models.toml. Accept uses them here; Merge keeps your own
            where you set them. Nothing changes your keys.
          </p>
          <div className="flex flex-wrap justify-end gap-1">
            {(["ignore", "merge", "accept"] as const).map((choice) => (
              <Button
                key={choice}
                size="xs"
                variant={
                  choice === "accept"
                    ? "default"
                    : choice === "merge"
                      ? "outline"
                      : "ghost"
                }
                className="rounded-md"
                disabled={busy}
                onClick={() => run(chooseModels(choice))}
              >
                {choice === "accept"
                  ? "Accept"
                  : choice === "merge"
                    ? "Merge with mine"
                    : "Ignore"}
              </Button>
            ))}
          </div>
        </section>
      ) : view.choice ? (
        <div className="flex items-center gap-2 text-[11.5px]">
          <span className="min-w-0 flex-1 text-muted-foreground">
            {CHOICE[view.choice]}
          </span>
          <Button
            size="xs"
            variant="ghost"
            className="rounded-md"
            disabled={busy}
            onClick={() => run(chooseModels(null))}
          >
            Change
          </Button>
        </div>
      ) : null}

      {missing.map((p) => (
        <div
          key={p}
          role="status"
          className="flex items-center gap-2 rounded-md border border-warning/40 bg-card/60 px-2.5 py-1.5 text-[11.5px]"
        >
          <span className="min-w-0 flex-1 text-foreground">
            This project's config uses {providerLabel(p)}: add a key to use it.
          </span>
          <Button
            size="xs"
            variant="ghost"
            className="rounded-md"
            onClick={() => useChatStore.getState().openAiSettings()}
          >
            Add key
          </Button>
        </div>
      ))}

      {c.recommended.length ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-[11px] font-medium text-muted-foreground">
            Recommended
          </h3>
          <ul className="flex flex-col gap-0.5">
            {c.recommended.map((r) => (
              <li key={r} className="flex items-center gap-2">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    can(r) ? "bg-success" : "bg-muted-foreground/50",
                  )}
                />
                <span
                  className="min-w-0 flex-1 truncate text-foreground"
                  title={r}
                >
                  {label(r)}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {can(r)
                    ? "Available"
                    : connected.includes(r.split("/")[0])
                      ? "Not in this version"
                      : "No key"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {Object.keys(c.routing).length ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-[11px] font-medium text-muted-foreground">
            Auto routing and fallbacks
          </h3>
          <dl className="flex flex-col gap-1">
            {Object.entries(c.routing).map(([task, chain]) => {
              const used = chain.find(can);
              return (
                <div key={task} className="flex flex-col">
                  <dt className="font-medium capitalize text-foreground">
                    {task}
                  </dt>
                  <dd className="text-[11.5px] text-muted-foreground">
                    {chain.map((r, i) => (
                      <span key={r}>
                        {i ? " → " : ""}
                        <span
                          className={cn(
                            r === used
                              ? "font-medium text-success"
                              : !can(r) && "line-through",
                          )}
                        >
                          {label(r)}
                        </span>
                      </span>
                    ))}
                    {used ? null : (
                      <span className="text-warning"> · none you can run</span>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      ) : null}

      {c.budgets.run || c.budgets.daily || c.budgets.monthly ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-[11px] font-medium text-muted-foreground">
            Budgets
          </h3>
          <p className="text-[11.5px] text-foreground">
            {[
              c.budgets.run ? `${formatCost(c.budgets.run)} a run` : null,
              c.budgets.daily ? `${formatCost(c.budgets.daily)} a day` : null,
              c.budgets.monthly
                ? `${formatCost(c.budgets.monthly)} a month`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            {c.budgets.hard_stop ? ", stopping at the limit" : ""}
          </p>
        </section>
      ) : null}
      {confirm}
      {tools}
    </div>
  );
}
