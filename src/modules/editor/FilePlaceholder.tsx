import { Button } from "@/components/ui/button";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  Alert02Icon,
  FileUnknownIcon,
  LinkSquare02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { fileName, formatBytes, openWithDefaultApp } from "./lib/fileActions";
import { FORCE_READ_LIMIT } from "./lib/useDocument";

type Props = {
  path: string;
  size: number;
  /** Type detected from the file's bytes, e.g. "application/zip". */
  mime: string | null;
  reason: "binary" | "toolarge";
  onOpenAsText: () => void;
};

/** Shown instead of the text editor for binary and oversized files. */
export function FilePlaceholder({
  path,
  size,
  mime,
  reason,
  onOpenAsText,
}: Props) {
  const limitMb = usePreferencesStore((s) => s.editorLargeFileLimitMb);
  const name = fileName(path);
  const ext = name.includes(".") ? name.split(".").pop()?.toUpperCase() : null;
  const type = mime ?? (ext ? `${ext} file` : "Unknown type");
  const tooBig = size > FORCE_READ_LIMIT;
  const large = size > limitMb * 1024 * 1024;
  return (
    <div className="flex h-full items-center justify-center overflow-auto p-6">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-muted/50 text-muted-foreground">
          <HugeiconsIcon icon={FileUnknownIcon} size={22} strokeWidth={1.75} />
        </div>
        <div className="flex flex-col gap-1">
          <div className="break-all text-sm font-medium text-foreground">
            {name}
          </div>
          <div className="text-xs tabular-nums text-muted-foreground">
            {formatBytes(size)} · {type}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {reason === "binary"
            ? "This file is binary and can't be shown as text."
            : `This file is over the ${limitMb} MB large file limit, so it isn't opened as text automatically.`}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={tooBig}
            onClick={onOpenAsText}
          >
            Open anyway as text
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void openWithDefaultApp(path)}
          >
            <HugeiconsIcon icon={LinkSquare02Icon} data-icon="inline-start" />
            Open with default app
          </Button>
        </div>
        {tooBig ? (
          <p className="text-[11px] text-muted-foreground">
            Files over {FORCE_READ_LIMIT / 1024 / 1024} MB can't be opened as
            text.
          </p>
        ) : (
          large && (
            <p className="flex items-center gap-1 text-[11px] text-warning">
              <HugeiconsIcon icon={Alert02Icon} size={12} />
              Large file: opening it as text may be slow.
            </p>
          )
        )}
      </div>
    </div>
  );
}
