import { CodeIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PopoverContent } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { SymbolHit } from "@/modules/codeintel/lib/native";
import { FileIcon } from "@/modules/explorer/FileIcon";
import { useEffect, useRef } from "react";

type Props = {
  files: readonly string[];
  symbols: readonly SymbolHit[];
  activeIndex: number;
  indexing: boolean;
  truncated: boolean;
  hasWorkspace: boolean;
  /** Index into the files followed by the symbols. */
  onPick: (index: number) => void;
  onHover: (index: number) => void;
};

export function FilePickerContent({
  files,
  symbols,
  activeIndex,
  indexing,
  truncated,
  hasWorkspace,
  onPick,
  onHover,
}: Props) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const row = (idx: number, key: string, name: string, detail: string, icon: React.ReactNode) => (
    <button
      key={key}
      ref={(el) => {
        itemRefs.current[idx] = el;
      }}
      type="button"
      onClick={() => onPick(idx)}
      onMouseEnter={() => onHover(idx)}
      className={cn(
        "flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12px]",
        idx === activeIndex ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      {icon}
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="truncate font-medium">{name}</span>
        {detail && (
          <span className="truncate text-[10.5px] text-muted-foreground">{detail}</span>
        )}
      </span>
    </button>
  );

  useEffect(() => {
    const el = itemRefs.current[activeIndex];
    if (!el) return;
    el.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  return (
    <PopoverContent
      side="top"
      align="start"
      sideOffset={6}
      onOpenAutoFocus={(e) => e.preventDefault()}
      onCloseAutoFocus={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      className="w-80 gap-0 overflow-hidden rounded-lg border border-border/60 bg-popover p-0 shadow-xl"
    >
      <div className="border-b border-border/60 px-2.5 py-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70">
        Files{symbols.length > 0 ? " and symbols" : ""}
      </div>
      {!hasWorkspace ? (
        <div className="px-3 py-3 text-[11px] text-muted-foreground">
          No workspace open
        </div>
      ) : indexing && files.length + symbols.length === 0 ? (
        <div className="flex items-center gap-2 px-3 py-3 text-[11px] text-muted-foreground">
          <Spinner className="size-3" />
          <span>Indexing workspace…</span>
        </div>
      ) : files.length + symbols.length === 0 ? (
        <div className="px-3 py-3 text-[11px] text-muted-foreground">
          No matching files or symbols
        </div>
      ) : (
        <>
          <div className="max-h-64 overflow-y-auto py-1">
            {files.map((path, idx) => {
              const slash = path.lastIndexOf("/");
              const name = slash === -1 ? path : path.slice(slash + 1);
              const dir = slash === -1 ? "" : path.slice(0, slash);
              return row(idx, path, name, dir, <FileIcon name={name} className="size-4 shrink-0" />);
            })}
            {symbols.map((s, i) =>
              row(
                files.length + i,
                s.id,
                s.name,
                `${s.kind} · ${s.rel}:${s.line}`,
                <HugeiconsIcon
                  icon={CodeIcon}
                  size={14}
                  strokeWidth={1.75}
                  className="mx-px shrink-0 text-muted-foreground"
                />,
              ),
            )}
          </div>
          {truncated && (
            <div className="border-t border-border/60 px-2.5 py-1.5 text-[10px] text-muted-foreground">
              Workspace is large - refine your query to narrow results.
            </div>
          )}
        </>
      )}
    </PopoverContent>
  );
}
