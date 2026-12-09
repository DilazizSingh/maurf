import { cn } from "@/lib/utils";
import type { Problem } from "@/modules/ai/lib/native";
import { useChatStore } from "@/modules/ai/store/chatStore";

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** One clickable file location (problem or test failure) that opens the editor there. */
export function LocationRow({
  file,
  line,
  column,
  tag,
  tagClass,
  message,
}: {
  file: string | null;
  line: number | null;
  column?: number | null;
  tag: string;
  tagClass: string;
  message: string;
}) {
  const where = file
    ? `${baseName(file)}${line ? `:${line}${column ? `:${column}` : ""}` : ""}`
    : null;
  return (
    <button
      type="button"
      disabled={!file}
      onClick={() =>
        file && useChatStore.getState().live.openFileAt(file, line ?? 1)
      }
      title={file ? `${file}${line ? `:${line}` : ""}` : undefined}
      className="flex w-full items-baseline gap-2 border-b border-border/30 px-2 py-1 text-left font-mono text-[11px] last:border-b-0 enabled:hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className={cn("shrink-0", tagClass)}>{tag}</span>
      {where ? (
        <span className="shrink-0 text-muted-foreground">{where}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-foreground">{message}</span>
    </button>
  );
}

/** Build, lint and crash locations found in a command's output. */
export function ProblemsList({ problems }: { problems: Problem[] }) {
  if (problems.length === 0) return null;
  const errors = problems.filter((p) => p.severity === "error").length;
  return (
    <div className="space-y-0.5">
      <div className="text-[10px] font-medium text-muted-foreground">
        {errors} error{errors === 1 ? "" : "s"}
        {problems.length > errors
          ? ` · ${problems.length - errors} warning${problems.length - errors === 1 ? "" : "s"}`
          : ""}
      </div>
      <div className="max-h-48 overflow-auto rounded bg-muted/30">
        {problems.map((p) => (
          <LocationRow
            key={`${p.file}:${p.line}:${p.message}`}
            file={p.file}
            line={p.line}
            column={p.column}
            tag={p.severity === "error" ? "error" : "warn"}
            tagClass={
              p.severity === "error"
                ? "text-destructive"
                : "text-amber-700 dark:text-amber-400"
            }
            message={p.message}
          />
        ))}
      </div>
    </div>
  );
}
