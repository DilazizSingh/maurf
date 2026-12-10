import { useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LocationRow } from "@/components/ai-elements/problems";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { embeddedAgent, type SerialCrash, type SerialLine } from "./native";
import {
  ConnectButton,
  LinkStatus,
  PanelBar,
  PressButton,
  SmallSelect,
  smallButton,
} from "./panelParts";
import { BAUD_RATES, LINE_ENDINGS, useSerial } from "./serialStore";

const ROW = 18;
const CUSTOM = "custom";

type Item =
  | { kind: "line"; line: SerialLine; key: string }
  | { kind: "crash"; crash: SerialCrash; key: string };

/** Monitor text to the chat, secrets masked and the board named (agent.rs). */
function askAi(text: string) {
  if (!text.trim()) return;
  void embeddedAgent
    .serialForAi(text)
    .then((t) => useChatStore.getState().attachSelection(t, "serial"))
    .catch(() => {});
}

/** A crash as text: the lines up to it, then the decoded frames. */
export function crashText(crash: SerialCrash, lines: SerialLine[]): string {
  const before = lines.filter((l) => l.seq <= crash.after).slice(-25);
  const frames = crash.frames.map((f) => {
    const at = f.file ? ` at ${f.file}${f.line ? `:${f.line}` : ""}` : "";
    return `${f.inlined ? "  (inlined by) " : ""}${f.address}: ${f.function ?? "??"}${at}`;
  });
  return [
    ...before.map((l) => l.text),
    "--- Decoded crash ---",
    ...(crash.note ? [crash.note] : []),
    ...frames,
  ].join("\n");
}

/** `14:03:07.215`, local time, as Arduino IDE prints it. */
export function clock(t: number): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/** Lines in order with each decoded crash under its last line, then the line still arriving. */
export function monitorItems(
  lines: SerialLine[],
  partial: SerialLine | null,
  crashes: Record<number, SerialCrash>,
): Item[] {
  const out: Item[] = [];
  for (const line of lines) {
    out.push({ kind: "line", line, key: `l${line.seq}` });
    const crash = crashes[line.seq];
    if (crash) out.push({ kind: "crash", crash, key: `c${line.seq}` });
  }
  if (partial) out.push({ kind: "line", line: partial, key: "partial" });
  return out;
}

/** The Serial Monitor tab: what the board prints, and a box to send it text. */
export function SerialMonitor() {
  const epoch = useSerial((s) => s.epoch);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <MonitorBar />
      <MonitorNotice />
      <MonitorLines key={epoch} />
      <SendBox />
    </div>
  );
}

/** Settings and actions; kept apart from the lines so a flood never re-renders it. */
function MonitorBar() {
  const settings = useSerial((s) => s.settings);
  const { update, clear, saveLog } = useSerial.getState();
  const [customBaud, setCustomBaud] = useState<string | null>(null);
  const baudOptions = [...new Set([...BAUD_RATES, settings.baud])]
    .sort((a, b) => a - b)
    .map((b) => ({ value: String(b), label: `${b} baud` }));

  return (
    <PanelBar>
      <LinkStatus />
      <span className="flex-1" />
      {customBaud === null ? (
        <SmallSelect
          label="Baud rate"
          value={String(settings.baud)}
          options={[...baudOptions, { value: CUSTOM, label: "Custom…" }]}
          onChange={(v) =>
            v === CUSTOM ? setCustomBaud("") : update({ baud: Number(v) })
          }
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const baud = Number(customBaud);
            if (Number.isInteger(baud) && baud >= 50 && baud <= 4_000_000)
              update({ baud });
            setCustomBaud(null);
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by choosing Custom.
            autoFocus
            inputMode="numeric"
            aria-label="Custom baud rate"
            placeholder="Baud"
            value={customBaud}
            onChange={(e) => setCustomBaud(e.target.value.replace(/\D/g, ""))}
            onBlur={() => setCustomBaud(null)}
            onKeyDown={(e) => e.key === "Escape" && setCustomBaud(null)}
            className="h-6 w-24 rounded-md bg-input/50 px-2 font-mono text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </form>
      )}
      <SmallSelect
        label="Line ending"
        // Radix Select needs a non-empty value; "none" stands for no ending.
        value={settings.ending || "none"}
        options={LINE_ENDINGS.map((l) => ({
          value: l.value || "none",
          label: l.label,
        }))}
        onChange={(v) => update({ ending: v === "none" ? "" : v })}
      />
      <PressButton
        on={settings.timestamps}
        title="Show when each line arrived"
        onClick={() => update({ timestamps: !settings.timestamps })}
      >
        Time
      </PressButton>
      <PressButton
        on={settings.hex}
        title="Show the bytes in hexadecimal"
        onClick={() => update({ hex: !settings.hex })}
      >
        Hex
      </PressButton>
      <PressButton
        on={settings.dtr}
        title="Set DTR when connecting (an Uno resets on it)"
        onClick={() => update({ dtr: !settings.dtr })}
      >
        DTR
      </PressButton>
      <PressButton
        on={settings.rts}
        title="Set RTS when connecting (some ESP boards reset on it)"
        onClick={() => update({ rts: !settings.rts })}
      >
        RTS
      </PressButton>
      <button type="button" onClick={clear} className={smallButton}>
        Clear
      </button>
      <button
        type="button"
        onClick={() => void saveLog()}
        className={smallButton}
      >
        Save log
      </button>
      <ConnectButton />
    </PanelBar>
  );
}

