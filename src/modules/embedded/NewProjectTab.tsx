import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import { PanelTabs } from "@/modules/codeintel/ReferencesView";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useId, useMemo, useState } from "react";
import { filterInput, Note, SetupHint, sectionLabel } from "./FirmwareView";
import { type NewKind, useFirmwareView } from "./firmwareStore";
import {
  type Board,
  type Created,
  embedded,
  errorText,
  type NewDefaults,
  type PioBoard,
  PLATFORMIO_INSTALL_GUIDE,
  type TemplateId,
} from "./native";

const KINDS: Record<NewKind, string> = {
  arduino: "Sketch",
  platformio: "PlatformIO",
};
const TEMPLATES: { id: TemplateId; label: string; wifi: boolean }[] = [
  { id: "blink", label: "Blink", wifi: false },
  { id: "serial", label: "Serial hello world", wifi: false },
  { id: "wifiscan", label: "WiFi scan", wifi: true },
  { id: "webserver", label: "Web server", wifi: true },
];
const FRAMEWORK_LABEL: Record<string, string> = {
  arduino: "Arduino",
  espidf: "ESP-IDF",
};
/** Board lists are long (PlatformIO has ~1,700); only this many matches render. */
const MAX_SHOWN = 60;
const NAME_RULE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

/** "sketch_dec10a", the Arduino IDE's naming. */
function defaultName(): string {
  const d = new Date();
  const month = d.toLocaleString("en", { month: "short" }).toLowerCase();
  return `sketch_${month}${d.getDate()}a`;
}

type Option = { id: string; name: string; detail: string; wifi: boolean };

