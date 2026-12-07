import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatProvider } from "@/modules/ai/config";
import { useModelGroups, useModelPrefs } from "@/modules/ai/hooks/useModelOptions";
import {
  CATEGORIES,
  fetchDetail,
  loadAdapters,
  type ModelCaps,
  type ModelCategory,
  type ModelOverride,
  saveOverride,
  useModelCaps,
} from "@/modules/ai/lib/modelCaps";
import {
  type ModelOption,
  optionRef,
  selectedOptionKey,
} from "@/modules/ai/lib/modelOptions";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { DraftInput, Field } from "../components/CustomModelCard";

const HEADING = "text-[11px] font-medium tracking-tight text-muted-foreground";
const ACTION =
  "h-6 rounded px-1.5 text-[11px] font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";
const TRIGGER = "w-full border-border bg-transparent text-[11.5px] hover:bg-accent/60";
const CATEGORY_LABELS: Record<ModelCategory, string> = {
  coding: "Coding",
  general: "General",
  reasoning: "Reasoning",
  fast: "Fast",
};
const SWITCHES = {
  tools: "Tool calling",
  vision: "Images",
  reasoning: "Reasoning",
  streaming: "Streaming",
} as const;

/** What Maurf thinks a connected model can do, and the user's corrections. */
export function ModelCapabilitiesBlock() {
  const groups = useModelGroups();
  const prefs = useModelPrefs();
  const selected = useChatStore((s) => s.selectedModelId);
  const [picked, setPicked] = useState<string | null>(null);
  const options = groups.flatMap((g) => g.options);
  const find = (key: string | null) => options.find((o) => o.key === key);
  const option = find(picked) ?? find(selectedOptionKey(selected, prefs)) ?? options[0];
  if (!option) return null;

  return (
    <section className="flex flex-col gap-3">
      <span className={HEADING}>Model capabilities</span>
      <div className="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
        <Field label="Model">
          <Select value={option.key} onValueChange={setPicked}>
            <SelectTrigger size="sm" className={TRIGGER}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {groups.map((g) => (
                <SelectGroup key={g.provider}>
                  <SelectLabel>{g.label}</SelectLabel>
                  {g.options.map((o) => (
                    <SelectItem key={o.key} value={o.key}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Capabilities key={option.key} option={option} />
      </div>
    </section>
  );
}

function Capabilities({ option }: { option: ModelOption }) {
  const prefs = useModelPrefs();
  const ref = optionRef(option, prefs);
  // Changes whenever the registry's answer for this model may have.
  const caps = useModelCaps(ref);
  const [detail, setDetail] = useState<{ set: ModelOverride; detected: ModelCaps } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: see caps
  useEffect(() => {
    let current = true;
    fetchDetail(ref)
      .then((d) => current && setDetail(d))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [caps]);
  if (!detail) return null;
  const { set, detected } = detail;

  const save = (next: ModelOverride) => {
    setDetail({ set: next, detected });
    saveOverride(ref, next).catch((e) => {
      setDetail({ set, detected });
      toast.error("Could not save the model's capabilities", { description: String(e) });
    });
  };
  const limit = (field: "contextWindow" | "maxOutput", min: number) => (
    <DraftInput
      value={String(set[field] ?? "")}
      onCommit={(text) => {
        const n = text ? Math.round(Number(text.replace(/[\s,_]/g, ""))) : undefined;
        if (n !== undefined && !(n >= min && n <= 100_000_000)) return false;
        save({ ...set, [field]: n });
        return true;
      }}
      inputMode="numeric"
      placeholder={detected[field]?.toLocaleString("en-US") ?? "Model default"}
      className="font-mono"
    />
  );
  const custom = option.provider === "openai-compatible";
  // Only the Chat Completions format can do without streaming.
  const format = formatProvider(option.modelId, prefs.customEndpoints);
  const streams = format === "openai" || format === "anthropic" || format === "google";

  return (
    <>
      <Field label="Best for">
        <Choice
          value={set.category}
          detected={CATEGORY_LABELS[detected.category]}
          choices={CATEGORIES.map((c) => [c, CATEGORY_LABELS[c]])}
          onPick={(category) => save({ ...set, category })}
        />
      </Field>
      {custom ? null : (
        <>
          <Field label="Context window">{limit("contextWindow", 1_000)}</Field>
          <Field label="Max output">{limit("maxOutput", 1)}</Field>
        </>
      )}
      {(Object.keys(SWITCHES) as (keyof typeof SWITCHES)[])
        .filter((k) => k !== "streaming" || !streams)
        .map((k) => (
          <Field key={k} label={SWITCHES[k]}>
            <Choice
              value={set[k] === undefined ? undefined : set[k] ? "yes" : "no"}
              detected={detected[k] ? "Yes" : "No"}
              choices={[
                ["yes", "Yes"],
                ["no", "No"],
              ]}
              onPick={(v) => save({ ...set, [k]: v && v === "yes" })}
            />
          </Field>
        ))}
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] leading-snug text-muted-foreground">
          Detected from the provider's model list and Maurf's own. Correct what is wrong.
          {custom ? " Its context window and output limit are in its own settings above." : null}
        </p>
        {Object.values(set).some((v) => v !== undefined) ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => save({})}
            className="h-7 shrink-0 px-2.5 text-[11px]"
          >
            Use detected
          </Button>
        ) : null}
      </div>
    </>
  );
}

const DETECTED = "detected";

function Choice<T extends string>({
  value,
  detected,
  choices,
  onPick,
}: {
  value: T | undefined;
  detected: string;
  choices: [T, string][];
  onPick: (value: T | undefined) => void;
}) {
  return (
    <Select
      value={value ?? DETECTED}
      onValueChange={(v) => onPick(v === DETECTED ? undefined : (v as T))}
    >
      <SelectTrigger size="sm" className={TRIGGER}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DETECTED}>{`Detected: ${detected}`}</SelectItem>
        {choices.map(([v, label]) => (
          <SelectItem key={v} value={v}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The file with the prompt, tool format and parameters for each kind of model
 *  (adapters.rs). */
export function ModelAdaptersBlock() {
  const [file, setFile] = useState<{ path: string; error: string | null } | null>(null);
  const load = useCallback(
    () =>
      loadAdapters().then(setFile, (e) => setFile({ path: "", error: String(e) })),
    [],
  );
  useEffect(() => void load(), [load]);

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className={HEADING}>Model adapters</span>
        <span className="flex items-center gap-1">
          {file?.path ? (
            <button
              type="button"
              onClick={() => useChatStore.getState().live.openFileAt(file.path, 1)}
              className={ACTION}
              title={file.path}
            >
              Edit adapters file
            </button>
          ) : null}
          <button type="button" onClick={() => void load()} className={ACTION}>
            Reload
          </button>
        </span>
      </div>
      {file?.error ? (
        <p className="whitespace-pre-wrap rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11px] text-destructive">
          {file.error}
        </p>
      ) : null}
      <p className="text-[11px] leading-snug text-muted-foreground">
        Rules that fit the instructions, tool format and parameters to each kind of model, such as
        shorter prompts for small local ones. They apply to the selected model by themselves.
      </p>
    </section>
  );
}
