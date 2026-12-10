"use client";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import {
  ArrowRight01Icon,
  BrainIcon,
  BubbleChatIcon,
  Cancel01Icon,
  CheckListIcon,
  ChipIcon,
  ComputerTerminal01Icon,
  Edit02Icon,
  EyeIcon,
  File01Icon,
  FileEditIcon,
  FilePlusIcon,
  FlowConnectionIcon,
  Folder01Icon,
  FolderAddIcon,
  FolderOpenIcon,
  GlobalSearchIcon,
  LibraryIcon,
  PlayIcon,
  RefreshIcon,
  RobotIcon,
  SentIcon,
  SparklesIcon,
  StopIcon,
  TerminalIcon,
  TestTube01Icon,
  ToolsIcon,
  Upload01Icon,
  UsbIcon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { useChatStore } from "@/modules/ai/store/chatStore";
import {
  type RunConfirm,
  useRunConfirmStore,
} from "@/modules/ai/store/runConfirmStore";
import {
  LIVE_TAIL_CHARS,
  useRunOutputStore,
} from "@/modules/ai/store/runOutputStore";
import {
  type BgStatus,
  native,
  type Problem,
  type TestSummary,
} from "@/modules/ai/lib/native";
import {
  type DiffLine,
  DiffLines,
} from "@/modules/ai/components/PlanDiffReview";
import { HugeiconsIcon } from "@hugeicons/react";
import { LocationRow, ProblemsList } from "@/components/ai-elements/problems";
import { formatMem } from "@/modules/embedded/EmbeddedToolbar";
import type { BuildReport, SerialReport } from "@/modules/embedded/native";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import type { ComponentProps, ReactNode } from "react";
import {
  isValidElement,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";


export type ToolPart = ToolUIPart | DynamicToolUIPart;

const TOOL_META: Record<string, { label: string; icon: typeof File01Icon }> = {
  read_file: { label: "Read", icon: File01Icon },
  list_directory: { label: "List", icon: FolderOpenIcon },
  write_file: { label: "Write", icon: FilePlusIcon },
  create_directory: { label: "Create dir", icon: FolderAddIcon },
  edit: { label: "Edit", icon: FileEditIcon },
  multi_edit: { label: "Edit", icon: Edit02Icon },
  bash_run: { label: "Run", icon: TerminalIcon },
  bash_background: { label: "Spawn", icon: TerminalIcon },
  bash_logs: { label: "Logs", icon: TerminalIcon },
  bash_list: { label: "Jobs", icon: TerminalIcon },
  bash_kill: { label: "Kill", icon: TerminalIcon },
  run_app: { label: "Run app", icon: PlayIcon },
  run_tests: { label: "Tests", icon: TestTube01Icon },
  grep: { label: "Search", icon: GlobalSearchIcon },
  glob: { label: "Glob", icon: Folder01Icon },
  find_definition: { label: "Definition", icon: FlowConnectionIcon },
  find_references: { label: "References", icon: FlowConnectionIcon },
  get_callers: { label: "Callers", icon: FlowConnectionIcon },
  project_architecture: { label: "Architecture", icon: FlowConnectionIcon },
  project_graph: { label: "Project graph", icon: FlowConnectionIcon },
  memory_read: { label: "Project memory", icon: BrainIcon },
  memory_add: { label: "Remember", icon: BrainIcon },
  memory_update: { label: "Update memory", icon: BrainIcon },
  memory_delete: { label: "Forget", icon: BrainIcon },
  suggest_command: { label: "Suggest", icon: SparklesIcon },
  open_preview: { label: "Preview", icon: EyeIcon },
  run_subagent: { label: "Subagent", icon: RobotIcon },
  todo_write: { label: "Todos", icon: CheckListIcon },
  ask_agent: { label: "Ask agent", icon: BubbleChatIcon },
  answer_agent: { label: "Answer", icon: BubbleChatIcon },
  handoff: { label: "Hand over", icon: ArrowRight01Icon },
  post_finding: { label: "Share finding", icon: BubbleChatIcon },
  share_context: { label: "Share", icon: BubbleChatIcon },
  read_context: { label: "Shared context", icon: BrainIcon },
  list_boards_and_ports: { label: "Boards", icon: UsbIcon },
  compile: { label: "Compile", icon: ChipIcon },
  upload: { label: "Upload", icon: Upload01Icon },
  read_serial: { label: "Serial", icon: ComputerTerminal01Icon },
  write_serial: { label: "Send", icon: SentIcon },
  search_library: { label: "Libraries", icon: LibraryIcon },
  install_library: { label: "Install", icon: LibraryIcon },
};

const STATUS_DOT: Record<ToolPart["state"], string> = {
  "approval-requested": "bg-amber-500",
  "approval-responded": "bg-sky-500",
  "input-streaming": "bg-muted-foreground/40",
  "input-available": "bg-amber-500",
  "output-available": "bg-transparent border border-muted-foreground/40",
  "output-denied": "bg-orange-500",
  "output-error": "bg-destructive",
};

const STATUS_LABEL: Record<ToolPart["state"], string> = {
  "approval-requested": "awaiting approval",
  "approval-responded": "responded",
  "input-streaming": "preparing",
  "input-available": "running",
  "output-available": "done",
  "output-denied": "denied",
  "output-error": "error",
};

function deriveSummary(toolName: string, input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const i = input as Record<string, unknown>;
  const str = (k: string) =>
    typeof i[k] === "string" ? (i[k] as string) : null;

  switch (toolName) {
    case "read_file":
    case "write_file":
    case "edit":
    case "multi_edit":
    case "create_directory":
    case "list_directory":
    case "project_architecture":
      return str("path");
    case "bash_run":
    case "bash_background":
      return str("command");
    case "run_app":
    case "run_tests":
      return str("command") ?? "detect from project files";
    case "bash_logs":
    case "bash_kill":
      return str("id");
    case "grep":
      return str("pattern") ?? str("query");
    case "glob":
      return str("pattern");
    case "find_definition":
    case "find_references":
    case "get_callers":
      return str("symbol");
    case "project_graph":
      return [str("op"), str("node"), str("to")].filter(Boolean).join(" ");
    case "memory_read":
      return str("query");
    case "memory_add":
    case "memory_update":
    case "memory_delete":
      return str("title") ?? str("id");
    case "ask_agent":
      return [str("to"), str("question")].filter(Boolean).join(": ");
    case "answer_agent":
      return str("answer");
    case "handoff":
      return [str("to"), str("title")].filter(Boolean).join(": ");
    case "post_finding":
    case "share_context":
      return str("title");
    case "read_context":
      return str("query");
    case "suggest_command":
      return str("intent") ?? str("description");
    case "open_preview":
      return str("path") ?? str("url");
    case "run_subagent":
      return str("agent") ?? str("task");
    case "read_serial": {
      const wait = str("wait_for");
      return wait ? `wait for ${wait}` : `last ${typeof i.lines === "number" ? i.lines : 40} lines`;
    }
    case "write_serial":
      return str("text");
    case "search_library":
      return str("query");
    case "install_library":
      return [str("owner"), str("name")].filter(Boolean).join("/") + (str("version") ? ` ${str("version")}` : "");
    case "todo_write": {
      const items = Array.isArray(i.todos) ? i.todos : null;
      return items
        ? `${items.length} item${items.length === 1 ? "" : "s"}`
        : null;
    }
    default:
      return null;
  }
}

export type ToolProps = ComponentProps<typeof Collapsible> & {
  toolName: string;
  state: ToolPart["state"];
  /** Keys a running `bash_run`'s live output (see runOutputStore). */
  toolCallId?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

/** Approved and executing, no result yet. */
function isRunning(state: ToolPart["state"]): boolean {
  return state === "input-available" || state === "approval-responded";
}

// Tools whose `input` carries large/streaming content (file bodies, sub-
// agent prompts, todo lists). The AI diff tab is the canonical place to
// view file changes; for the rest, the header summary + final output is
// enough. Re-rendering streamed input on every token both stalls the UI
// and duplicates information.
const HEAVY_CONTENT_TOOLS = new Set([
  "write_file",
  "edit",
  "multi_edit",
  "run_subagent",
  "todo_write",
]);

const ToolImpl = ({
  className,
  toolName,
  state,
  toolCallId,
  input,
  output,
  errorText,
  defaultOpen,
  ...props
}: ToolProps) => {
  const meta = TOOL_META[toolName];
  const Icon = meta?.icon ?? ToolsIcon;
  const label = meta?.label ?? toolName;
  const summary = deriveSummary(toolName, input);
  const isError = state === "output-error";
  // A command mounts here once approved, so it opens on its live output;
  // finished ones in history stay collapsed.
  const liveRunId =
    (toolName === "bash_run" || toolName === "run_tests") &&
    toolCallId &&
    isRunning(state)
      ? toolCallId
      : null;
  const confirmId =
    (toolName === "run_app" || toolName === "run_tests") &&
    toolCallId &&
    isRunning(state)
      ? toolCallId
      : null;
  const open =
    defaultOpen ?? (isError || liveRunId !== null || confirmId !== null);
  const isHeavy = HEAVY_CONTENT_TOOLS.has(toolName);
  // For heavy tools, only show details on error — never the streamed input
  // body, which is huge and re-renders per token.
  const showInputBody = !isHeavy && Boolean(input);
  const showOutputBody = !isHeavy && output !== undefined;
  // File edits open to a diff once their input has finished streaming.
  const showDiff =
    DIFF_TOOLS.has(toolName) && state !== "input-streaming" && Boolean(input);
  const hasDetails =
    showInputBody ||
    showOutputBody ||
    Boolean(errorText) ||
    showDiff ||
    liveRunId !== null ||
    confirmId !== null;

  return (
    <Collapsible
      defaultOpen={open}
      className={cn("group/tool not-prose w-full", className)}
      {...props}
    >
      <CollapsibleTrigger
        disabled={!hasDetails}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left",
          "text-[12px] transition-colors",
          "hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        )}
      >
        <span
          className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT[state])}
          aria-label={STATUS_LABEL[state]}
        />
        <HugeiconsIcon
          icon={Icon}
          size={13}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <span className="shrink-0 font-medium text-foreground">{label}</span>
        {summary ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
            {summary}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {isError && (
          <span className="shrink-0 text-[10px] font-medium text-destructive">
            failed
          </span>
        )}
      </CollapsibleTrigger>

      {hasDetails && (
        <CollapsibleContent
          className={cn("maurf-collapsible-content")}
        >
          <div className="ml-3 mt-1 space-y-2 border-l border-border/60 pl-3 pb-1">
            {showDiff ? <EditDiff toolName={toolName} input={input} /> : null}
            {showInputBody ? (
              <ToolInput toolName={toolName} input={input} />
            ) : null}
            {liveRunId ? (
              <LiveRunOutput
                runId={liveRunId}
                command={deriveSummary(toolName, input) ?? ""}
              />
            ) : null}
            {confirmId ? <RunConfirmSlot id={confirmId} /> : null}
            {showOutputBody || errorText ? (
              <ToolOutput
                toolName={toolName}
                toolCallId={toolCallId}
                output={showOutputBody ? output : undefined}
                errorText={errorText}
              />
            ) : null}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
};

// For heavy tools, the only thing that should trigger a re-render is a
// state transition or the path summary changing — NOT every input-content
// token. We compare the cheap derived summary instead of the input ref.
export const Tool = memo(ToolImpl, (a, b) => {
  if (a.toolName !== b.toolName || a.state !== b.state) return false;
  if (a.toolCallId !== b.toolCallId) return false;
  if (a.errorText !== b.errorText) return false;
  if (a.output !== b.output) return false;
  if (a.className !== b.className) return false;
  if (HEAVY_CONTENT_TOOLS.has(a.toolName)) {
    return deriveSummary(a.toolName, a.input) ===
      deriveSummary(b.toolName, b.input);
  }
  return a.input === b.input;
});

const DIFF_TOOLS = new Set(["edit", "multi_edit", "write_file"]);

/** Mounted only while the row is open, so streaming never pays for it. */
function EditDiff({ toolName, input }: { toolName: string; input: unknown }) {
  const i = (input ?? {}) as Record<string, unknown>;
  const split = (s: unknown, kind: DiffLine["kind"]): DiffLine[] =>
    typeof s === "string" && s
      ? s.split("\n").map((text) => ({ kind, text }))
      : [];
  const pair = (e: Record<string, unknown>) => [
    ...split(e.old_string, "del"),
    ...split(e.new_string, "add"),
  ];
  const lines =
    toolName === "write_file"
      ? split(i.content, "add")
      : toolName === "multi_edit" && Array.isArray(i.edits)
        ? (i.edits as Record<string, unknown>[]).flatMap(pair)
        : pair(i);
  return (
    <div className="space-y-1">
      <div className="text-[10px] font-medium text-muted-foreground">
        {toolName === "write_file" ? "New content" : "Changes"}
      </div>
      <DiffLines lines={lines} />
    </div>
  );
}

function ToolInput({ toolName, input }: { toolName: string; input: unknown }) {
  if (input == null) return null;
  const preview = renderInputPreview(toolName, input);
  if (preview) {
    return (
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-muted-foreground">
          Input
        </div>
        {preview}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <div className="text-[10px] font-medium text-muted-foreground">Input</div>
      <CodeBlockMini
        code={
          typeof input === "string" ? input : JSON.stringify(input, null, 2)
        }
        language="json"
      />
    </div>
  );
}

function renderInputPreview(
  toolName: string,
  input: unknown,
): ReactNode | null {
  if (!input || typeof input !== "object") return null;
  const i = input as Record<string, unknown>;
  const str = (k: string) =>
    typeof i[k] === "string" ? (i[k] as string) : null;

  if (toolName === "bash_run" || toolName === "bash_background") {
    const cmd = str("command");
    const cwd = str("cwd");
    if (!cmd) return null;
    return (
      <div className="space-y-1">
        {cwd ? (
          <div className="font-mono text-[10px] text-muted-foreground">
            {cwd}
          </div>
        ) : null}
        <pre className="overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-relaxed">
          {cmd}
        </pre>
      </div>
    );
  }
  if (
    toolName === "read_file" ||
    toolName === "list_directory" ||
    toolName === "create_directory" ||
    toolName === "open_preview"
  ) {
    const path = str("path") ?? str("url");
    if (!path) return null;
    return (
      <div className="font-mono text-[11px] text-muted-foreground">{path}</div>
    );
  }
  if (toolName === "grep") {
    const pat = str("pattern") ?? str("query");
    const path = str("path") ?? str("root");
    if (!pat) return null;
    return (
      <div className="space-y-0.5 font-mono text-[11px]">
        <div className="text-foreground">{pat}</div>
        {path ? <div className="text-muted-foreground">{path}</div> : null}
      </div>
    );
  }
  return null;
}

function ToolOutput({
  toolName,
  toolCallId,
  output,
  errorText,
}: {
  toolName: string;
  toolCallId?: string;
  output: unknown;
  errorText?: string;
}) {
  if (errorText) {
    return (
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-destructive">Error</div>
        <div className="rounded bg-destructive/10 px-2 py-1.5 font-mono text-[11px] text-destructive whitespace-pre-wrap">
          {errorText}
        </div>
      </div>
    );
  }
  if (output === undefined || output === null) return null;

  const custom = renderToolOutput(toolName, output, toolCallId);
  if (custom) return custom;

  let body: ReactNode;
  if (typeof output === "string") {
    body = <CodeBlockMini code={output} language="text" />;
  } else if (typeof output === "object" && !isValidElement(output)) {
    body = (
      <CodeBlockMini code={JSON.stringify(output, null, 2)} language="json" />
    );
  } else {
    body = <div className="text-[12px]">{output as ReactNode}</div>;
  }

  return (
    <div className="space-y-1">
      <div className="text-[10px] font-medium text-muted-foreground">
        Output
      </div>
      {body}
    </div>
  );
}

function renderToolOutput(
  toolName: string,
  output: unknown,
  toolCallId?: string,
): ReactNode | null {
  if (!output || typeof output !== "object") return null;
  const o = output as Record<string, unknown>;

  if (toolName === "read_file") {
    const path = typeof o.path === "string" ? o.path : "";
    const size = typeof o.size === "number" ? o.size : null;
    const content = typeof o.content === "string" ? o.content : "";
    const lines = content ? content.split("\n").length : null;
    return (
      <div className="flex items-center gap-1.5 font-mono text-[11px]">
        <span className="text-emerald-600 dark:text-emerald-400">✓</span>
        <span className="text-foreground">read</span>
        {path ? <span className="text-muted-foreground">· {path}</span> : null}
        {lines != null ? (
          <span className="text-muted-foreground">
            ({lines} line{lines === 1 ? "" : "s"}
            {size != null ? `, ${formatBytes(size)}` : ""})
          </span>
        ) : null}
      </div>
    );
  }

  if (toolName === "list_directory") {
    const entries = Array.isArray(o.entries)
      ? (o.entries as Array<{ name: string; kind: string }>)
      : [];
    if (entries.length === 0) {
      return (
        <div className="text-[11px] italic text-muted-foreground">empty</div>
      );
    }
    const dirs = entries.filter(
      (e) => e.kind === "directory" || e.kind === "dir",
    );
    const files = entries.filter(
      (e) => !(e.kind === "directory" || e.kind === "dir"),
    );
    return (
      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[11px]">
        {dirs.map((e) => (
          <div
            key={`d-${e.name}`}
            className="flex items-center gap-1.5 truncate"
          >
            <HugeiconsIcon
              icon={FolderOpenIcon}
              size={11}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
            <span className="truncate text-foreground">{e.name}/</span>
          </div>
        ))}
        {files.map((e) => (
          <div
            key={`f-${e.name}`}
            className="flex items-center gap-1.5 truncate"
          >
            <HugeiconsIcon
              icon={File01Icon}
              size={11}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
            <span className="truncate text-muted-foreground">{e.name}</span>
          </div>
        ))}
      </div>
    );
  }

  if (toolName === "bash_run" || toolName === "run_tests") {
    return <BashRunOutput data={o} runId={toolCallId ?? "run"} />;
  }

  if ((toolName === "compile" || toolName === "upload") && typeof o.ok === "boolean") {
    return <FirmwareBuildOutput report={o as BuildReport} upload={toolName === "upload"} />;
  }

  if (toolName === "read_serial" && Array.isArray(o.lines)) {
    return <SerialReadOutput report={o as SerialReport} />;
  }

  if (toolName === "search_library" && Array.isArray(o.libraries)) {
    const libs = o.libraries as Array<{ name: string; owner: string | null; latest: string | null; installed: string | null }>;
    if (libs.length === 0)
      return <div className="text-[11px] italic text-muted-foreground">nothing found</div>;
    return (
      <div className="space-y-0.5 font-mono text-[11px]">
        {libs.map((l) => (
          <div key={`${l.owner}/${l.name}`} className="flex min-w-0 gap-1.5">
            <span className="truncate text-foreground">{l.owner ? `${l.owner}/` : ""}{l.name}</span>
            <span className="shrink-0 text-muted-foreground">
              {l.installed ? `installed ${l.installed}` : (l.latest ?? "")}
            </span>
          </div>
        ))}
      </div>
    );
  }

  if (toolName === "suggest_command") {
    const cmd = typeof o.command === "string" ? o.command : null;
    const explanation =
      typeof o.explanation === "string" ? o.explanation : null;
    if (!cmd) return null;
    return <SuggestCommandCard command={cmd} explanation={explanation} />;
  }

  if (toolName === "grep") {
    const hits = Array.isArray(o.hits)
      ? (o.hits as Array<{
          rel?: string;
          path?: string;
          line: number;
          text: string;
        }>)
      : [];
    const pattern = typeof o.pattern === "string" ? o.pattern : null;
    const truncated = Boolean(o.truncated);
    const filesScanned =
      typeof o.files_scanned === "number" ? o.files_scanned : null;

    if (hits.length === 0) {
      return (
        <div className="text-[11px] italic text-muted-foreground">
          no matches
          {filesScanned != null ? ` · ${filesScanned} files scanned` : ""}
        </div>
      );
    }

    return (
      <div className="space-y-1">
        <div className="max-h-72 overflow-auto rounded bg-muted/30 font-mono text-[11px]">
          {hits.slice(0, 200).map((h, idx) => (
            <div
              key={`${h.rel ?? h.path}-${h.line}-${idx}`}
              className="flex gap-2 border-b border-border/30 px-2 py-1 last:border-b-0 hover:bg-muted/60"
            >
              <span className="shrink-0 text-muted-foreground">
                {h.rel ?? h.path}:{h.line}
              </span>
              <span className="min-w-0 flex-1 truncate text-foreground">
                {pattern ? highlightMatch(h.text, pattern) : h.text}
              </span>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between text-[10px] text-muted-foreground">
          <span>
            {hits.length} hit{hits.length === 1 ? "" : "s"}
            {filesScanned != null ? ` · ${filesScanned} files` : ""}
          </span>
          {truncated ? (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-400">
              truncated
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  if (toolName === "glob") {
    const matches = Array.isArray(o.matches)
      ? (o.matches as string[])
      : Array.isArray(o.paths)
        ? (o.paths as string[])
        : [];
    if (matches.length === 0) {
      return (
        <div className="text-[11px] italic text-muted-foreground">
          no matches
        </div>
      );
    }
    return (
      <div className="max-h-60 overflow-auto rounded bg-muted/30 px-2 py-1 font-mono text-[11px]">
        {matches.slice(0, 300).map((p) => (
          <div key={p} className="truncate text-muted-foreground">
            {p}
          </div>
        ))}
      </div>
    );
  }

  if (toolName === "edit" || toolName === "multi_edit") {
    const ok = o.ok === true || typeof o.replacements === "number";
    if (ok) {
      const reps = typeof o.replacements === "number" ? o.replacements : null;
      const path = typeof o.path === "string" ? o.path : "";
      return (
        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <span className="text-emerald-600 dark:text-emerald-400">✓</span>
          {reps != null ? (
            <span className="text-foreground">
              {reps} replacement{reps === 1 ? "" : "s"}
            </span>
          ) : null}
          {path ? (
            <span className="text-muted-foreground">· {path}</span>
          ) : null}
        </div>
      );
    }
  }

  if (toolName === "write_file" || toolName === "create_directory") {
    const path = typeof o.path === "string" ? o.path : "";
    const bytes = typeof o.bytesWritten === "number" ? o.bytesWritten : null;
    return (
      <div className="flex items-center gap-1.5 font-mono text-[11px]">
        <span className="text-emerald-600 dark:text-emerald-400">✓</span>
        <span className="text-foreground">
          {toolName === "create_directory" ? "created" : "wrote"}
        </span>
        {path ? <span className="text-muted-foreground">· {path}</span> : null}
        {bytes != null ? (
          <span className="text-muted-foreground">({formatBytes(bytes)})</span>
        ) : null}
      </div>
    );
  }

  if (
    (toolName === "bash_background" || toolName === "run_app") &&
    typeof o.handle === "number"
  ) {
    const cmd = typeof o.command === "string" ? o.command : "";
    return <AppProcessCard handle={o.handle} command={cmd} />;
  }

  return null;
}

/** An agent's compile or upload: how it went, flash and RAM, the errors, and what it does next. */
function FirmwareBuildOutput({ report, upload }: { report: BuildReport; upload: boolean }) {
  const usage = [
    formatMem("Flash", report.usage?.flash ?? null),
    formatMem("RAM", report.usage?.ram ?? null),
  ].filter(Boolean);
  const verdict = report.cancelled
    ? "stopped"
    : report.ok
      ? upload
        ? "uploaded"
        : "compiled"
      : upload
        ? "upload failed"
        : "build failed";
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-[11px]">
        <span className={report.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}>
          {report.ok ? "✓" : "✗"}
        </span>
        <span className="text-foreground">{verdict}</span>
        <span className="text-muted-foreground">
          · {report.board}
          {report.port ? ` · ${report.port}` : ""}
        </span>
      </div>
      {usage.length ? (
        <div className={cn("font-mono text-[11px]", report.usage?.ramWarning ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
          {usage.join(" · ")}
        </div>
      ) : null}
      {!report.ok && report.problems.length === 0 && report.message ? (
        <div className="rounded bg-destructive/10 px-2 py-1.5 text-[11px] whitespace-pre-wrap text-destructive">
          {report.message}
        </div>
      ) : null}
      <ProblemsList problems={report.problems} />
      {report.moreProblems > 0 ? (
        <div className="text-[10.5px] text-muted-foreground">+{report.moreProblems} more</div>
      ) : null}
      {report.missingHeaders.length ? (
        <div className="text-[11px] text-muted-foreground">
          Missing: <span className="font-mono text-foreground">{report.missingHeaders.join(", ")}</span>
        </div>
      ) : null}
      <div className="text-[11px] text-muted-foreground">{report.nextStep}</div>
    </div>
  );
}

/** What the board printed, as the agent read it (secrets masked). */
function SerialReadOutput({ report }: { report: SerialReport }) {
  const text = [...report.lines, ...(report.partial ? [report.partial] : [])].join("\n");
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-[11px] text-muted-foreground">
        {report.matched !== null ? (
          <span className={report.matched ? "text-emerald-600 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
            {report.matched ? "✓ seen" : "not seen"}
          </span>
        ) : null}
        <span>
          {report.port ?? "no port"}
          {report.baud ? ` · ${report.baud} baud` : ""} · {report.link}
          {report.skipped ? ` · ${report.skipped} older lines left out` : ""}
        </span>
      </div>
      {text ? (
        <pre className="max-h-56 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-relaxed">
          {text}
        </pre>
      ) : null}
      {report.crashes.map((c) => (
        <pre
          key={c}
          className="max-h-48 overflow-auto rounded border border-destructive/30 bg-destructive/5 p-2 font-mono text-[11px] leading-relaxed text-foreground"
        >
          {c}
        </pre>
      ))}
      {report.note || report.nextStep ? (
        <div className="text-[11px] text-muted-foreground">{report.nextStep ?? report.note}</div>
      ) : null}
    </div>
  );
}

const STATUS_STYLE: Record<BgStatus, { dot: string; text: string }> = {
  starting: {
    dot: "bg-amber-500 maurf-attention-pulse",
    text: "text-amber-700 dark:text-amber-400",
  },
  running: {
    dot: "bg-emerald-500",
    text: "text-emerald-700 dark:text-emerald-400",
  },
  crashed: { dot: "bg-destructive", text: "text-destructive" },
  stopped: { dot: "bg-muted-foreground/50", text: "text-muted-foreground" },
};

/**
 * A background process the agent started: polled once a second while it
 * lives (logs come back redacted), with its URLs, Stop and Restart. Old
 * handles from an earlier app run are gone and render as such.
 */
function AppProcessCard({ handle, command }: { handle: number; command: string }) {
  const [info, setInfo] = useState<{
    status: BgStatus;
    urls: string[];
    exitCode: number | null;
    problems: Problem[];
  } | null>(null);
  const [logs, setLogs] = useState("");
  const [gone, setGone] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: generation restarts polling after a restart.
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let offset = 0;
    let sawExit = false;
    setLogs("");
    const tick = async () => {
      try {
        const r = await native.shellBgLogs(handle, offset);
        if (!alive) return;
        offset = r.next_offset;
        if (r.bytes) {
          setLogs((prev) => (prev + r.bytes).slice(-LIVE_TAIL_CHARS));
        }
        setInfo({
          status: r.status,
          urls: r.urls,
          exitCode: r.exit_code,
          problems: r.problems,
        });
        // One more read after exit picks up output still draining from the pipes.
        if (!sawExit) timer = setTimeout(tick, r.exited ? 300 : 1000);
        sawExit = r.exited;
      } catch {
        if (alive) setGone(true);
      }
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [handle, generation]);

  useLayoutEffect(() => {
    const el = preRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);

  if (gone) {
    return (
      <div className="space-y-0.5 font-mono text-[11px] text-muted-foreground">
        <div>not running (started in an earlier session)</div>
        {command ? <div className="truncate">{command}</div> : null}
      </div>
    );
  }
  const status = info?.status ?? "starting";
  const style = STATUS_STYLE[status];
  const live = status === "starting" || status === "running";
  const act = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      console.warn("[maurf] app control failed:", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <span className={cn("size-1.5 shrink-0 rounded-full", style.dot)} />
        <span className={cn("shrink-0 font-mono text-[11px]", style.text)}>
          {status}
          {status === "crashed" && info?.exitCode != null
            ? ` (exit ${info.exitCode})`
            : ""}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">
          {command}
        </span>
        {live ? (
          <button
            type="button"
            disabled={busy}
            onClick={act(() => native.shellBgKill(handle))}
            className={cn(RUN_ACTION_CLASS, "hover:text-destructive")}
            aria-label="Stop app"
          >
            <HugeiconsIcon icon={StopIcon} size={11} strokeWidth={2} />
            Stop
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={act(async () => {
            await native.shellBgRestart(handle);
            setInfo(null);
            setGeneration((g) => g + 1);
          })}
          className={RUN_ACTION_CLASS}
          aria-label="Restart app"
        >
          <HugeiconsIcon icon={RefreshIcon} size={11} strokeWidth={2} />
          Restart
        </button>
      </div>
      {info?.urls.length ? (
        <div className="flex flex-wrap gap-1">
          {info.urls.map((url) => (
            <button
              key={url}
              type="button"
              onClick={() => useChatStore.getState().live.openPreview(url)}
              className="rounded bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10.5px] text-sky-700 transition-colors hover:bg-sky-500/20 dark:text-sky-400"
              aria-label={`Open ${url} in preview`}
            >
              {url}
            </button>
          ))}
        </div>
      ) : null}
      {info?.problems.length ? (
        <ProblemsList problems={info.problems} />
      ) : null}
      {logs ? (
        <pre
          ref={preRef}
          className="max-h-48 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap"
        >
          {logs}
        </pre>
      ) : null}
    </div>
  );
}

function TestSummaryView({
  tests,
  durationMs,
}: {
  tests: TestSummary;
  durationMs: number | null;
}) {
  const chip = "rounded px-1.5 py-0.5 font-mono text-[10px]";
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-[10px] text-muted-foreground">
          {tests.framework} · {tests.total} test{tests.total === 1 ? "" : "s"}
        </span>
        <span
          className={cn(
            chip,
            "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
          )}
        >
          {tests.passed} passed
        </span>
        <span
          className={cn(
            chip,
            tests.failed > 0
              ? "bg-destructive/15 text-destructive"
              : "bg-muted/60 text-muted-foreground",
          )}
        >
          {tests.failed} failed
        </span>
        {tests.skipped > 0 ? (
          <span className={cn(chip, "bg-muted/60 text-muted-foreground")}>
            {tests.skipped} skipped
          </span>
        ) : null}
        {durationMs != null ? (
          <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
            {formatDuration(durationMs)}
          </span>
        ) : null}
      </div>
      {tests.failures.length > 0 ? (
        <div className="max-h-56 overflow-auto rounded bg-muted/30">
          {tests.failures.map((f) => (
            <LocationRow
              key={f.name}
              file={f.file}
              line={f.line}
              tag={f.name}
              tagClass="max-w-[40%] truncate text-destructive"
              message={f.message}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Waits for the request to exist, so the form's initial value is the top candidate. */
function RunConfirmSlot({ id }: { id: string }) {
  const req = useRunConfirmStore((s) => s.pending[id]);
  return req ? <RunConfirmForm req={req} /> : null;
}

function RunConfirmForm({ req }: { req: RunConfirm }) {
  const [value, setValue] = useState(req.candidates[0]?.command ?? "");
  const run = () => {
    if (value.trim()) req.respond(value);
  };
  return (
    <div className="space-y-1.5 rounded-md border border-border bg-card p-2">
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className="size-1.5 shrink-0 rounded-full bg-amber-500 maurf-attention-pulse" />
        <span className="font-medium text-foreground">
          {req.kind === "app" ? "Start the app with" : "Run tests with"}
        </span>
        {req.cwd ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">
            in {req.cwd}
          </span>
        ) : null}
      </div>
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") run();
        }}
        spellCheck={false}
        aria-label="Command to run"
        placeholder={
          req.candidates.length === 0
            ? "No command found in the project files; type one"
            : undefined
        }
        className="w-full rounded border border-border bg-muted/40 px-2 py-1 font-mono text-[11px] text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      {req.candidates.length > 1 ? (
        <div className="flex flex-wrap gap-1">
          {req.candidates.map((c) => (
            <button
              key={c.command}
              type="button"
              onClick={() => setValue(c.command)}
              title={`from ${c.source}`}
              className={cn(
                "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                c.command === value
                  ? "bg-foreground/10 text-foreground"
                  : "text-muted-foreground hover:bg-muted/80 hover:text-foreground",
              )}
            >
              {c.command}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => req.respond(null)}
          className="h-7 text-[11px]"
        >
          Skip
        </Button>
        <Button
          size="sm"
          onClick={run}
          disabled={!value.trim()}
          className="h-7 gap-1.5 text-[11px]"
        >
          <HugeiconsIcon icon={PlayIcon} size={12} strokeWidth={2} />
          Run
        </Button>
      </div>
    </div>
  );
}

const RUN_ACTION_CLASS = cn(
  "flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium",
  "text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground",
  "disabled:opacity-50 disabled:hover:bg-transparent",
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
);

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** Replays a run's shown output (already redacted) in a new terminal tab. */
function ShowInTerminalButton({
  runId,
  cwd,
  command,
  getText,
}: {
  runId: string;
  cwd: string | null;
  command: string;
  getText: () => string;
}) {
  const [busy, setBusy] = useState(false);
  const onClick = async () => {
    setBusy(true);
    try {
      const print = await native.shellWriteRunLog(
        runId,
        `$ ${command}\n${getText()}`,
      );
      const short = command.length > 32 ? `${command.slice(0, 32)}…` : command;
      useChatStore
        .getState()
        .live.openTerminalWith(cwd, `output · ${short}`, print);
    } catch (e) {
      console.warn("[maurf] show in terminal failed:", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={RUN_ACTION_CLASS}
      aria-label="Show output in terminal"
    >
      <HugeiconsIcon icon={TerminalIcon} size={11} strokeWidth={1.75} />
      Show in terminal
    </button>
  );
}

/** Mounted only while a `bash_run` executes; subscribes to its live tail. */
function LiveRunOutput({ runId, command }: { runId: string; command: string }) {
  const run = useRunOutputStore((s) => s.runs[runId]);
  const [now, setNow] = useState(() => Date.now());
  const preRef = useRef<HTMLPreElement>(null);
  // Follow new output unless the user scrolled up to read.
  const stickRef = useRef(true);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const text = run?.text ?? "";
  useLayoutEffect(() => {
    const el = preRef.current;
    if (el && stickRef.current && text) el.scrollTop = el.scrollHeight;
  }, [text]);

  if (!run) return null;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="size-1.5 shrink-0 rounded-full bg-amber-500 maurf-attention-pulse" />
        <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">
          {run.cwd ?? "running"}
        </span>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {formatDuration(now - run.startedAt)}
        </span>
        <ShowInTerminalButton
          runId={runId}
          cwd={run.cwd}
          command={command}
          getText={() => useRunOutputStore.getState().runs[runId]?.text ?? ""}
        />
        <button
          type="button"
          disabled={cancelling}
          onClick={() => {
            setCancelling(true);
            void native.shellRunCancel(runId);
          }}
          className={cn(RUN_ACTION_CLASS, "hover:text-destructive")}
          aria-label="Cancel command"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={2} />
          {cancelling ? "Cancelling…" : "Cancel"}
        </button>
      </div>
      <pre
        ref={preRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="max-h-72 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap"
      >
        {text || " "}
      </pre>
    </div>
  );
}

function BashRunOutput({
  data,
  runId,
}: {
  data: Record<string, unknown>;
  runId: string;
}) {
  const stdout = typeof data.stdout === "string" ? data.stdout : "";
  const stderr = typeof data.stderr === "string" ? data.stderr : "";
  const exit = typeof data.exit_code === "number" ? data.exit_code : null;
  const cwd = typeof data.cwd === "string" ? data.cwd : null;
  const cwdAfter = typeof data.cwd_after === "string" ? data.cwd_after : null;
  const command = typeof data.command === "string" ? data.command : "";
  const durationMs =
    typeof data.duration_ms === "number" ? data.duration_ms : null;
  const truncated = Boolean(data.truncated);
  const timedOut = Boolean(data.timed_out);
  const cancelled = Boolean(data.cancelled);
  const problems = Array.isArray(data.problems)
    ? (data.problems as Problem[])
    : [];
  const tests =
    data.tests && typeof data.tests === "object"
      ? (data.tests as TestSummary)
      : null;
  const gaveUp =
    typeof data.next_step === "string" && data.next_step.startsWith("STOP");

  const hasStdout = stdout.length > 0;
  const hasStderr = stderr.length > 0;
  const initial = hasStdout ? "stdout" : hasStderr ? "stderr" : "stdout";
  const [tab, setTab] = useState<"stdout" | "stderr">(initial);

  const tabs: Array<{
    key: "stdout" | "stderr";
    label: string;
    count: number;
  }> = [
    { key: "stdout", label: "stdout", count: stdout.length },
    { key: "stderr", label: "stderr", count: stderr.length },
  ];

  return (
    <div className="space-y-1">
      {cwd ? (
        <div className="truncate font-mono text-[10px] text-muted-foreground">
          in {cwd}
        </div>
      ) : null}
      {tests ? <TestSummaryView tests={tests} durationMs={durationMs} /> : null}
      <ProblemsList problems={problems} />
      {gaveUp ? (
        <div className="rounded bg-amber-500/15 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-400">
          Same error 3 runs in a row: the agent stops fixing and asks you.
        </div>
      ) : null}
      <div className="flex items-center gap-1.5">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={cn(
              "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors",
              tab === t.key
                ? "bg-foreground/10 text-foreground"
                : "text-muted-foreground hover:text-foreground",
              t.count === 0 && "opacity-40",
            )}
            disabled={t.count === 0}
          >
            {t.label}
            {t.count > 0 ? (
              <span className="ml-1 text-muted-foreground">{t.count}</span>
            ) : null}
          </button>
        ))}
        <span className="flex-1" />
        {exit != null ? (
          <span
            className={cn(
              "rounded px-1.5 py-0.5 font-mono text-[10px]",
              exit === 0
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                : "bg-destructive/15 text-destructive",
            )}
          >
            exit {exit}
          </span>
        ) : null}
        {timedOut ? (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-700 dark:text-amber-400">
            timed out
          </span>
        ) : null}
        {cancelled ? (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-700 dark:text-amber-400">
            cancelled
          </span>
        ) : null}
        {truncated ? (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-700 dark:text-amber-400">
            truncated
          </span>
        ) : null}
        {durationMs != null ? (
          <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
            {formatDuration(durationMs)}
          </span>
        ) : null}
      </div>
      <pre className="max-h-72 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
        {tab === "stdout" ? stdout || " " : stderr || " "}
      </pre>
      <div className="flex items-center gap-1.5">
        {cwdAfter && cwdAfter !== cwd ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">
            cwd → {cwdAfter}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {stdout || stderr ? (
          <ShowInTerminalButton
            runId={runId}
            cwd={cwdAfter ?? cwd}
            command={command}
            getText={() => (stderr ? `${stdout}\n${stderr}` : stdout)}
          />
        ) : null}
      </div>
    </div>
  );
}

function highlightMatch(text: string, pattern: string): ReactNode {
  if (!pattern) return text;
  let re: RegExp;
  try {
    re = new RegExp(
      `(${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
      "gi",
    );
  } catch {
    return text;
  }
  const parts = text.split(re);
  return parts.map((p, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded bg-amber-500/30 px-0.5 text-foreground">
        {p}
      </mark>
    ) : (
      <span key={i}>{p}</span>
    ),
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / (1024 * 1024)).toFixed(1)}MB`;
}

function CodeBlockMini({ code }: { code: string; language: string }) {
  // Tool input/output is debug-grade detail — JSON arrives pre-formatted and
  // file content is shown in the editor diff tab. Highlighting here is not
  // worth the parser hop.
  return (
    <pre className="max-h-60 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-relaxed text-foreground whitespace-pre-wrap">
      {code}
    </pre>
  );
}

function SuggestCommandCard({
  command,
  explanation,
}: {
  command: string;
  explanation: string | null;
}) {
  const [inserted, setInserted] = useState(false);
  const onInsert = () => {
    const ok = useChatStore
      .getState()
      .live.injectIntoActivePty(command);
    if (ok) setInserted(true);
  };
  return (
    <div className="space-y-1.5">
      {explanation ? (
        <div className="text-[11px] text-muted-foreground">{explanation}</div>
      ) : null}
      <div className="flex items-stretch gap-1.5 rounded bg-muted/40 overflow-hidden">
        <pre className="flex-1 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
          {command}
        </pre>
        <button
          type="button"
          onClick={onInsert}
          disabled={inserted}
          className={cn(
            "shrink-0 flex items-center gap-1 px-2.5 text-[11px] font-medium",
            "border-l border-border/60",
            "hover:bg-muted/80 active:bg-muted",
            "disabled:opacity-60 disabled:cursor-default disabled:hover:bg-transparent",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          )}
          aria-label="Insert into active terminal"
        >
          <HugeiconsIcon
            icon={inserted ? TerminalIcon : ArrowRight01Icon}
            size={12}
            strokeWidth={1.75}
          />
          <span>{inserted ? "Inserted" : "Insert"}</span>
        </button>
      </div>
    </div>
  );
}

// Compatibility re-exports — the previous API exposed these subcomponents,
// but the new compact <Tool /> takes everything via props. Kept as no-ops
// to avoid breaking accidental imports.
export const ToolHeader = () => null;
export const ToolContent = ({ children }: { children?: ReactNode }) => (
  <>{children}</>
);
export { ToolInput, ToolOutput };
