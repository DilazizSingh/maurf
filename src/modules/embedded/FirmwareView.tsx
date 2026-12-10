import { cn } from "@/lib/utils";
import { PanelTabs } from "@/modules/codeintel/ReferencesView";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { Alert02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { ExamplesTab } from "./ExamplesTab";
import { type FirmwareTab, useFirmwareView } from "./firmwareStore";
import { LibrariesTab } from "./LibrariesTab";
import { NewProjectTab } from "./NewProjectTab";
import type { Created } from "./native";

type Props = {
  /** Opens a project Maurf just created or copied, and its main file. */
  onOpenProject: (created: Created) => void;
};

const TABS: Record<FirmwareTab, string> = {
  libraries: "Libraries",
  examples: "Examples",
  new: "New",
};

/** Libraries, examples and new microcontroller projects, docked in the sidebar. */
export function FirmwareView({ onOpenProject }: Props) {
  const tab = useFirmwareView((s) => s.tab);
  const setTab = useFirmwareView((s) => s.setTab);
  return (
    <aside className="flex h-full min-w-0 flex-col [contain:layout_style]">
      <header className="flex shrink-0 items-center gap-2 border-b border-border/50 px-3 pb-2.5 pt-3">
        <PanelTabs label="Firmware" tabs={TABS} value={tab} onChange={setTab} />
      </header>
      {tab === "libraries" ? (
        <LibrariesTab />
      ) : tab === "examples" ? (
        <ExamplesTab onOpenProject={onOpenProject} />
      ) : (
        <NewProjectTab onOpenProject={onOpenProject} />
      )}
    </aside>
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
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** What to do when arduino-cli (or a board core) is missing: it installs from Settings. */
export function SetupHint({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
      <p className="max-w-64 text-[11.5px] leading-relaxed text-muted-foreground">
        {message}
      </p>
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
