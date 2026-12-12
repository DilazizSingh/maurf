import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { setReasoningEfforts } from "@/modules/settings/store";
import { BrainIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import type { Effort } from "../config";
import { useModelPrefs } from "../hooks/useModelOptions";
import { effortKey, useModelCaps } from "../lib/modelCaps";
import { modelRef } from "../lib/modelOptions";
import { useChatStore } from "../store/chatStore";

const LABELS: Record<Effort, string> = {
  off: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
};

/** How long the chat's model thinks. Remembered per model; hidden for models
 *  without a choice, and while Auto picks another one for each prompt. */
export function ReasoningEffort({ labeled = false }: { labeled?: boolean }) {
  const selected = useChatStore((s) => s.selectedModelId);
  const auto = useChatStore((s) => s.autoModel);
  const ref = modelRef(selected, useModelPrefs());
  const key = effortKey(ref);
  const caps = useModelCaps(ref);
  const picked = usePreferencesStore((s) => s.reasoningEfforts[key]);
  if (auto || !caps || caps.efforts.length < 2) return null;
  const effort = picked && caps.efforts.includes(picked) ? picked : caps.defaultEffort;
  if (!effort) return null;

  const pick = (value: string) => {
    const next = {
      ...usePreferencesStore.getState().reasoningEfforts,
      [key]: value as Effort,
    };
    // Used at once; the saved value comes back through the prefs event.
    usePreferencesStore.setState({ reasoningEfforts: next });
    setReasoningEfforts(next).catch((e) =>
      toast.error("Could not save the reasoning effort", { description: String(e) }),
    );
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={`Reasoning effort: ${LABELS[effort]}`}
          aria-label={`Reasoning effort: ${LABELS[effort]}. Change it`}
          className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11.5px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground"
        >
          <HugeiconsIcon icon={BrainIcon} size={13} strokeWidth={1.75} className="shrink-0" />
          {labeled ? <span>Effort</span> : null}
          <span className={labeled ? "font-medium text-foreground" : "hidden @min-[36rem]/composer:inline"}>
            {LABELS[effort]}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="min-w-36"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          useChatStore.getState().focusInput();
        }}
      >
        <DropdownMenuLabel className="text-[11px] text-muted-foreground">
          Reasoning effort
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={effort} onValueChange={pick}>
          {caps.efforts.map((e) => (
            <DropdownMenuRadioItem key={e} value={e} className="text-[12px]">
              {LABELS[e]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
