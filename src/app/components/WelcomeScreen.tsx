import { MaurfLogo } from "@/components/MaurfLogo";
import { homeRelativePath } from "@/lib/homeRelativePath";
import { type ShortcutId, useShortcutLabel } from "@/modules/shortcuts";
import {
  BookOpen01Icon,
  ChipIcon,
  CodeFolderIcon,
  File01Icon,
  Folder01Icon,
  FolderOpenIcon,
  GitBranchIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

type IconData = Parameters<typeof HugeiconsIcon>[0]["icon"];

type Props = {
  onOpenFolder: () => void;
  onOpenFile: () => void;
  onClone: () => void;
  onNewSketch: () => void;
  onNewPlatformio: () => void;
  onOpenExample: () => void;
  /** Most recent first; folders opened from Maurf, then Space roots. */
  recent: string[];
  onOpenRecent: (path: string) => void;
  home: string | null;
};

/** Shown in the editor area while no file is open. */
export function WelcomeScreen({
  onOpenFolder,
  onOpenFile,
  onClone,
  onNewSketch,
  onNewPlatformio,
  onOpenExample,
  recent,
  onOpenRecent,
  home,
}: Props) {
  return (
    <div className="absolute inset-0 overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center gap-10 px-8 py-12">
        <header className="flex items-center gap-4">
          <MaurfLogo className="size-14 rounded-2xl" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Maurf</h1>
            <p className="text-sm text-muted-foreground">
              Code, terminals and agents in one place.
            </p>
          </div>
        </header>

        <div className="grid gap-10 sm:grid-cols-2">
          <section aria-labelledby="welcome-start">
            <h2 id="welcome-start" className="mb-2 text-sm font-semibold">
              Start
            </h2>
            <ul className="grid gap-0.5">
              <Action icon={FolderOpenIcon} label="Open Folder…" shortcut="workspace.openFolder" onClick={onOpenFolder} />
              <Action icon={File01Icon} label="Open File…" shortcut="workspace.openFile" onClick={onOpenFile} />
              <Action icon={GitBranchIcon} label="Clone Repository…" onClick={onClone} />
              <Action icon={ChipIcon} label="New Sketch…" onClick={onNewSketch} />
              <Action icon={CodeFolderIcon} label="New PlatformIO Project…" onClick={onNewPlatformio} />
              <Action icon={BookOpen01Icon} label="Open Example…" onClick={onOpenExample} />
            </ul>
          </section>

          <section aria-labelledby="welcome-recent">
            <h2 id="welcome-recent" className="mb-2 text-sm font-semibold">
              Recent
            </h2>
            {recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Folders you open will appear here.
              </p>
            ) : (
              <ul className="grid gap-0.5">
                {recent.map((path) => {
                  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
                  return (
                    <li key={path}>
                      <button
                        type="button"
                        onClick={() => onOpenRecent(path)}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <HugeiconsIcon icon={Folder01Icon} size={15} strokeWidth={1.75} className="shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-medium">{name}</span>
                        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                          {home ? homeRelativePath(path, home) : path}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Action({
  icon,
  label,
  shortcut,
  onClick,
}: {
  icon: IconData;
  label: string;
  shortcut?: ShortcutId;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm font-medium text-brand-strong outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HugeiconsIcon icon={icon} size={16} strokeWidth={1.75} className="shrink-0" />
        <span className="flex-1">{label}</span>
        {shortcut ? <ShortcutHint id={shortcut} /> : null}
      </button>
    </li>
  );
}

function ShortcutHint({ id }: { id: ShortcutId }) {
  const keys = useShortcutLabel(id);
  return keys ? (
    <kbd className="rounded border border-border bg-raised px-1.5 font-sans text-2xs text-muted-foreground">
      {keys}
    </kbd>
  ) : null;
}
