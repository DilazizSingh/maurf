// Which models each connected key may use, as Rust's checks found
// (ai_providers/access.rs). Loaded at startup: must not import the AI SDK.
import { create } from "zustand";
import type { ProviderId } from "../config";

export type Access =
  | "free"
  | "paid"
  | "needs-credits"
  | "unavailable"
  | "checking";

/** `Report` in access.rs. A model it doesn't list counts as usable. */
export type AccessReport = {
  provider: ProviderId;
  fingerprint: string;
  account: "unknown" | "free" | "paid" | "no-credits" | "invalid";
  models: Record<string, Access>;
  checkedAt: number;
  running: boolean;
};

export type AccessReports = Partial<Record<ProviderId, AccessReport>>;

export const useAccessStore = create<{
  reports: AccessReports;
  /** The provider that last turned a model away for want of credits. */
  refused: ProviderId | null;
}>(() => ({ reports: {}, refused: null }));

/** The providers Rust checks; custom models are checked when tested. */
export const CHECKED_PROVIDERS: readonly ProviderId[] = [
  "nvidia",
  "openrouter",
  "google",
  "openai",
  "anthropic",
  "xai",
  "cerebras",
  "groq",
  "deepseek",
  "mistral",
];

const LOCAL: ReadonlySet<ProviderId> = new Set(["lmstudio", "mlx", "ollama"]);

export function accessOf(
  reports: AccessReports,
  provider: ProviderId,
  model: string,
): Access | undefined {
  return LOCAL.has(provider) ? "free" : reports[provider]?.models[model];
}

/** Hidden from the pickers and never chosen automatically. */
export const isLocked = (a: Access | undefined): boolean =>
  a === "needs-credits" || a === "unavailable";

/** The line under the pickers' usable models. */
export function lockedLine(locked: readonly (Access | undefined)[]): string {
  const n = locked.length;
  const what = locked.every((a) => a === "unavailable")
    ? n === 1
      ? "isn't available with your key"
      : "aren't available with your keys"
    : n === 1
      ? "needs a paid plan"
      : "need a paid plan";
  return `${n} more model${n === 1 ? "" : "s"} ${what}.`;
}
