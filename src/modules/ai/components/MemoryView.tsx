import { Add01Icon, Delete02Icon, Edit02Icon, Search01Icon, Settings01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { MemoryBlock } from "@/settings/sections/MemoryBlock";
import {
  MEMORY_KIND_LABEL,
  MEMORY_KINDS,
  type MemoryChange,
  type MemoryKind,
  type MemoryListing,
  memory,
  useMemoryVersion,
} from "../lib/memory";
import { useChatStore } from "../store/chatStore";
import { timeAgo } from "./CheckpointTimeline";
import { Chip, SmallButton } from "./HistoryView";

type Listed = MemoryListing["entries"][number];
type Draft = { id: string | null; kind: MemoryKind; title: string; text: string; why: string };

const when = (utc: string) => timeAgo(Date.parse(`${utc.replace(" ", "T")}:00Z`));

/** What the agent remembers about the open project (memory.rs). Docked in the AI panel. */
export function MemoryView() {
  const root = useChatStore((s) => s.live.getWorkspaceRoot());
  const inProject = usePreferencesStore((s) => s.memoryInProject);
  const version = useMemoryVersion((s) => s.version);
  const [query, setQuery] = useState("");
  const [onlyStale, setOnlyStale] = useState(false);
  const [listing, setListing] = useState<MemoryListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a change, or sharing turned on or off, changes the list
  useEffect(() => {
    if (!root) return;
    let live = true;
    const timer = setTimeout(() => {
      memory
        .list(root, query)
        .then((l) => {
          if (!live) return;
          setListing(l);
          setError(null);
        })
        .catch((e) => live && setError(String(e)));
    }, 80);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [root, query, version, inProject]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another project's entries and edits do not carry over
  useEffect(() => {
    setListing(null);
    setDraft(null);
    setConfirm(null);
  }, [root]);

  if (!root) {
    return (
      <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">
        Open a folder to see what the agent remembers about it.
      </p>
    );
  }

  const change = async (c: MemoryChange): Promise<boolean> => {
    setConfirm(null);
    try {
      await memory.change(root, c, "user");
      setError(null);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  };

  const save = async (d: Draft) => {
    const { id, ...fields } = d;
    const saved = await change(id ? { op: "update", id, ...fields } : { op: "add", ...fields });
    if (saved) setDraft(null);
  };

  const entries = listing?.entries ?? [];
  const stale = entries.filter((e) => e.stale);
  const shown = onlyStale && stale.length ? stale : entries;
  const form = draft ? (
    <EntryForm
      draft={draft}
      error={error}
      onChange={setDraft}
      onSave={() => void save(draft)}
      onCancel={() => {
        setDraft(null);
        setError(null);
      }}
    />
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-card/60 px-2 focus-within:ring-2 focus-within:ring-ring">
            <HugeiconsIcon icon={Search01Icon} size={13} strokeWidth={1.75} className="text-muted-foreground" />
            <span className="sr-only">Search project memory</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search project memory"
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
            />
          </label>
          <IconButton
            label="Add an entry"
            onClick={() => setDraft({ id: null, kind: "convention", title: "", text: "", why: "" })}
          >
            <HugeiconsIcon icon={Add01Icon} size={14} strokeWidth={2} />
          </IconButton>
          <IconButton label="Project memory settings" pressed={settings} onClick={() => setSettings(!settings)}>
            <HugeiconsIcon icon={Settings01Icon} size={14} strokeWidth={1.75} />
          </IconButton>
        </div>
        {stale.length ? (
          <div className="flex items-center gap-1">
            <Chip on={onlyStale} onClick={() => setOnlyStale(!onlyStale)}>
              Possibly stale ({stale.length})
            </Chip>
            {onlyStale ? (
              <Confirm
                label={`Remove ${stale.length === 1 ? "it" : `all ${stale.length}`}`}
                asking={confirm === "stale"}
                onAsk={() => setConfirm("stale")}
                onCancel={() => setConfirm(null)}
                onConfirm={() => void change({ op: "delete", ids: stale.map((e) => e.id) })}
              />
            ) : null}
          </div>
        ) : null}
        {settings ? <MemoryBlock /> : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && !draft ? (
          <p role="alert" className="px-3 py-3 text-[12px] text-destructive first-letter:uppercase">
            {error}
          </p>
        ) : null}
        {draft && !draft.id ? form : null}
        {listing === null ? (
          error ? null : <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">Loading…</p>
        ) : shown.length === 0 && draft?.id !== null ? (
          <p className="mx-auto max-w-72 px-3 py-6 text-center text-[12px] leading-relaxed text-muted-foreground">
            {query
              ? "No entry matches."
              : "Nothing saved yet. The agent suggests entries as it works, such as conventions, decisions and how to run the tests, or you can add one."}
          </p>
        ) : (
          <ul className="flex flex-col">
            {shown.map((e) => (
              <li key={e.id} className="border-b border-border/60">
                {draft?.id === e.id ? (
                  form
                ) : (
                  <EntryRow
                    entry={e}
                    deleting={confirm === e.id}
                    onToggle={(on) => void change({ op: "update", id: e.id, disabled: !on })}
                    onEdit={() => {
                      setError(null);
                      setDraft({ id: e.id, kind: e.kind, title: e.title, text: e.text, why: e.why });
                    }}
                    onAskDelete={() => setConfirm(e.id)}
                    onCancelDelete={() => setConfirm(null)}
                    onDelete={() => void change({ op: "delete", ids: [e.id] })}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate">
          {listing?.total
            ? `${listing.total} of ${listing.max} entries, ${listing.shared ? "shared" : "on this machine"}`
            : "Kept on this machine, never secrets"}
        </span>
        {listing?.total ? (
          <span className="flex shrink-0 items-center gap-1">
            {confirm === "all" ? null : (
              <SmallButton onClick={() => useChatStore.getState().live.openFileAt(listing.path, 1)}>Open file</SmallButton>
            )}
            <Confirm
              label="Clear all"
              asking={confirm === "all"}
              question={listing.shared ? "Clear here and in the project?" : "Clear this project's memory?"}
              onAsk={() => setConfirm("all")}
              onCancel={() => setConfirm(null)}
              onConfirm={() => void change({ op: "clear" })}
            />
          </span>
        ) : null}
      </div>
    </div>
  );
}

function EntryRow({
  entry: e,
  deleting,
  onToggle,
  onEdit,
  onAskDelete,
  onCancelDelete,
  onDelete,
}: {
  entry: Listed;
  deleting: boolean;
  onToggle: (on: boolean) => void;
  onEdit: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex flex-col gap-1 px-3 py-2.5">
      <div className="flex items-start gap-2">
        <span
          className={cn(
            "min-w-0 flex-1 text-[12px] leading-5 font-medium wrap-break-word",
            e.disabled ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {e.title}
        </span>
        <span className="flex h-5 shrink-0 items-center gap-1">
          {deleting ? (
            <>
              <SmallButton destructive onClick={onDelete}>
                Delete
              </SmallButton>
              <SmallButton onClick={onCancelDelete}>Keep</SmallButton>
            </>
          ) : (
            <>
              <IconButton small label={`Edit ${e.title}`} onClick={onEdit}>
                <HugeiconsIcon icon={Edit02Icon} size={12} strokeWidth={1.75} />
              </IconButton>
              <IconButton small label={`Delete ${e.title}`} onClick={onAskDelete}>
                <HugeiconsIcon icon={Delete02Icon} size={12} strokeWidth={1.75} />
              </IconButton>
            </>
          )}
          <Switch
            size="sm"
            checked={!e.disabled}
            onCheckedChange={onToggle}
            aria-label={`Use ${e.title}`}
            title={e.disabled ? "Off: the agent does not see this" : "On: the agent can use this"}
          />
        </span>
      </div>
      <p
        className={cn(
          "text-[12px] leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-break-word",
          e.disabled && "opacity-70",
        )}
      >
        {e.text}
      </p>
      <p className="text-[10.5px] text-muted-foreground" title={e.added ? `Added ${e.added} UTC` : undefined}>
        {[
          MEMORY_KIND_LABEL[e.kind],
          e.added ? `added ${when(e.added)} by ${e.by === "agent" ? "the agent" : "you"}` : "written in the file",
          e.updated && `updated ${when(e.updated)}`,
          e.why,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {e.stale ? <p className="text-[10.5px] text-warning">Possibly stale: {e.stale}</p> : null}
    </div>
  );
}

function EntryForm({
  draft,
  error,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  error: string | null;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const ready = draft.title.trim() && draft.text.trim();
  return (
    <form
      className="flex flex-col gap-2 border-b border-border/60 bg-card/50 px-3 py-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSave();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && ready) onSave();
      }}
    >
      <div className="flex flex-wrap gap-1">
        {MEMORY_KINDS.map((kind) => (
          <Chip key={kind} on={draft.kind === kind} onClick={() => onChange({ ...draft, kind })}>
            {MEMORY_KIND_LABEL[kind]}
          </Chip>
        ))}
      </div>
      <Input
        autoFocus
        aria-label="Title"
        placeholder="What it is about"
        maxLength={120}
        value={draft.title}
        onChange={(e) => onChange({ ...draft, title: e.target.value })}
        className="h-8 rounded-md border-border bg-card/60 px-2 text-[12px] md:text-[12px]"
      />
      <Textarea
        aria-label="What to remember"
        placeholder="What the agent should remember"
        maxLength={2000}
        rows={4}
        value={draft.text}
        onChange={(e) => onChange({ ...draft, text: e.target.value })}
        className="max-h-60 min-h-20 rounded-md border-border bg-card/60 px-2 py-1.5 text-[12px] leading-relaxed md:text-[12px]"
      />
      <Input
        aria-label="Why (optional)"
        placeholder="Why (optional)"
        maxLength={240}
        value={draft.why}
        onChange={(e) => onChange({ ...draft, why: e.target.value })}
        className="h-8 rounded-md border-border bg-card/60 px-2 text-[12px] md:text-[12px]"
      />
      {error ? (
        <p role="alert" className="text-[11px] text-destructive first-letter:uppercase">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} className="h-7 text-[11px]">
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!ready} className="h-7 text-[11px]">
          Save
        </Button>
      </div>
    </form>
  );
}

function Confirm({
  label,
  question,
  asking,
  onAsk,
  onCancel,
  onConfirm,
}: {
  label: string;
  question?: string;
  asking: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!asking) return <SmallButton onClick={onAsk}>{label}</SmallButton>;
  return (
    <span className="flex items-center gap-1">
      <span className="text-[11px] text-foreground">{question ?? `${label}?`}</span>
      <SmallButton destructive onClick={onConfirm}>
        Yes
      </SmallButton>
      <SmallButton onClick={onCancel}>Cancel</SmallButton>
    </span>
  );
}

function IconButton({
  label,
  pressed,
  small,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  small?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "grid shrink-0 cursor-pointer place-items-center rounded-md outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        small ? "size-5" : "size-8",
        pressed ? "bg-brand-strong/15 text-brand-strong" : "text-muted-foreground",
      )}
    >
      {children}
    </button>
  );
}
