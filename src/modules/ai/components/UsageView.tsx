import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { PROVIDERS, type ProviderId } from "@/modules/ai/config";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import { Delete02Icon, Download01Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  type Budget,
  type Bucket,
  costLabel,
  formatCost,
  formatTokens,
  type Group,
  onUsageRecorded,
  type Period,
  type Point,
  type Price,
  type PriceRow,
  type Scope,
  type Spend,
  type Summary,
  type UsageConfig,
  type UsageQuery,
  usageApi,
} from "../lib/usage";
import { useChatStore } from "../store/chatStore";

const DAY = 86_400_000;

type RangeKey = "today" | "7d" | "30d" | "month" | "90d" | "365d" | "custom";

const RANGES: [RangeKey, string][] = [
  ["today", "Today"],
  ["7d", "7 days"],
  ["30d", "30 days"],
  ["month", "This month"],
  ["90d", "90 days"],
  ["365d", "Year"],
  ["custom", "Custom"],
];

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const dateInput = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const parseDate = (text: string) => {
  const [y, m, d] = text.split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d).getTime() : null;
};

function rangeOf(key: RangeKey, custom: { from: string; to: string }): { from: number; to: number } {
  const today = startOfDay(new Date());
  const tomorrow = today + DAY;
  const back = (days: number) => ({ from: today - (days - 1) * DAY, to: tomorrow });
  switch (key) {
    case "today":
      return { from: today, to: tomorrow };
    case "7d":
      return back(7);
    case "30d":
      return back(30);
    case "month": {
      const now = new Date();
      return { from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(), to: tomorrow };
    }
    case "90d":
      return back(90);
    case "365d":
      return back(365);
    case "custom": {
      const from = parseDate(custom.from) ?? today;
      const to = (parseDate(custom.to) ?? today) + DAY;
      return { from: Math.min(from, to - DAY), to };
    }
  }
}

const autoBucket = (from: number, to: number): Bucket =>
  to - from <= 62 * DAY ? "day" : to - from <= 190 * DAY ? "week" : "month";

const basename = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

const MODE_LABEL: Record<string, string> = {
  agent: "Agent",
  ask: "Ask",
  plan: "Plan",
  subtask: "Specialist subtask",
  subagent: "Subagent",
  compare: "Compare",
  autocomplete: "Autocomplete",
  "commit-message": "Commit messages",
  "project-summary": "Project summaries",
  routing: "Auto model routing",
  judge: "AI judge",
};
const modeLabel = (mode: string) => MODE_LABEL[mode] ?? (mode || "Other");

const isProvider = (id: string): id is ProviderId => PROVIDERS.some((p) => p.id === id);
const providerLabel = (id: string) => PROVIDERS.find((p) => p.id === id)?.label ?? id;

/** Token usage and cost: totals, a chart over time, breakdowns, budgets and
 *  prices. Docked in the AI panel; nothing leaves this computer. */
