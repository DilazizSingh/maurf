import { open, save } from "@tauri-apps/plugin-dialog";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { native, type ShareItem, type SharedConversation } from "../lib/native";
import {
  chatSource,
  continueFrom,
  previewExport,
  runSource,
} from "../lib/teamSetup";
import { useBoardStore } from "../store/boardStore";
import { useChatStore } from "../store/chatStore";
import { useProjectStore } from "../store/projectStore";
import { AiMessageResponse } from "./AiChat";
import { UnifiedDiff } from "./HistoryView";

const FILES = [{ name: "Maurf conversation", extensions: ["md"] }];
const KIND: Record<ShareItem["kind"], string> = {
  prompt: "You",
  reply: "Maurf",
  context: "Context",
  tool: "Tool",
  diff: "Changes",
  outcome: "Outcome",
};
const fail = (title: string) => (e: unknown) =>
  toast.error(title, { description: String(e) });
const day = (ms: number) =>
  new Date(ms).toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

/** Conversations and runs as files: export with a preview, the project's
 *  shared ones, and imports, read-only (share.rs). */
export function SharedChats() {
  const draft = useProjectStore((s) => s.draft);
  const viewing = useProjectStore((s) => s.viewing);
  if (viewing) return <Viewer />;
  if (draft) return <Preview draft={draft} />;
  return <Start />;
}

type Listed = Awaited<ReturnType<typeof native.shareList>>[number];

