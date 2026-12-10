import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import { PanelCenter } from "@/modules/codeintel/ReferencesView";
import {
  Cancel01Icon,
  FileZipIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { filterInput, Note, SetupHint, sectionLabel } from "./FirmwareView";
import { useFirmwareView } from "./firmwareStore";
import {
  embedded,
  errorText,
  type Library,
  type LibraryAction,
  type LibraryDep,
  type LibraryList,
} from "./native";
import { useEmbeddedStore } from "./store";

const SEARCH_DELAY_MS = 300;

const keyOf = (l: Library) => `${l.owner ?? ""}/${l.name}`;
const removable = (l: Library) => !!l.installed && l.location === "user";
const updatable = (l: Library) =>
  removable(l) && !!l.latest && l.latest !== l.installed;

type Busy = { key: string; action: LibraryAction | "deps" } | null;

/** Installed libraries (the project's first) and the index or registry search. */
export function LibrariesTab() {
  const project = useEmbeddedStore((s) => s.project);
  const projectKey = project ? `${project.kind}:${project.root}` : "";
  const header = useFirmwareView((s) => s.header);
  const clearHeader = useFirmwareView((s) => s.clearHeader);
  const [query, setQuery] = useState(header ?? "");
  const [list, setList] = useState<LibraryList | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [results, setResults] = useState<Library[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchTick, setSearchTick] = useState(0);
  const [busy, setBusy] = useState<Busy>(null);
  const [rowError, setRowError] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const [pendingDeps, setPendingDeps] = useState<{
    lib: Library;
    deps: LibraryDep[];
  } | null>(null);
  const [zipNote, setZipNote] = useState<{
    error: boolean;
    text: string;
  } | null>(null);
  const listSeq = useRef(0);

  // A build asked for the library that provides a header.
  useEffect(() => {
    if (header) setQuery(header);
  }, [header]);

  const refresh = useCallback(() => {
    const mine = ++listSeq.current;
    void embedded
      .libraries()
      .then((l) => {
        if (mine !== listSeq.current) return;
        setList(l);
        setListError(null);
      })
      .catch((e) => {
        if (mine === listSeq.current) setListError(errorText(e));
      });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a different project has different libraries.
  useEffect(() => {
    setList(null);
    refresh();
  }, [projectKey, refresh]);

  const trimmed = query.trim();
  const headerMode = !!header && trimmed === header;
  // biome-ignore lint/correctness/useExhaustiveDependencies: searchTick re-runs the search after an install.
  useEffect(() => {
    if (!trimmed) {
      setResults(null);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let live = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      embedded
        .searchLibraries(trimmed, headerMode)
        .then((found) => {
          if (!live) return;
          setResults(found);
          setSearchError(null);
        })
        .catch((e) => live && setSearchError(errorText(e)))
        .finally(() => live && setSearching(false));
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [trimmed, headerMode, projectKey, searchTick]);

  const run = async (lib: Library, action: LibraryAction, deps = true) => {
    const key = keyOf(lib);
    setBusy({ key, action });
    setRowError(null);
    setPendingDeps(null);
    try {
      const pio = list?.kind === "platformio";
      await embedded.library({
        action,
        name: lib.name,
        // Arduino updates to the newest release itself; pio needs the version for lib_deps.
        version:
          action === "install" || (pio && action === "update")
            ? lib.latest
            : null,
        owner: lib.owner,
        spec: lib.spec,
        deps,
      });
      refresh();
      setSearchTick((t) => t + 1);
    } catch (e) {
      setRowError({ key, text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  /** Offers a library's dependencies before installing it (Arduino index). */
  const install = async (lib: Library) => {
    if (list?.kind !== "arduino") return run(lib, "install");
    const key = keyOf(lib);
    setBusy({ key, action: "deps" });
    setRowError(null);
    let deps: LibraryDep[] = [];
    try {
      deps = await embedded.libraryDeps(lib.name, lib.latest);
    } catch {
      // Unknown dependencies: arduino-cli still installs them by default.
    }
    setBusy(null);
    if (deps.length) setPendingDeps({ lib, deps });
    else void run(lib, "install");
  };

  const installZip = async () => {
    const picked = await openDialog({
      directory: false,
      multiple: false,
      filters: [{ name: "Library", extensions: ["zip"] }],
    });
    if (typeof picked !== "string") return;
    setBusy({ key: "zip", action: "install" });
    setZipNote(null);
    try {
      await embedded.libraryZip(picked);
      setZipNote({
        error: false,
        text: "Library installed from the .zip file.",
      });
      refresh();
    } catch (e) {
      setZipNote({ error: true, text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  if (listError && /not installed/i.test(listError))
    return <SetupHint message={listError} />;
  if (list?.kind === "cargo")
    return (
      <PanelCenter
        title="Cargo crates"
        body="This Rust firmware gets its libraries from crates listed in Cargo.toml."
      />
    );

  const rowProps = {
    busy,
    rowError,
    pendingDeps,
    pio: list?.kind === "platformio",
    onInstall: (l: Library) => void install(l),
    onRun: (l: Library, a: LibraryAction, deps?: boolean) =>
      void run(l, a, deps),
    onDismissDeps: () => setPendingDeps(null),
  };
  const installed = list?.libraries ?? [];
  const used = installed.filter((l) => l.used);
  const mine = installed.filter((l) => !l.used && l.location === "user");
  const bundled = installed.filter((l) => !l.used && l.location !== "user");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/50 px-3 py-2">
        <div className="relative">
          <HugeiconsIcon
            icon={Search01Icon}
            size={13}
            strokeWidth={1.9}
            className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (header) clearHeader();
            }}
            placeholder={
              list?.kind === "platformio"
                ? "Search the PlatformIO registry"
                : "Search the Arduino library index"
            }
            aria-label="Search libraries"
            spellCheck={false}
            className={cn(filterInput, "pl-7")}
          />
        </div>
        {headerMode ? (
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="min-w-0 truncate">
              Libraries that provide{" "}
              <span className="font-mono text-foreground">{header}</span>
            </span>
            <button
              type="button"
              aria-label="Search by name instead"
              onClick={() => {
                clearHeader();
                setQuery("");
              }}
              className="grid size-4 shrink-0 cursor-pointer place-items-center rounded hover:bg-accent hover:text-foreground"
            >
              <HugeiconsIcon icon={Cancel01Icon} size={10} strokeWidth={2.2} />
            </button>
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground">
            {list?.kind === "platformio"
              ? `lib_deps of [env:${list.env ?? "?"}] via pio pkg`
              : project?.kind === "arduino"
                ? "Sketchbook libraries"
                : "Sketchbook libraries · open a sketch to see what it uses"}
          </span>
          <button
            type="button"
            onClick={() => void installZip()}
            disabled={!!busy}
            className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
          >
            {busy?.key === "zip" ? (
              <Spinner className="size-3" />
            ) : (
              <HugeiconsIcon icon={FileZipIcon} size={12} strokeWidth={1.9} />
            )}
            Install .zip…
          </button>
        </div>
        {zipNote ? <Note error={zipNote.error}>{zipNote.text}</Note> : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {trimmed ? (
          <>
            {searchError ? (
              <Note error className="px-3 pt-3">
                {searchError}
              </Note>
            ) : null}
            {results === null || (searching && !results.length) ? (
              <div className="flex items-center gap-2 px-3 pt-3 text-[11.5px] text-muted-foreground">
                <Spinner className="size-3" /> Searching…
              </div>
            ) : results.length === 0 ? (
              <PanelCenter
                title="No libraries found"
                body={
                  headerMode
                    ? "No library in the index says it provides this header. Try its name instead."
                    : "Try fewer or other words."
                }
              />
            ) : (
              <ul
                aria-busy={searching}
                className={cn(searching && "opacity-70")}
              >
                {results.map((l) => (
                  <LibraryRow key={keyOf(l)} lib={l} {...rowProps} />
                ))}
              </ul>
            )}
          </>
        ) : !list ? (
          listError ? (
            <Note error className="px-3 pt-3">
              {listError}
            </Note>
          ) : (
            <div className="flex items-center gap-2 px-3 pt-3 text-[11.5px] text-muted-foreground">
              <Spinner className="size-3" /> Reading installed libraries…
            </div>
          )
        ) : installed.length === 0 ? (
          <PanelCenter
            title="No libraries yet"
            body={
              list.kind === "platformio"
                ? "Search to add one to this environment's lib_deps."
                : "Search the index to install one, or install a .zip."
            }
          />
        ) : (
          <>
            <Section
              title={
                list.kind === "platformio"
                  ? "In lib_deps"
                  : project?.kind === "arduino"
                    ? "Used by this sketch"
                    : ""
              }
              libs={used}
              rowProps={rowProps}
            />
            <Section title="Installed" libs={mine} rowProps={rowProps} />
            <Section
              title="Bundled with the board"
              libs={bundled}
              rowProps={rowProps}
            />
          </>
        )}
      </div>
    </div>
  );
}

type RowProps = {
  busy: Busy;
  rowError: { key: string; text: string } | null;
  pendingDeps: { lib: Library; deps: LibraryDep[] } | null;
  pio: boolean;
  onInstall: (l: Library) => void;
  onRun: (l: Library, a: LibraryAction, deps?: boolean) => void;
  onDismissDeps: () => void;
};

function Section({
  title,
  libs,
  rowProps,
}: {
  title: string;
  libs: Library[];
  rowProps: RowProps;
}) {
  if (!libs.length) return null;
  return (
    <section>
      {title ? <h3 className={sectionLabel}>{title}</h3> : null}
      <ul>
        {libs.map((l) => (
          <LibraryRow key={`${keyOf(l)}:${l.location}`} lib={l} {...rowProps} />
        ))}
      </ul>
    </section>
  );
}

const ACTION_LABEL: Record<LibraryAction | "deps", string> = {
  install: "Installing…",
  update: "Updating…",
  remove: "Removing…",
  deps: "Checking dependencies…",
};

function LibraryRow({
  lib,
  busy,
  rowError,
  pendingDeps,
  pio,
  onInstall,
  onRun,
  onDismissDeps,
}: RowProps & { lib: Library }) {
  const key = keyOf(lib);
  const mine = busy?.key === key;
  const deps =
    pendingDeps && keyOf(pendingDeps.lib) === key ? pendingDeps.deps : null;
  const version = lib.installed
    ? updatable(lib)
      ? `${lib.installed} · ${lib.latest} available`
      : `${lib.installed} installed`
    : lib.latest
      ? lib.latest
      : "";
  const bundled = !!lib.installed && lib.location !== "user";
  return (
    <li className="border-b border-border/30 px-3 py-2 last:border-b-0">
      <div className="flex min-w-0 items-center gap-1.5">
        {lib.website ? (
          <button
            type="button"
            title={lib.website}
            onClick={() => void openExternalUrl(lib.website ?? "")}
            className="min-w-0 cursor-pointer truncate text-left text-[12.5px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {lib.name}
          </button>
        ) : (
          <span className="min-w-0 truncate text-[12.5px] font-medium">
            {lib.name}
          </span>
        )}
        {lib.used && !pio ? (
          <span className="shrink-0 rounded-full bg-brand-strong/12 px-1.5 text-[10px] font-medium text-brand-strong">
            used
          </span>
        ) : null}
      </div>
      {lib.author ? (
        <div className="truncate text-[10.5px] text-muted-foreground">
          {lib.author}
        </div>
      ) : null}
      {lib.sentence ? (
        <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground/90">
          {lib.sentence}
        </p>
      ) : null}
      <div className="mt-1 flex min-h-6 items-center gap-1">
        <span
          className={cn(
            "min-w-0 flex-1 truncate font-mono text-[10.5px] tabular-nums text-muted-foreground",
            updatable(lib) && "text-amber-700 dark:text-amber-400",
          )}
        >
          {bundled ? `${lib.installed} · bundled` : version}
        </span>
        {mine && busy ? (
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Spinner className="size-3" />
            {ACTION_LABEL[busy.action]}
          </span>
        ) : (
          <>
            {updatable(lib) ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!!busy}
                onClick={() => onRun(lib, "update")}
              >
                Update
              </Button>
            ) : null}
            {removable(lib) ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={!!busy}
                onClick={() => onRun(lib, "remove")}
              >
                Remove
              </Button>
            ) : !lib.installed ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!!busy || (!lib.latest && !pio)}
                onClick={() => onInstall(lib)}
              >
                Install
              </Button>
            ) : null}
          </>
        )}
      </div>
      {deps ? (
        <div className="mt-1.5 flex flex-col gap-1.5 rounded-md border border-border/60 bg-card/60 px-2 py-1.5">
          <p className="text-[11px] leading-snug">
            {lib.name} also needs{" "}
            {deps.map((d, i) => (
              <span key={d.name}>
                {i > 0 ? ", " : ""}
                <span className="font-medium">{d.name}</span>{" "}
                <span className="font-mono text-[10.5px] text-muted-foreground">
                  {d.installed ? `${d.installed} → ${d.version}` : d.version}
                </span>
              </span>
            ))}
            .
          </p>
          <div className="flex flex-wrap gap-1">
            <Button size="xs" onClick={() => onRun(lib, "install", true)}>
              Install all
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => onRun(lib, "install", false)}
            >
              Only {lib.name}
            </Button>
            <Button size="xs" variant="ghost" onClick={onDismissDeps}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {rowError?.key === key ? (
        <Note error className="mt-1">
          {rowError.text}
        </Note>
      ) : null}
    </li>
  );
}