export function UsageView() {
  const [range, setRange] = useState<RangeKey>("30d");
  const [custom, setCustom] = useState(() => ({
    from: dateInput(Date.now() - 29 * DAY),
    to: dateInput(Date.now()),
  }));
  const [bucket, setBucket] = useState<Bucket | null>(null);
  const [project, setProject] = useState<string>("");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [projects, setProjects] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [config, saveConfig] = useUsageConfig();

  const { from, to } = rangeOf(range, custom);
  const query: UsageQuery = useMemo(
    () => ({ from, to, project: project || null, bucket: bucket ?? autoBucket(from, to) }),
    [from, to, project, bucket],
  );

  // New requests show up as they are recorded, at most once a second.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onUsageRecorded(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setTick((n) => n + 1), 1000);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is a new recording
  useEffect(() => {
    let shown = true;
    usageApi.summary(query).then(
      (s) => {
        if (!shown) return;
        setSummary(s);
        setError(null);
        if (!query.project)
          setProjects(s.byProject.map((g) => g.key).filter(Boolean));
      },
      (e) => shown && setError(String(e)),
    );
    return () => {
      shown = false;
    };
  }, [query, tick]);

  const current = useChatStore.getState().live.getWorkspaceRoot();
  const projectOptions = [...new Set([current, ...projects].filter((p): p is string => !!p))];

  return (
    <div className="@container flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
      <div className="flex flex-col gap-2">
        <fieldset aria-label="Date range" className="flex flex-wrap gap-1">
          {RANGES.map(([key, label]) => (
            <Chip key={key} pressed={range === key} onClick={() => setRange(key)}>
              {label}
            </Chip>
          ))}
        </fieldset>
        {range === "custom" ? (
          <div className="flex flex-wrap items-end gap-2">
            <DateField label="From" value={custom.from} onChange={(from) => setCustom((c) => ({ ...c, from }))} />
            <DateField label="To" value={custom.to} onChange={(to) => setCustom((c) => ({ ...c, to }))} />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Select value={project || "all"} onValueChange={(v) => setProject(v === "all" ? "" : v)}>
            <SelectTrigger aria-label="Project" className="h-7 w-auto max-w-56 min-w-36 text-[11.5px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All projects</SelectItem>
              {projectOptions.map((p) => (
                <SelectItem key={p} value={p} title={p}>
                  {basename(p)}
                  {p === current ? " (open)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <fieldset aria-label="Group by" className="flex gap-1">
            {(["day", "week", "month"] as const).map((b) => (
              <Chip key={b} pressed={query.bucket === b} onClick={() => setBucket(b)}>
                {b === "day" ? "Daily" : b === "week" ? "Weekly" : "Monthly"}
              </Chip>
            ))}
          </fieldset>
          <span className="flex-1" />
          <Button
            size="xs"
            variant="outline"
            disabled={!summary?.totals.requests}
            onClick={() => void exportCsv(query)}
          >
            <HugeiconsIcon icon={Download01Icon} size={13} strokeWidth={1.75} />
            Export CSV
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-[11.5px] text-destructive">
          {error}
        </p>
      ) : null}

      {summary ? <Overview summary={summary} /> : null}

      {summary && summary.totals.requests === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-[12px] text-muted-foreground">
          No model requests in this range. Usage appears here as soon as the agent, Compare or
          autocomplete calls a model.
        </p>
      ) : null}

      {summary && summary.totals.requests > 0 ? (
        <>
          <Chart points={summary.series} bucket={query.bucket} />
          <Breakdowns summary={summary} />
          <TopTasks summary={summary} />
        </>
      ) : null}

      {config ? (
        <>
          <Budgets
            config={config}
            save={saveConfig}
            tick={tick}
            projects={projectOptions}
            providers={summary?.byProvider.map((g) => g.key) ?? []}
          />
          <Prices tick={tick} />
          <DataSettings config={config} save={saveConfig} onCleared={() => setTick((n) => n + 1)} />
        </>
      ) : null}
    </div>
  );
}

async function exportCsv(query: UsageQuery) {
  try {
    const path = await usageApi.exportCsv(query);
    toast.success("Usage exported", {
      description: path,
      action: { label: "Show file", onClick: () => void revealItemInDir(path).catch(() => {}) },
    });
  } catch (e) {
    toast.error("Could not export usage", { description: String(e) });
  }
}

function Chip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "h-6 cursor-pointer rounded-md px-2 text-[11.5px] outline-none transition-colors duration-[var(--dur-fast)] focus-visible:ring-2 focus-visible:ring-ring",
        pressed
          ? "bg-brand-strong/15 font-medium text-brand-strong"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[10.5px] text-muted-foreground">
        {label}
      </label>
      <Input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} className="h-7 w-36 text-[11.5px]" />
    </div>
  );
}

function Heading({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <h3 className="flex-1 text-[11px] font-medium tracking-tight text-muted-foreground">{children}</h3>
      {aside}
    </div>
  );
}