function MonitorNotice() {
  const notice = useSerial((s) => s.notice);
  const skipped = useSerial((s) => s.skipped);
  if (!notice && !skipped) return null;
  return (
    <div className="shrink-0 truncate border-b border-border/50 px-3 py-0.5 text-[11px] text-muted-foreground">
      {[
        notice,
        skipped
          ? `${skipped.toLocaleString()} lines came too fast to show; Save log has them.`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")}
    </div>
  );
}

/** Remounted when the lines are replaced, which also resumes autoscroll. */
function MonitorLines() {
  const liveLines = useSerial((s) => s.lines);
  const livePartial = useSerial((s) => s.partial);
  const crashes = useSerial((s) => s.crashes);
  const timestamps = useSerial((s) => s.settings.timestamps);
  // While autoscroll is paused the lines hold still: new ones would push
  // the oldest out from under the reader.
  const [frozen, setFrozen] = useState<{
    lines: SerialLine[];
    partial: SerialLine | null;
  } | null>(null);
  const follow = frozen === null;
  const lines = frozen?.lines ?? liveLines;
  const partial = frozen ? frozen.partial : livePartial;
  const items = useMemo(
    () => monitorItems(lines, partial, crashes),
    [lines, partial, crashes],
  );
  const setFollow = (on: boolean) => {
    if (on) setFrozen(null);
    else if (follow) setFrozen({ lines, partial });
  };

  const scroll = useRef<HTMLDivElement>(null);
  // Lines have one fixed height; only crash blocks are measured.
  const list = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroll.current,
    estimateSize: (i) => {
      const item = items[i];
      return item?.kind === "crash" ? 34 + 25 * item.crash.frames.length : ROW;
    },
    overscan: 12,
    getItemKey: (i) => items[i]?.key ?? i,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: new items are what move the view.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [items, follow]);

  const onScroll = () => {
    const el = scroll.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < ROW * 2;
    if (atEnd !== follow) setFollow(atEnd);
  };

  // Text selected in the lines offers "Ask AI about this".
  const [picked, setPicked] = useState(false);
  useEffect(() => {
    const onChange = () => {
      const sel = window.getSelection();
      const el = scroll.current;
      setPicked(
        !!sel &&
          !!el &&
          !sel.isCollapsed &&
          el.contains(sel.anchorNode) &&
          sel.toString().trim().length > 0,
      );
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroll}
        onScroll={onScroll}
        onWheel={(e) => e.deltaY < 0 && setFollow(false)}
        className="absolute inset-0 overflow-auto py-1 select-text"
      >
        <div className="relative" style={{ height: list.getTotalSize() }}>
          {list.getVirtualItems().map((row) => {
            const item = items[row.index];
            return (
              <div
                key={row.key}
                data-index={row.index}
                ref={item.kind === "crash" ? list.measureElement : undefined}
                className="absolute top-0 left-0 w-max min-w-full"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                {item.kind === "line" ? (
                  <LineRow line={item.line} timestamps={timestamps} />
                ) : (
                  <CrashBlock crash={item.crash} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {items.length === 0 ? (
        <p className="pointer-events-none absolute inset-x-0 top-6 text-center text-[12px] text-muted-foreground">
          What the board prints shows here.
        </p>
      ) : null}
      {picked ? (
        <button
          type="button"
          // Keeps the selection while the button is pressed.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => askAi(window.getSelection()?.toString() ?? "")}
          className="absolute top-2 right-3 cursor-pointer rounded-md border border-border/70 bg-popover px-2 py-1 text-[11px] text-foreground shadow-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          Ask AI about this
        </button>
      ) : null}
      {!follow ? (
        <button
          type="button"
          onClick={() => setFollow(true)}
          className="absolute right-3 bottom-2 cursor-pointer rounded-md border border-border/70 bg-popover px-2 py-1 text-[11px] text-foreground shadow-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          Autoscroll paused · Jump to latest
        </button>
      ) : null}
    </div>
  );
}

const LineRow = memo(function LineRow({
  line,
  timestamps,
}: {
  line: SerialLine;
  timestamps: boolean;
}) {
  return (
    <div
      className="px-3 font-mono text-[11.5px] whitespace-pre text-foreground"
      style={{ lineHeight: `${ROW}px` }}
    >
      {timestamps ? (
        <span className="text-muted-foreground select-none">
          {clock(line.t)} →{" "}
        </span>
      ) : null}
      {line.text || " "}
    </div>
  );
});

function CrashBlock({ crash }: { crash: SerialCrash }) {
  return (
    <div className="mx-3 my-1 max-w-[min(100%,56rem)] rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 font-sans">
      <div className="flex items-center gap-2">
        <span className="text-[11.5px] font-medium text-destructive">
          {crash.frames.length ? "Decoded crash" : "Crash"}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => askAi(crashText(crash, useSerial.getState().lines))}
          className={smallButton}
        >
          Ask AI about this
        </button>
      </div>
      {crash.note ? (
        <p className="text-[11.5px] whitespace-normal text-muted-foreground">
          {crash.note}
        </p>
      ) : null}
      {crash.frames.length ? (
        <div className="mt-1 rounded bg-muted/30">
          {crash.frames.map((f) => (
            <LocationRow
              key={`${f.address}:${f.inlined}:${f.function}:${f.file}:${f.line}`}
              file={f.file}
              line={f.line}
              tag={f.inlined ? "inlined" : f.address}
              tagClass="text-muted-foreground"
              message={f.function ?? "?? (ROM or not in this build)"}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Text to the board, with ↑/↓ through what was sent before. */
function SendBox() {
  const connected = useSerial((s) => s.status.link === "connected");
  const history = useSerial((s) => s.history);
  const [draft, setDraft] = useState("");
  const [back, setBack] = useState<number | null>(null);

  const send = () => {
    if (!connected) return;
    void useSerial.getState().send(draft);
    setDraft("");
    setBack(null);
  };

  const browse = (step: number) => {
    if (history.length === 0) return;
    const next =
      back === null ? (step < 0 ? history.length - 1 : null) : back + step;
    if (next === null || next >= history.length) {
      setBack(null);
      setDraft("");
      return;
    }
    const i = Math.max(0, next);
    setBack(i);
    setDraft(history[i]);
  };

  return (
    <form
      className="flex shrink-0 items-center gap-2 border-t border-border/50 px-2 py-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <input
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setBack(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            browse(e.key === "ArrowUp" ? -1 : 1);
          }
        }}
        disabled={!connected}
        placeholder={
          connected
            ? "Message to the board (Enter to send, ↑ for earlier ones)"
            : "Connect to send"
        }
        aria-label="Message to the board"
        spellCheck={false}
        className="h-7 min-w-0 flex-1 rounded-md bg-input/50 px-2 font-mono text-[12px] outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      />
      <button
        type="submit"
        disabled={!connected}
        className={cn(smallButton, "text-foreground")}
      >
        Send
      </button>
    </form>
  );
}
