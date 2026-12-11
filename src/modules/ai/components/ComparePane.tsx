import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { LinkedText } from "@/modules/settings/LinkedText";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { type ComparePrefs, setCompare } from "@/modules/settings/store";
import { ProviderLogo } from "@/settings/components/ProviderLogo";
import {
  Add01Icon,
  ArrowDown01Icon,
  Cancel01Icon,
  ChampionIcon,
  RankingIcon,
  StarIcon,
  StopCircleIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useModelGroups, useModelPrefs } from "../hooks/useModelOptions";
import {
  chosenModels,
  judgeAnswers,
  MAX_COMPARED,
  pickBest,
  rate,
  runComparison,
  stopAll,
  stopColumn,
  takeAnswer,
} from "../lib/compare";
import {
  choiceOf,
  describeModel,
  type ModelGroup,
  type ModelPrefs,
  readRecentKeys,
  selectedOptionKey,
} from "../lib/modelOptions";
import { useChatStore } from "../store/chatStore";
import { type CompareColumn, isRunning, useCompareStore } from "../store/compareStore";
import { AiMessageResponse } from "./AiChat";
import { formatTokens } from "./AiMiniWindow";
import { ModelPicker } from "./ModelSelector";
import { formatCost, formatTime } from "./ScoreboardView";

const iconBtn =
  "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40";
const chip =
  "flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 text-[11.5px] outline-none transition-colors duration-[var(--dur-fast)] hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

function save(change: Partial<ComparePrefs>) {
  const next = { ...usePreferencesStore.getState().compare, ...change };
  // Used at once; the saved value comes back through the prefs event.
  usePreferencesStore.setState({ compare: next });
  setCompare(next).catch((e) =>
    toast.error("Could not save the models to compare", { description: String(e) }),
  );
}

const describe = (key: string, prefs: ModelPrefs) => {
  const choice = choiceOf(key, prefs);
  return describeModel(choice.modelId, choice.prefs);
};

/** Several models answer one prompt side by side. A tab of the editor area. */
export function ComparePane() {
  const groups = useModelGroups();
  const count = useCompareStore((s) => s.run?.columns.length ?? 0);
  const runId = useCompareStore((s) => s.run?.id);

  if (groups.length === 0)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="max-w-xs text-[12.5px] text-muted-foreground">
          Connect at least two models to compare their answers.
        </p>
        <Button size="xs" onClick={() => useChatStore.getState().openAiSettings()}>
          Add models
        </Button>
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto text-[12.5px]">
      <Prompt groups={groups} />
      <Verdict />
      {count > 0 ? (
        <div className="min-h-80 flex-1 overflow-x-auto">
          <div
            className="grid h-full divide-x divide-border"
            style={{ gridTemplateColumns: `repeat(${count}, minmax(17rem, 1fr))` }}
          >
            {Array.from({ length: count }, (_, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a column is its position
              <Column key={`${runId}-${at}`} at={at} />
            ))}
          </div>
        </div>
      ) : (
        <p className="m-auto max-w-sm px-6 py-10 text-center text-[12.5px] leading-relaxed text-muted-foreground">
          Every model gets the same prompt, the current chat and the same project context. They
          only answer: no file edits, no commands.
        </p>
      )}
    </div>
  );
}

