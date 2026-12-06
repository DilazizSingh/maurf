import { BrainIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { decide, MEMORY_KIND_LABEL, type MemorySuggestion, useMemoryDecisions } from "../lib/memory";
import { useChatStore } from "../store/chatStore";
import { SmallButton } from "./HistoryView";

const WORDS = {
  add: { ask: "Save to project memory?", yes: "Save", done: "Saved to project memory", no: "Not saved" },
  update: { ask: "Update project memory?", yes: "Update", done: "Project memory updated", no: "Not updated" },
  delete: { ask: "Delete from project memory?", yes: "Delete", done: "Deleted from project memory", no: "Kept in project memory" },
  clear: { ask: "Clear project memory?", yes: "Clear", done: "Project memory cleared", no: "Kept in project memory" },
};

/** A memory change the agent proposes; nothing is written until the user accepts. */
export function MemoryCard({
  toolCallId,
  suggestion,
}: {
  toolCallId: string;
  suggestion: MemorySuggestion;
}) {
  const decided = useMemoryDecisions((s) => s[toolCallId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = decided ?? suggestion.status;
  const words = WORDS[suggestion.change.op];

  const answer = async (accept: boolean) => {
    const sessionId = useChatStore.getState().activeSessionId;
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    try {
      await decide(sessionId, toolCallId, suggestion, accept);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (status !== "suggested") {
    return (
      <div className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-muted-foreground">
        <HugeiconsIcon icon={BrainIcon} size={13} strokeWidth={1.75} className="shrink-0" />
        <span className="shrink-0">{status === "saved" ? words.done : words.no}</span>
        <span className="min-w-0 flex-1 truncate text-foreground">{suggestion.title}</span>
        {status === "saved" ? (
          <SmallButton onClick={() => useChatStore.getState().openMemory()}>View</SmallButton>
        ) : null}
      </div>
    );
  }

  return (
    <section
      aria-label={words.ask}
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5"
    >
      <div className="flex items-center gap-2">
        <HugeiconsIcon icon={BrainIcon} size={13} strokeWidth={1.75} className="shrink-0 text-brand-strong" />
        <span className="text-[12px] font-medium text-foreground">{words.ask}</span>
        {suggestion.kind ? (
          <span className="ml-auto text-[10.5px] text-muted-foreground">{MEMORY_KIND_LABEL[suggestion.kind]}</span>
        ) : null}
      </div>
      <p className="text-[12px] font-medium text-foreground wrap-break-word">{suggestion.title}</p>
      {suggestion.text ? (
        <p className="max-h-40 overflow-y-auto text-[12px] leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-break-word">
          {suggestion.text}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[11px] text-destructive first-letter:uppercase">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(false)} className="h-7 text-[11px]">
          Dismiss
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void answer(true)} className="h-7 text-[11px]">
          {words.yes}
        </Button>
      </div>
    </section>
  );
}
