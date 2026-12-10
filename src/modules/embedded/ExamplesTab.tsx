import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { PanelCenter } from "@/modules/codeintel/ReferencesView";
import { ArrowRight01Icon, Refresh01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { filterInput, Note, SetupHint } from "./FirmwareView";
import {
  type Created,
  type ExampleGroup,
  type ExampleList,
  embedded,
  errorText,
} from "./native";
import { useEmbeddedStore } from "./store";

const GROUP_NOTE: Record<ExampleGroup["location"], string> = {
  builtin: "Starters",
  user: "Library",
  platform: "Bundled with the board",
};

/** Built-in starters and the examples of installed libraries, grouped by library. */
export function ExamplesTab({
  onOpenProject,
}: {
  onOpenProject: (created: Created) => void;
}) {
  const project = useEmbeddedStore((s) => s.project);
  const [data, setData] = useState<ExampleList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(["Built-in"]),
  );
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    void embedded
      .examples()
      .then(setData)
      .catch((e) => setError(errorText(e)));
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another sketch can mean another board.
  useEffect(load, [project?.root, load]);

  const q = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    if (!data) return [];
    if (!q) return data.groups;
    return data.groups
      .map((g) =>
        g.library.toLowerCase().includes(q)
          ? g
          : {
              ...g,
              examples: g.examples.filter((e) =>
                e.name.toLowerCase().includes(q),
              ),
            },
      )
      .filter((g) => g.examples.length);
  }, [data, q]);

  const open = async (path: string) => {
    setOpening(path);
    setOpenError(null);
    try {
      onOpenProject(await embedded.openExample(path));
    } catch (e) {
      setOpenError(errorText(e));
    } finally {
      setOpening(null);
    }
  };

  const toggle = (library: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(library)) next.delete(library);
      else next.add(library);
      return next;
    });

  if (error)
    return (
      <Note error className="px-3 pt-3">
        {error}
      </Note>
    );
  if (!data)
    return (
      <div className="flex items-center gap-2 px-3 pt-3 text-[11.5px] text-muted-foreground">
        <Spinner className="size-3" /> Reading examples…
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/50 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter examples"
            aria-label="Filter examples"
            spellCheck={false}
            className={filterInput}
          />
          <button
            type="button"
            aria-label="Reload examples"
            title="Reload examples"
            onClick={load}
            className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HugeiconsIcon icon={Refresh01Icon} size={13} strokeWidth={1.9} />
          </button>
        </div>
        <span className="truncate text-[10.5px] text-muted-foreground">
          {data.board ? (
            <>
              For <span className="font-mono">{data.board}</span> · opens a copy
              in the sketchbook
            </>
          ) : (
            "Opens a copy in the sketchbook · pick a board to see its core's examples"
          )}
        </span>
        {openError ? <Note error>{openError}</Note> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {groups.length === 0 ? (
          <PanelCenter title="No examples match" body="Try another word." />
        ) : (
          groups.map((g) => {
            const shown = !!q || expanded.has(g.library);
            return (
              <section key={`${g.location}:${g.library}`}>
                <button
                  type="button"
                  aria-expanded={shown}
                  onClick={() => toggle(g.library)}
                  className="flex w-full cursor-pointer items-center gap-1.5 px-2 py-1.5 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <HugeiconsIcon
                    icon={ArrowRight01Icon}
                    size={12}
                    strokeWidth={2}
                    className={cn(
                      "shrink-0 text-muted-foreground transition-transform duration-[var(--dur-fast)]",
                      shown && "rotate-90",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
                    {g.library}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {GROUP_NOTE[g.location]} · {g.examples.length}
                  </span>
                </button>
                {shown ? (
                  <ul className="pb-1">
                    {g.examples.map((e) => (
                      <li key={e.path}>
                        <button
                          type="button"
                          disabled={!!opening}
                          onClick={() => void open(e.path)}
                          title={`Copy ${e.name} into a new sketch and open it`}
                          className="flex w-full cursor-pointer items-center gap-2 py-1 pr-3 pl-7 text-left text-[11.5px] outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {e.name}
                          </span>
                          {opening === e.path ? (
                            <Spinner className="size-3" />
                          ) : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })
        )}
        {data.warning ? (
          /not installed/i.test(data.warning) ? (
            <SetupHint
              message={`${data.warning} Library examples appear here once it is.`}
            />
          ) : (
            <Note error className="px-3 pt-2">
              {data.warning}
            </Note>
          )
        ) : null}
      </div>
    </div>
  );
}
