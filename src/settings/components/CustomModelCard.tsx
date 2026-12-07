import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ApiFormat, CustomEndpoint } from "@/modules/ai/config";
import type { ModelCheck } from "@/modules/ai/lib/modelTarget";
import {
  Add01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { maskKey, StatusBadge } from "./ProviderKeyCard";

const FORMATS: Record<ApiFormat, { label: string; url: string; model: string }> = {
  openai: {
    label: "OpenAI-compatible",
    url: "https://api.example.com/v1",
    model: "gpt-5.4-mini, qwen3-max, glm-4.6, …",
  },
  anthropic: {
    label: "Anthropic",
    url: "https://api.anthropic.com/v1",
    model: "claude-sonnet-5",
  },
  gemini: {
    label: "Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-3.6-flash",
  },
};

const ADVANCED = ["maxOutputTokens", "temperature", "topP", "systemPrompt"] as const;

type Headers = Record<string, string>;

type Props = {
  endpoint: CustomEndpoint;
  endpointKey: string | null;
  headers: Headers;
  onSaveKey: (key: string) => Promise<void>;
  onClearKey: () => Promise<void>;
  onSaveHeaders: (headers: Headers) => Promise<void>;
  onUpdate: (patch: Partial<CustomEndpoint>) => Promise<void>;
  onTest: () => Promise<ModelCheck>;
  onDuplicate: () => Promise<void>;
  onRemove: () => void;
};

const saved = (what: Promise<void>) =>
  void what.catch((e) =>
    toast.error("Could not save the model's settings", { description: String(e) }),
  );

/** Settings of one custom model, shown inside its ProviderRow. Every field is
 *  saved when it is left. */
export function CustomModelCard({
  endpoint,
  endpointKey,
  headers,
  onSaveKey,
  onClearKey,
  onSaveHeaders,
  onUpdate,
  onTest,
  onDuplicate,
  onRemove,
}: Props) {
  const format = FORMATS[endpoint.format ?? "openai"];
  const ready = !!endpoint.baseURL.trim() && !!endpoint.modelId.trim();
  const name = endpoint.name || endpoint.modelId || "custom model";

  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ModelCheck | null>(null);
  // A result only holds for the settings it was made with.
  const tested = JSON.stringify([endpoint, endpointKey, headers]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => setResult(null), [tested]);

  const test = async () => {
    setTesting(true);
    setResult(await onTest().catch((e) => ({ status: "network" as const, message: String(e) })));
    setTesting(false);
  };

  const status = testing
    ? "checking"
    : !ready
      ? "none"
      : !result
        ? "saved"
        : result.status === "unavailable"
          ? "failed"
          : result.status;

  const number =
    (field: "contextLimit" | "maxOutputTokens" | "temperature" | "topP", min: number, max: number) =>
    (text: string): boolean => {
      if (!text && field === "contextLimit") return false;
      const n = text ? Number(text.replace(/[\s,_]/g, "")) : undefined;
      if (n !== undefined && !(n >= min && n <= max)) return false;
      const whole = field === "contextLimit" || field === "maxOutputTokens";
      saved(onUpdate({ [field]: n !== undefined && whole ? Math.round(n) : n }));
      return true;
    };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-1">
        <StatusBadge status={status} />
        <span className="flex-1" />
        <Button
          size="sm"
          variant="outline"
          onClick={() => void test()}
          disabled={!ready || testing}
          className="h-7 gap-1 px-2.5 text-[11.5px]"
        >
          {testing ? <Spinner className="size-3" /> : null}
          Test connection
        </Button>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => saved(onDuplicate())}
          title="Duplicate"
          aria-label={`Duplicate ${name}`}
          className="size-7 text-muted-foreground"
        >
          <HugeiconsIcon icon={Copy01Icon} size={13} strokeWidth={1.75} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          onClick={onRemove}
          title="Delete"
          aria-label={`Delete ${name}`}
          className="size-7 text-muted-foreground hover:text-destructive"
        >
          <HugeiconsIcon icon={Delete02Icon} size={13} strokeWidth={1.75} />
        </Button>
      </div>

      {result && result.status !== "connected" ? (
        <p role="alert" className="text-[12px] leading-snug text-destructive">
          {result.status === "invalid"
            ? `The server didn't accept ${endpointKey ? "this API key" : "a request without an API key"} (error ${result.httpStatus}).`
            : result.message}
        </p>
      ) : null}

      <Field label="Display name">
        <DraftInput
          value={endpoint.name}
          onCommit={(v) => {
            saved(onUpdate({ name: v }));
            return true;
          }}
          placeholder={endpoint.modelId || "My model"}
        />
      </Field>
      {/* Not a <label>: Radix's trigger is a button with its own name. */}
      <div className="flex items-center gap-3">
        <span className={LABEL}>API format</span>
        <Select
          value={endpoint.format ?? "openai"}
          onValueChange={(v) => saved(onUpdate({ format: v as ApiFormat }))}
        >
          <SelectTrigger aria-label="API format" className="h-8 w-full min-w-0 flex-1 text-[11.5px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(FORMATS).map(([id, f]) => (
              <SelectItem key={id} value={id}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Field label="Base URL">
        <DraftInput
          value={endpoint.baseURL}
          onCommit={(v) => {
            saved(onUpdate({ baseURL: v }));
            return true;
          }}
          placeholder={format.url}
          className="font-mono"
        />
      </Field>
      <Field label="Model ID">
        <DraftInput
          value={endpoint.modelId}
          onCommit={(v) => {
            saved(onUpdate({ modelId: v }));
            return true;
          }}
          placeholder={format.model}
          className="font-mono"
        />
      </Field>
      <KeyField savedKey={endpointKey} onSave={onSaveKey} onClear={onClearKey} />
      <Field label="Context window">
        <DraftInput
          value={String(endpoint.contextLimit)}
          onCommit={number("contextLimit", 1_000, 100_000_000)}
          inputMode="numeric"
          placeholder="128000"
          className="font-mono"
        />
        <span className={UNIT}>tokens</span>
      </Field>

      <Collapsible
        defaultOpen={
          ADVANCED.some((k) => endpoint[k] !== undefined) || Object.keys(headers).length > 0
        }
        className="group/advanced"
      >
        <CollapsibleTrigger className="flex items-center gap-1 rounded text-[11.5px] text-muted-foreground outline-none transition-colors duration-[var(--dur-fast)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            size={11}
            strokeWidth={2}
            className="transition-transform duration-[var(--dur-fast)] group-data-[state=open]/advanced:rotate-90"
          />
          Advanced
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-2.5 pt-2.5">
          <Field label="Max output">
            <DraftInput
              value={String(endpoint.maxOutputTokens ?? "")}
              onCommit={number("maxOutputTokens", 1, 100_000_000)}
              inputMode="numeric"
              placeholder="Model default"
              className="font-mono"
            />
            <span className={UNIT}>tokens</span>
          </Field>
          <Field label="Temperature">
            <DraftInput
              value={String(endpoint.temperature ?? "")}
              onCommit={number("temperature", 0, 2)}
              inputMode="decimal"
              placeholder="Model default"
              className="font-mono"
            />
            <span className={UNIT}>0 to 2</span>
          </Field>
          <Field label="Top P">
            <DraftInput
              value={String(endpoint.topP ?? "")}
              onCommit={number("topP", 0, 1)}
              inputMode="decimal"
              placeholder="Model default"
              className="font-mono"
            />
            <span className={UNIT}>0 to 1</span>
          </Field>
          <SystemPromptField
            value={endpoint.systemPrompt ?? ""}
            onSave={(v) => saved(onUpdate({ systemPrompt: v || undefined }))}
          />
          <HeadersField headers={headers} onSave={(h) => saved(onSaveHeaders(h))} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

const LABEL = "w-24 shrink-0 text-[11px] tracking-tight text-muted-foreground";
const UNIT = "w-12 shrink-0 text-[11px] text-muted-foreground";

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is in children
    <label className="flex items-center gap-3">
      <span className={LABEL}>{label}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
    </label>
  );
}