function Start() {
  const root = useProjectStore((s) => s.root);
  const session = useChatStore((s) => s.activeSessionId);
  const hasRun = useBoardStore((s) => !!(session && s.bySession[session]));
  const [listed, setListed] = useState<Listed[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!root) return;
    let live = true;
    void native.shareList(root).then(
      (l) => live && setListed(l),
      () => live && setListed([]),
    );
    return () => {
      live = false;
    };
  }, [root]);

  const openFile = async (path: string) => {
    const opened = await native.shareOpen(path);
    useProjectStore.getState().set({ viewing: opened });
  };
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    void work()
      .catch(fail("Not done"))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-3 text-[12px]">
      <section className="flex flex-col gap-2">
        <p className="leading-relaxed text-muted-foreground">
          Export a conversation or a multi-agent run as a Markdown file with its
          messages, context, diffs and outcome. You see it first, likely secrets
          are masked, and you can leave anything out.
        </p>
        <div className="flex flex-wrap gap-1">
          <Button
            size="xs"
            className="rounded-md"
            disabled={busy || !session}
            onClick={() =>
              run(
                async () => session && previewExport(await chatSource(session)),
              )
            }
          >
            Export this chat…
          </Button>
          {hasRun ? (
            <Button
              size="xs"
              variant="outline"
              className="rounded-md"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const source = session ? await runSource(session) : null;
                  if (source) await previewExport(source);
                })
              }
            >
              Export its run…
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost"
            className="rounded-md"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const path = await open({
                  multiple: false,
                  directory: false,
                  filters: FILES,
                });
                if (typeof path === "string") await openFile(path);
              })
            }
          >
            Open a file…
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="text-[11px] font-medium text-muted-foreground">
          Shared in this project (.maurf/conversations)
        </h3>
        {!root ? (
          <p className="text-muted-foreground">
            Open a folder to see its shared conversations.
          </p>
        ) : listed === null ? (
          <p className="text-muted-foreground">Looking…</p>
        ) : listed.length === 0 ? (
          <p className="leading-snug text-muted-foreground">
            None yet. Save an export to the project and commit it; teammates get
            it with their next pull.
          </p>
        ) : (
          <ul className="flex flex-col">
            {listed.map((l) => (
              <li key={l.file}>
                <button
                  type="button"
                  onClick={() => run(() => openFile(l.file))}
                  className="flex w-full flex-col rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="truncate font-medium text-foreground">
                    {l.title}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {l.kind === "run" ? "Run" : "Chat"} · {day(l.created_ms)} ·{" "}
                    {l.items} items
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ItemBody({ item }: { item: ShareItem }) {
  if (item.kind === "diff") return <UnifiedDiff text={item.text} />;
  if (
    item.kind === "prompt" ||
    item.kind === "reply" ||
    item.kind === "outcome"
  )
    return (
      <div className="px-2.5 py-2 text-[12px] [&_p]:leading-relaxed">
        <AiMessageResponse>{item.text}</AiMessageResponse>
      </div>
    );
  return (
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-border/70 px-2.5 py-2 font-mono text-[11px] text-foreground/90">
      {item.text}
    </pre>
  );
}

/** What the export holds, item by item; the user drops what should not go. */
function Preview({ draft }: { draft: SharedConversation }) {
  const drop = useProjectStore((s) => s.drop);
  const root = useProjectStore((s) => s.root);
  const set = useProjectStore((s) => s.set);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const kept = draft.items.filter((i) => !drop.includes(i.id));
  const masked = kept.reduce((n, i) => n + i.redacted, 0);
  const final = (): SharedConversation => ({ ...draft, items: kept });
  const finish = (work: Promise<string | null>) => {
    setBusy(true);
    void work
      .then((path) => {
        if (!path) return;
        toast("Exported", { description: path });
        set({ draft: null, drop: [] });
      }, fail("Not saved"))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col text-[12px]">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-2.5">
        <label
          htmlFor={titleId}
          className="text-[11px] font-medium text-muted-foreground"
        >
          Title
        </label>
        <input
          id={titleId}
          value={draft.title}
          onChange={(e) => set({ draft: { ...draft, title: e.target.value } })}
          className="h-8 rounded-md border border-border bg-card px-2.5 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <p className="text-[11.5px] text-muted-foreground">
          {kept.length} of {draft.items.length} items
          {masked ? (
            <span className="text-warning">
              {" "}
              · {masked} likely secret{masked === 1 ? "" : "s"} masked
            </span>
          ) : (
            ""
          )}
          . Uncheck what should not be shared.
        </p>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 py-2">
        {draft.items.map((item) => {
          const on = !drop.includes(item.id);
          return (
            <li
              key={item.id}
              className={cn(
                "overflow-hidden rounded-md border border-border/70 bg-card/50 [content-visibility:auto]",
                !on && "opacity-60",
              )}
            >
              <div className="flex items-center gap-2 px-2 py-1.5">
                <input
                  type="checkbox"
                  checked={on}
                  aria-label={`Share ${KIND[item.kind]}: ${item.title}`}
                  onChange={() =>
                    set({
                      drop: on
                        ? [...drop, item.id]
                        : drop.filter((d) => d !== item.id),
                    })
                  }
                  className="size-3.5 shrink-0 accent-[var(--mf-brand-strong)]"
                />
                <button
                  type="button"
                  aria-expanded={open === item.id}
                  onClick={() => setOpen(open === item.id ? null : item.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                    {KIND[item.kind]}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {item.kind === "prompt" || item.kind === "reply"
                      ? item.text.split("\n")[0]
                      : item.title}
                  </span>
                  {item.redacted ? (
                    <span className="shrink-0 text-[10.5px] text-warning">
                      {item.redacted} masked
                    </span>
                  ) : null}
                </button>
              </div>
              {open === item.id ? <ItemBody item={item} /> : null}
            </li>
          );
        })}
      </ul>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-t border-border px-3 py-2">
        <Button
          size="xs"
          variant="ghost"
          className="mr-auto rounded-md"
          onClick={() => set({ draft: null, drop: [] })}
        >
          Cancel
        </Button>
        <Button
          size="xs"
          variant="outline"
          className="rounded-md"
          disabled={busy || kept.length === 0}
          onClick={() =>
            finish(
              save({
                defaultPath: `${draft.title.replace(/[^\w.-]+/g, "-").slice(0, 60) || "conversation"}.md`,
                filters: FILES,
              }).then((path) =>
                path ? native.shareSave(final(), path, null) : null,
              ),
            )
          }
        >
          Save as file…
        </Button>
        {root ? (
          <Button
            size="xs"
            className="rounded-md"
            disabled={busy || kept.length === 0}
            onClick={() => finish(native.shareSave(final(), null, root))}
          >
            Save to project
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** An imported conversation, read-only, with the way to go on from it. */
function Viewer() {
  const viewing = useProjectStore((s) => s.viewing);
  const set = useProjectStore((s) => s.set);
  if (!viewing) return null;
  const { shared, turns } = viewing;
  return (
    <div className="flex min-h-0 flex-1 flex-col text-[12px]">
      <div className="flex shrink-0 flex-col gap-0.5 border-b border-border px-3 py-2.5">
        <h3 className="line-clamp-2 text-[13px] font-semibold text-foreground">
          {shared.title}
        </h3>
        <p className="text-[11px] text-muted-foreground">
          {shared.kind === "run" ? "Multi-agent run" : "Conversation"} ·{" "}
          {day(shared.created_ms)} · read-only
        </p>
      </div>
      <ol
        aria-label="Shared conversation"
        className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-2 py-2"
      >
        {shared.items.map((item) => (
          <li
            key={item.id}
            className="overflow-hidden rounded-md border border-border/70 bg-card/50 [content-visibility:auto]"
          >
            {item.kind === "prompt" ||
            item.kind === "reply" ||
            item.kind === "outcome" ? (
              <>
                <p className="px-2.5 pt-1.5 text-[11px] font-medium text-muted-foreground">
                  {KIND[item.kind]}
                </p>
                <ItemBody item={item} />
              </>
            ) : (
              <details>
                <summary className="cursor-pointer px-2.5 py-1.5 text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="font-medium text-muted-foreground">
                    {KIND[item.kind]}
                  </span>{" "}
                  <span className="text-foreground">{item.title}</span>
                </summary>
                <ItemBody item={item} />
              </details>
            )}
          </li>
        ))}
      </ol>
      <div className="flex shrink-0 justify-end gap-1 border-t border-border px-3 py-2">
        <Button
          size="xs"
          variant="ghost"
          className="mr-auto rounded-md"
          onClick={() => set({ viewing: null })}
        >
          Close
        </Button>
        <Button
          size="xs"
          className="rounded-md"
          disabled={turns.length === 0}
          onClick={() => {
            continueFrom(shared.title, turns);
            set({ viewing: null });
          }}
        >
          Continue in a new chat
        </Button>
      </div>
    </div>
  );
}
