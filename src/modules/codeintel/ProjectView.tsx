import { MessageResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useModelGroups, useModelPrefs } from "@/modules/ai/hooks/useModelOptions";
import { useRoutePlan } from "@/modules/ai/hooks/useRoutePlan";
import { modelLabel, selectedOptionKey } from "@/modules/ai/lib/modelOptions";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { FileIcon } from "@/modules/explorer/FileIcon";
import { joinPath } from "@/modules/explorer/lib/useFileTree";
import {
  ArrowLeft01Icon,
  CodeSquareIcon,
  Folder01Icon,
  HierarchySquare01Icon,
  LinkSquare02Icon,
  PackageIcon,
  Search01Icon,
  SparklesIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  codeIntel,
  type GraphAnswer,
  type GraphNode,
  type GraphOp,
  type ProjectArchitecture,
  type ProjectSummary,
} from "./lib/native";
import { generatesWithoutAsking, rememberGenerate, useProjectStore, type SummaryModel } from "./lib/projectStore";
import { useCodeIntelStore } from "./lib/store";
import { APPROX_HINT, IndexFooter, moveFocus, PanelCenter, PanelTabs, plural } from "./ReferencesView";

type Props = {
  /** Opens `path` at a 1-based line in an editor tab. */
  onOpenFile: (path: string, line: number) => void;
  /** The sidebar is open; nothing is fetched while it is collapsed. */
  visible: boolean;
};

type Open = (rel: string, line?: number) => void;

/** Edits arrive in bursts; the view follows once they pause. */
const SETTLE_MS = 1500;
const SEARCH_MS = 150;
const PAGE = 50;
const ALL = 500;

/** Docked view of the detected architecture, its summaries and the project graph. */
export function ProjectView({ onOpenFile, visible }: Props) {
  const root = useCodeIntelStore((s) => s.root);
  const indexed = useCodeIntelStore((s) => !!s.status && s.status.state !== "building");
  const tab = useProjectStore((s) => s.tab);
  const open: Open = (rel, line = 1) => root && onOpenFile(joinPath(root, rel), Math.max(line, 1));

  return (
    <aside className="flex h-full min-w-0 flex-col [contain:layout_style]">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 pb-2.5 pt-3">
        <PanelTabs
          label="Project"
          tabs={{ architecture: "Architecture", graph: "Graph" }}
          value={tab}
          onChange={(next) => useProjectStore.setState({ tab: next })}
        />
      </header>
      {!root ? (
        <PanelCenter title="No folder open" body="Open a folder to see how its parts fit together." />
      ) : !indexed ? (
        <PanelCenter title="Reading the project" body="The index is being built in the background…" />
      ) : tab === "architecture" ? (
        <ArchitectureTab key={root} root={root} visible={visible} open={open} />
      ) : (
        <GraphTab key={root} root={root} visible={visible} open={open} />
      )}
      {root ? <IndexFooter /> : null}
    </aside>
  );
}

/** The index generation, once changes have paused. */
function useSettledGeneration(): number {
  const generation = useCodeIntelStore((s) => s.generation);
  const [settled, setSettled] = useState(generation);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(generation), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [generation]);
  return settled;
}

/**
 * Loads `key` while the panel is visible and again when `version` moves. The
 * last answer for the same key stays on screen meanwhile; a late one is dropped.
 */
function useLoaded<T>(key: string | null, version: unknown, visible: boolean, load: () => Promise<T>) {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null }>({
    key: null,
    data: null,
    error: null,
  });
  const latest = useRef(load);
  latest.current = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is what asks for a reload
  useEffect(() => {
    if (key === null || !visible) return;
    let live = true;
    latest.current().then(
      (data) => live && setState({ key, data, error: null }),
      (e) => live && setState({ key, data: null, error: String(e) }),
    );
    return () => {
      live = false;
    };
  }, [key, version, visible]);
  return state.key === key ? state : { key, data: null, error: null };
}

// ---------- Architecture ----------