function Prompt({ groups }: { groups: ModelGroup[] }) {
  const prefs = useModelPrefs();
  const draft = useCompareStore((s) => s.draft);
  const running = useCompareStore((s) => isRunning(s.run));
  const saved = usePreferencesStore((s) => s.compare.models);
  const selected = useChatStore((s) => s.selectedModelId);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);

  const models = chosenModels(saved, [selectedOptionKey(selected, prefs), ...readRecentKeys()], groups);
  const setModels = (next: string[]) => save({ models: [...new Set(next)] });
  const empty = !draft.text.trim() && draft.names.length === 0;
  const missing = models.length < 2 ? "Pick at least two models" : empty ? "Write a prompt" : null;
  const run = () => {
    if (!missing && !running) void runComparison(models);
  };

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5">
      <textarea
        ref={input}
        value={draft.text}
        rows={2}
        aria-label="Prompt for every model"
        placeholder="Ask every model the same question"
        onChange={(e) => useCompareStore.setState({ draft: { ...draft, text: e.target.value } })}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          run();
        }}
        className="field-sizing-content max-h-40 min-h-14 w-full resize-none rounded-md border border-border bg-background px-2.5 py-2 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
      />
      {draft.names.length > 0 ? (
        <div className="flex items-center gap-1 text-[11.5px] text-muted-foreground">
          <span className="min-w-0 truncate" title={draft.names.join(", ")}>
            Attached: {draft.names.join(", ")}
          </span>
          <button
            type="button"
            aria-label="Remove the attachments"
            title="Remove the attachments"
            onClick={() =>
              useCompareStore.setState({ draft: { ...draft, attached: "", images: [], names: [] } })
            }
            className={iconBtn}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={2} />
          </button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {models.map((key) => {
          const model = describe(key, prefs);
          return (
            <span key={key} className="flex min-w-0 items-center">
              <ModelPicker
                align="start"
                selectedKey={key}
                onPick={(o) => setModels(models.map((k) => (k === key ? o.key : k)))}
                trigger={
                  <button
                    type="button"
                    disabled={running}
                    title={`Change ${model.label}`}
                    className={cn(chip, "max-w-48 rounded-r-none border-r-0")}
                  >
                    <ProviderLogo provider={model.provider} size={14} className="rounded-[4px]" />
                    <span className="truncate">{model.label}</span>
                  </button>
                }
              />
              <button
                type="button"
                disabled={running}
                aria-label={`Remove ${model.label}`}
                title={`Remove ${model.label}`}
                onClick={() => setModels(models.filter((k) => k !== key))}
                className={cn(chip, "rounded-l-none px-1.5 text-muted-foreground hover:text-foreground")}
              >
                <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={2} />
              </button>
            </span>
          );
        })}
        {models.length < MAX_COMPARED ? (
          <ModelPicker
            align="start"
            selectedKey={null}
            onPick={(o) => setModels([...models, o.key])}
            trigger={
              <button
                type="button"
                disabled={running}
                className={cn(chip, "border-dashed text-muted-foreground hover:text-foreground")}
              >
                <HugeiconsIcon icon={Add01Icon} size={12} strokeWidth={2} />
                Add model
              </button>
            }
          />
        ) : null}
        <span className="flex-1" />
        {running ? (
          <Button size="xs" variant="outline" onClick={stopAll}>
            <HugeiconsIcon icon={StopCircleIcon} size={14} strokeWidth={1.75} />
            Stop all
          </Button>
        ) : (
          <Button size="xs" disabled={!!missing} title={missing ?? "Compare (Enter)"} onClick={run}>
            {models.length < 2 ? "Compare" : `Compare ${models.length} models`}
          </Button>
        )}
      </div>
      <JudgeSetting />
    </div>
  );
}

function JudgeSetting() {
  const prefs = useModelPrefs();
  const { judge, judgeModel } = usePreferencesStore((s) => s.compare);
  const model = judgeModel ? describe(judgeModel, prefs) : null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[11.5px]">
      <Switch
        id="compare-judge"
        checked={judge}
        onCheckedChange={(on) => save({ judge: on })}
      />
      <label htmlFor="compare-judge" className="cursor-pointer font-medium">
        AI judge
      </label>
      {judge ? (
        <ModelPicker
          align="start"
          selectedKey={judgeModel}
          onPick={(o) => save({ judgeModel: o.key })}
          trigger={
            <button
              type="button"
              aria-label={model ? `Judge: ${model.label}. Change model` : "Pick the judge"}
              className={cn(chip, "max-w-48", !model && "border-brand-strong text-brand-strong")}
            >
              {model ? (
                <ProviderLogo provider={model.provider} size={14} className="rounded-[4px]" />
              ) : null}
              <span className="truncate">{model?.label ?? "Pick the judge"}</span>
              <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={2} className="opacity-70" />
            </button>
          }
        />
      ) : null}
      <span className="min-w-40 flex-1 text-muted-foreground">
        {judge
          ? "Uses extra tokens: it reads the prompt and every answer after each comparison."
          : "Off. A model you pick can score the answers, which uses extra tokens."}
      </span>
      <Button size="xs" variant="ghost" onClick={() => useChatStore.getState().openScores()}>
        <HugeiconsIcon icon={RankingIcon} size={14} strokeWidth={1.75} />
        Scoreboard
      </Button>
    </div>
  );
}