/** Name, location, board and a starter template for a new sketch or PlatformIO project. */
export function NewProjectTab({
  onOpenProject,
}: {
  onOpenProject: (created: Created) => void;
}) {
  const ids = { name: useId(), parent: useId(), board: useId() };
  const kind = useFirmwareView((s) => s.newKind);
  const setKind = useFirmwareView((s) => s.setNewKind);
  const [defaults, setDefaults] = useState<NewDefaults | null>(null);
  const [name, setName] = useState(defaultName);
  const [parents, setParents] = useState<Partial<Record<NewKind, string>>>({});
  const [arduinoBoards, setArduinoBoards] = useState<Board[] | null>(null);
  const [pioBoards, setPioBoards] = useState<PioBoard[] | null>(null);
  const [boardError, setBoardError] = useState<
    Partial<Record<NewKind, string>>
  >({});
  const [chosen, setChosen] = useState<Partial<Record<NewKind, string>>>({});
  const [framework, setFramework] = useState("arduino");
  const askedFramework = useFirmwareView((s) => s.framework);
  const request = useFirmwareView((s) => s.request);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each request may ask for its framework again.
  useEffect(() => {
    if (askedFramework) setFramework(askedFramework);
  }, [askedFramework, request]);
  const [template, setTemplate] = useState<TemplateId>("blink");
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void embedded
      .newDefaults()
      .then((d) => {
        setDefaults(d);
        const board = d.board;
        if (board) setChosen((c) => (c.arduino ? c : { ...c, arduino: board }));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (kind === "arduino" && arduinoBoards === null)
      void embedded
        .boards()
        .then(setArduinoBoards)
        .catch((e) => setBoardError((b) => ({ ...b, arduino: errorText(e) })));
    if (kind === "platformio" && pioBoards === null)
      void embedded
        .pioBoards()
        .then(setPioBoards)
        .catch((e) =>
          setBoardError((b) => ({ ...b, platformio: errorText(e) })),
        );
  }, [kind, arduinoBoards, pioBoards]);

  const options: Option[] | null = useMemo(() => {
    if (kind === "arduino")
      return (
        arduinoBoards?.map((b) => ({
          id: b.fqbn,
          name: b.name,
          detail: b.fqbn,
          wifi: b.wifi,
        })) ?? null
      );
    return (
      pioBoards?.map((b) => ({
        id: b.id,
        name: b.name,
        detail: `${b.id} · ${b.vendor}`,
        wifi: b.wifi,
      })) ?? null
    );
  }, [kind, arduinoBoards, pioBoards]);

  const boardId = chosen[kind] ?? null;
  const board = options?.find((o) => o.id === boardId) ?? null;
  const pioBoard =
    kind === "platformio"
      ? pioBoards?.find((b) => b.id === boardId)
      : undefined;
  const frameworks = pioBoard?.frameworks ?? [];
  const parent =
    parents[kind] ??
    (kind === "arduino" ? defaults?.sketchbook : defaults?.pioProjects) ??
    "";

  // A board without WiFi cannot build the WiFi starters; one without the framework cannot use it.
  useEffect(() => {
    if (board && !board.wifi && TEMPLATES.find((t) => t.id === template)?.wifi)
      setTemplate("blink");
  }, [board, template]);
  useEffect(() => {
    if (frameworks.length && !frameworks.includes(framework))
      setFramework(frameworks[0]);
  }, [frameworks, framework]);

  const q = filter.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!options) return [];
    const found = q
      ? options.filter(
          (o) =>
            o.name.toLowerCase().includes(q) ||
            o.detail.toLowerCase().includes(q),
        )
      : options;
    return found.slice(0, MAX_SHOWN);
  }, [options, q]);

  const nameOk = NAME_RULE.test(name);
  const canCreate = nameOk && !!parent && !!board && !creating;

  const pickParent = async () => {
    const picked = await openDialog({
      directory: true,
      defaultPath: parent || undefined,
    });
    if (typeof picked === "string")
      setParents((p) => ({ ...p, [kind]: picked }));
  };

  const create = async () => {
    if (!board) return;
    setCreating(true);
    setError(null);
    try {
      const made = await embedded.newProject({
        kind,
        name,
        parent,
        board: board.id,
        framework: kind === "platformio" ? framework : null,
        template,
      });
      setName(defaultName());
      onOpenProject(made);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCreating(false);
    }
  };

  const missing = boardError[kind];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-3">
      <div className="flex flex-col gap-3 px-3 pt-3">
        <PanelTabs
          label="Project kind"
          tabs={KINDS}
          value={kind}
          onChange={setKind}
        />

        <label htmlFor={ids.name} className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            Name
          </span>
          <input
            id={ids.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            spellCheck={false}
            aria-invalid={!nameOk}
            className={cn(
              filterInput,
              "font-mono",
              !nameOk && "border-destructive/70",
            )}
          />
          {!nameOk ? (
            <Note error>
              Letters, numbers, dots, dashes and underscores; start with a
              letter or number.
            </Note>
          ) : null}
        </label>

        <div className="flex flex-col gap-1">
          <span
            id={ids.parent}
            className="text-[11px] font-medium text-muted-foreground"
          >
            Location
          </span>
          <div className="flex items-center gap-1.5">
            <span
              title={parent}
              className="min-w-0 flex-1 truncate font-mono text-[11px]"
            >
              {parent || "…"}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void pickParent()}
            >
              Browse…
            </Button>
          </div>
        </div>
      </div>

      <h3 id={ids.board} className={sectionLabel}>
        Board
      </h3>
      <div className="flex flex-col gap-1.5 px-3">
        {missing ? (
          kind === "platformio" ? (
            <div className="flex flex-col gap-1.5">
              <Note error>{missing}</Note>
              <Button
                size="xs"
                variant="outline"
                className="self-start"
                onClick={() => void openExternalUrl(PLATFORMIO_INSTALL_GUIDE)}
              >
                How to install PlatformIO
              </Button>
            </div>
          ) : (
            <SetupHint message={missing} />
          )
        ) : options === null ? (
          <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
            <Spinner className="size-3" /> Reading boards…
          </div>
        ) : options.length === 0 ? (
          <SetupHint message="No boards yet. Install a board platform (Arduino AVR, ESP32, ESP8266…) first." />
        ) : (
          <>
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={board ? board.name : "Search boards"}
              aria-label="Search boards"
              spellCheck={false}
              className={filterInput}
            />
            <ul
              aria-labelledby={ids.board}
              className="max-h-44 overflow-y-auto rounded-md border border-border/60"
            >
              {matches.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    aria-pressed={o.id === boardId}
                    onClick={() => setChosen((c) => ({ ...c, [kind]: o.id }))}
                    className={cn(
                      "flex w-full cursor-pointer flex-col px-2 py-1 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:bg-accent",
                      o.id === boardId &&
                        "bg-brand-strong/12 hover:bg-brand-strong/15",
                    )}
                  >
                    <span className="truncate text-[12px]">{o.name}</span>
                    <span className="truncate font-mono text-[10px] text-muted-foreground">
                      {o.detail}
                    </span>
                  </button>
                </li>
              ))}
              {matches.length === 0 ? (
                <li className="px-2 py-2 text-[11px] text-muted-foreground">
                  No board matches.
                </li>
              ) : null}
            </ul>
            {board ? (
              <span className="truncate text-[10.5px] text-muted-foreground">
                Selected: <span className="text-foreground">{board.name}</span>
              </span>
            ) : null}
          </>
        )}
      </div>

      {kind === "platformio" && frameworks.length > 1 ? (
        <>
          <h3 className={sectionLabel}>Framework</h3>
          <div className="px-3">
            <PanelTabs
              label="Framework"
              tabs={Object.fromEntries(
                frameworks.map((f) => [f, FRAMEWORK_LABEL[f] ?? f]),
              )}
              value={framework}
              onChange={setFramework}
            />
          </div>
        </>
      ) : null}

      <h3 className={sectionLabel}>Template</h3>
      <div
        role="radiogroup"
        aria-label="Template"
        className="flex flex-col px-2"
      >
        {TEMPLATES.map((t) => {
          const off = t.wifi && !board?.wifi;
          return (
            <label
              key={t.id}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[12px] hover:bg-accent/60",
                off && "cursor-default opacity-50 hover:bg-transparent",
              )}
            >
              <input
                type="radio"
                name="maurf-template"
                value={t.id}
                checked={template === t.id}
                disabled={off}
                onChange={() => setTemplate(t.id)}
                className="accent-[var(--mf-brand-strong)]"
              />
              <span className="flex-1">{t.label}</span>
              {t.wifi ? (
                <span className="text-[10px] text-muted-foreground">
                  ESP with WiFi
                </span>
              ) : null}
            </label>
          );
        })}
        {template === "webserver" ? (
          <Note className="px-1.5 pt-1">
            Your WiFi name and password go in secrets.h, which .gitignore keeps
            out of Git.
          </Note>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5 px-3 pt-3">
        <Button size="sm" disabled={!canCreate} onClick={() => void create()}>
          {creating ? <Spinner className="size-3.5" /> : null}
          Create {kind === "arduino" ? "sketch" : "project"}
        </Button>
        {error ? <Note error>{error}</Note> : null}
      </div>
    </div>
  );
}
