import {
  anyTerminalBusy,
  CLOSE_FLUSH_TIMEOUT_MS,
  closeAfterFlush,
} from "@/app/hooks/useAppCloseGuard";
import { MaurfLogo } from "@/components/MaurfLogo";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { flushSessionWrites } from "@/modules/ai/lib/sessions";
import { chats, flushPersist } from "@/modules/ai/store/chatStore";
import { flushSpaces } from "@/modules/spaces/lib/store";
import type { Tab } from "@/modules/tabs";
import { listen } from "@tauri-apps/api/event";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  downloadPercent,
  downloadUpdate,
  installUpdate,
  RESTART_EVENT,
  skipUpdate,
  useUpdater,
} from "./useUpdater";

const TOAST_ID = "maurf-update";
const RECHECK_MS = 2_000;

type Blockers = { agents: number; unsaved: number; terminal: boolean };

async function findBlockers(tabs: Tab[]): Promise<Blockers> {
  let agents = 0;
  for (const c of chats.values()) {
    if (c.status === "submitted" || c.status === "streaming") agents++;
  }
  const unsaved = tabs.filter((t) => t.kind === "editor" && t.dirty).length;
  return { agents, unsaved, terminal: await anyTerminalBusy(tabs) };
}

const isClear = (b: Blockers) => !b.agents && !b.unsaved && !b.terminal;

