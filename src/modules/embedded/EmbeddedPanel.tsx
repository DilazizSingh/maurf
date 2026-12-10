import { lazy, Suspense, useLayoutEffect, useRef } from "react";
import { ProblemsList } from "@/components/ai-elements/problems";
import { cn } from "@/lib/utils";
import { formatMem } from "./EmbeddedToolbar";
import { useFirmwareView } from "./firmwareStore";
import { smallButton } from "./panelParts";
import { useEmbeddedRun } from "./runStore";
import { SerialMonitor } from "./SerialMonitor";
import { SerialPlotter } from "./SerialPlotter";
import { useEmbeddedStore } from "./store";

// The setup steps live with Settings > Embedded; loaded only when a build needs them.
const EmbeddedSetup = lazy(() =>
  import("@/settings/sections/EmbeddedSection").then((m) => ({
    default: m.EmbeddedSetup,
  })),
);
const textClass =
  "min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-foreground select-text";

/** Keeps a growing text view pinned to its end unless the user scrolled up. */
function useFollow(text: string) {
  const ref = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new text is what moves the view.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  const onScroll = () => {
    const el = ref.current;
    if (el)
      atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };
  return { ref, onScroll };
}

/** A firmware project's Output, Serial Monitor or Serial Plotter tab in the bottom panel. */
export function EmbeddedPanel({
  view,
}: {
  view: "output" | "serial" | "plotter";
}) {
  if (view === "serial") return <SerialMonitor />;
  if (view === "plotter") return <SerialPlotter />;
  return <OutputView />;
}

function OutputView() {
  const output = useEmbeddedRun((s) => s.output);
  const result = useEmbeddedRun((s) => s.result);
  const job = useEmbeddedRun((s) => s.job);
  const clear = useEmbeddedRun((s) => s.clearOutput);
  const project = useEmbeddedStore((s) => s.target?.project ?? null);
  const follow = useFollow(output);
  const usage = result?.usage;
  const status = job
    ? job.phase === "upload"
      ? "Uploading…"
      : "Compiling…"
    : (result?.message ??
      "Verify or Upload to see the toolchain's output here.");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/50 px-3 py-1 text-[11.5px]">
        <span
          role="status"
          className={cn(
            "min-w-0 truncate",
            !job && result?.ok && "text-success",
            !job &&
              result &&
              !result.ok &&
              !result.cancelled &&
              !result.setup &&
              "text-destructive",
            (job || !result) && "text-muted-foreground",
          )}
        >
          {status}
        </span>
        {usage && !job ? (
          <span
            className={cn(
              "tabular-nums text-muted-foreground",
              usage.ramWarning && "text-amber-700 dark:text-amber-400",
            )}
          >
            {[formatMem("Flash", usage.flash), formatMem("RAM", usage.ram)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        ) : null}
        <span className="flex-1" />
        <button type="button" onClick={clear} className={smallButton}>
          Clear
        </button>
      </div>
      {result?.setup && !job ? (
        <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
          <Suspense fallback={null}>
            <EmbeddedSetup need={result.setup} project={project} />
          </Suspense>
        </div>
      ) : null}
      {result?.problems.length && !job ? (
        <div className="shrink-0 border-b border-border/50 px-2 py-1.5">
          <ProblemsList problems={result.problems} />
        </div>
      ) : null}
      {result?.missingHeaders?.length && !job ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/50 px-3 py-1.5 text-[11.5px]">
          {result.missingHeaders.map((h) => (
            <span key={h} className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-muted-foreground">
                Missing <span className="font-mono text-foreground">{h}</span>
              </span>
              <button
                type="button"
                onClick={() =>
                  useFirmwareView.getState().show("libraries", { header: h })
                }
                className={cn(smallButton, "text-brand-strong")}
              >
                Find a library for it
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {result?.setup && !job && !output ? null : (
        <pre ref={follow.ref} onScroll={follow.onScroll} className={textClass}>
          {output}
        </pre>
      )}
    </div>
  );
}