function ArchitectureTab({ root, visible, open }: { root: string; visible: boolean; open: Open }) {
  const scope = useProjectStore((s) => s.scope);
  const showScope = useProjectStore((s) => s.showScope);
  const stored = useProjectStore((s) => s.stored);
  const generation = useSettledGeneration();
  const arch = useLoaded("arch", generation, visible, () => codeIntel.architecture(root));
  const summary = useLoaded(`scope:${scope}`, `${generation}:${stored}`, visible, () =>
    codeIntel.summary(root, scope),
  );

  const error = summary.error ?? arch.error;
  return (
    <div data-rows className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-3 [scrollbar-gutter:stable]">
      {scope ? (
        <button
          type="button"
          onClick={() => showScope("")}
          className="mx-2 mt-2 flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HugeiconsIcon icon={ArrowLeft01Icon} size={12} strokeWidth={2} />
          {arch.data?.name ?? "Project"}
        </button>
      ) : null}
      {error ? (
        <PanelCenter title="Not available" body={error} />
      ) : !arch.data || !summary.data ? (
        <div className="flex items-center justify-center gap-2 py-10 text-[11px] text-muted-foreground">
          <Spinner className="size-3.5" /> Detecting the architecture…
        </div>
      ) : (
        <>
          <SummaryHeader arch={arch.data} summary={summary.data} />
          <SummaryCard key={scope} root={root} summary={summary.data} open={open} />
          {scope ? (
            <ScopeDetails summary={summary.data} open={open} />
          ) : (
            <ProjectDetails arch={arch.data} summary={summary.data} open={open} />
          )}
        </>
      )}
    </div>
  );
}