function Overview({ summary: { totals: t } }: { summary: Summary }) {
  const stats: [string, string, string?][] = [
    ["Cost", costLabel(t.cost, t.unpriced > 0 && t.cost === 0), t.unpriced > 0 && t.cost > 0 ? "plus unpriced requests" : undefined],
    ["Requests", t.requests.toLocaleString(), t.failed ? `${t.failed.toLocaleString()} failed or stopped` : undefined],
    ["Input tokens", formatTokens(t.input), t.cached ? `${formatTokens(t.cached)} read from cache` : undefined],
    ["Output tokens", formatTokens(t.output), t.reasoning ? `${formatTokens(t.reasoning)} reasoning` : undefined],
  ];
  return (
    <section className="flex flex-col gap-2">
      <dl className="grid grid-cols-2 gap-2 @min-[30rem]:grid-cols-4">
        {stats.map(([label, value, note]) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border/60 bg-card/60 px-3 py-2">
            <dt className="text-[10.5px] text-muted-foreground">{label}</dt>
            <dd className="truncate text-[15px] font-semibold tabular-nums tracking-tight">{value}</dd>
            {note ? <dd className="truncate text-[10.5px] text-muted-foreground">{note}</dd> : null}
          </div>
        ))}
      </dl>
      {t.unpriced > 0 || t.estimated > 0 ? (
        <p className="text-[10.5px] leading-relaxed text-muted-foreground">
          {t.unpriced > 0
            ? `${t.unpriced.toLocaleString()} request${t.unpriced === 1 ? " has" : "s have"} no known price and count as tokens only; set a price under Prices. `
            : ""}
          {t.estimated > 0
            ? `${t.estimated.toLocaleString()} request${t.estimated === 1 ? " was" : "s were"} counted by Maurf because the provider did not report usage.`
            : ""}
        </p>
      ) : null}
    </section>
  );
}

const LABEL_FORMAT: Record<Bucket, Intl.DateTimeFormatOptions> = {
  day: { month: "short", day: "numeric" },
  week: { month: "short", day: "numeric" },
  month: { month: "short", year: "numeric" },
};

function bucketLabel(key: string, bucket: Bucket) {
  const [y, m, d] = key.split("-").map(Number);
  const text = new Date(y, m - 1, d).toLocaleDateString(undefined, LABEL_FORMAT[bucket]);
  return bucket === "week" ? `Week of ${text}` : text;
}

/** Cost or tokens per day, week or month, drawn as plain SVG bars. */
function Chart({ points, bucket }: { points: Point[]; bucket: Bucket }) {
  const [metric, setMetric] = useState<"cost" | "tokens">("cost");
  const [hover, setHover] = useState<number | null>(null);
  const value = (p: Point) => (metric === "cost" ? p.cost : p.input + p.output);
  const max = Math.max(0, ...points.map(value));
  const show = (p: Point) => (metric === "cost" ? formatCost(p.cost) : `${formatTokens(p.input + p.output)} tokens`);
  const focus = hover !== null ? points[hover] : null;
  const width = Math.max(points.length, 1) * 10;
  const last = Math.max(points.length - 1, 0);
  const clamp = (i: number) => Math.min(last, Math.max(0, i));
  const readout = focus
    ? `${bucketLabel(focus.key, bucket)}: ${show(focus)} · ${focus.requests.toLocaleString()} request${focus.requests === 1 ? "" : "s"}`
    : `Peak ${metric === "cost" ? formatCost(max) : `${formatTokens(max)} tokens`}`;

  return (
    <section className="flex flex-col gap-2">
      <Heading
        aside={
          <fieldset aria-label="Chart shows" className="flex gap-1">
            <Chip pressed={metric === "cost"} onClick={() => setMetric("cost")}>
              Cost
            </Chip>
            <Chip pressed={metric === "tokens"} onClick={() => setMetric("tokens")}>
              Tokens
            </Chip>
          </fieldset>
        }
      >
        Over time
      </Heading>
      <p className="h-4 text-[11px] tabular-nums text-muted-foreground">{readout}</p>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Usage over time. Use the arrow keys to read each bar."
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={hover ?? last}
        aria-valuetext={readout}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(clamp(Math.floor(((e.clientX - r.left) / r.width) * points.length)));
        }}
        onMouseLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          const at = hover ?? last;
          const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[e.key];
          if (to === undefined) return;
          e.preventDefault();
          setHover(clamp(to));
        }}
        className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" className="block h-28 w-full" aria-hidden>
          <line x1="0" x2={width} y1="99.5" y2="99.5" className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          {points.map((p, i) => {
            const v = value(p);
            const h = v > 0 ? Math.max((v / max) * 96, 1.5) : 0;
            return (
              <rect
                key={p.key}
                x={i * 10 + 1.5}
                y={100 - h}
                width={7}
                height={h}
                className={cn(
                  "transition-colors duration-[var(--dur-fast)]",
                  hover === i ? "fill-brand-strong" : "fill-brand-strong/55",
                )}
              />
            );
          })}
        </svg>
      </div>
      <div className="flex justify-between text-[10px] tabular-nums text-muted-foreground">
        <span>{points[0] ? bucketLabel(points[0].key, bucket) : ""}</span>
        <span>{points.length > 1 ? bucketLabel(points[points.length - 1].key, bucket) : ""}</span>
      </div>
    </section>
  );
}

