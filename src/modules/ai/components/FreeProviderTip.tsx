import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import { useChatStore } from "../store/chatStore";
import { LinkButton } from "./PlanDraft";

const DONE_KEY = "maurf.ai.freeProviderTipDone";

const OTHER = {
  nvidia: { id: "openrouter", label: "OpenRouter" },
  openrouter: { id: "nvidia", label: "NVIDIA NIM" },
} as const;

const readDone = () => {
  try {
    return localStorage.getItem(DONE_KEY) === "1";
  } catch {
    return false;
  }
};

const markDone = () => {
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    // storage may fail in private mode
  }
};

/** With one of the two free providers connected, suggests the other once:
 *  gone for good when dismissed or when both are connected. */
export function FreeProviderTip() {
  const nvidia = useChatStore((s) => !!s.apiKeys.nvidia);
  const openrouter = useChatStore((s) => !!s.apiKeys.openrouter);
  const [done, setDone] = useState(readDone);
  if (done) return null;
  if (nvidia && openrouter) {
    markDone();
    return null;
  }
  if (nvidia === openrouter) return null;
  const other = OTHER[nvidia ? "nvidia" : "openrouter"];
  const dismiss = () => {
    markDone();
    setDone(true);
  };
  return (
    <div role="status" className="flex items-center gap-2 rounded-md border border-border/60 bg-card/50 px-2.5 py-1.5 text-[11.5px]">
      <ProviderLogo provider={other.id} size={14} className="shrink-0 rounded-[4px]" />
      <span className="min-w-0 flex-1 leading-snug text-muted-foreground">
        Add {other.label} too for more free models.
      </span>
      <LinkButton strong onClick={() => useChatStore.getState().openAiSettings(other.id)}>
        Add
      </LinkButton>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss tip"
        className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={2} />
      </button>
    </div>
  );
}
