import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import { BAUD_RATES, LINE_ENDINGS } from "@/modules/embedded/serialStore";
import { useEmbeddedStore } from "@/modules/embedded/store";
import {
  type BoardPlatform,
  CLI_TASK,
  type CliInfo,
  type CoreAction,
  type EmbeddedProgress,
  type EmbeddedProject,
  embedded,
  type EmbeddedSettings,
  errorText,
  formatBytes,
  PLATFORMIO_INSTALL_GUIDE,
  type PioInfo,
  QUICK_PLATFORMS,
  type SetupNeed,
} from "@/modules/embedded/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SectionHeader } from "../components/SectionHeader";
import { SettingRow } from "../components/SettingRow";

const QUICK = QUICK_PLATFORMS;

const CARD =
  "flex flex-col gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-3";
const GROUP_LABEL =
  "text-[11px] font-medium tracking-tight text-muted-foreground";

/** The board index is refreshed once per Settings session, then on demand. */
let indexRefreshed = false;

function useProgress(): Record<string, EmbeddedProgress> {
  const [byTask, setByTask] = useState<Record<string, EmbeddedProgress>>({});
  useEffect(() => {
    const off = embedded.onProgress((p) =>
      setByTask((m) => ({ ...m, [p.task]: p })),
    );
    return () => {
      void off.then((f) => f());
    };
  }, []);
  return byTask;
}

function useCliStatus() {
  const [cli, setCli] = useState<CliInfo | null | undefined>(undefined);
  useEffect(() => {
    void embedded
      .cliStatus()
      .then(setCli)
      .catch(() => setCli(null));
  }, []);
  return [cli, setCli] as const;
}

/**
 * The setup steps a Verify or Upload ran into, shown in the main window's
 * Output tab: Arduino CLI, a board platform, or PlatformIO.
 */
export function EmbeddedSetup({
  need,
  project,
}: {
  need: SetupNeed;
  project: EmbeddedProject | null;
}) {
  const progress = useProgress();
  const [cli, setCli] = useCliStatus();
  if (need === "platformio")
    return project?.kind === "platformio" ? (
      <PlatformioBlock project={project} />
    ) : null;
  return (
    <div className="flex flex-col gap-4">
      {need === "cli" || !cli ? (
        <ArduinoCliBlock
          cli={cli}
          onInstalled={setCli}
          progress={progress[CLI_TASK]}
        />
      ) : null}
      <BoardsBlock cli={cli} progress={progress} refreshKey={0} />
    </div>
  );
}

export function EmbeddedSection() {
  const project = useEmbeddedStore((s) => s.project);
  const progress = useProgress();
  const [cli, setCli] = useCliStatus();
  const [boardsKey, setBoardsKey] = useState(0);
  const [settings, save] = useEmbeddedSettings();
  useEffect(() => useEmbeddedStore.getState().follow(), []);

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title="Embedded"
        description="Toolchains for Arduino, ESP32, ESP8266 and other boards. Maurf runs them as separate programs and downloads them only when you ask."
      />
      <ArduinoCliBlock
        cli={cli}
        onInstalled={setCli}
        progress={progress[CLI_TASK]}
      />
      <div id="settings-boards" className="flex scroll-mt-2 flex-col gap-6">
        <BoardsBlock cli={cli} progress={progress} refreshKey={boardsKey} />
        <BoardUrlsBlock onSaved={() => setBoardsKey((k) => k + 1)} />
      </div>
      <PlatformioBlock
        project={project?.kind === "platformio" ? project : null}
      />
      <SerialDefaultsBlock settings={settings} save={save} />
      <section className="flex flex-col gap-2">
        <span className={GROUP_LABEL}>Embedded mode</span>
        <SettingRow
          title="Turn on automatically for Arduino and PlatformIO projects"
          description="Embedded mode shows the board toolbar above the editor. Turn it on for any project with the Embedded icon in the activity bar."
        >
          <Switch
            checked={settings?.autoMode ?? true}
            disabled={!settings}
            onCheckedChange={(v) => save({ autoMode: v })}
            aria-label="Turn on embedded mode automatically for Arduino and PlatformIO projects"
          />
        </SettingRow>
      </section>
    </div>
  );
}