type By = "model" | "provider" | "project" | "mode";

function Breakdowns({ summary }: { summary: Summary }) {
  const [by, setBy] = useState<By>("model");
  const groups = { model: summary.byModel, provider: summary.byProvider, project: summary.byProject, mode: summary.byMode }[by];
  const top = Math.max(0, ...groups.map((g) => g.cost));
  const name = (g: Group) =>
    by === "model" ? g.key : by === "provider" ? providerLabel(g.key) : by === "project" ? (g.key ? basename(g.key) : "No project") : modeLabel(g.key);
  return (
    <section className="flex flex-col gap-2">
      <Heading
        aside={
          <fieldset aria-label="Break down by" className="flex gap-1">
            {(["model", "provider", "project", "mode"] as const).map((b) => (
              <Chip key={b} pressed={by === b} onClick={() => setBy(b)}>
                {b[0].toUpperCase() + b.slice(1)}
              </Chip>
            ))}
          </fieldset>
        }
      >
        Breakdown
      </Heading>
      <ol className="flex flex-col gap-1">
        {groups.map((g) => (
          <li key={`${g.provider}/${g.key}`} className="flex flex-col gap-1 rounded-md px-1 py-1">
            <div className="flex min-w-0 items-center gap-2 text-[12px]">
              {(by === "model" || by === "provider") && isProvider(g.provider) ? (
                <ProviderLogo provider={g.provider} size={14} className="rounded-[4px]" />
              ) : null}
              <span className="min-w-0 flex-1 truncate" title={by === "project" ? g.key : name(g)}>
                {name(g)}
              </span>
              <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                {g.requests.toLocaleString()} req · {formatTokens(g.input + g.output)} tok
              </span>
              <span className="w-24 shrink-0 text-right tabular-nums">{costLabel(g.cost, g.unpriced > 0)}</span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className="h-full rounded-full bg-brand-strong/60" style={{ width: `${top > 0 ? (g.cost / top) * 100 : 0}%` }} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function TopTasks({ summary }: { summary: Summary }) {
  const sessions = useChatStore((s) => s.sessions);
  const tasks = summary.topTasks.filter((t) => t.cost > 0 || t.unpriced > 0);
  if (!tasks.length) return null;
  const open = (id: string) => {
    const store = useChatStore.getState();
    store.switchSession(id);
    store.setAiView("chat");
  };
  return (
    <section className="flex flex-col gap-2">
      <Heading>Most expensive tasks</Heading>
      <ol className="flex flex-col gap-1">
        {tasks.map((t) => {
          const chat = sessions.find((s) => s.id === t.session);
          const label = chat?.title || `${modeLabel(t.mode)} task`;
          return (
            <li key={t.task}>
              <button
                type="button"
                disabled={!chat}
                onClick={() => chat && open(chat.id)}
                title={chat ? "Open this chat" : "The chat was deleted"}
                className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-[12px] outline-none enabled:cursor-pointer enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{label}</span>
                  <span className="truncate text-[10.5px] text-muted-foreground">
                    {new Date(t.started).toLocaleDateString()} · {t.project ? basename(t.project) : "No project"} ·{" "}
                    {t.models.split(",").join(", ")}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums">{costLabel(t.cost, t.unpriced > 0)}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// ---- budgets --------------------------------------------------------------------

function describeBudget(b: Budget) {
  const who =
    b.scope === "global" ? "All projects" : b.scope === "project" ? `Project ${basename(b.target)}` : providerLabel(b.target);
  return `${who}, ${b.period === "day" ? "daily" : "monthly"}`;
}

type SaveConfig = (next: UsageConfig) => Promise<boolean>;

/** One copy of the settings for every section, so one save never undoes another. */
function useUsageConfig() {
  const [config, setConfig] = useState<UsageConfig | null>(null);
  useEffect(() => {
    usageApi.settings().then(setConfig, () => {});
  }, []);
  const save = useCallback(async (next: UsageConfig) => {
    try {
      await usageApi.saveSettings(next);
      setConfig(next);
      return true;
    } catch (e) {
      toast.error("Could not save the usage settings", { description: String(e) });
      return false;
    }
  }, []);
  return [config, save] as const;
}

function Budgets({
  config,
  save,
  tick,
  projects,
  providers,
}: {
  config: UsageConfig;
  save: SaveConfig;
  tick: number;
  projects: string[];
  providers: string[];
}) {
  const [spend, setSpend] = useState<Spend | null>(null);
  const [adding, setAdding] = useState(false);
  const [alerts, setAlerts] = useState("");

  // biome-ignore lint/correctness/useExhaustiveDependencies: a saved budget or a recording changes it
  useEffect(() => {
    usageApi.spend(null).then(setSpend, () => {});
  }, [tick, config]);
  useEffect(() => {
    setAlerts(config.alerts.join(", "));
  }, [config]);

  const spentOf = (id: string) => spend?.budgets.find((b) => b.budget.id === id)?.spent ?? 0;
  const saveAlerts = () => {
    const list = alerts
      .split(/[,\s]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
    if (list.join(",") !== config.alerts.join(",")) void save({ ...config, alerts: list });
  };
  const alertsId = `usage-alerts`;

  return (
    <section className="flex flex-col gap-2">
      <Heading
        aside={
          adding ? null : (
            <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
              Add budget
            </Button>
          )
        }
      >
        Budgets
      </Heading>
      {config.budgets.length === 0 && !adding ? (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Set a daily or monthly limit for all projects, one project or one provider. You hear about it at the
          thresholds below; a hard stop also pauses new requests at the limit.
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {config.budgets.map((b) => {
          const spent = spentOf(b.id);
          const share = Math.min(1, spent / b.limit);
          return (
            <li key={b.id} className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card/60 px-3 py-2">
              <div className="flex items-center gap-2 text-[12px]">
                <span className="min-w-0 flex-1 truncate" title={b.target || undefined}>
                  {describeBudget(b)}
                </span>
                <span className="shrink-0 tabular-nums">
                  {formatCost(spent)} <span className="text-muted-foreground">of {formatCost(b.limit)}</span>
                </span>
                <button
                  type="button"
                  aria-label={`Delete budget: ${describeBudget(b)}`}
                  onClick={() => void save({ ...config, budgets: config.budgets.filter((x) => x.id !== b.id) })}
                  className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <HugeiconsIcon icon={Delete02Icon} size={12} strokeWidth={1.75} />
                </button>
              </div>
              <div
                className="h-1 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label={`${describeBudget(b)} spent`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(share * 100)}
              >
                <div
                  className={cn("h-full rounded-full", share >= 1 ? "bg-destructive" : share >= 0.8 ? "bg-amber-500" : "bg-brand-strong/70")}
                  style={{ width: `${share * 100}%` }}
                />
              </div>
              <HardStop
                checked={b.hardStop}
                onChange={(hardStop) =>
                  void save({ ...config, budgets: config.budgets.map((x) => (x.id === b.id ? { ...x, hardStop } : x)) })
                }
              />
            </li>
          );
        })}
      </ul>
      {adding ? (
        <BudgetForm
          projects={projects}
          providers={providers}
          onCancel={() => setAdding(false)}
          onAdd={async (b) => {
            if (await save({ ...config, budgets: [...config.budgets, b] })) setAdding(false);
          }}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <label htmlFor={alertsId} className="flex-1 text-[11px] text-muted-foreground">
          Alert at these percentages of a limit
        </label>
        <Input
          id={alertsId}
          value={alerts}
          onChange={(e) => setAlerts(e.target.value)}
          onBlur={saveAlerts}
          onKeyDown={(e) => e.key === "Enter" && saveAlerts()}
          placeholder="50, 80, 100"
          inputMode="numeric"
          className="h-7 w-32 text-[11.5px] tabular-nums"
        />
      </div>
    </section>
  );
}

function HardStop({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
      <label htmlFor={id}>Hard stop: pause new requests at the limit</label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function BudgetForm({
  projects,
  providers,
  onAdd,
  onCancel,
}: {
  projects: string[];
  providers: string[];
  onAdd: (b: Budget) => void;
  onCancel: () => void;
}) {
  const [scope, setScope] = useState<Scope>("global");
  const [target, setTarget] = useState("");
  const [period, setPeriod] = useState<Period>("day");
  const [limit, setLimit] = useState("");
  const [hardStop, setHardStop] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const limitId = useId();
  const providerIds = [...new Set([...providers, ...PROVIDERS.map((p) => p.id)])];
  const targets = scope === "project" ? projects : scope === "provider" ? providerIds : [];

  const add = () => {
    const amount = Number(limit.replace(/^\$/, ""));
    if (!(amount > 0)) return setProblem("Enter a limit in dollars, above zero.");
    if (scope !== "global" && !target) return setProblem(scope === "project" ? "Pick a project." : "Pick a provider.");
    onAdd({ id: crypto.randomUUID(), scope, target: scope === "global" ? "" : target, period, limit: amount, hardStop });
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
      <div className="grid grid-cols-2 gap-2">
        <Select
          value={scope}
          onValueChange={(v) => {
            setScope(v as Scope);
            setTarget("");
          }}
        >
          <SelectTrigger aria-label="Applies to" className="h-7 text-[11.5px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="global">All projects</SelectItem>
            <SelectItem value="project">One project</SelectItem>
            <SelectItem value="provider">One provider</SelectItem>
          </SelectContent>
        </Select>
        <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
          <SelectTrigger aria-label="Period" className="h-7 text-[11.5px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="day">Per day</SelectItem>
            <SelectItem value="month">Per month</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {scope !== "global" ? (
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger aria-label={scope === "project" ? "Project" : "Provider"} className="h-7 text-[11.5px]">
            <SelectValue placeholder={scope === "project" ? "Choose a project" : "Choose a provider"} />
          </SelectTrigger>
          <SelectContent>
            {targets.map((t) => (
              <SelectItem key={t} value={t} title={t}>
                {scope === "project" ? basename(t) : providerLabel(t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <div className="flex items-center gap-2">
        <label htmlFor={limitId} className="flex-1 text-[11px] text-muted-foreground">
          Limit in dollars
        </label>
        <Input
          id={limitId}
          value={limit}
          onChange={(e) => {
            setLimit(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="5.00"
          inputMode="decimal"
          className="h-7 w-28 text-[11.5px] tabular-nums"
        />
      </div>
      <HardStop checked={hardStop} onChange={setHardStop} />
      {problem ? (
        <p role="alert" className="text-[11px] text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" onClick={add}>
          Add budget
        </Button>
      </div>
    </div>
  );
}

// ---- prices ---------------------------------------------------------------------

const SOURCE_LABEL: Record<NonNullable<PriceRow["source"]>, string> = {
  user: "Yours",
  provider: "Published",
  "built-in": "Built in",
  local: "Local, free",
};

function Prices({ tick }: { tick: number }) {
  const [rows, setRows] = useState<PriceRow[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [version, setVersion] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on a recording or a change
  useEffect(() => {
    usageApi.prices().then(setRows, () => {});
  }, [tick, version]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const n = await usageApi.refreshPrices();
      toast.success("Prices updated", { description: `OpenRouter published prices for ${n.toLocaleString()} models.` });
      setVersion((v) => v + 1);
    } catch (e) {
      toast.error("Could not update prices from OpenRouter", { description: String(e) });
    } finally {
      setRefreshing(false);
    }
  };

  const set = async (row: PriceRow, price: Price | null) => {
    try {
      await usageApi.setPrice(row.provider, row.model, price);
      setEditing(null);
      setVersion((v) => v + 1);
    } catch (e) {
      toast.error("Could not save the price", { description: String(e) });
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <Heading
        aside={
          <Button size="xs" variant="outline" disabled={refreshing} onClick={() => void refresh()}>
            <HugeiconsIcon icon={RefreshIcon} size={13} strokeWidth={1.75} />
            {refreshing ? "Updating…" : "Update from OpenRouter"}
          </Button>
        }
      >
        Prices
      </Heading>
      <p className="text-[10.5px] leading-relaxed text-muted-foreground">
        Dollars per million tokens. Your own price wins, then the price the provider publishes, then Maurf's built-in one. Models on your own
        machines are free. A model without a price shows tokens only.
      </p>
      {rows?.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">Models appear here once you use them.</p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {rows?.map((r) => {
          const key = `${r.provider}/${r.model}`;
          return (
            <li key={key} className="flex flex-col gap-1.5 rounded-md px-1 py-1">
              <div className="flex min-w-0 items-center gap-2 text-[12px]">
                {isProvider(r.provider) ? (
                  <ProviderLogo provider={r.provider} size={14} className="rounded-[4px]" />
                ) : null}
                <span className="min-w-0 flex-1 truncate" title={`${providerLabel(r.provider)}: ${r.model}`}>
                  {r.model}
                </span>
                <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                  {r.price
                    ? `${formatCost(r.price.input)} in · ${formatCost(r.price.output)} out${r.price.cached != null ? ` · ${formatCost(r.price.cached)} cached` : ""}`
                    : "Price unknown"}
                </span>
                {r.source ? (
                  <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">{SOURCE_LABEL[r.source]}</span>
                ) : null}
                <button
                  type="button"
                  onClick={() => setEditing(editing === key ? null : key)}
                  aria-expanded={editing === key}
                  className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-brand-strong outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {editing === key ? "Close" : "Set price"}
                </button>
              </div>
              {editing === key ? <PriceForm row={r} onSave={(p) => void set(r, p)} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PriceForm({ row, onSave }: { row: PriceRow; onSave: (price: Price | null) => void }) {
  const [input, setInput] = useState(row.price ? String(row.price.input) : "");
  const [output, setOutput] = useState(row.price ? String(row.price.output) : "");
  const [cached, setCached] = useState(row.price?.cached != null ? String(row.price.cached) : "");
  const [problem, setProblem] = useState<string | null>(null);
  const save = () => {
    const n = (s: string) => (s.trim() === "" ? null : Number(s.replace(/^\$/, "")));
    const [i, o, c] = [n(input), n(output), n(cached)];
    const bad = (v: number | null) => v === null || !Number.isFinite(v) || v < 0;
    if (bad(i) || bad(o) || (c !== null && bad(c))) return setProblem("Enter dollars per million tokens, 0 or more.");
    onSave({ input: i as number, output: o as number, cached: c });
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2">
      <div className="grid grid-cols-3 gap-2">
        <PriceField label="Input" value={input} onChange={setInput} />
        <PriceField label="Output" value={output} onChange={setOutput} />
        <PriceField label="Cached input" value={cached} onChange={setCached} placeholder="As input" />
      </div>
      {problem ? (
        <p role="alert" className="text-[11px] text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-1">
        {row.source === "user" ? (
          <Button size="xs" variant="ghost" onClick={() => onSave(null)}>
            Remove my price
          </Button>
        ) : null}
        <Button size="xs" onClick={save}>
          Save price
        </Button>
      </div>
    </div>
  );
}

function PriceField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-[10.5px] text-muted-foreground">
        {label}
      </label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        placeholder={placeholder ?? "0.00"}
        className="h-7 text-[11.5px] tabular-nums"
      />
    </div>
  );
}

// ---- data -----------------------------------------------------------------------

const RETENTION: [number, string][] = [
  [30, "30 days"],
  [90, "90 days"],
  [180, "6 months"],
  [365, "1 year"],
  [730, "2 years"],
  [0, "Forever"],
];

function DataSettings({ config, save, onCleared }: { config: UsageConfig; save: SaveConfig; onCleared: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const clear = async () => {
    setConfirming(false);
    try {
      await usageApi.clear();
      toast.success("Usage data cleared");
      onCleared();
    } catch (e) {
      toast.error("Could not clear usage data", { description: String(e) });
    }
  };
  return (
    <section className="flex flex-col gap-2 pb-2">
      <Heading>Data</Heading>
      <div className="flex items-center gap-2">
        <span className="flex-1 text-[11px] text-muted-foreground">Keep usage records for</span>
        <Select
          value={String(config.retentionDays)}
          onValueChange={(v) => void save({ ...config, retentionDays: Number(v) })}
        >
          <SelectTrigger aria-label="Keep usage records for" className="h-7 w-32 text-[11.5px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RETENTION.map(([days, label]) => (
              <SelectItem key={days} value={String(days)}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-[10.5px] leading-relaxed text-muted-foreground">
        Kept on this computer: provider, model, project folder, mode, token counts, time and cost of each request.
        Never prompts, replies or keys.
      </p>
      {confirming ? (
        <div role="alert" className="flex flex-col gap-2 rounded-lg border border-destructive/40 px-3 py-2">
          <p className="text-[11.5px]">Delete every usage record? Budgets, alert settings and prices stay.</p>
          <div className="flex justify-end gap-1">
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button size="xs" variant="destructive" onClick={() => void clear()}>
              Delete usage records
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button size="xs" variant="outline" onClick={() => setConfirming(true)}>
            Clear usage data
          </Button>
        </div>
      )}
    </section>
  );
}
