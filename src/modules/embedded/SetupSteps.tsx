import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { LinkedText } from "@/modules/settings/LinkedText";
import { CLI_TASK, formatBytes, QUICK_PLATFORMS } from "./native";
import { useEmbeddedSetup } from "./setupStore";

/** The running install's bar, size and Cancel. */
export function InstallProgress({ label }: { label: string }) {
  const progress = useEmbeddedSetup((s) => s.progress);
  const cancel = useEmbeddedSetup((s) => s.cancel);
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
    <div className="flex items-center gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Progress
          value={pct ?? 100}
          aria-label={text}
          className={cn(
            "h-1",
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
      <Button size="xs" variant="outline" onClick={cancel}>
        Cancel
      </Button>
    </div>
  );
}

/** Installs Arduino CLI in place, with progress. */
export function CliInstall() {
  const busy = useEmbeddedSetup((s) => s.busy);
  const preparing = useEmbeddedSetup((s) => s.preparing);
  const installCli = useEmbeddedSetup((s) => s.installCli);
  if (busy === CLI_TASK)
    return (
      <InstallProgress
        label={preparing ? "Getting board lists" : "Downloading"}
      />
    );
  return (
    <Button
      size="xs"
      disabled={!!busy}
      onClick={() => void installCli()}
      className="self-start"
    >
      Install Arduino CLI
    </Button>
  );
}

/** One-click installs of the popular board platforms. */
export function QuickPlatforms() {
  const platforms = useEmbeddedSetup((s) => s.platforms);
  const busy = useEmbeddedSetup((s) => s.busy);
  const install = useEmbeddedSetup((s) => s.installPlatform);
  const running = QUICK_PLATFORMS.find((q) => q.id === busy);
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-1.5">
        {QUICK_PLATFORMS.map((q) => {
          const installed = platforms?.find((p) => p.id === q.id)?.installed;
          return (
            <button
              key={q.id}
              type="button"
              disabled={!!installed || !!busy}
              onClick={() => void install(q.id)}
              title={
                installed
                  ? `Installed ${installed}`
                  : `Install ${q.label}: ${q.hint}`
              }
              className="flex min-w-0 cursor-pointer flex-col items-start rounded-md border border-border/70 px-2 py-1.5 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
            >
              <span className="flex w-full items-center gap-1.5 text-[11.5px] font-medium">
                <span className="truncate">{q.label}</span>
                {installed ? (
                  <span
                    aria-hidden
                    className="ml-auto size-1.5 shrink-0 rounded-full bg-success"
                  />
                ) : null}
              </span>
              <span className="w-full truncate text-[10.5px] text-muted-foreground">
                {installed
                  ? "Installed"
                  : busy === q.id
                    ? "Installing…"
                    : q.hint}
              </span>
            </button>
          );
        })}
      </div>
      {running ? <InstallProgress label={running.label} /> : null}
    </div>
  );
}

/** The last install's error, with any "Settings > …" in it clickable. */
export function SetupError() {
  const error = useEmbeddedSetup((s) => s.error);
  if (!error) return null;
  return (
    <p role="alert" className="text-[11px] leading-snug text-destructive">
      <LinkedText text={error} />
    </p>
  );
}