/** embedded.json, and a save that writes only the fields given. */
function useEmbeddedSettings() {
  const [settings, setSettings] = useState<EmbeddedSettings | null>(null);
  useEffect(() => {
    void embedded
      .settings()
      .then(setSettings)
      .catch(() => {});
  }, []);
  const save = useCallback((patch: Partial<EmbeddedSettings>) => {
    setSettings((s) => (s ? { ...s, ...patch } : s));
    void embedded
      .saveSettings(patch)
      .then(setSettings)
      .catch(() => {});
  }, []);
  return [settings, save] as const;
}

function SerialDefaultsBlock({
  settings,
  save,
}: {
  settings: EmbeddedSettings | null;
  save: (patch: Partial<EmbeddedSettings>) => void;
}) {
  const baud = settings?.serialBaud ?? 115200;
  const bauds = [...new Set([...BAUD_RATES, baud])].sort((a, b) => a - b);
  return (
    <section className="flex flex-col gap-2">
      <span className={GROUP_LABEL}>Serial Monitor defaults</span>
      <Note>
        Used by projects that have not changed their own Serial Monitor
        settings. A PlatformIO monitor_speed still wins.
      </Note>
      <SettingRow title="Baud rate">
        <Select
          value={String(baud)}
          disabled={!settings}
          onValueChange={(v) => save({ serialBaud: Number(v) })}
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-40 text-[12px]"
            aria-label="Default baud rate"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {bauds.map((b) => (
              <SelectItem key={b} value={String(b)} className="text-[12px]">
                {b} baud
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow title="Line ending" description="Sent after each message.">
        <Select
          // Radix Select needs a non-empty value; "none" stands for no ending.
          value={(settings?.serialEnding ?? "\n") || "none"}
          disabled={!settings}
          onValueChange={(v) => save({ serialEnding: v === "none" ? "" : v })}
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-40 text-[12px]"
            aria-label="Default line ending"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LINE_ENDINGS.map((l) => (
              <SelectItem
                key={l.label}
                value={l.value || "none"}
                className="text-[12px]"
              >
                {l.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow
        title="Timestamps"
        description="Show the time each line arrived."
      >
        <Switch
          checked={settings?.serialTimestamps ?? false}
          disabled={!settings}
          onCheckedChange={(v) => save({ serialTimestamps: v })}
          aria-label="Show timestamps by default"
        />
      </SettingRow>
    </section>
  );
}

function ProgressRow({
  label,
  progress,
  onCancel,
}: {
  label: string;
  progress: EmbeddedProgress | undefined;
  onCancel: () => void;
}) {
  const total = progress?.total ?? null;
  const done = progress?.done ?? 0;
  const pct = total ? Math.min(100, Math.round((done * 100) / total)) : null;
  const text =
    pct !== null && total
      ? `${label} ${pct}% · ${formatBytes(done)} of ${formatBytes(total)}`
      : done > 0
        ? `${label} ${formatBytes(done)}`
        : `${label}…`;
  return (
    <div className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Progress
          value={pct ?? 100}
          aria-label={text}
          className={cn(
            "h-1.5",
            pct === null && "opacity-40 motion-safe:animate-pulse",
          )}
        />
        <span
          role="status"
          className="truncate text-[10.5px] text-muted-foreground tabular-nums"
        >
          {text}
        </span>
      </div>
      <Button size="xs" variant="outline" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function Note({ error, children }: { error?: boolean; children: string }) {
  return (
    <p
      className={cn(
        "text-[11px] leading-relaxed",
        error ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}

function ArduinoCliBlock({
  cli,
  onInstalled,
  progress,
}: {
  cli: CliInfo | null | undefined;
  onInstalled: (info: CliInfo) => void;
  progress: EmbeddedProgress | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(
    null,
  );

  const install = async () => {
    setBusy(true);
    setNote(null);
    try {
      const { info, updated } = await embedded.installCli();
      onInstalled(info);
      setNote({
        text: updated
          ? `Installed Arduino CLI ${info.version}.`
          : `Arduino CLI ${info.version} is the newest release.`,
        error: false,
      });
    } catch (e) {
      const text = errorText(e);
      setNote(text === "Cancelled" ? null : { text, error: true });
    } finally {
      setBusy(false);
    }
  };

  const where = !cli
    ? null
    : cli.managed
      ? "Installed by Maurf"
      : `Found on PATH at ${cli.path}`;

  return (
    <section className="flex flex-col gap-2">
      <span className={GROUP_LABEL}>Arduino CLI</span>
      <div className={CARD}>
        <div className="flex flex-col gap-0.5">
          <span className="text-[12.5px] font-medium">
            Arduino CLI{" "}
            <span className="font-mono text-[11.5px] text-muted-foreground">
              {cli === undefined
                ? "…"
                : cli
                  ? `v${cli.version}`
                  : "not installed"}
            </span>
          </span>
          <span className="text-[10.5px] leading-relaxed text-muted-foreground">
            {where ??
              "Builds and uploads Arduino sketches. Maurf downloads the official release for this computer and checks its checksum."}
          </span>
        </div>
        {busy ? (
          <ProgressRow
            label="Downloading Arduino CLI"
            progress={progress}
            onCancel={() => void embedded.cancel(CLI_TASK)}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={cli === undefined}
              onClick={() => void install()}
            >
              {cli ? "Update" : "Install Arduino CLI"}
            </Button>
          </div>
        )}
        {note ? <Note error={note.error}>{note.text}</Note> : null}
      </div>
    </section>
  );
}

function BoardUrlsBlock({ onSaved }: { onSaved: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const saved = useRef("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void embedded.settings().then((s) => {
      saved.current = s.boardManagerUrls.join("\n");
      setText(saved.current);
    });
  }, []);

  const save = async () => {
    if (text === null || text === saved.current) return;
    try {
      const next = await embedded.saveSettings({
        boardManagerUrls: text.split("\n"),
      });
      saved.current = next.boardManagerUrls.join("\n");
      setText(saved.current);
      setError(null);
      indexRefreshed = false;
      onSaved();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <Label htmlFor="board-manager-urls">Additional board manager URLs</Label>
      <Textarea
        id="board-manager-urls"
        value={text ?? ""}
        disabled={text === null}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void save()}
        spellCheck={false}
        rows={3}
        aria-invalid={!!error}
        className="min-h-20 rounded-lg px-3 py-2 font-mono text-[11px] md:text-[11px]"
      />
      {error ? (
        <Note error>{error}</Note>
      ) : (
        <Note>
          One URL per line, saved when you leave the field. Starts with the
          official ESP32 and ESP8266 indexes.
        </Note>
      )}
    </section>
  );
}

function matches(p: BoardPlatform, q: string): boolean {
  if (!q) return true;
  const hay = `${p.id} ${p.name} ${p.maintainer} ${p.boards.join(" ")}`;
  return hay.toLowerCase().includes(q.toLowerCase());
}

function BoardsBlock({
  cli,
  progress,
  refreshKey,
}: {
  cli: CliInfo | null | undefined;
  progress: Record<string, EmbeddedProgress>;
  refreshKey: number;
}) {
  const [list, setList] = useState<BoardPlatform[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<{ id: string; action: CoreAction } | null>(
    null,
  );
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(
    null,
  );
  const loadSeq = useRef(0);

  const load = useCallback(async (refresh: boolean) => {
    const mine = ++loadSeq.current;
    setLoading(true);
    try {
      const r = await embedded.cores(refresh);
      if (mine !== loadSeq.current) return;
      if (refresh) indexRefreshed = true;
      setList(r.platforms);
      setWarning(r.warning);
      setError(null);
    } catch (e) {
      if (mine === loadSeq.current) setError(errorText(e));
    } finally {
      if (mine === loadSeq.current) setLoading(false);
    }
  }, []);

  const hasCli = !!cli;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey re-reads after the URLs change.
  useEffect(() => {
    if (!hasCli) return;
    // The local index answers at once; a fresh one follows once per session.
    void load(false).then(() => {
      if (!indexRefreshed) void load(true);
    });
  }, [hasCli, load, refreshKey]);

  const run = async (action: CoreAction, p: BoardPlatform) => {
    setBusy({ id: p.id, action });
    setRowError(null);
    try {
      const warnings = await embedded.core(
        action,
        p.id,
        action === "uninstall" ? null : p.latest,
      );
      if (warnings.length > 0)
        setRowError({ id: p.id, text: warnings.join(" ") });
      await load(false);
    } catch (e) {
      const text = errorText(e);
      if (text !== "Cancelled") setRowError({ id: p.id, text });
    } finally {
      setBusy(null);
    }
  };

  const shown = useMemo(
    () => (list ?? []).filter((p) => matches(p, query.trim())),
    [list, query],
  );

  if (cli === undefined) return null;

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className={GROUP_LABEL}>Board platforms</span>
        {cli ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={loading || !!busy}
            onClick={() => void load(true)}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </Button>
        ) : null}
      </div>
      {!cli ? (
        <div className={CARD}>
          <Note>Install Arduino CLI above to add board platforms.</Note>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            {QUICK.map((q) => {
              const p = list?.find((x) => x.id === q.id);
              const installed = !!p?.installed;
              return (
                <div
                  key={q.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="text-[12px] font-medium">{q.label}</span>
                    <span className="truncate text-[10.5px] text-muted-foreground">
                      {installed ? `Installed ${p?.installed}` : q.hint}
                    </span>
                  </div>
                  <Button
                    size="xs"
                    variant={installed ? "ghost" : "outline"}
                    disabled={installed || !p || !!busy}
                    title={
                      !p && list
                        ? "Not in the board index. Check the board manager URLs, then Refresh."
                        : undefined
                    }
                    onClick={() => p && void run("install", p)}
                  >
                    {installed
                      ? "Installed"
                      : busy?.id === q.id
                        ? "Installing…"
                        : "Install"}
                  </Button>
                </div>
              );
            })}
          </div>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search platforms or boards, e.g. Nano or ESP32-S3"
            aria-label="Search board platforms"
            className="h-8 text-[12px]"
          />
          {warning ? (
            <Note
              error
            >{`Could not refresh every board index: ${warning}`}</Note>
          ) : null}
          {error ? <Note error>{error}</Note> : null}
          {list === null ? (
            <Note>
              {loading
                ? "Loading board platforms… The first run downloads Arduino's package index and can take a few minutes."
                : "No board platforms loaded."}
            </Note>
          ) : shown.length === 0 ? (
            <Note>No platform matches.</Note>
          ) : (
            <div className="flex flex-col divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60 bg-card/60">
              {shown.map((p) => (
                <PlatformRow
                  key={p.id}
                  platform={p}
                  busy={busy}
                  progress={progress[p.id]}
                  error={rowError?.id === p.id ? rowError.text : null}
                  onRun={(action) => void run(action, p)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function PlatformRow({
  platform: p,
  busy,
  progress,
  error,
  onRun,
}: {
  platform: BoardPlatform;
  busy: { id: string; action: CoreAction } | null;
  progress: EmbeddedProgress | undefined;
  error: string | null;
  onRun: (action: CoreAction) => void;
}) {
  const mine = busy?.id === p.id;
  const canUpdate = !!p.installed && !!p.latest && p.latest !== p.installed;
  const version = p.installed
    ? canUpdate
      ? `${p.installed} installed · ${p.latest} available`
      : `${p.installed} installed`
    : p.latest
      ? `Latest ${p.latest}`
      : "";
  const boards = p.boards.slice(0, 4).join(", ");
  return (
    <div className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-[12.5px] font-medium">
            <span className="truncate">{p.name}</span>
            {p.installed ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-emerald-500"
              />
            ) : null}
          </span>
          <span className="truncate text-[10.5px] text-muted-foreground">
            <span className="font-mono">{p.id}</span>
            {version ? ` · ${version}` : ""}
            {p.maintainer ? ` · ${p.maintainer}` : ""}
          </span>
          {boards ? (
            <span className="truncate text-[10.5px] text-muted-foreground/80">
              {boards}
              {p.boards.length > 4 ? ` and ${p.boards.length - 4} more` : ""}
            </span>
          ) : null}
        </div>
        {mine ? null : (
          <div className="flex shrink-0 items-center gap-1.5">
            {canUpdate ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!!busy}
                onClick={() => onRun("upgrade")}
              >
                Update
              </Button>
            ) : null}
            {p.installed ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={!!busy}
                onClick={() => onRun("uninstall")}
              >
                Remove
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={!!busy || !p.latest}
                onClick={() => onRun("install")}
              >
                Install
              </Button>
            )}
          </div>
        )}
      </div>
      {mine && busy ? (
        <ProgressRow
          label={
            busy.action === "uninstall"
              ? "Removing"
              : busy.action === "upgrade"
                ? "Updating"
                : "Installing"
          }
          progress={progress}
          onCancel={() => void embedded.cancel(p.id)}
        />
      ) : null}
      {error ? <Note error>{error}</Note> : null}
    </div>
  );
}

function PlatformioBlock({
  project,
}: {
  /** The open PlatformIO project, whose environments are listed. */
  project: Extract<EmbeddedProject, { kind: "platformio" }> | null;
}) {
  const [pio, setPio] = useState<PioInfo | null | undefined>(undefined);
  const check = useCallback(() => {
    setPio(undefined);
    void embedded
      .pioStatus()
      .then(setPio)
      .catch(() => setPio(null));
  }, []);
  useEffect(check, [check]);

  return (
    <section className="flex flex-col gap-2">
      <span className={GROUP_LABEL}>PlatformIO</span>
      <div className={CARD}>
        <div className="flex flex-col gap-0.5">
          <span className="text-[12.5px] font-medium">
            PlatformIO Core{" "}
            <span className="font-mono text-[11.5px] text-muted-foreground">
              {pio === undefined
                ? "…"
                : pio
                  ? pio.version
                    ? `v${pio.version}`
                    : "not responding"
                  : "not installed"}
            </span>
          </span>
          <span className="text-[10.5px] leading-relaxed text-muted-foreground">
            {pio
              ? pio.path
              : pio === null
                ? `${project ? "This project needs PlatformIO." : "Builds PlatformIO projects."} Maurf uses your own install and never installs it for you. Install it with the official guide, then check again.`
                : "Looking for the pio command…"}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {pio === null ? (
            <Button
              size="sm"
              onClick={() => void openExternalUrl(PLATFORMIO_INSTALL_GUIDE)}
            >
              Open install guide
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={pio === undefined}
            onClick={check}
          >
            Check again
          </Button>
        </div>
        {project && project.environments.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10.5px] text-muted-foreground">
              Environments
            </span>
            {project.environments.map((env) => (
              <span
                key={env}
                className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-[10.5px]"
                title={
                  project.defaultEnvs.includes(env)
                    ? "Default environment"
                    : undefined
                }
              >
                {env}
                {project.defaultEnvs.includes(env) ? " · default" : ""}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
