import { useLayoutEffect, useRef, useState } from "react";
import { ProblemsList } from "@/components/ai-elements/problems";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatMem } from "./EmbeddedToolbar";
import { BAUD_RATES, LINE_ENDINGS, useEmbeddedRun } from "./runStore";

const smallButton =
  "h-6 shrink-0 cursor-pointer rounded-md px-2 text-[11.5px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50";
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

/** A firmware project's Output or Serial Monitor tab in the bottom panel. */
export function EmbeddedPanel({ view }: { view: "output" | "serial" }) {
  return view === "output" ? <OutputView /> : <SerialView />;
}

function OutputView() {
  const output = useEmbeddedRun((s) => s.output);
  const result = useEmbeddedRun((s) => s.result);
  const job = useEmbeddedRun((s) => s.job);
  const clear = useEmbeddedRun((s) => s.clearOutput);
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
      {result?.problems.length && !job ? (
        <div className="shrink-0 border-b border-border/50 px-2 py-1.5">
          <ProblemsList problems={result.problems} />
        </div>
      ) : null}
      <pre ref={follow.ref} onScroll={follow.onScroll} className={textClass}>
        {output}
      </pre>
    </div>
  );
}

function SerialView() {
  const text = useEmbeddedRun((s) => s.serialText);
  const serial = useEmbeddedRun((s) => s.serial);
  const port = useEmbeddedRun((s) => s.port);
  const baud = useEmbeddedRun((s) => s.baud);
  const ending = useEmbeddedRun((s) => s.ending);
  const uploading = useEmbeddedRun((s) => s.job?.phase === "upload");
  const {
    openSerial,
    closeSerial,
    sendSerial,
    clearSerial,
    setBaud,
    setEnding,
  } = useEmbeddedRun.getState();
  const [draft, setDraft] = useState("");
  const follow = useFollow(text);
  const connected = serial.port !== null;

  const send = () => {
    if (!draft || !connected) return;
    void sendSerial(draft);
    setDraft("");
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-2 border-b border-border/50 px-3 py-1 text-[11.5px]">
        <span
          role="status"
          className={cn(
            "flex min-w-0 items-center gap-1.5 truncate",
            connected ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              connected ? "bg-success" : "bg-muted-foreground/40",
            )}
          />
          {connected
            ? `${serial.port} at ${serial.baud} baud`
            : uploading
              ? "Paused for the upload"
              : port
                ? `Not connected · ${port}`
                : "Pick a port in the toolbar"}
        </span>
        <span className="flex-1" />
        <Select value={String(baud)} onValueChange={(v) => setBaud(Number(v))}>
          <SelectTrigger
            size="sm"
            aria-label="Baud rate"
            className="h-6 rounded-md px-2 text-[11.5px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            align="end"
            className="max-h-72 rounded-lg p-1"
          >
            {BAUD_RATES.map((b) => (
              <SelectItem
                key={b}
                value={String(b)}
                className="rounded-md text-[12px]"
              >
                {b} baud
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={ending || "none"}
          onValueChange={(v) => setEnding(v === "none" ? "" : v)}
        >
          <SelectTrigger
            size="sm"
            aria-label="Line ending"
            className="h-6 rounded-md px-2 text-[11.5px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            align="end"
            className="rounded-lg p-1"
          >
            {LINE_ENDINGS.map((l) => (
              // Radix Select needs a non-empty value; "none" stands for no ending.
              <SelectItem
                key={l.label}
                value={l.value || "none"}
                className="rounded-md text-[12px]"
              >
                {l.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <button type="button" onClick={clearSerial} className={smallButton}>
          Clear
        </button>
        <button
          type="button"
          disabled={!connected && !port}
          onClick={() => (connected ? closeSerial() : void openSerial())}
          className={cn(smallButton, "text-foreground")}
        >
          {connected ? "Disconnect" : "Connect"}
        </button>
      </div>
      <pre ref={follow.ref} onScroll={follow.onScroll} className={textClass}>
        {text}
      </pre>
      <form
        className="flex shrink-0 items-center gap-2 border-t border-border/50 px-2 py-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={!connected}
          placeholder={
            connected
              ? "Message to the board (Enter to send)"
              : "Connect to send"
          }
          aria-label="Message to the board"
          spellCheck={false}
          className="h-7 min-w-0 flex-1 rounded-md bg-input/50 px-2 font-mono text-[12px] outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={!connected || !draft}
          className={cn(smallButton, "text-foreground")}
        >
          Send
        </button>
      </form>
    </div>
  );
}
