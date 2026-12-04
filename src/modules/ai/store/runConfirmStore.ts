import { create } from "zustand";
import type { ProjectCommands } from "../lib/native";

export type RunConfirm = {
  kind: "app" | "tests";
  candidates: ProjectCommands["run"];
  cwd: string | null;
  respond: (command: string | null) => void;
};

/** Tool calls waiting on the user to confirm, edit or skip a command. */
export const useRunConfirmStore = create<{
  pending: Record<string, RunConfirm>;
}>(() => ({ pending: {} }));

/**
 * Shows `candidates` in the tool call's chat card and resolves with the
 * command the user ran (possibly edited), or null if they skipped it or the
 * chat was stopped.
 */
export function requestRunConfirm(
  id: string,
  request: Omit<RunConfirm, "respond">,
  signal?: AbortSignal,
): Promise<string | null> {
  return new Promise((resolve) => {
    const respond = (command: string | null) => {
      signal?.removeEventListener("abort", onAbort);
      useRunConfirmStore.setState((s) => {
        const { [id]: _done, ...pending } = s.pending;
        return { pending };
      });
      resolve(command?.trim() ? command.trim() : null);
    };
    const onAbort = () => respond(null);
    if (signal?.aborted) return respond(null);
    signal?.addEventListener("abort", onAbort, { once: true });
    useRunConfirmStore.setState((s) => ({
      pending: { ...s.pending, [id]: { ...request, respond } },
    }));
  });
}
