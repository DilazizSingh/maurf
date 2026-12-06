import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { FileIcon } from "@/modules/explorer/FileIcon";
import { joinPath } from "@/modules/explorer/lib/useFileTree";
import {
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  Refresh01Icon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import type {
  CodeFileGroup,
  CodeQueryMode,
  CodeQueryResult,
  ImportIssue,
  ImportIssueKind,
  ImportReport,
} from "./lib/native";
import { useIndexBusy } from "./IndexStatusPill";
import { useCodeIntelStore } from "./lib/store";

type Props = {
  /** Opens `path` at a 1-based line in an editor tab. */
  onOpenFile: (path: string, line: number) => void;
};

const MODES: { id: CodeQueryMode; label: string; hint: string }[] = [
  { id: "references", label: "References", hint: "Every use of the symbol" },
  { id: "definition", label: "Definition", hint: "Where it is defined" },
  { id: "callers", label: "Callers", hint: "Who calls it" },
  { id: "callees", label: "Callees", hint: "What it calls" },
  {
    id: "implementations",
    label: "Implementations",
    hint: "Types implementing or extending it",
  },
  { id: "members", label: "Members", hint: "Methods, fields and relations of a type" },
  { id: "impact", label: "Rename impact", hint: "Everything a rename or signature change touches" },
];

export const APPROX_HINT =
  "Approximate: matched by name only (dynamic dispatch, unknown receiver or several candidates). Check before changing.";

/** Docked view for symbol queries and import diagnostics from the project index. */
export function ReferencesView({ onOpenFile }: Props) {
  const tab = useCodeIntelStore((s) => s.tab);
  const setTab = useCodeIntelStore((s) => s.setTab);
  const root = useCodeIntelStore((s) => s.root);

  return (
    <aside className="flex h-full min-w-0 flex-col [contain:layout_style]">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 pb-2.5 pt-3">
        <PanelTabs
          label="Code intelligence"
          tabs={{ symbols: "References", imports: "Imports" }}
          value={tab}
          onChange={setTab}
        />
        <RefreshButton />
      </header>
      {!root ? (
        <PanelCenter
          title="No folder open"
          body="Open a folder to index its symbols, references and imports."
        />
      ) : tab === "symbols" ? (
        <SymbolsTab onOpenFile={onOpenFile} />
      ) : (
        <ImportsTab root={root} onOpenFile={onOpenFile} />
      )}
      {root ? <IndexFooter /> : null}
    </aside>
  );
}

export function PanelTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: Record<T, string>;
  value: T;
  onChange: (tab: T) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex items-center gap-0.5 rounded-lg bg-foreground/5 p-0.5"
    >
      {(Object.keys(tabs) as T[]).map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={cn(
            "cursor-pointer rounded-md px-2 py-1 text-[11.5px] font-medium leading-none transition-colors duration-[var(--dur-fast)]",
            "outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === id
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {tabs[id]}
        </button>
      ))}
    </div>
  );
}

/** Freshness of the project index, with a manual rebuild when it seems off. */
export function IndexFooter() {
  const status = useCodeIntelStore((s) => s.status);
  const reindex = useCodeIntelStore((s) => s.reindex);
  const settled = useIndexBusy();
  const busy = !status || status.state === "building" || settled;
  const label = !status
    ? "Index starting…"
    : status.state === "building"
      ? "Building the index…"
      : busy
        ? status.pending > 0
          ? `Updating ${plural(status.pending, "folder")}…`
          : "Updating the index…"
        : `${plural(status.files, "file")} indexed · up to date`;
  const detail = status
    ? status.live
      ? "Changes are picked up as files are saved, edited by the agent, or changed by Git and other tools."
      : "This folder is too large or remote to watch fully; it is re-checked whenever it is queried."
    : null;
  return (
    <footer className="shrink-0 space-y-1 border-t border-border/40 px-3 py-2 text-[10.5px] leading-snug text-muted-foreground">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            busy ? "bg-warning motion-safe:animate-pulse" : "bg-success",
          )}
        />
        <span className="min-w-0 flex-1 truncate" title={detail ?? undefined} role="status">
          {label}
          {status?.truncated ? " · capped" : ""}
          {status && !status.live && !busy ? " · checked on use" : ""}
        </span>
        <button
          type="button"
          onClick={() => void reindex()}
          disabled={status?.state === "building"}
          className="shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
        >
          Re-index
        </button>
      </div>
      {status?.notice ? (
        <div className="flex items-start gap-1 text-warning">
          <HugeiconsIcon icon={AlertCircleIcon} size={11} strokeWidth={2} className="mt-px shrink-0" />
          {status.notice}
        </div>
      ) : null}
    </footer>
  );
}