function joinAnd(parts: string[]): string {
  return parts.length < 2
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function blockerText(b: Blockers, waiting: boolean): string {
  const n = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;
  const busy = joinAnd(
    [
      b.agents ? n(b.agents, "agent is working", "agents are working") : "",
      b.terminal ? "a terminal command is running" : "",
      b.unsaved
        ? n(b.unsaved, "file has unsaved changes", "files have unsaved changes")
        : "",
    ].filter(Boolean),
  );
  const head = `${busy.charAt(0).toUpperCase()}${busy.slice(1)}.`;
  if (waiting) return `${head} Maurf restarts as soon as they are done.`;
  const cost = joinAnd(
    [
      b.agents ? "stops the agents (you can resume their tasks)" : "",
      b.terminal ? "ends the command" : "",
      b.unsaved ? "discards the unsaved changes" : "",
    ].filter(Boolean),
  );
  return `${head} Restarting now ${cost}.`;
}

/**
 * The in-app update notice (main window): a toast that never blocks work.
 * Before restarting it waits for, or warns about, running agents, terminal
 * commands and unsaved files, then saves chats and the open tabs and layout
 * so they come back after the update.
 */
export function UpdateNotice({ tabsRef }: { tabsRef: RefObject<Tab[]> }) {
  const state = useUpdater();
  const [later, setLater] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const [notes, setNotes] = useState(false);
  const [blockers, setBlockers] = useState<Blockers | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const warned = useRef(false);
  const restarting = useRef(false);

  const restart = useCallback(async () => {
    if (restarting.current) return;
    restarting.current = true;
    setBlockers(null);
    setWaiting(false);
    setProblem(null);
    try {
      flushPersist();
      const flush = await flushSessionWrites({
        timeoutMs: CLOSE_FLUSH_TIMEOUT_MS,
      });
      if (closeAfterFlush(flush, warned.current) === "warn") {
        warned.current = true;
        setProblem(
          "Chat history could not be saved, so Maurf did not restart. Restart again to go ahead anyway.",
        );
        return;
      }
      await flushSpaces();
      // Restarts the app on success; a failure arrives in the snapshot.
      await installUpdate();
    } catch {
      // Shown from state.error.
    } finally {
      restarting.current = false;
    }
  }, []);

  const begin = useCallback(async () => {
    setLater(null);
    const b = await findBlockers(tabsRef.current);
    if (isClear(b)) void restart();
    else setBlockers(b);
  }, [tabsRef, restart]);

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      void findBlockers(tabsRef.current).then((b) => {
        if (isClear(b)) void restart();
        else setBlockers(b);
      });
    }, RECHECK_MS);
    return () => clearInterval(timer);
  }, [waiting, tabsRef, restart]);

  // Settings > About can ask for the restart too.
  useEffect(() => {
    let off: (() => void) | undefined;
    let disposed = false;
    void listen(RESTART_EVENT, () => void begin()).then((un) => {
      if (disposed) un();
      else off = un;
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, [begin]);

  const phase = state?.phase;
  // "Update now" already said yes to restarting once the package is verified.
  useEffect(() => {
    if (asked && phase === "ready") {
      setAsked(false);
      void begin();
    }
  }, [asked, phase, begin]);

  const release = state?.release ?? null;
  const error = problem ?? state?.error ?? null;
  const visible =
    !!state &&
    !!release &&
    release.version !== later &&
    (phase === "ready" ||
      phase === "installing" ||
      (phase === "available" && (!state.settings.autoDownload || !!error)) ||
      (phase === "downloading" && asked));

  const hide = useCallback(
    (skip: boolean) => {
      if (skip) void skipUpdate();
      setLater(release?.version ?? null);
      setAsked(false);
      setBlockers(null);
      setWaiting(false);
      setNotes(false);
    },
    [release],
  );

  useEffect(() => {
    if (!visible || !state || !release) {
      toast.dismiss(TOAST_ID);
      return;
    }
    const pct = downloadPercent(state);
    const v = `v${release.version}`;
    const title =
      phase === "ready"
        ? `Update ready: ${v}`
        : phase === "downloading"
          ? `Downloading ${v}`
          : phase === "installing"
            ? `Installing ${v}`
            : `Update available: ${v}`;
    const subtitle =
      phase === "installing"
        ? "Maurf restarts when it is done."
        : phase === "downloading" && pct !== null
          ? `${pct}%`
          : `You have v${state.current}.`;
    const busy = phase === "downloading" || phase === "installing";

    const buttons =
      phase === "installing" ? null : blockers ? (
        <>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              setBlockers(null);
              setWaiting(false);
            }}
          >
            Cancel
          </Button>
          {waiting ? null : (
            <Button
              variant="outline"
              size="xs"
              onClick={() => setWaiting(true)}
            >
              Restart when done
            </Button>
          )}
          <Button size="xs" onClick={() => void restart()}>
            Restart now
          </Button>
        </>
      ) : (
        <>
          {phase === "downloading" ? null : (
            <Button variant="ghost" size="xs" onClick={() => hide(true)}>
              Skip this version
            </Button>
          )}
          <Button variant="ghost" size="xs" onClick={() => hide(false)}>
            Later
          </Button>
          {phase === "available" ? (
            <Button
              size="xs"
              onClick={() => {
                setAsked(true);
                void downloadUpdate();
              }}
            >
              Update now
            </Button>
          ) : phase === "ready" ? (
            <Button size="xs" onClick={() => void begin()}>
              Restart to update
            </Button>
          ) : null}
        </>
      );

    toast.custom(
      () => (
        <div className="w-[356px] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg">
          <div className="flex items-start gap-2.5">
            <MaurfLogo className="mt-0.5 size-6 shrink-0 rounded-md" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-[12.5px] font-medium">{title}</span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {subtitle}
              </span>
            </div>
          </div>
          {release.notes ? (
            <button
              type="button"
              aria-expanded={notes}
              onClick={() => setNotes((open) => !open)}
              className="mt-2 rounded-sm text-[11px] text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {notes ? "Hide what's new" : "What's new"}
            </button>
          ) : null}
          {notes ? (
            <div className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/60 bg-muted/40 p-2 text-[11.5px] leading-relaxed">
              {release.notes}
            </div>
          ) : null}
          {busy ? (
            <Progress
              value={phase === "downloading" ? (pct ?? undefined) : undefined}
              className={`mt-2.5 h-1.5 ${phase === "installing" || pct === null ? "animate-pulse" : ""}`}
            />
          ) : null}
          {blockers ? (
            <p className="mt-2 text-[11.5px] leading-relaxed">
              {blockerText(blockers, waiting)}
            </p>
          ) : null}
          {error ? (
            <p className="mt-2 text-[11px] leading-relaxed text-destructive">
              {error}
            </p>
          ) : null}
          {buttons ? (
            <div className="mt-3 flex justify-end gap-1.5">{buttons}</div>
          ) : null}
        </div>
      ),
      { id: TOAST_ID, duration: Number.POSITIVE_INFINITY },
    );
  }, [
    visible,
    state,
    release,
    phase,
    notes,
    blockers,
    waiting,
    error,
    begin,
    restart,
    hide,
  ]);

  useEffect(() => () => void toast.dismiss(TOAST_ID), []);

  return null;
}