/** Saves when left or on Enter; goes back to the saved value when refused. */
export function DraftInput({
  value,
  onCommit,
  className,
  ...props
}: {
  value: string;
  onCommit: (text: string) => boolean;
} & Omit<React.ComponentProps<typeof Input>, "value">) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Input
      spellCheck={false}
      autoComplete="off"
      {...props}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const text = draft.trim();
        if (text !== value && !onCommit(text)) setDraft(value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className={cn("h-8 min-w-0 flex-1 text-[11.5px]", className)}
    />
  );
}

function KeyField({
  savedKey,
  onSave,
  onClear,
}: {
  savedKey: string | null;
  onSave: (key: string) => Promise<void>;
  onClear: () => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [reveal, setReveal] = useState(false);

  if (savedKey) {
    return (
      <div className="flex items-center gap-3">
        <span className={LABEL}>API key</span>
        <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-[11.5px] text-muted-foreground">
          {maskKey(savedKey)}
        </code>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => void onClear()}
          title="Remove key"
          aria-label="Remove API key"
          className="size-7 text-muted-foreground hover:text-destructive"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.75} />
        </Button>
      </div>
    );
  }

  const save = () => {
    const key = draft.trim();
    if (!key) return;
    saved(
      onSave(key).then(() => {
        setDraft("");
        setReveal(false);
      }),
    );
  };
  return (
    <div className="flex items-center gap-3">
      <span className={LABEL}>API key</span>
      <div className="relative min-w-0 flex-1">
        <Input
          aria-label="API key"
          type={reveal ? "text" : "password"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
          placeholder="Optional"
          autoComplete="off"
          spellCheck={false}
          className="h-8 pr-8 font-mono text-[11.5px]"
        />
        <RevealButton reveal={reveal} onToggle={() => setReveal((v) => !v)} what="key" />
      </div>
      <Button size="sm" onClick={save} disabled={!draft.trim()} className="h-8 px-3 text-[11.5px]">
        Save
      </Button>
    </div>
  );
}