function RefreshButton() {
  const tab = useCodeIntelStore((s) => s.tab);
  const busy = useCodeIntelStore((s) =>
    s.tab === "symbols" ? s.loading : s.reportLoading,
  );
  const label = tab === "symbols" ? "Run the query again" : "Re-check imports";
  const refresh = () => {
    const s = useCodeIntelStore.getState();
    if (s.tab === "imports") void s.loadReport();
    else if (s.symbol && !s.external)
      void s.run({ mode: s.mode, symbol: s.symbol, anchor: s.anchor });
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={busy}
          onClick={refresh}
          className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
        >
          {busy ? (
            <Spinner className="size-3.5" />
          ) : (
            <HugeiconsIcon icon={Refresh01Icon} size={14} strokeWidth={1.9} />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="text-[10.5px]">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function SymbolsTab({ onOpenFile }: Props) {
  const mode = useCodeIntelStore((s) => s.mode);
  const symbol = useCodeIntelStore((s) => s.symbol);
  const result = useCodeIntelStore((s) => s.result);
  const external = useCodeIntelStore((s) => s.external);
  const loading = useCodeIntelStore((s) => s.loading);
  const error = useCodeIntelStore((s) => s.error);
  const [draft, setDraft] = useState(symbol);

  useEffect(() => setDraft(symbol), [symbol]);

  const run = (next: CodeQueryMode, name = draft) => {
    const s = useCodeIntelStore.getState();
    // A new name typed here has no cursor position to anchor it.
    const anchor = name.trim() === s.symbol && !s.external ? s.anchor : null;
    void s.run({ mode: next, symbol: name, anchor, reveal: false });
  };

  const groups = external?.groups ?? result?.groups ?? [];

  return (
    <>
      <div className="shrink-0 space-y-2 border-b border-border/40 px-2.5 pb-2.5 pt-2.5">
        <form
          className="relative"
          onSubmit={(e) => {
            e.preventDefault();
            run(mode);
          }}
        >
          <HugeiconsIcon
            icon={Search01Icon}
            size={13}
            strokeWidth={2}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Symbol, e.g. Circle::new"
            aria-label="Symbol name"
            spellCheck={false}
            className="h-7 pl-7 font-mono text-xs"
          />
        </form>
        <div className="flex flex-wrap gap-1">
          {MODES.map((m) => (
            <Tooltip key={m.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-pressed={!external && mode === m.id}
                  disabled={!draft.trim()}
                  onClick={() => run(m.id)}
                  className={cn(
                    "cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors duration-[var(--dur-fast)]",
                    "outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50",
                    !external && mode === m.id
                      ? "bg-brand-strong/15 text-brand-strong"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  {m.label}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-[10.5px]">
                {m.hint}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
        <Summary result={result} external={external} loading={loading} error={error} />
      </div>
      {groups.length > 0 ? (
        <GroupList groups={groups} onOpenFile={onOpenFile} />
      ) : !loading && !error && (result || external) ? (
        <PanelCenter
          title="No results"
          body={
            result?.targets.length === 0
              ? `No definition named “${result.symbol}” in the index.`
              : "Nothing matched this query."
          }
        />
      ) : !result && !external && !loading ? (
        <PanelCenter
          title="Find references"
          body="Press Shift+F12 on a symbol in the editor, or type a name above."
        />
      ) : null}
    </>
  );
}

function Summary({
  result,
  external,
  loading,
  error,
}: {
  result: CodeQueryResult | null;
  external: { title: string; groups: CodeFileGroup[] } | null;
  loading: boolean;
  error: string | null;
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
        <Spinner className="size-3" />
        Searching the project index…
      </div>
    );
  }
  if (error) {
    return <div className="text-[10.5px] leading-snug text-destructive">{error}</div>;
  }
  if (external) {
    const total = external.groups.reduce((n, g) => n + g.hits.length, 0);
    return (
      <div className="text-[10.5px] text-muted-foreground">
        {external.title} from the language server · {plural(total, "result")} in{" "}
        {plural(external.groups.length, "file")}
      </div>
    );
  }
  if (!result) return null;
  const target = result.targets[0];
  const files = result.groups.length;
  return (
    <>
      <ResultBody result={result} target={target} files={files} />
      <OutdatedHint stale={result.stale} />
    </>
  );
}

/** The index moved after this result was fetched: say so instead of showing it as current. */
function OutdatedHint({ stale }: { stale: boolean }) {
  const outdated = useCodeIntelStore((s) => s.generation > s.resultGeneration);
  if (!stale && !outdated) return null;
  const rerun = () => {
    const s = useCodeIntelStore.getState();
    if (s.symbol) void s.run({ mode: s.mode, symbol: s.symbol, anchor: s.anchor, reveal: false });
  };
  return (
    <div className="flex items-center gap-1 text-[10.5px] text-warning">
      <HugeiconsIcon icon={AlertCircleIcon} size={11} strokeWidth={2} className="shrink-0" />
      <span>{stale ? "Index was still updating." : "Files changed since this search."}</span>
      <button
        type="button"
        onClick={rerun}
        className="cursor-pointer rounded px-1 font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        Run again
      </button>
    </div>
  );
}

function ResultBody({
  result,
  target,
  files,
}: {
  result: CodeQueryResult;
  target: CodeQueryResult["targets"][number] | undefined;
  files: number;
}) {
  return (
    <div className="space-y-1 text-[10.5px] leading-snug text-muted-foreground">
      {target ? (
        <div className="truncate" title={`${target.rel}:${target.line}`}>
          <span className="text-foreground/85">
            {target.kind} {target.container ? `${target.container}::` : ""}
            {target.name}
          </span>{" "}
          · {target.rel}:{target.line}
        </div>
      ) : null}
      {result.ambiguous && result.targets.length > 1 ? (
        <div className="flex items-start gap-1 text-warning">
          <HugeiconsIcon icon={AlertCircleIcon} size={11} strokeWidth={2} className="mt-px shrink-0" />
          {result.targets.length} definitions share this name; results may mix them.
        </div>
      ) : null}
      <div>
        {result.mode === "impact"
          ? `A rename touches ${plural(result.total, "place")} in ${plural(files, "file")}`
          : `${plural(result.total, "result")} in ${plural(files, "file")}`}
        {result.approximate > 0 ? (
          <span className="text-warning"> · {result.approximate} approximate</span>
        ) : null}
        {result.truncated ? " · list trimmed" : ""}
      </div>
    </div>
  );
}

/** Arrow keys move between the rows of a result list. */
export function moveFocus(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const list = e.currentTarget.closest("[data-rows]");
  if (!list) return;
  const rows = [...list.querySelectorAll<HTMLButtonElement>("button[data-row]")];
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  const next = rows[at + (e.key === "ArrowDown" ? 1 : -1)] ?? rows[e.key === "ArrowDown" ? 0 : rows.length - 1];
  next?.focus();
  e.preventDefault();
}

function GroupList({
  groups,
  onOpenFile,
}: {
  groups: CodeFileGroup[];
  onOpenFile: Props["onOpenFile"];
}) {
  return (
    <div
      data-rows
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-1 [scrollbar-gutter:stable]"
    >
      {groups.map((group) => (
        <FileSection
          key={group.path}
          rel={group.rel}
          count={group.hits.length}
        >
          {group.hits.map((hit) => (
            <Row
              key={`${hit.line}:${hit.col}`}
              line={hit.line}
              onClick={() => onOpenFile(group.path, hit.line)}
              approximate={hit.approximate}
              badge={hit.kind}
              detail={hit.context}
            >
              <span className="font-mono text-[11.5px]">{hit.preview || " "}</span>
            </Row>
          ))}
        </FileSection>
      ))}
    </div>
  );
}

function FileSection({
  rel,
  count,
  children,
}: {
  rel: string;
  count: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const slash = rel.lastIndexOf("/");
  const name = rel.slice(slash + 1);
  const dir = slash > 0 ? rel.slice(0, slash) : "";
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={rel}
        className="flex w-full cursor-pointer items-center gap-1.5 px-2 py-1 text-left text-xs outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent"
      >
        <HugeiconsIcon
          icon={open ? ArrowDown01Icon : ArrowRight01Icon}
          size={11}
          strokeWidth={2}
          className="shrink-0 text-muted-foreground"
        />
        <FileIcon name={name} className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-foreground/90">{name}</span>
        <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">{dir}</span>
        <span className="ml-auto shrink-0 rounded-full bg-foreground/[0.06] px-1.5 text-[10px] tabular-nums text-muted-foreground">
          {count}
        </span>
      </button>
      {open ? <div>{children}</div> : null}
    </section>
  );
}

function Row({
  line,
  onClick,
  approximate,
  badge,
  detail,
  children,
}: {
  line: number;
  onClick: () => void;
  approximate: boolean;
  badge?: string;
  detail?: string | null;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-row
      onClick={onClick}
      onKeyDown={moveFocus}
      className="group flex w-full cursor-pointer items-start gap-2 py-[3px] pr-2 pl-3 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent"
    >
      <span className="w-8 shrink-0 pt-px text-right font-mono text-[10.5px] tabular-nums text-muted-foreground/70">
        {line}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-foreground/85">{children}</span>
        {detail ? (
          <span className="block truncate text-[10.5px] text-muted-foreground">{detail}</span>
        ) : null}
      </span>
      {badge ? (
        <span className="mt-px shrink-0 rounded bg-muted/55 px-1 text-[9.5px] font-medium uppercase tracking-wide text-muted-foreground">
          {badge}
        </span>
      ) : null}
      {approximate ? (
        <span
          title={APPROX_HINT}
          className="mt-px shrink-0 rounded bg-warning/12 px-1 text-[9.5px] font-semibold text-warning"
        >
          ≈<span className="sr-only"> approximate</span>
        </span>
      ) : null}
    </button>
  );
}

const ISSUE_SECTIONS: { kind: ImportIssueKind | "cycle"; label: string }[] = [
  { kind: "unresolved", label: "Unresolved imports" },
  { kind: "unused_import", label: "Unused imports" },
  { kind: "cycle", label: "Circular imports" },
  { kind: "unused_export", label: "Unused exports" },
];

function ImportsTab({ root, onOpenFile }: Props & { root: string }) {
  const report = useCodeIntelStore((s) => s.report);
  const loading = useCodeIntelStore((s) => s.reportLoading);
  const error = useCodeIntelStore((s) => s.reportError);
  const [filter, setFilter] = useState<ImportIssueKind | "cycle" | null>(null);

  useEffect(() => {
    const s = useCodeIntelStore.getState();
    if (!s.report && !s.reportLoading) void s.loadReport();
  }, []);

  const counts = useMemo(() => countIssues(report), [report]);
  const open = (rel: string, line: number) => onOpenFile(joinPath(root, rel), Math.max(line, 1));

  if (!report) {
    return loading ? (
      <PanelCenter title="Checking imports" body="Indexing the project in the background…" />
    ) : (
      <PanelCenter title="Imports unavailable" body={error ?? "No report yet."} />
    );
  }

  return (
    <>
      <div className="flex shrink-0 flex-wrap gap-1 border-b border-border/40 px-2.5 py-2">
        {ISSUE_SECTIONS.map((section) => (
          <button
            key={section.kind}
            type="button"
            aria-pressed={filter === section.kind}
            onClick={() => setFilter((f) => (f === section.kind ? null : section.kind))}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors duration-[var(--dur-fast)]",
              "outline-none focus-visible:ring-2 focus-visible:ring-ring",
              filter === section.kind
                ? "bg-brand-strong/15 text-brand-strong"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {section.label}
            <span className="tabular-nums opacity-70">{counts[section.kind]}</span>
          </button>
        ))}
      </div>
      {error ? (
        <div className="shrink-0 px-3 py-1.5 text-[10.5px] text-destructive">{error}</div>
      ) : null}
      <div
        data-rows
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-1 [scrollbar-gutter:stable]"
      >
        {ISSUE_SECTIONS.filter((s) => !filter || filter === s.kind).map((section) =>
          counts[section.kind] === 0 ? null : (
            <div key={section.kind} className="pb-1">
              <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/85">
                {section.label}
              </div>
              {section.kind === "cycle"
                ? report.cycles.map((cycle) => (
                    <Row
                      key={cycle.rels.join(">")}
                      line={cycle.line}
                      approximate={false}
                      onClick={() => open(cycle.rels[0], cycle.line)}
                    >
                      <span className="text-[11.5px]">
                        {[...cycle.rels, cycle.rels[0]].map(baseName).join(" → ")}
                      </span>
                    </Row>
                  ))
                : byFile(report.issues.filter((i) => i.kind === section.kind)).map(
                    ([rel, issues]) => (
                      <FileSection key={`${section.kind}:${rel}`} rel={rel} count={issues.length}>
                        {issues.map((issue) => (
                          <Row
                            key={`${issue.line}:${issue.message}`}
                            line={issue.line}
                            approximate={issue.approximate}
                            onClick={() => open(rel, issue.line)}
                          >
                            <span className="text-[11.5px]">{issue.message}</span>
                          </Row>
                        ))}
                      </FileSection>
                    ),
                  )}
            </div>
          ),
        )}
        {Object.values(counts).every((n) => n === 0) ? (
          <PanelCenter title="Imports look clean" body="No unresolved, unused or circular imports found." />
        ) : null}
        {report.truncated ? (
          <div className="px-3 py-2 text-[10.5px] text-muted-foreground">List trimmed to the first 3,000 issues.</div>
        ) : null}
      </div>
    </>
  );
}

function countIssues(report: ImportReport | null): Record<ImportIssueKind | "cycle", number> {
  const counts = { unresolved: 0, unused_import: 0, unused_export: 0, cycle: report?.cycles.length ?? 0 };
  for (const issue of report?.issues ?? []) counts[issue.kind]++;
  return counts;
}

function byFile(issues: ImportIssue[]): [string, ImportIssue[]][] {
  const map = new Map<string, ImportIssue[]>();
  for (const issue of issues) {
    const list = map.get(issue.rel);
    if (list) list.push(issue);
    else map.set(issue.rel, [issue]);
  }
  return [...map.entries()];
}

function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf("/") + 1);
}

export function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

export function PanelCenter({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
      <div className="text-sm font-medium">{title}</div>
      {body ? (
        <div className="max-w-64 text-[11px] leading-relaxed text-muted-foreground">{body}</div>
      ) : null}
    </div>
  );
}
