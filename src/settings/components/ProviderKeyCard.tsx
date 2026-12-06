import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { ProviderId, ProviderInfo } from "@/modules/ai/config";
import { checkProviderKey } from "@/modules/ai/lib/keyCheck";
import { useChatStore } from "@/modules/ai/store/chatStore";
import {
  Alert02Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Edit02Icon,
  ViewIcon,
  ViewOffSlashIcon,
  WifiDisconnected02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

type Props = {
  provider: ProviderInfo;
  currentKey: string | null;
  onSave: (key: string) => Promise<void>;
  onClear: () => Promise<void>;
  onRemove?: () => void;
  /** Inside a provider row that already shows the name: no card chrome or title. */
  embedded?: boolean;
};

type Status =
  | "none"
  | "saved"
  | "checking"
  | "connected"
  | "invalid"
  | "network"
  | "unavailable"
  | "failed";

/** Last check per provider for this session, so reopening settings is free. */
const checked = new Map<ProviderId, Status>();

export function maskKey(key: string): string {
  if (key.length <= 8) return "•".repeat(key.length);
  return `${key.slice(0, 4)}${"•".repeat(8)}${key.slice(-4)}`;
}

export function ProviderKeyCard({
  provider,
  currentKey,
  onSave,
  onClear,
  onRemove,
  embedded = false,
}: Props) {
  const inputId = useId();
  const [editing, setEditing] = useState(!currentKey);
  const [value, setValue] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(
    currentKey ? (checked.get(provider.id) ?? "saved") : "none",
  );
  const label = provider.label;

  useEffect(() => {
    setEditing(!currentKey);
    if (!currentKey) setStatus("none");
  }, [currentKey]);

  const record = (s: Status) => {
    checked.set(provider.id, s);
    setStatus(s);
    // The chat's model selector hides providers whose saved key is refused.
    if (s === "invalid" || s === "connected")
      useChatStore.getState().markProviderInvalid(provider.id, s === "invalid");
  };

  // Check a saved key once per session, quietly.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `record` changes every render
  useEffect(() => {
    if (!currentKey || checked.has(provider.id)) return;
    let alive = true;
    void checkProviderKey(provider.id, currentKey).then((r) => {
      if (alive) record(r.status);
    });
    return () => {
      alive = false;
    };
  }, [currentKey, provider.id]);

  const explain = (s: Status, httpStatus?: number) => {
    if (s === "invalid") {
      setError(`${label} didn't accept this key. Check that you copied all of it, or create a new one.`);
    } else if (s === "network") {
      setError(`Couldn't reach ${label} to check the key. Check your internet connection and try again.`);
    } else if (s === "unavailable") {
      setError(`${label} didn't answer normally${httpStatus ? ` (error ${httpStatus})` : ""}, so the key wasn't checked.`);
    } else setError(null);
  };

  const store = async (key: string, verified: boolean) => {
    await onSave(key);
    setValue("");
    setReveal(false);
    setPending(null);
    setError(null);
    record(verified ? "connected" : "saved");
    toast.success(
      verified ? `${label} is connected` : `${label} key saved`,
      { description: "Pick a model and start prompting." },
    );
  };

  const submit = async () => {
    const key = value.trim();
    if (!key) {
      setError("Paste your API key first.");
      return;
    }
    if (provider.keyPrefix && !key.startsWith(provider.keyPrefix)) {
      setError(`${label} keys start with "${provider.keyPrefix}". Check that you copied the right key.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setStatus("checking");
      const r = await checkProviderKey(provider.id, key);
      if (r.status === "connected") await store(key, true);
      else {
        setStatus(r.status);
        setPending(key);
        explain(r.status, "httpStatus" in r ? r.httpStatus : undefined);
      }
    } catch (e) {
      setError(`Couldn't save the key: ${String(e)}`);
      setStatus(currentKey ? "saved" : "none");
    } finally {
      setBusy(false);
    }
  };

  const testSaved = async () => {
    if (!currentKey) return;
    setBusy(true);
    setStatus("checking");
    const r = await checkProviderKey(provider.id, currentKey);
    record(r.status);
    explain(r.status, "httpStatus" in r ? r.httpStatus : undefined);
    if (r.status === "connected") toast.success(`${label} is connected`);
    setBusy(false);
  };

  return (
    <div className={cn("flex flex-col gap-2.5", !embedded && "rounded-lg border border-border bg-card px-3 py-3")}>
      <div className="flex items-center gap-2">
        {embedded ? null : <span className="text-[13px] font-semibold">{label}</span>}
        <StatusBadge status={status} />
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => void openUrl(provider.consoleUrl)}
          className="inline-flex items-center gap-0.5 rounded text-[11px] text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          Get an API key
          <HugeiconsIcon icon={ArrowUpRight01Icon} size={11} strokeWidth={1.75} />
        </button>
        {onRemove ? (
          <Button size="icon" variant="ghost" onClick={onRemove} aria-label={`Remove ${label}`} title="Remove provider" className="size-7 text-muted-foreground hover:text-destructive">
            <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.75} />
          </Button>
        ) : null}
      </div>

      {editing ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="sr-only">{`${label} API key`}</label>
          <div className="flex gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Input
                id={inputId}
                type={reveal ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                placeholder={provider.keyPrefix ? `${provider.keyPrefix}…` : "Paste API key"}
                value={value}
                disabled={busy}
                aria-invalid={status === "invalid" || undefined}
                onChange={(e) => {
                  setValue(e.target.value);
                  setPending(null);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submit();
                  } else if (e.key === "Escape" && currentKey) {
                    setValue("");
                    setReveal(false);
                    setError(null);
                    setEditing(false);
                    setStatus(checked.get(provider.id) ?? "saved");
                  }
                }}
                className="h-8 pr-8 font-mono text-[12px]"
              />
              <button
                type="button"
                onClick={() => setReveal((v) => !v)}
                className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={reveal ? "Hide key" : "Show key"}
                aria-pressed={reveal}
              >
                <HugeiconsIcon icon={reveal ? ViewOffSlashIcon : ViewIcon} size={13} strokeWidth={1.75} />
              </button>
            </div>
            <Button size="sm" onClick={() => void submit()} disabled={busy || !value.trim()} className="h-8 gap-1 px-3 text-[12px]">
              {busy ? <Spinner className="size-3" /> : null}
              {status === "checking" ? "Checking…" : "Save"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-1.5">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-[11.5px] text-muted-foreground">
            {maskKey(currentKey ?? "")}
          </code>
          <Button size="sm" variant="outline" onClick={() => void testSaved()} disabled={busy} className="h-7 px-2.5 text-[11.5px]">
            {status === "checking" ? <Spinner className="size-3" /> : null}
            Test connection
          </Button>
          <Button size="icon" variant="ghost" onClick={() => setEditing(true)} aria-label={`Replace ${label} key`} title="Replace key" className="size-7">
            <HugeiconsIcon icon={Edit02Icon} size={12} strokeWidth={1.75} />
          </Button>
          {!onRemove ? (
            <Button size="icon" variant="ghost" onClick={() => void onClear()} aria-label={`Remove ${label} key`} title="Remove key" className="size-7 text-muted-foreground hover:text-destructive">
              <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.75} />
            </Button>
          ) : null}
        </div>
      )}

      {error ? (
        <div role="alert" className={cn("flex flex-col gap-2 text-[12px]", status === "network" || status === "unavailable" ? "text-warning" : "text-destructive")}>
          <p className="leading-snug">{error}</p>
          {pending ? (
            <div className="flex flex-wrap gap-1.5">
              {status === "invalid" ? (
                <Button size="sm" variant="outline" className="h-7 text-[11.5px]" onClick={() => void openUrl(provider.consoleUrl)}>
                  Get a new key
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="outline" className="h-7 text-[11.5px]" onClick={() => void submit()}>
                    Try again
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 text-[11.5px]" onClick={() => void store(pending, false)}>
                    Save anyway
                  </Button>
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const BADGE: Record<Status, { text: string; className: string; icon?: Parameters<typeof HugeiconsIcon>[0]["icon"] }> = {
  none: { text: "Not configured", className: "text-muted-foreground bg-muted" },
  saved: { text: "Saved", className: "text-muted-foreground bg-muted", icon: CheckmarkCircle02Icon },
  checking: { text: "Checking…", className: "text-muted-foreground bg-muted" },
  connected: { text: "Connected", className: "text-success bg-success/12", icon: CheckmarkCircle02Icon },
  invalid: { text: "Invalid key", className: "text-destructive bg-destructive/12", icon: Alert02Icon },
  network: { text: "Can't reach", className: "text-warning bg-warning/12", icon: WifiDisconnected02Icon },
  unavailable: { text: "Not checked", className: "text-warning bg-warning/12", icon: Alert02Icon },
  failed: { text: "Not working", className: "text-destructive bg-destructive/12", icon: Alert02Icon },
};

export function StatusBadge({ status }: { status: Status }) {
  const b = BADGE[status];
  return (
    <span className={cn("inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium", b.className)}>
      {status === "checking" ? <Spinner className="size-2.5" /> : b.icon ? <HugeiconsIcon icon={b.icon} size={11} strokeWidth={2} /> : null}
      {b.text}
    </span>
  );
}
