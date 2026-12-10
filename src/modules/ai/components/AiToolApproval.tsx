import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  AlertCircleIcon,
  Cancel01Icon,
  ChipIcon,
  HierarchyIcon,
  Edit02Icon,
  File01Icon,
  FileEditIcon,
  FilePlusIcon,
  FolderAddIcon,
  FolderOpenIcon,
  LibraryIcon,
  Search01Icon,
  SentIcon,
  TerminalIcon,
  Tick02Icon,
  ToolsIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ToolUIPart } from "ai";
import { memo, useEffect, useState } from "react";
import { embeddedAgent } from "@/modules/embedded/native";
import type { ActionAssessment } from "../lib/native";
import { useChatStore } from "../store/chatStore";
import {
  assessToolCall,
  DEVICE_TOOLS,
  firmwareTask,
  grantForTask,
  recalledAssessment,
} from "../tools/approval";

type Props = {
  part: Extract<ToolUIPart, { state: "approval-requested" }>;
  toolName: string;
  onRespond: (approved: boolean) => void;
  /** The chat that asks, when it is not the open one (Mission Control). */
  sessionId?: string;
};

const TOOL_META: Record<string, { label: string; icon: typeof FilePlusIcon }> =
  {
    write_file: { label: "Write file", icon: FilePlusIcon },
    edit: { label: "Edit file", icon: FileEditIcon },
    multi_edit: { label: "Edit file (batch)", icon: Edit02Icon },
    create_directory: { label: "Create directory", icon: FolderAddIcon },
    bash_run: { label: "Run shell command", icon: TerminalIcon },
    bash_background: { label: "Spawn background process", icon: TerminalIcon },
    // Read tools only ask when the path is outside the open project.
    read_file: { label: "Read file outside project", icon: File01Icon },
    list_directory: {
      label: "List folder outside project",
      icon: FolderOpenIcon,
    },
    grep: { label: "Search outside project", icon: Search01Icon },
    glob: { label: "Find files outside project", icon: Search01Icon },
    delegate_tasks: { label: "Start specialist agents", icon: HierarchyIcon },
    upload: { label: "Upload to the board", icon: ChipIcon },
    write_serial: { label: "Send to the board", icon: SentIcon },
    install_library: { label: "Install a library", icon: LibraryIcon },
  };