/** What the judge said, and what was cut to fit every model. */
function Verdict() {
  const verdict = useCompareStore((s) => s.run?.judge);
  const notice = useCompareStore((s) => s.run?.notice);
  const best = useCompareStore((s) =>
    s.run?.judge?.state === "done" ? s.run.columns[s.run.judge.best].model.label : null,
  );
  const judgeable = useCompareStore(
    (s) =>
      !isRunning(s.run) && (s.run?.columns.filter((c) => c.state === "done").length ?? 0) > 1,
  );
  const ready = usePreferencesStore((s) => s.compare.judge && !!s.compare.judgeModel);
  const ask = ready && judgeable && verdict?.state !== "running" && verdict?.state !== "done";
  if (!verdict && !notice && !ask) return null;
  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border px-3 py-2 text-[12px]">
      {notice ? (
        <p className="text-[11.5px] text-muted-foreground">
          To fit the smallest context window, every model got less: {notice}.
        </p>
      ) : null}
      <div aria-live="polite" className="flex flex-col gap-1">
        {verdict?.state === "running" ? (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <Spinner className="size-3" /> {verdict.model.label} is judging the answers…
          </p>
        ) : verdict?.state === "failed" ? (
          <p className="text-destructive">The judge failed: {verdict.error}</p>
        ) : verdict ? (
          <>
            <p className="text-[11px] text-muted-foreground">
              <span className="mr-1.5 rounded-full bg-brand-strong/12 px-1.5 py-0.5 font-medium text-brand-strong">
                AI-generated
              </span>
              Judged by {verdict.model.label}
              {verdict.tokens === null ? "" : `, ${formatTokens(verdict.tokens)} tokens`}
              {verdict.cost === null ? "" : `, ${formatCost(verdict.cost)}`}
            </p>
            <p>
              <span className="font-medium">Its pick: {best}.</span> {verdict.reason}
            </p>
          </>
        ) : null}
      </div>
      {ask ? (
        <Button size="xs" variant="outline" className="self-start" onClick={() => void judgeAnswers()}>
          {verdict ? "Judge again" : "Judge these answers"}
        </Button>
      ) : null}
    </div>
  );
}

const STATE: Partial<Record<CompareColumn["state"], string>> = {
  stopped: "Stopped",
  failed: "Failed",
};

function Column({ at }: { at: number }) {
  const column = useCompareStore((s) => s.run?.columns[at]);
  const score = useCompareStore((s) =>
    s.run?.judge?.state === "done" ? s.run.judge.scores.get(at) : undefined,
  );
  if (!column) return null;
  const { model, state, text, thinking, error } = column;
  const busy = state === "waiting" || state === "streaming";
  const { inputTokens, outputTokens } = column;
  const counted = inputTokens !== null && outputTokens !== null;
  const facts: [string, string | null][] = [
    ["First token", column.firstMs === null ? null : formatTime(column.firstMs)],
    ["Total", column.totalMs === null ? null : formatTime(column.totalMs)],
    ["Tokens", counted ? `${formatTokens(inputTokens)} in, ${formatTokens(outputTokens)} out` : null],
    ["Cost", column.cost === null ? null : formatCost(column.cost)],
  ];
  return (
    <section aria-label={model.label} className="flex min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 px-3 py-2">
        <div className="flex h-6 items-center gap-2">
          <ProviderLogo provider={model.provider} size={18} className="rounded-[5px]" />
          <h3 title={model.label} className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">
            {model.label}
          </h3>
          {score !== undefined ? (
            <span
              title="Scored by the AI judge (AI-generated)"
              className="shrink-0 rounded-full bg-brand-strong/12 px-1.5 text-[10.5px] font-medium text-brand-strong"
            >
              AI judge {score}/5
            </span>
          ) : null}
          {busy ? (
            <>
              <Spinner className="size-3 text-muted-foreground" />
              <button
                type="button"
                aria-label={`Stop ${model.label}`}
                title="Stop this answer"
                onClick={() => stopColumn(at)}
                className={iconBtn}
              >
                <HugeiconsIcon icon={StopCircleIcon} size={14} strokeWidth={1.75} />
              </button>
            </>
          ) : STATE[state] ? (
            <span
              className={cn(
                "shrink-0 text-[11px]",
                state === "failed" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {STATE[state]}
            </span>
          ) : null}
        </div>
        <dl className="grid grid-cols-[auto_auto_1fr_auto] gap-x-3 text-[11px]">
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="truncate tabular-nums" title={value ?? "Not known"}>
                {value ?? "–"}
              </dd>
            </div>
          ))}
        </dl>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {thinking ? (
          <Reasoning isStreaming={busy && !text}>
            <ReasoningTrigger />
            <ReasoningContent>{thinking}</ReasoningContent>
          </Reasoning>
        ) : null}
        {text ? <AiMessageResponse streaming={busy}>{text}</AiMessageResponse> : null}
        {error ? (
          <p role="alert" className="text-[12px] leading-relaxed text-destructive">
            <LinkedText text={error} />
          </p>
        ) : null}
      </div>
      <Rating at={at} column={column} />
    </section>
  );
}

