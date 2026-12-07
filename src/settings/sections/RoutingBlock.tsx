import { Switch } from "@/components/ui/switch";
import { ModelPicker } from "@/modules/ai/components/ModelSelector";
import type { TaskType } from "@/modules/ai/config";
import { useModelGroups, useModelPrefs } from "@/modules/ai/hooks/useModelOptions";
import { useRoutePlan } from "@/modules/ai/hooks/useRoutePlan";
import { choiceOf, describeModel } from "@/modules/ai/lib/modelOptions";
import type { RoutePlan } from "@/modules/ai/lib/routing";
import { useChatStore } from "@/modules/ai/store/chatStore";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { type RoutingPrefs, setRouting } from "@/modules/settings/store";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Field } from "../components/CustomModelCard";
import { ProviderLogo } from "../components/ProviderLogo";
import { SettingRow } from "../components/SettingRow";

const ACTION =
  "h-6 rounded px-1.5 text-[11px] font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";

const SWITCHES = [
  {
    key: "localOnly",
    title: "Local models only",
    description:
      "Auto never sends a prompt beyond servers on this computer or your own network. Without one it stops and says so.",
  },
  {
    key: "perStep",
    title: "Switch models between steps",
    description:
      "One agent task can plan with one model and edit with another. Each switch reads the conversation again.",
  },
  {
    key: "classifier",
    title: "Ask a small model when unsure",
    description:
      "Prompts that are hard to place go to your fastest model first, which adds up to 3 seconds. Otherwise they go to \"General\".",
  },
] as const;

function save(change: Partial<RoutingPrefs>) {
  const next = { ...usePreferencesStore.getState().routing, ...change };
  // Used at once; the saved value comes back through the prefs event.
  usePreferencesStore.setState({ routing: next });
  setRouting(next).catch((e) =>
    toast.error("Could not save Auto's settings", { description: String(e) }),
  );
}

/** Which model Auto uses for each kind of work (ai_models/routing.rs). */
export function RoutingBlock() {
  const connected = useModelGroups().length > 0;
  const routing = usePreferencesStore((s) => s.routing);
  const { plan, error } = useRoutePlan(connected);
  if (!connected) return null;
  const log = plan?.log;

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium tracking-tight text-muted-foreground">
          Auto model
        </span>
        {log ? (
          <button
            type="button"
            onClick={() => useChatStore.getState().live.openFileAt(log, 1)}
            title={log}
            className={ACTION}
          >
            Open decision log
          </button>
        ) : null}
      </div>
      <p className="text-[11px] leading-snug text-muted-foreground">
        With Auto on in the model menu, each prompt goes to the model set here for its kind of work.
        A model that lacks the context, tools or images a prompt needs is passed over.
      </p>
      {error ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11px] text-destructive">
          {error}
        </p>
      ) : null}
      {plan ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
          {plan.tasks.map((t) => (
            <Rule key={t.task} planned={t} rule={routing.rules[t.task]} />
          ))}
        </div>
      ) : null}
      {SWITCHES.map(({ key, title, description }) => (
        <SettingRow key={key} title={title} description={description}>
          <Switch
            aria-label={title}
            checked={routing[key]}
            onCheckedChange={(on) => save({ [key]: on })}
          />
        </SettingRow>
      ))}
    </section>
  );
}

function setRule(task: TaskType, key: string | undefined) {
  const { [task]: _old, ...rest } = usePreferencesStore.getState().routing.rules;
  save({ rules: key ? { ...rest, [task]: key } : rest });
}

function Rule({
  planned,
  rule,
}: {
  planned: RoutePlan["tasks"][number];
  rule: string | undefined;
}) {
  const prefs = useModelPrefs();
  const describe = (key: string) => {
    const { modelId, prefs: own } = choiceOf(key, prefs);
    return describeModel(modelId, own);
  };
  const shown = describe(rule ?? planned.automatic);
  return (
    <>
      <Field label={planned.label}>
        <ModelPicker
          selectedKey={rule ?? null}
          onPick={(o) => setRule(planned.task, o.key)}
          top={{
            label: "Automatic",
            detail: describe(planned.automatic).label,
            checked: !rule,
            onPick: () => setRule(planned.task, undefined),
          }}
          trigger={
            <button
              type="button"
              title={shown.label}
              aria-label={`${planned.label}: ${shown.label}${rule ? "" : ", automatic"}. Change model`}
              className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 text-[11.5px] outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ProviderLogo provider={shown.provider} size={14} className="rounded-[4px]" />
              <span className="min-w-0 flex-1 truncate text-left">
                {shown.label}
                {rule ? null : <span className="text-muted-foreground"> · automatic</span>}
              </span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                size={11}
                strokeWidth={2}
                className="shrink-0 opacity-70"
              />
            </button>
          }
        />
      </Field>
      {rule && rule !== planned.used ? (
        <p className="text-[11px] leading-snug text-warning">
          {shown.label} can't be used now, so {describe(planned.used).label} takes over.
        </p>
      ) : null}
    </>
  );
}