function AiToolApprovalImpl({ part, toolName, onRespond, sessionId }: Props) {
  const meta = TOOL_META[toolName];
  const label = meta?.label ?? toolName;
  const Icon = meta?.icon ?? ToolsIcon;
  const input = part.input as Record<string, unknown>;
  const assessment = useAssessment(part.toolCallId, toolName, input);
  const risks = assessment?.risks ?? [];
  const shownPath = typeof input.path === "string" ? input.path : null;
  const paths = (assessment?.paths ?? []).filter((p) => p !== shownPath);
  const grantKeys = assessment?.grant_keys ?? [];
  // A board action runs only once Rust has the user's approval; the model cannot record it.
  const approve = (forTask: boolean) => {
    const chat = sessionId ?? useChatStore.getState().activeSessionId;
    if (forTask) grantForTask(chat, grantKeys);
    if (!DEVICE_TOOLS.has(toolName)) return onRespond(true);
    void embeddedAgent
      .approve(part.toolCallId, firmwareTask(chat), grantKeys, forTask)
      .finally(() => onRespond(true));
  };

  return (
    <div className="rounded-lg border border-border bg-card shadow-sm">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <span className="size-1.5 shrink-0 rounded-full bg-amber-500 maurf-attention-pulse" />
        <HugeiconsIcon
          icon={Icon}
          size={13}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <span className="text-[12px] font-medium text-foreground">
          {label}
        </span>
        <span className="ml-auto text-[10px] text-muted-foreground">
          {risks.length > 0 ? "risky · needs approval" : "needs approval"}
        </span>
      </div>

      {risks.length > 0 ? (
        <ul className="flex flex-col gap-1 border-b border-border/60 bg-amber-500/8 px-3 py-2">
          {risks.map((r) => (
            <li key={r.kind} className="flex min-w-0 items-start gap-1.5 text-[11px] leading-snug">
              <HugeiconsIcon
                icon={AlertCircleIcon}
                size={12}
                strokeWidth={1.75}
                className="mt-px shrink-0 text-amber-600 dark:text-amber-400"
              />
              <span className="min-w-0">
                <span className="font-medium text-foreground">{r.label}</span>
                <span className="text-muted-foreground"> · {r.reason}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="px-3 py-2.5">
        <PreviewBlock toolName={toolName} input={input} />
        {paths.length > 0 ? (
          <div className="mt-2 space-y-0.5">
            <div className="text-[10px] font-medium text-muted-foreground">Affects</div>
            {paths.slice(0, 6).map((p) => (
              <div key={p} className="truncate font-mono text-[10.5px] text-foreground/80" title={p}>
                {p}
              </div>
            ))}
            {paths.length > 6 ? (
              <div className="text-[10px] text-muted-foreground">+{paths.length - 6} more</div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/60 px-3 py-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onRespond(false)}
          className="h-7 gap-1.5 text-[11px]"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={2} />
          Reject
        </Button>
        {grantKeys.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => approve(true)}
            className="h-7 text-[11px]"
            title={
              risks.length > 0
                ? `Don't ask again for: ${risks.map((r) => r.label.toLowerCase()).join(", ")}, until this task ends`
                : `Don't ask again for ${label.toLowerCase()} until this task ends`
            }
          >
            Approve for this task
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="default"
          onClick={() => approve(false)}
          className="h-7 gap-1.5 text-[11px]"
        >
          <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={2} />
          Approve
        </Button>
      </div>
    </div>
  );
}

/** The guard's answer for this call: remembered from when it asked, else recomputed. */
function useAssessment(
  toolCallId: string,
  toolName: string,
  input: Record<string, unknown>,
): ActionAssessment | null {
  const [a, setA] = useState<ActionAssessment | null>(
    () => recalledAssessment(toolCallId) ?? null,
  );
  useEffect(() => {
    if (a || !GUARDED_TOOLS.has(toolName)) return;
    let cancelled = false;
    const { live, activeSessionId } = useChatStore.getState();
    void assessToolCall(toolName, input, {
      cwd: live.getCwd(),
      root: live.getWorkspaceRoot(),
      sessionId: activeSessionId,
    })
      .then((r) => {
        if (!cancelled && r) setA(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [a, toolName, input]);
  return a;
}

const GUARDED_TOOLS = new Set([
  "write_file",
  "edit",
  "multi_edit",
  "create_directory",
  "bash_run",
  "bash_background",
  ...DEVICE_TOOLS,
]);

export const AiToolApproval = memo(AiToolApprovalImpl, (a, b) => {
  // The approval card never changes content for a given approvalId — once
  // the model has emitted the approval-requested part with its input, we
  // don't want to re-render on every downstream token.
  return (
    a.toolName === b.toolName &&
    a.part.approval.id === b.part.approval.id &&
    a.onRespond === b.onRespond
  );
});

function PreviewBlock({
  toolName,
  input,
}: {
  toolName: string;
  input: Record<string, unknown>;
}) {
  if (toolName === "bash_run" || toolName === "bash_background") {
    const cwd = typeof input.cwd === "string" ? input.cwd : null;
    return (
      <div className="space-y-1.5">
        {cwd && (
          <div className="font-mono text-[10.5px] text-muted-foreground">
            {cwd}
          </div>
        )}
        <pre
          className={cn(
            "max-h-40 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-relaxed",
          )}
        >
          {String(input.command ?? "")}
        </pre>
      </div>
    );
  }
  // For file mutations we deliberately do NOT preview content here —
  // streamed write/edit content thrashes the UI and the AI diff tab is the
  // authoritative place to review the change. Show just the path + a
  // one-line size hint so the user knows what's being touched.
  if (toolName === "write_file") {
    const content = typeof input.content === "string" ? input.content : "";
    const lines = content ? content.split("\n").length : 0;
    return (
      <div className="space-y-0.5 font-mono text-[11px]">
        <div className="text-muted-foreground">{String(input.path ?? "")}</div>
        <div className="text-[10.5px] text-muted-foreground/80">
          {lines} line{lines === 1 ? "" : "s"} · review in the diff tab
        </div>
      </div>
    );
  }
  if (toolName === "edit") {
    const oldStr = typeof input.old_string === "string" ? input.old_string : "";
    const newStr = typeof input.new_string === "string" ? input.new_string : "";
    const removed = oldStr ? oldStr.split("\n").length : 0;
    const added = newStr ? newStr.split("\n").length : 0;
    return (
      <div className="space-y-0.5 font-mono text-[11px]">
        <div className="text-muted-foreground">
          {String(input.path ?? "")}
          {input.replace_all ? " · replace all" : ""}
        </div>
        <div className="text-[10.5px] text-muted-foreground/80">
          −{removed} / +{added} line{added === 1 && removed === 1 ? "" : "s"} ·
          review in the diff tab
        </div>
      </div>
    );
  }
  if (toolName === "multi_edit") {
    const edits = Array.isArray(input.edits)
      ? (input.edits as Array<{ old_string?: string; new_string?: string }>)
      : [];
    return (
      <div className="space-y-0.5 font-mono text-[11px]">
        <div className="text-muted-foreground">{String(input.path ?? "")}</div>
        <div className="text-[10.5px] text-muted-foreground/80">
          {edits.length} edit{edits.length === 1 ? "" : "s"} · review in the
          diff tab
        </div>
      </div>
    );
  }
  if (toolName === "delegate_tasks") {
    const subtasks = Array.isArray(input.subtasks)
      ? (input.subtasks as Array<{ id?: string; title?: string; role?: string; depends_on?: string[] }>)
      : [];
    return (
      <div className="space-y-1 text-[11.5px]">
        <div className="text-foreground">{String(input.goal ?? "")}</div>
        <ol className="space-y-0.5">
          {subtasks.map((t) => (
            <li key={String(t.id)} className="flex min-w-0 gap-1.5">
              <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{String(t.role ?? "")}</span>
              <span className="min-w-0 truncate text-foreground/90">{String(t.title ?? "")}</span>
              {t.depends_on?.length ? (
                <span className="shrink-0 text-[10.5px] text-muted-foreground">after {t.depends_on.join(", ")}</span>
              ) : null}
            </li>
          ))}
        </ol>
        <div className="text-[10.5px] text-muted-foreground">
          Each runs in its own isolated copy. Their risky actions still ask you; you review the changes before they reach the project.
        </div>
      </div>
    );
  }
  if (toolName === "upload") {
    return (
      <div className="text-[11px] text-muted-foreground">
        Compiles first. The Serial Monitor lets go of the port during the upload
        and takes it back after.
      </div>
    );
  }
  if (toolName === "write_serial") {
    const ending = typeof input.line_ending === "string" ? input.line_ending : null;
    return (
      <div className="space-y-1">
        <pre className="max-h-40 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
          {String(input.text ?? "")}
        </pre>
        <div className="text-[10.5px] text-muted-foreground">
          Line ending: {ending ?? "the monitor's setting"}
        </div>
      </div>
    );
  }
  if (toolName === "install_library") {
    const owner = typeof input.owner === "string" && input.owner ? `${input.owner}/` : "";
    const version = typeof input.version === "string" && input.version ? ` ${input.version}` : " (latest)";
    return (
      <div className="font-mono text-[11.5px] text-foreground">
        {owner}
        {String(input.name ?? "")}
        <span className="text-muted-foreground">{version}</span>
      </div>
    );
  }
  if (toolName === "create_directory") {
    return (
      <div className="font-mono text-[11px] text-muted-foreground">
        {String(input.path ?? "")}
      </div>
    );
  }
  return (
    <pre className="overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-relaxed">
      {JSON.stringify(input, null, 2)}
    </pre>
  );
}