function RevealButton({
  reveal,
  onToggle,
  what,
}: {
  reveal: boolean;
  onToggle: () => void;
  what: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={`${reveal ? "Hide" : "Show"} ${what}`}
      aria-pressed={reveal}
      className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <HugeiconsIcon icon={reveal ? ViewOffSlashIcon : ViewIcon} size={13} strokeWidth={1.75} />
    </button>
  );
}

function SystemPromptField({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[11px] text-muted-foreground">
        System prompt. Replaces Maurf's own instructions; leave empty to keep them.
      </label>
      <Textarea
        id={id}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft.trim() !== value) onSave(draft.trim());
        }}
        placeholder="Maurf's instructions"
        className="max-h-60 min-h-16 resize-y rounded-lg px-2.5 py-2 text-[12px] leading-relaxed md:text-[12px]"
      />
    </div>
  );
}

type Row = { id: number; name: string; value: string };
let nextRow = 0;
const toRows = (headers: Headers): Row[] =>
  Object.entries(headers).map(([name, value]) => ({ id: nextRow++, name, value }));

/** Header values often are tokens: they are masked, and stored in the keychain. */
function HeadersField({
  headers,
  onSave,
}: {
  headers: Headers;
  onSave: (headers: Headers) => void;
}) {
  const [rows, setRows] = useState(() => toRows(headers));
  const [reveal, setReveal] = useState(false);

  const complete = (list: Row[]): Headers =>
    Object.fromEntries(
      list.flatMap((r) => (r.name.trim() && r.value.trim() ? [[r.name.trim(), r.value.trim()]] : [])),
    );
  // They load from the keychain after the card is first shown. What this card
  // saved itself comes back unchanged and must not drop a half-typed row.
  const stored = JSON.stringify(headers);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the saved headers change
  useEffect(() => {
    if (JSON.stringify(complete(rows)) !== stored) setRows(toRows(headers));
  }, [stored]);

  const save = (list: Row[]) => {
    const next = complete(list);
    if (JSON.stringify(next) !== stored) onSave(next);
  };
  const edit = (id: number, patch: Partial<Row>) =>
    setRows((all) => all.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-[11px] text-muted-foreground">
        Extra headers. Sent with every request; kept in your OS keychain.
      </legend>
      {rows.map((r) => (
        <div key={r.id} className="flex items-center gap-1.5">
          <Input
            aria-label="Header name"
            value={r.name}
            onChange={(e) => edit(r.id, { name: e.target.value })}
            onBlur={() => save(rows)}
            placeholder="X-Header"
            spellCheck={false}
            autoComplete="off"
            className="h-8 min-w-0 flex-1 font-mono text-[11.5px]"
          />
          <div className="relative min-w-0 flex-[1.4]">
            <Input
              aria-label={`Value of ${r.name || "header"}`}
              type={reveal ? "text" : "password"}
              value={r.value}
              onChange={(e) => edit(r.id, { value: e.target.value })}
              onBlur={() => save(rows)}
              placeholder="Value"
              spellCheck={false}
              autoComplete="off"
              className="h-8 pr-8 font-mono text-[11.5px]"
            />
            <RevealButton reveal={reveal} onToggle={() => setReveal((v) => !v)} what="header values" />
          </div>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => {
              const rest = rows.filter((x) => x.id !== r.id);
              setRows(rest);
              save(rest);
            }}
            title="Remove header"
            aria-label={`Remove ${r.name || "header"}`}
            className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
          >
            <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.75} />
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        onClick={() => setRows((all) => [...all, { id: nextRow++, name: "", value: "" }])}
        className="h-7 gap-1.5 self-start px-2.5 text-[11px]"
      >
        <HugeiconsIcon icon={Add01Icon} size={12} strokeWidth={2} />
        Add header
      </Button>
    </fieldset>
  );
}