function SummaryHeader({ arch, summary }: { arch: ProjectArchitecture; summary: ProjectSummary }) {
  const showNode = useProjectStore((s) => s.showNode);
  const project = summary.level === "project";
  const module = arch.modules.find((m) => m.dir === summary.scope && !project);
  const layer = arch.layers.find((l) => l.layer === summary.layer);
  const tags = project
    ? [
        ...arch.languages.slice(0, 3).map((l) => ({ name: l.name, title: plural(l.files, "file") })),
        ...[...arch.frameworks, ...arch.buildSystems].map((t) => ({ name: t.name, title: `Found in ${t.source}` })),
      ]
    : layer
      ? [{ name: layer.label, title: module?.why.join("\n") ?? "" }]
      : [];
  return (
    <div className="space-y-2 px-3 pt-2.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[13px] font-semibold text-foreground">{summary.title}</h2>
          {project ? null : (
            <div className="truncate font-mono text-[10.5px] text-muted-foreground" title={summary.scope}>
              {summary.scope}
            </div>
          )}
        </div>
        <IconButton
          label={`Show ${summary.title} in the graph`}
          icon={HierarchySquare01Icon}
          onClick={() => showNode(`dir:${summary.scope}`)}
        />
      </div>
      {tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {tags.map((t) => (
            <span
              key={t.name}
              title={t.title}
              className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
            >
              {t.name}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Rough on purpose: an estimate with four digits would look exact. */
function tokens(n: number): string {
  return n < 1000 ? `~${Math.ceil(n / 100) * 100} tokens` : `~${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k tokens`;
}

/** The model a summary is written with: the chat's, or Auto's for summaries. */
function useSummaryModel(): SummaryModel | null {
  const selected = useChatStore((s) => s.selectedModelId);
  const auto = useChatStore((s) => s.autoModel);
  const prefs = useModelPrefs();
  const key = selectedOptionKey(selected, prefs);
  const usable = useModelGroups().some((g) => g.options.some((o) => o.key === key));
  const { plan } = useRoutePlan(auto);
  if (!auto) return usable ? { key, label: modelLabel(selected, prefs) } : null;
  const chosen = plan?.tasks.find((t) => t.task === "summary")?.used;
  return chosen ? { key: chosen, label: modelLabel(chosen, prefs) } : null;
}

function SummaryCard({ root, summary, open }: { root: string; summary: ProjectSummary; open: Open }) {
  const run = useProjectStore((s) => s.run);
  const runError = useProjectStore((s) => s.runError);
  const generate = useProjectStore((s) => s.generate);
  const writer = useSummaryModel();
  const model = writer?.label;
  // What the open question is about: this scope, or everything out of date.
  const [asking, setAsking] = useState<"scope" | "all" | null>(null);
  const [remember, setRemember] = useState(false);
  const rememberId = useId();

  const start = (what: "scope" | "all") => {
    setAsking(null);
    if (writer) void generate(root, what === "all" ? null : summary.scope, writer);
  };
  const request = (what: "scope" | "all") => (generatesWithoutAsking() ? start(what) : setAsking(what));
  const cost = asking === "all" ? summary.pending.tokens : summary.tokens;
  const current = summary.model !== null && !summary.stale;

  return (
    <section aria-label="Summary" className="mx-2.5 mt-2.5 rounded-lg border border-border/50 bg-card/60 p-2.5">
      <MessageResponse
        className="text-[12px] leading-relaxed text-foreground/90 [&_code]:[overflow-wrap:anywhere] [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-[11.5px] [&_h3]:font-semibold [&_li]:py-0 [&_ul]:list-outside [&_ul]:pl-4"
      >
        {/* Without a model the lists below carry the rest of the structural summary. */}
        {summary.model ? summary.text : summary.text.split("\n\n", 1)[0]}
      </MessageResponse>
      <div className="mt-2 text-[10.5px] leading-snug text-muted-foreground">
        {summary.model
          ? `Written by ${summary.model}${summary.at ? `, ${new Date(summary.at).toLocaleDateString()}` : ""}`
          : "From the project's structure, no AI used"}
        {summary.stale ? <span className="text-warning"> · the code changed since</span> : null}
      </div>

      {run && run.root === root ? (
        <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground">
          <Spinner className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate" role="status">
            {run.total > 1 ? `${run.done + 1} of ${run.total}: ${run.title}` : `Writing ${run.title || "the summary"}…`}
          </span>
          <Button size="xs" variant="outline" onClick={() => run.stop.abort()}>
            Stop
          </Button>
        </div>
      ) : asking ? (
        <fieldset className="mt-2 space-y-2 rounded-md bg-foreground/[0.04] p-2 text-[11px] leading-snug">
          <legend className="sr-only">Confirm AI generation</legend>
          <p>
            {asking === "all"
              ? `Writes ${summary.pending.scopes === 1 ? "1 summary" : `${summary.pending.scopes} summaries`} with ${model}.`
              : `Writes this summary with ${model}.`}{" "}
            Sends file names, symbol names, opening comments and the README, with secrets masked. Uses about{" "}
            {tokens(cost).slice(1)}, more if the model thinks first.
          </p>
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Checkbox
              id={rememberId}
              checked={remember}
              onCheckedChange={(v) => setRemember(v === true)}
              className="size-3.5"
            />
            <label htmlFor={rememberId} className="cursor-pointer">
              Don't ask again
            </label>
          </div>
          <div className="flex gap-1.5">
            <Button
              size="xs"
              autoFocus
              onClick={() => {
                if (remember) rememberGenerate();
                start(asking);
              }}
            >
              Generate
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </div>
        </fieldset>
      ) : model ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant={current ? "outline" : "default"}
            title={`${model}, ${tokens(summary.tokens)}`}
            onClick={() => request("scope")}
          >
            <HugeiconsIcon icon={SparklesIcon} strokeWidth={2} />
            {summary.model ? "Regenerate" : "Generate"}
            <span className="font-normal opacity-70">{tokens(summary.tokens)}</span>
          </Button>
          {/* More to write than this page's own summary. */}
          {summary.pending.scopes > (current ? 0 : 1) ? (
            <Button
              size="xs"
              variant="outline"
              title={`Every module whose summary is missing or out of date, with ${model}`}
              onClick={() => request("all")}
            >
              {summary.written.length > 0 ? "Update" : "Generate all"} {summary.pending.scopes}
              <span className="font-normal opacity-70">{tokens(summary.pending.tokens)}</span>
            </Button>
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => useChatStore.getState().openAiSettings()}
          className="mt-2 cursor-pointer rounded text-left text-[11px] text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          Connect a model to write it with AI
        </button>
      )}
      {runError ? (
        <div role="alert" className="mt-2 break-words text-[10.5px] leading-snug text-destructive">
          {runError}
        </div>
      ) : null}
      {summary.level === "project" ? <ExportRow root={root} open={open} /> : null}
    </section>
  );
}

function ExportRow({ root, open }: { root: string; open: Open }) {
  const [state, setState] = useState<"idle" | "saving" | "exists" | "written">("idle");
  const [error, setError] = useState<string | null>(null);
  const save = async (overwrite: boolean) => {
    setState("saving");
    setError(null);
    try {
      setState((await codeIntel.exportSummary(root, overwrite)).status);
    } catch (e) {
      setState("idle");
      setError(String(e));
    }
  };
  return (
    <div className="mt-2 border-t border-border/40 pt-2 text-[11px] leading-snug">
      {state === "exists" ? (
        <div className="space-y-1.5">
          <p>ARCHITECTURE.md already exists and was not written by Maurf, or was edited since. Replace it?</p>
          <div className="flex gap-1.5">
            <Button size="xs" variant="destructive" onClick={() => void save(true)}>
              Replace
            </Button>
            <Button size="xs" variant="ghost" autoFocus onClick={() => setState("idle")}>
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={state === "saving"} onClick={() => void save(false)}>
            Save as ARCHITECTURE.md
          </Button>
          {state === "written" ? (
            <span role="status" className="text-muted-foreground">
              Saved.{" "}
              <button
                type="button"
                onClick={() => open("ARCHITECTURE.md")}
                className="cursor-pointer rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                Open
              </button>
            </span>
          ) : null}
        </div>
      )}
      {error ? (
        <div role="alert" className="mt-1.5 break-words text-[10.5px] text-destructive">
          {error}
        </div>
      ) : null}
    </div>
  );
}

function ProjectDetails({
  arch,
  summary,
  open,
}: {
  arch: ProjectArchitecture;
  summary: ProjectSummary;
  open: Open;
}) {
  const showScope = useProjectStore((s) => s.showScope);
  const members = arch.packages.filter((p) => p.dir);
  return (
    <>
      {arch.layers.map((layer) => (
        <Section key={layer.layer} title={layer.label}>
          {arch.modules
            .filter((m) => m.layer === layer.layer)
            .sort((a, b) => b.files - a.files)
            .map((m) => (
              <Row
                key={m.dir}
                icon={<HugeiconsIcon icon={Folder01Icon} size={13} strokeWidth={1.8} />}
                name={m.name}
                detail={m.dir || "project root"}
                badge={summary.written.includes(m.dir) ? `AI · ${m.files}` : String(m.files)}
                onClick={() => showScope(m.dir)}
              />
            ))}
        </Section>
      ))}
      {members.length > 0 ? (
        <Section title="Packages">
          {members.map((p) => (
            <Row
              key={`${p.ecosystem}:${p.dir}`}
              icon={<HugeiconsIcon icon={PackageIcon} size={13} strokeWidth={1.8} />}
              name={p.name}
              detail={p.dir}
              badge={arch.workspaces.find((w) => w.members.includes(p.dir))?.kind ?? p.ecosystem}
              onClick={() => showScope(p.dir)}
            />
          ))}
        </Section>
      ) : null}
      <FileSection title="Entry points" files={arch.entryPoints} open={open} />
      {arch.tests.files > 0 ? (
        <Section title={`Tests${arch.tests.frameworks.length ? ` · ${arch.tests.frameworks.join(", ")}` : ""}`}>
          {arch.tests.locations.map((t) => (
            <Row
              key={`${t.dir}:${t.style}`}
              icon={<HugeiconsIcon icon={Folder01Icon} size={13} strokeWidth={1.8} />}
              name={baseName(t.dir) || "project root"}
              detail={t.style}
              badge={String(t.files)}
              onClick={() => showScope(t.dir)}
            />
          ))}
        </Section>
      ) : null}
      <FileSection title="Configuration" files={arch.configs} open={open} />
      {arch.truncated ? (
        <div className="px-3 pt-3 text-[10.5px] text-muted-foreground">
          This project is larger than the index covers; some files are missing here.
        </div>
      ) : null}
    </>
  );
}

function ScopeDetails({ summary, open }: { summary: ProjectSummary; open: Open }) {
  const showScope = useProjectStore((s) => s.showScope);
  const showNode = useProjectStore((s) => s.showNode);
  const folders = (title: string, items: { dir: string; files: number }[]) =>
    items.length > 0 ? (
      <Section title={title}>
        {items.map((d) => (
          <Row
            key={d.dir}
            icon={<HugeiconsIcon icon={Folder01Icon} size={13} strokeWidth={1.8} />}
            name={baseName(d.dir) || "project root"}
            detail={d.dir}
            badge={String(d.files)}
            onClick={() => showScope(d.dir)}
          />
        ))}
      </Section>
    ) : null;
  return (
    <>
      {summary.keyFiles.length > 0 ? (
        <Section title="Key files">
          {summary.keyFiles.map((f) => (
            <Row
              key={f.rel}
              icon={<FileIcon name={baseName(f.rel)} className="size-3.5" />}
              name={baseName(f.rel)}
              detail={f.exports.join(", ") || f.rel}
              badge={f.users > 0 ? `used by ${f.users}` : undefined}
              onClick={() => open(f.rel)}
              action={{ label: "Show in graph", icon: HierarchySquare01Icon, onClick: () => showNode(`file:${f.rel}`) }}
            />
          ))}
        </Section>
      ) : null}
      {summary.symbols.length > 0 ? (
        <Section title="Key types and functions">
          {summary.symbols.map((n) => (
            <NodeRow key={n.id} node={n} open={open} />
          ))}
        </Section>
      ) : null}
      {folders("Uses", summary.uses)}
      {folders("Used by", summary.usedBy)}
      {folders("Folders", summary.folders)}
    </>
  );
}

// ---------- Graph ----------

const VIEWS: { id: Exclude<GraphOp, "search">; label: string; hint: string }[] = [
  { id: "neighbors", label: "Connections", hint: "What it holds, uses and is used by" },
  { id: "impact", label: "Impact", hint: "What a change here can affect" },
  { id: "tests", label: "Tests", hint: "Tests that cover it" },
  { id: "path", label: "Path to…", hint: "The shortest connection to another node" },
];

function SearchBox({
  value,
  onChange,
  label,
  autoFocus,
}: {
  value: string;
  onChange: (text: string) => void;
  label: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="relative">
      <HugeiconsIcon
        icon={Search01Icon}
        size={13}
        strokeWidth={2}
        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onChange("");
          if (e.key === "ArrowDown") {
            e.currentTarget.closest("[data-graph]")?.querySelector<HTMLButtonElement>("button[data-row]")?.focus();
            e.preventDefault();
          }
        }}
        placeholder={label}
        aria-label={label}
        autoFocus={autoFocus}
        spellCheck={false}
        className="h-7 pl-7 text-xs md:text-xs"
      />
    </div>
  );
}

function useSearch(root: string, text: string, version: unknown, visible: boolean) {
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return useLoaded(query ? `search:${query}` : null, version, visible, () =>
    codeIntel.graph(root, { op: "search", node: query, limit: PAGE }),
  );
}

function GraphTab({ root, visible, open }: { root: string; visible: boolean; open: Open }) {
  const trail = useProjectStore((s) => s.trail);
  const showNode = useProjectStore((s) => s.showNode);
  const generation = useSettledGeneration();
  const [text, setText] = useState("");
  const found = useSearch(root, text, generation, visible);
  const node = trail[trail.length - 1] ?? "dir:";

  return (
    <div data-graph className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border/40 px-2.5 py-2.5">
        <SearchBox value={text} onChange={setText} label="Find a file, symbol or dependency" />
      </div>
      {text.trim() ? (
        <Results
          found={found}
          onPick={(n) => {
            setText("");
            showNode(n.id);
          }}
          open={open}
        />
      ) : (
        <NodePanel key={node} root={root} node={node} version={generation} visible={visible} open={open} />
      )}
    </div>
  );
}

function Results({
  found,
  onPick,
  open,
}: {
  found: { data: GraphAnswer | null; error: string | null };
  onPick: (node: GraphNode) => void;
  open: Open;
}) {
  if (found.error) return <PanelCenter title="Search failed" body={found.error} />;
  if (found.data?.op !== "search") return null;
  if (found.data.items.length === 0) return <PanelCenter title="No matches" body="Try part of a name or path." />;
  return (
    <div data-rows className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-1 [scrollbar-gutter:stable]">
      {found.data.items.map((n) => (
        <NodeRow key={n.id} node={n} open={open} onClick={() => onPick(n)} />
      ))}
    </div>
  );
}

function NodePanel({
  root,
  node,
  version,
  visible,
  open,
}: {
  root: string;
  node: string;
  version: number;
  visible: boolean;
  open: Open;
}) {
  const trail = useProjectStore((s) => s.trail);
  const back = useProjectStore((s) => s.back);
  const showScope = useProjectStore((s) => s.showScope);
  const [view, setView] = useState<(typeof VIEWS)[number]["id"]>("neighbors");
  const [limit, setLimit] = useState(PAGE);
  const [to, setTo] = useState<GraphNode | null>(null);
  const [toText, setToText] = useState("");
  const targets = useSearch(root, view === "path" ? toText : "", version, visible);
  const self = useLoaded(node, version, visible, () => codeIntel.graph(root, { op: "neighbors", node, limit: 1 }));
  const key = view === "path" && !to ? null : `${view}:${node}:${to?.id ?? ""}:${limit}`;
  const answer = useLoaded(key, version, visible, () =>
    codeIntel.graph(root, { op: view, node, to: view === "path" ? to?.id : undefined, limit }),
  );
  const info = self.data?.op === "neighbors" ? self.data.node : null;
  const isDir = info && ["project", "package", "module", "folder"].includes(info.kind);

  return (
    <>
      <div className="shrink-0 space-y-2 border-b border-border/40 px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          {trail.length > 0 ? <IconButton label="Back" icon={ArrowLeft01Icon} onClick={back} /> : null}
          {info ? (
            <>
              <NodeIcon node={info} />
              <div className="min-w-0 flex-1" title={info.rel || info.name}>
                <div className="truncate text-xs font-medium text-foreground">{info.name}</div>
                <div className="truncate text-[10.5px] text-muted-foreground">
                  {kindLabel(info)}
                  {info.rel ? ` · ${info.rel}${info.kind === "symbol" ? `:${info.line}` : ""}` : ""}
                </div>
              </div>
              {isDir ? (
                <Button size="xs" variant="outline" onClick={() => showScope(info.rel)}>
                  Summary
                </Button>
              ) : info.rel ? (
                <Button size="xs" variant="outline" onClick={() => open(info.rel, info.line)}>
                  Open
                </Button>
              ) : null}
            </>
          ) : (
            <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {self.error ? "No longer in the project" : "Loading…"}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              title={v.hint}
              aria-pressed={view === v.id}
              onClick={() => {
                setView(v.id);
                setLimit(PAGE);
              }}
              className={cn(
                "cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
                view === v.id
                  ? "bg-brand-strong/15 text-brand-strong"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {v.label}
            </button>
          ))}
        </div>
        {view === "path" ? (
          <SearchBox
            value={toText}
            onChange={(text) => {
              setToText(text);
              setTo(null);
            }}
            label="Where to?"
            autoFocus
          />
        ) : null}
      </div>
      {view === "path" && !to ? (
        toText.trim() ? (
          <Results
            found={targets}
            onPick={(n) => {
              setTo(n);
              setToText(n.name);
            }}
            open={open}
          />
        ) : (
          <PanelCenter title="Pick the other end" body="Shows the shortest chain of imports and calls between the two." />
        )
      ) : answer.error ? (
        <PanelCenter title="Not available" body={answer.error} />
      ) : answer.data ? (
        <div data-rows className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-2 [scrollbar-gutter:stable]">
          <Answer answer={answer.data} open={open} />
          {limit < ALL && hasMore(answer.data) ? (
            <Button size="xs" variant="ghost" className="mx-2 mt-2" onClick={() => setLimit(ALL)}>
              Show more
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function hasMore(a: GraphAnswer): boolean {
  if (a.op === "neighbors") return a.groups.some((g) => g.total > g.items.length);
  return (a.op === "impact" || a.op === "tests") && a.total > a.items.length;
}

function Answer({ answer: a, open }: { answer: GraphAnswer; open: Open }) {
  if (a.op === "neighbors") {
    if (a.groups.length === 0) return <PanelCenter title="No connections" />;
    return a.groups.map((g) => (
      <Section key={`${g.kind}:${g.incoming}`} title={g.label} count={g.total}>
        {g.items.map((i) => (
          <NodeRow
            key={i.node.id}
            node={i.node}
            // An incoming link is read where it is made, not where its source begins.
            line={g.incoming && i.line > 0 ? i.line : undefined}
            badge={i.files > 0 ? plural(i.files, "file") : undefined}
            approximate={i.approximate}
            open={open}
          />
        ))}
      </Section>
    ));
  }
  if (a.op === "impact") {
    if (a.total === 0) return <PanelCenter title="Nothing depends on it" body="No other code in the project uses this." />;
    return (
      <>
        <Note>
          A change can reach {plural(a.total, "place")} in {plural(a.files, "file")}, {a.direct} directly.{" "}
          {a.tests > 0 ? `${plural(a.tests, "test file")} among them.` : "No tests among them."}
        </Note>
        {[...new Set(a.items.map((i) => i.depth))].map((depth) => (
          <Section key={depth} title={depth === 1 ? "Directly" : `${depth} steps away`}>
            {a.items
              .filter((i) => i.depth === depth)
              .map((i) => (
                <NodeRow key={i.node.id} node={i.node} line={i.line} approximate={i.approximate} open={open} />
              ))}
          </Section>
        ))}
      </>
    );
  }
  if (a.op === "tests") {
    if (a.total === 0) return <PanelCenter title="No tests reach it" body="No test imports or calls this, even through other files." />;
    return (
      <Section title="Tests" count={a.total}>
        {a.items.map((i) => (
          <NodeRow key={i.node.id} node={i.node} badge={i.how} open={open} />
        ))}
      </Section>
    );
  }
  if (a.op === "path") {
    if (a.overlap) return <PanelCenter title="Already together" body="One of them is part of the other." />;
    if (!a.found) return <PanelCenter title="Not connected" body="No chain of imports or calls joins them." />;
    return (
      <>
        {a.undirected ? <Note>Neither depends on the other; this is what links them.</Note> : null}
        <NodeRow node={a.steps[0].from} open={open} />
        {a.steps.map((s) => (
          <div key={s.to.id}>
            <div className="py-0.5 pl-4 text-[10.5px] text-muted-foreground">↓ {s.label}</div>
            <NodeRow node={s.to} approximate={s.approximate} open={open} />
          </div>
        ))}
      </>
    );
  }
  return null;
}

// ---------- Rows ----------

type IconData = Parameters<typeof HugeiconsIcon>[0]["icon"];

function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf("/") + 1);
}

function kindLabel(n: GraphNode): string {
  const kind = n.symbolKind ?? n.kind;
  return n.entry ? `${kind}, entry point` : kind;
}

function NodeIcon({ node }: { node: GraphNode }) {
  if (node.kind === "file" || node.kind === "test" || node.kind === "config") {
    return <FileIcon name={node.name} className="size-3.5 shrink-0" />;
  }
  const icon =
    node.kind === "symbol"
      ? CodeSquareIcon
      : node.kind === "dependency" || node.kind === "package"
        ? PackageIcon
        : Folder01Icon;
  return <HugeiconsIcon icon={icon} size={13} strokeWidth={1.8} className="shrink-0 text-muted-foreground" />;
}

/** Click walks to the node; the button beside it opens its file. */
function NodeRow({
  node,
  line = node.line,
  badge = kindLabel(node),
  approximate = false,
  open,
  onClick,
}: {
  node: GraphNode;
  line?: number;
  badge?: string;
  approximate?: boolean;
  open: Open;
  onClick?: () => void;
}) {
  const showNode = useProjectStore((s) => s.showNode);
  const opens = node.rel && ["file", "test", "config", "symbol"].includes(node.kind);
  return (
    <Row
      icon={<NodeIcon node={node} />}
      name={node.name}
      detail={node.kind === "symbol" ? `${node.rel}:${line}` : node.rel === node.name ? "" : node.rel}
      badge={badge}
      approximate={approximate}
      onClick={onClick ?? (() => showNode(node.id))}
      action={
        opens
          ? { label: `Open ${node.name}`, icon: LinkSquare02Icon, onClick: () => open(node.rel, line) }
          : undefined
      }
    />
  );
}

function Row({
  icon,
  name,
  detail,
  badge,
  approximate = false,
  onClick,
  action,
}: {
  icon: ReactNode;
  name: string;
  detail?: string;
  badge?: string;
  approximate?: boolean;
  onClick: () => void;
  action?: { label: string; icon: IconData; onClick: () => void };
}) {
  return (
    <div className="group relative flex items-center transition-colors hover:bg-accent/50 has-[[data-row]:focus-visible]:bg-accent">
      <button
        type="button"
        data-row
        onClick={onClick}
        onKeyDown={moveFocus}
        title={[name, detail].filter(Boolean).join("\n")}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 pr-2 pl-3 text-left outline-none"
      >
        <span className="grid size-3.5 shrink-0 place-items-center text-muted-foreground">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs text-foreground/90">{name}</span>
          {detail && detail !== name ? <span className="block truncate text-[10.5px] text-muted-foreground">{detail}</span> : null}
        </span>
        {approximate ? (
          <span
            title={APPROX_HINT}
            className="shrink-0 rounded bg-warning/12 px-1 text-[9.5px] font-semibold text-warning"
          >
            ≈<span className="sr-only"> approximate</span>
          </span>
        ) : null}
        {badge ? <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{badge}</span> : null}
      </button>
      {action ? (
        <span className="pr-1.5">
          <IconButton {...action} />
        </span>
      ) : null}
    </div>
  );
}

function IconButton({ label, icon, onClick }: { label: string; icon: IconData; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <HugeiconsIcon icon={icon} size={13} strokeWidth={1.9} />
    </button>
  );
}

function FileSection({ title, files, open }: { title: string; files: { rel: string; kind: string }[]; open: Open }) {
  if (files.length === 0) return null;
  return (
    <Section title={title}>
      {files.map((f) => (
        <Row
          key={f.rel}
          icon={<FileIcon name={baseName(f.rel)} className="size-3.5" />}
          name={baseName(f.rel)}
          detail={f.rel}
          badge={f.kind}
          onClick={() => open(f.rel)}
        />
      ))}
    </Section>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section>
      <h3 className="flex items-center gap-1.5 px-3 pt-3 pb-1 text-[10.5px] font-semibold text-muted-foreground first-letter:uppercase">
        <span className="truncate first-letter:uppercase">{title}</span>
        {count !== undefined ? <span className="font-normal tabular-nums opacity-80">{count}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-3 pt-2.5 text-[11px] leading-snug text-muted-foreground">{children}</p>;
}
