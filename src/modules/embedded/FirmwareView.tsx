import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { PanelTabs } from "@/modules/codeintel/ReferencesView";
import { LinkedText } from "@/modules/settings/LinkedText";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import {
  Alert02Icon,
  ArrowLeft01Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect } from "react";
import { EmbeddedOverview, type OverviewProps } from "./EmbeddedOverview";
import { ExamplesTab } from "./ExamplesTab";
import { type FirmwareTab, useFirmwareView } from "./firmwareStore";
import { LibrariesTab } from "./LibrariesTab";
import { NewProjectTab } from "./NewProjectTab";
import type { Created } from "./native";
import { CliInstall, SetupError } from "./SetupSteps";
import { useEmbeddedSetup } from "./setupStore";
import { useEmbeddedStore } from "./store";

type Props = OverviewProps & {
  /** Opens a project Maurf just created or copied, and its main file. */
  onOpenProject: (created: Created) => void;
};

const TABS: Record<Exclude<FirmwareTab, "overview">, string> = {
  libraries: "Libraries",
  examples: "Examples",
  new: "New",
};

/** The Embedded view, docked in the sidebar: overview, libraries, examples and new projects. */
export function FirmwareView({ onOpenProject, ...overview }: Props) {
  const tab = useFirmwareView((s) => s.tab);
  const setTab = useFirmwareView((s) => s.setTab);
  // The tabs read again once Arduino CLI is installed.
  const cliKey = useEmbeddedSetup((s) => (s.cli === null ? "no-cli" : "cli"));
  return (
    <aside className="flex h-full min-w-0 flex-col [contain:layout_style]">
      <header className="flex shrink-0 flex-col gap-2 border-b border-border/50 px-3 pb-2.5 pt-3">
        <div className="flex h-6 items-center gap-1">
          {tab !== "overview" ? (
            <button
              type="button"
              aria-label="Back to the Embedded overview"
              onClick={() => setTab("overview")}
              className="-ml-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <HugeiconsIcon icon={ArrowLeft01Icon} size={14} strokeWidth={2} />
            </button>
          ) : null}
          <h2 className="min-w-0 flex-1 truncate text-[12.5px] font-semibold tracking-tight">
            Embedded
          </h2>
          <ModeToggle />
        </div>
        {tab !== "overview" ? (
          <PanelTabs
            label="Embedded"
            tabs={TABS}
            value={tab}
            onChange={setTab}
          />
        ) : null}
      </header>
      {tab === "overview" ? (
        <EmbeddedOverview {...overview} />
      ) : tab === "libraries" ? (
        <LibrariesTab key={cliKey} />
      ) : tab === "examples" ? (
        <ExamplesTab key={cliKey} onOpenProject={onOpenProject} />
      ) : (
        <NewProjectTab key={cliKey} onOpenProject={onOpenProject} />
      )}
    </aside>
  );
}

/** Hides or shows the toolbar above the editor (embedded mode of this folder). */
function ModeToggle() {
  const mode = useEmbeddedStore((s) => s.mode);
  const label = mode ? "Hide embedded toolbar" : "Show embedded toolbar";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={() => useEmbeddedStore.getState().setMode(!mode)}
          className="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HugeiconsIcon
            icon={mode ? ViewOffSlashIcon : ViewIcon}
            size={13}
            strokeWidth={1.9}
          />
          {mode ? "Hide toolbar" : "Show toolbar"}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** A small inline message; `error` tints it. */
export function Note({
  error,
  children,
  className,
}: {
  error?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <p
      role={error ? "alert" : undefined}
      className={cn(
        "flex items-start gap-1.5 text-[11px] leading-snug",
        error ? "text-destructive" : "text-muted-foreground",
        className,
      )}
    >
      {error ? (
        <HugeiconsIcon
          icon={Alert02Icon}
          size={12}
          strokeWidth={2}
          className="mt-px shrink-0"
        />
      ) : null}
      <span className="min-w-0 break-words">
        {typeof children === "string" ? (
          <LinkedText text={children} />
        ) : (
          children
        )}
      </span>
    </p>
  );
}

/** What to do when arduino-cli (or a board core) is missing: Arduino CLI installs in place. */
export function SetupHint({ message }: { message: string }) {
  const cli = useEmbeddedSetup((s) => s.cli);
  useEffect(() => {
    void useEmbeddedSetup.getState().check();
  }, []);
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
      <p className="max-w-64 text-[11.5px] leading-relaxed text-muted-foreground">
        <LinkedText text={message} />
      </p>
      {cli === null ? (
        <div className="flex w-full max-w-64 flex-col items-center gap-1.5 [&>*]:self-stretch [&>button]:self-center">
          <CliInstall />
          <SetupError />
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => void openSettingsWindow("embedded")}
        className="cursor-pointer rounded-md px-2 py-1 text-[11.5px] font-medium text-brand-strong outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        Open Embedded settings
      </button>
    </div>
  );
}

export const sectionLabel =
  "px-3 pt-3 pb-1 text-[10.5px] font-medium tracking-tight text-muted-foreground";

export const filterInput =
  "h-7 w-full rounded-md border border-border/70 bg-transparent px-2 text-[12px] outline-none placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30";