function Rating({ at, column }: { at: number; column: CompareColumn }) {
  const id = useCompareStore((s) => s.run?.id ?? "");
  const best = useCompareStore((s) => s.run?.best === at);
  const used = useCompareStore((s) => s.run?.used ?? null);
  const running = useCompareStore((s) => isRunning(s.run));
  const { thumb, stars, text, state } = column;
  const off = !text || state === "waiting" || state === "streaming";
  const name = column.model.label;
  return (
    <footer className="flex shrink-0 flex-col gap-2 border-t border-border/60 px-3 py-2">
      <div className="flex items-center gap-0.5">
        {([true, false] as const).map((up) => (
          <button
            key={String(up)}
            type="button"
            disabled={off}
            aria-pressed={thumb === up}
            aria-label={`${up ? "Good" : "Bad"} answer from ${name}`}
            title={up ? "Good answer" : "Bad answer"}
            onClick={() => rate(id, at, { thumb: thumb === up ? null : up })}
            className={cn(
              iconBtn,
              thumb === up && (up ? "bg-success/15 text-success" : "bg-destructive/12 text-destructive"),
            )}
          >
            <HugeiconsIcon icon={up ? ThumbsUpIcon : ThumbsDownIcon} size={13} strokeWidth={1.75} />
          </button>
        ))}
        <fieldset className="ml-1 flex min-w-0" disabled={off}>
          <legend className="sr-only">Rate {name} from 1 to 5</legend>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={stars === n}
              aria-label={`${n} of 5`}
              title={stars === n ? "Remove the rating" : `${n} of 5`}
              onClick={() => rate(id, at, { stars: stars === n ? null : n })}
              className={cn(iconBtn, "w-5", stars !== null && n <= stars && "text-brand-strong")}
            >
              <HugeiconsIcon
                icon={StarIcon}
                size={13}
                strokeWidth={1.75}
                className={cn(stars !== null && n <= stars && "fill-current")}
              />
            </button>
          ))}
        </fieldset>
        <span className="flex-1" />
        <button
          type="button"
          disabled={off || running}
          aria-pressed={best}
          title={best ? "Your pick. Click to undo" : "Pick this as the best answer"}
          onClick={() => pickBest(id, best ? null : at)}
          className={cn(
            chip,
            "h-6 gap-1 px-1.5",
            best && "border-brand-strong bg-brand-strong/12 font-medium text-brand-strong",
          )}
        >
          <HugeiconsIcon icon={ChampionIcon} size={12} strokeWidth={1.75} />
          Best
        </button>
      </div>
      <Button
        size="xs"
        variant={best ? "default" : "outline"}
        disabled={off || used !== null}
        title={
          used === null
            ? "Continue the chat with this prompt and answer"
            : "An answer of this comparison is already in the chat"
        }
        onClick={() => takeAnswer(at)}
      >
        {used === at ? "Added to the chat" : "Use this answer"}
      </Button>
    </footer>
  );
}
