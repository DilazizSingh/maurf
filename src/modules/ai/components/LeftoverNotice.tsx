import { useState } from "react";
import { toast } from "sonner";
import { gigabytes, native } from "../lib/native";
import { useBoardStore } from "../store/boardStore";
import { LinkButton } from "./PlanDraft";

const projectName = (root: string | null) => root?.split("/").filter(Boolean).pop();

/** Agent copies an earlier run of the app left behind, with the offer to remove them. */
export function LeftoverNotice() {
  const leftovers = useBoardStore((s) => s.leftovers);
  const [busy, setBusy] = useState(false);
  if (leftovers.length === 0) return null;
  const n = leftovers.length;
  const size = gigabytes(leftovers.reduce((sum, l) => sum + l.bytes, 0));
  const projects = [...new Set(leftovers.flatMap((l) => projectName(l.root) ?? []))];
  const crashed = leftovers.some((l) => l.why === "crash");
  const settle = async (keep: boolean) => {
    setBusy(true);
    try {
      await native.workspaceSettleLeftovers(leftovers.map((l) => l.id), keep);
      useBoardStore.setState({ leftovers: [] });
    } catch (e) {
      toast.error("Clean-up was not complete", { description: String(e) });
      const left = await native.workspaceLeftovers().catch(() => leftovers);
      useBoardStore.setState({ leftovers: left });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" className="rounded-md border border-border/60 bg-card/50 px-2.5 py-2 text-[11.5px]">
      <p className="font-medium text-foreground">
        {n} agent {n === 1 ? "copy was" : "copies were"} left behind ({size})
      </p>
      <p className="mt-0.5 leading-snug text-muted-foreground">
        {crashed ? "Maurf ended while agents worked" : "Their plans are gone"}
        {projects.length ? ` on ${projects.join(", ")}` : ""}. Removing them deletes the agents’ unfinished work and their
        maurf/agent branches. Your project is not touched.
      </p>
      <div className="mt-1.5 flex justify-end gap-1">
        <LinkButton disabled={busy} onClick={() => void settle(true)}>
          Keep
        </LinkButton>
        <LinkButton strong disabled={busy} onClick={() => void settle(false)}>
          Remove
        </LinkButton>
      </div>
    </div>
  );
}
