import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useChatStore } from "../store/chatStore";
import {
  AbsoluteIcon,
  AiNetworkIcon,
  ArrowDown01Icon,
  BookOpen01Icon,
  Bug01Icon,
  CloudServerIcon,
  CodeIcon,
  DatabaseIcon,
  PaintBrush04Icon,
  PencilEdit02Icon,
  RepeatIcon,
  Settings01Icon,
  ShieldUserIcon,
  SparklesIcon,
  TestTube01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AGENT_COLOR, type AgentIconId } from "../lib/agents";
import { useAgentsStore } from "../store/agentsStore";
import { useMissionStore } from "../store/missionStore";
import { track } from "@/modules/telemetry";

const ICONS: Record<AgentIconId, typeof CodeIcon> = {
  coder: CodeIcon,
  architect: AbsoluteIcon,
  reviewer: PencilEdit02Icon,
  security: ShieldUserIcon,
  designer: PaintBrush04Icon,
  spark: SparklesIcon,
  tester: TestTube01Icon,
  debugger: Bug01Icon,
  docs: BookOpen01Icon,
  refactor: RepeatIcon,
  devops: CloudServerIcon,
  backend: DatabaseIcon,
};

export function AgentSwitcher({ isMiniWindow }: { isMiniWindow?: boolean }) {
  // Subscribe to customAgents, roles + activeId so the trigger updates live.
  const customAgents = useAgentsStore((s) => s.customAgents);
  const roles = useAgentsStore((s) => s.roles);
  const activeId = useAgentsStore((s) => s.activeId);
  const setActiveId = useAgentsStore((s) => s.setActiveId);

  const list = useAgentsStore.getState().all();
  void customAgents; // keeps the store subscription alive
  void roles;

  const active = list.find((a) => a.id === activeId) ?? list[0];
  const builtIn = list.filter((a) => a.builtIn && !a.roleId);
  const specialists = list.filter((a) => a.roleId && a.builtIn);
  const custom = list.filter((a) => !a.builtIn);
  const ActiveIcon = ICONS[active.icon] ?? SparklesIcon;
  const pickAgent = (id: string, roleId?: string) => {
    setActiveId(id);
    track("specialist_picked", { role: roleId ?? id });
  };

  return (
    // Agent files may have changed on disk since they were read.
    <DropdownMenu onOpenChange={(open) => open && void useAgentsStore.getState().reloadRoles()}>
      <DropdownMenuTrigger asChild>
        <Button
          size="xs"
          variant={isMiniWindow ? "outline" : "ghost"}
          className={cn(
            !isMiniWindow
              ? "flex h-7 min-w-0 shrink items-center gap-1 rounded-md px-1.5 text-[11.5px] font-normal text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
              : "text-xs mr-1",
          )}
          title={`Specialist: ${active.name}${active.description ? `. ${active.description}` : ""}`}
          aria-label={`Specialist: ${active.name}. Change specialist`}
        >
          <HugeiconsIcon icon={ActiveIcon} size={isMiniWindow ? 11 : 13} strokeWidth={1.75} className="shrink-0" />
          <span className="max-w-[7rem] truncate">{active.name}</span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            size={10}
            strokeWidth={2}
            className="opacity-70"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-60">
        {[
          { label: "Built-in", items: builtIn },
          { label: "Specialists", items: specialists },
        ].map((section) =>
          section.items.length === 0 ? null : (
            <div key={section.label}>
              {section.label === "Specialists" ? (
                <DropdownMenuSeparator />
              ) : null}
              <div className="px-2 pt-1.5 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                {section.label}
              </div>
              {section.items.map((a) => {
                const Icon = ICONS[a.icon] ?? SparklesIcon;
                return (
                  <DropdownMenuItem
                    key={a.id}
                    onSelect={() => pickAgent(a.id, a.roleId)}
                    className={cn(
                      "flex items-start gap-2 pr-2 text-[12px]",
                      a.id === activeId && "bg-accent/40",
                    )}
                  >
                    <HugeiconsIcon
                      icon={Icon}
                      size={13}
                      strokeWidth={1.75}
                      className={cn(
                        "mt-0.5",
                        a.id === activeId
                          ? "text-foreground"
                          : "text-muted-foreground",
                      )}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span>{a.name}</span>
                      <span className="line-clamp-1 text-[10.5px] text-muted-foreground">
                        {a.description}
                      </span>
                    </span>
                    {a.id === activeId ? (
                      <HugeiconsIcon
                        icon={Tick02Icon}
                        size={12}
                        strokeWidth={2}
                        className="mt-0.5 shrink-0 text-foreground"
                      />
                    ) : null}
                  </DropdownMenuItem>
                );
              })}
            </div>
          ),
        )}
        {custom.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 pt-1 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              Your agents
            </div>
            {custom.map((a) => {
              const Icon = ICONS[a.icon] ?? SparklesIcon;
              const tint = a.color ? AGENT_COLOR[a.color]?.text : undefined;
              return (
                <DropdownMenuItem
                  key={a.id}
                  onSelect={() => pickAgent(a.id, a.roleId)}
                  className={cn(
                    "flex items-start gap-2 text-[12px]",
                    a.id === activeId && "bg-accent/40",
                  )}
                >
                  <HugeiconsIcon
                    icon={Icon}
                    size={13}
                    strokeWidth={1.75}
                    className={cn("mt-0.5", tint ?? "text-muted-foreground")}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{a.name}</span>
                    {a.description ? (
                      <span className="line-clamp-1 text-[10.5px] text-muted-foreground">
                        {a.description}
                      </span>
                    ) : null}
                  </span>
                  {a.id === activeId ? (
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      size={12}
                      strokeWidth={2}
                      className="mt-0.5 shrink-0 text-foreground"
                    />
                  ) : null}
                </DropdownMenuItem>
              );
            })}
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => useChatStore.getState().openAiSettings()}
          className="gap-2 text-[12px] text-muted-foreground"
        >
          <HugeiconsIcon icon={Settings01Icon} size={12} strokeWidth={1.75} />
          Manage agents…
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => useMissionStore.getState().openLibrary()}
          className="gap-2 text-[12px] text-muted-foreground"
        >
          <HugeiconsIcon icon={AiNetworkIcon} size={12} strokeWidth={1.75} />
          Agent library…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { ICONS as AGENT_ICONS };
