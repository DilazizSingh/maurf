// Token usage, cost and budgets: the app side of src-tauri/src/modules/usage.rs.
// Rust records every model request and prices it; this file only reads it out.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LanguageModelUsage } from "ai";
import { toast } from "sonner";

/** Who a request is for (`Tag` in usage.rs), sent in `providerOptions.maurf.usage`. */
export type UsageTag = {
  project?: string;
  mode?: string;
  task?: string;
  session?: string;
  /** The user let this task go past a hard budget limit. */
  override?: boolean;
};

/** What a reply used, summed over its steps (the message's `usage` metadata). */
export type MessageUsage = {
  input: number;
  output: number;
  cached: number;
  reasoning: number;
  /** Dollars, over the steps whose price is known. */
  cost: number;
  /** Some step's price is unknown. */
  unpriced: boolean;
  /** Some step's counts are Maurf's estimate, not the provider's. */
  estimated: boolean;
};

/** Rust's summary on a step's finish part: null cost when the price is unknown. */
export type StepCost = { cost: number | null; estimated: boolean };

export function stepCost(providerMetadata: unknown): StepCost | null {
  const u = (providerMetadata as { maurf?: { usage?: { cost?: unknown; estimated?: unknown } } } | undefined)
    ?.maurf?.usage;
  if (!u) return null;
  return { cost: typeof u.cost === "number" ? u.cost : null, estimated: u.estimated === true };
}

export function addStep(
  prev: MessageUsage | undefined,
  usage: LanguageModelUsage | undefined,
  providerMetadata: unknown,
): MessageUsage {
  const step = stepCost(providerMetadata);
  const p = prev ?? { input: 0, output: 0, cached: 0, reasoning: 0, cost: 0, unpriced: false, estimated: false };
  return {
    input: p.input + (usage?.inputTokens ?? 0),
    output: p.output + (usage?.outputTokens ?? 0),
    cached: p.cached + (usage?.inputTokenDetails?.cacheReadTokens ?? 0),
    reasoning: p.reasoning + (usage?.outputTokenDetails?.reasoningTokens ?? 0),
    cost: p.cost + (step?.cost ?? 0),
    unpriced: p.unpriced || !step || step.cost === null,
    estimated: p.estimated || !!step?.estimated,
  };
}

export function usageOf(metadata: unknown): MessageUsage | undefined {
  const u = (metadata as { usage?: MessageUsage } | undefined)?.usage;
  return u && typeof u.input === "number" ? u : undefined;
}

export function formatCost(dollars: number): string {
  if (dollars === 0) return "$0";
  if (dollars < 0.0001) return "<$0.0001";
  return `$${dollars.toFixed(dollars < 0.01 ? 4 : dollars < 1 ? 3 : 2)}`;
}

export const formatTokens = (n: number): string =>
  n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(2)}M`;

/** "$0.0042", "$0.0042 + price unknown" or "price unknown". */
export function costLabel(cost: number, unpriced: boolean): string {
  if (!unpriced) return formatCost(cost);
  return cost > 0 ? `${formatCost(cost)} + price unknown` : "price unknown";
}

// ---- Rust commands -------------------------------------------------------------

export type Scope = "global" | "project" | "provider";
export type Period = "day" | "month";
export type Bucket = "day" | "week" | "month";

export type Budget = {
  id: string;
  scope: Scope;
  /** Project folder or provider id; empty for global. */
  target: string;
  period: Period;
  limit: number;
  hardStop: boolean;
};

export type UsageConfig = { retentionDays: number; alerts: number[]; budgets: Budget[] };

export type Totals = {
  requests: number;
  failed: number;
  estimated: number;
  unpriced: number;
  input: number;
  output: number;
  cached: number;
  reasoning: number;
  cost: number;
};

export type Point = { key: string; requests: number; input: number; output: number; cached: number; cost: number };

export type Group = {
  key: string;
  provider: string;
  requests: number;
  failed: number;
  input: number;
  output: number;
  cached: number;
  reasoning: number;
  cost: number;
  unpriced: number;
};

export type TaskCost = {
  task: string;
  session: string;
  project: string;
  mode: string;
  models: string;
  requests: number;
  input: number;
  output: number;
  cost: number;
  unpriced: number;
  started: number;
  ended: number;
};

export type Summary = {
  totals: Totals;
  series: Point[];
  byModel: Group[];
  byProvider: Group[];
  byProject: Group[];
  byMode: Group[];
  topTasks: TaskCost[];
};

export type UsageQuery = { from: number; to: number; project?: string | null; bucket: Bucket };

export type Spend = {
  today: number;
  month: number;
  unpricedToday: number;
  budgets: { budget: Budget; spent: number }[];
};

export type Price = { input: number; output: number; cached?: number | null };

export type PriceRow = {
  provider: string;
  model: string;
  price: Price | null;
  source: "user" | "provider" | "built-in" | "local" | null;
  requests: number;
};

export const usageApi = {
  summary: (query: UsageQuery) => invoke<Summary>("usage_summary", { query }),
  spend: (project: string | null) => invoke<Spend>("usage_spend", { project }),
  settings: () => invoke<UsageConfig>("usage_settings"),
  saveSettings: (config: UsageConfig) => invoke<void>("usage_settings_save", { config }),
  prices: () => invoke<PriceRow[]>("usage_prices"),
  setPrice: (provider: string, model: string, price: Price | null) =>
    invoke<void>("usage_price_set", { provider, model, price }),
  refreshPrices: () => invoke<number>("usage_prices_refresh"),
  exportCsv: (query: UsageQuery) => invoke<string>("usage_export", { query }),
  clear: () => invoke<void>("usage_clear"),
};

/** Calls `fn` after each recorded request (Rust's `usage:recorded`). */
export function onUsageRecorded(fn: () => void): () => void {
  const off = listen("usage:recorded", fn);
  return () => void off.then((unlisten) => unlisten());
}

let watching = false;

/** Budget thresholds as in-app notifications that never block. */
export function watchUsageAlerts(): void {
  if (watching) return;
  watching = true;
  void listen<{ percent: number; message: string; budget: Budget }>("usage:alert", ({ payload }) => {
    const over = payload.percent >= 100;
    const notify = over ? toast.error : toast.warning;
    notify(over ? "Budget limit reached" : `Budget ${payload.percent}% used`, {
      description: payload.message,
      action: {
        label: "Open usage",
        onClick: () =>
          void import("../store/chatStore").then(({ useChatStore }) => useChatStore.getState().openUsage()),
      },
    });
  });
}
