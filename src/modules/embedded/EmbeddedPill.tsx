import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import { LinkedText } from "@/modules/settings/LinkedText";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { ChipIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useState } from "react";
import {
  type CliInfo,
  type EmbeddedProject,
  embedded,
  PLATFORMIO_INSTALL_GUIDE,
  type PioInfo,
  PROJECT_LABEL,
} from "./native";
import { useEmbeddedStore } from "./store";

/** Header indicator, rendered only while a firmware project is open. */
export function EmbeddedPill() {
  const project = useEmbeddedStore((s) => s.project);
  if (!project) return null;
  return <EmbeddedMenu project={project} />;
}

type Tool =
  | { kind: "checking" }
  | { kind: "arduino"; info: CliInfo | null }
  | { kind: "platformio"; info: PioInfo | null }
  | { kind: "none" };

function describe(project: EmbeddedProject): string {
  switch (project.kind) {
    case "arduino":
      return `Sketch ${project.sketch.split(/[\\/]/).pop() ?? ""}`;
    case "platformio": {
      const n = project.environments.length;
      return n === 1
        ? `Environment ${project.environments[0]}`
        : `${n} environments`;
    }
    case "rust":
      return (
        [project.target, project.runner].filter(Boolean).join(" · ") ||
        "Cargo project"
      );
  }
}

function EmbeddedMenu({ project }: { project: EmbeddedProject }) {
  const [tool, setTool] = useState<Tool>({ kind: "checking" });
  const kind = project.kind;

  const check = useCallback(() => {
    if (kind === "arduino") {
      void embedded
        .cliStatus()
        .then((info) => setTool({ kind, info }))
        .catch(() => setTool({ kind, info: null }));
    } else if (kind === "platformio") {
      void embedded
        .pioStatus()
        .then((info) => setTool({ kind, info }))
        .catch(() => setTool({ kind, info: null }));
    } else {
      setTool({ kind: "none" });
    }
  }, [kind]);

  useEffect(check, [check]);

  const missing =
    (tool.kind === "arduino" || tool.kind === "platformio") && !tool.info;
  const label =
    tool.kind === "platformio" && !tool.info
      ? "PlatformIO not found"
      : PROJECT_LABEL[kind];

  return (
    <DropdownMenu onOpenChange={(open) => open && check()}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus:outline-none focus-visible:outline-none focus-visible:ring-0 data-[state=open]:bg-accent data-[state=open]:text-foreground",
            missing && "text-warning",
          )}
          title={`${PROJECT_LABEL[kind]} project`}
        >
          <HugeiconsIcon icon={ChipIcon} size={13} strokeWidth={1.75} />
          <span className="max-w-36 truncate">{label}</span>
          {missing ? (
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-warning"
            />
          ) : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="text-[12px] font-medium text-foreground">
            {PROJECT_LABEL[kind]} project
          </span>
          <span className="truncate text-[11px] font-normal text-muted-foreground">
            {describe(project)}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <ToolStatus tool={tool} />
        {tool.kind === "platformio" && !tool.info ? (
          <DropdownMenuItem
            onSelect={() => void openExternalUrl(PLATFORMIO_INSTALL_GUIDE)}
          >
            Open the PlatformIO install guide
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => void openSettingsWindow("embedded")}>
          Embedded settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ToolStatus({ tool }: { tool: Tool }) {
  const line = (text: string, warn = false) => (
    <p
      className={cn(
        "px-2 py-1.5 text-[11px] leading-relaxed",
        warn ? "text-warning" : "text-muted-foreground",
      )}
    >
      <LinkedText text={text} />
    </p>
  );
  switch (tool.kind) {
    case "checking":
      return line("Checking toolchain…");
    case "arduino":
      return tool.info
        ? line(`Arduino CLI ${tool.info.version}`)
        : line(
            "Arduino CLI is not installed. Install it in Settings > Embedded.",
            true,
          );
    case "platformio":
      return tool.info
        ? line(
            tool.info.version
              ? `PlatformIO Core ${tool.info.version}`
              : `PlatformIO found at ${tool.info.path}, but it did not answer.`,
            !tool.info.version,
          )
        : line(
            "PlatformIO is not installed. Maurf uses your own PlatformIO install and never installs it for you.",
            true,
          );
    case "none":
      return null;
  }
}
