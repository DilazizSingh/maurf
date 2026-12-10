import { Alert02Icon, Cancel01Icon, Image01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { type RefObject, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { nativeDropClientPoint } from "@/lib/nativeDropPoint";
import { IS_WINDOWS } from "@/lib/platform";
import { pickModel, useModelGroups, useModelPrefs } from "../hooks/useModelOptions";
import { useComposer } from "../lib/composer";
import { loadCaps, refKey, useCapsStore } from "../lib/modelCaps";
import { modelLabel, modelRef, optionRef } from "../lib/modelOptions";
import { useAgentsStore } from "../store/agentsStore";
import { roleModel } from "../store/chatRuntime";
import { useChatStore } from "../store/chatStore";
import { useTaskStore } from "../store/taskStore";
import { LinkButton } from "./PlanDraft";

type Shown = { name: string; thumb: string; id?: string };

/** The image enlarged over the AI panel, if any. */
const usePreview = create<{ shown: Shown | null }>(() => ({ shown: null }));

/**
 * One attached image as its thumbnail (never the full image). Click enlarges it
 * inside the panel. Without a thumbnail it shows a spinner while `loading`,
 * else a plain image icon (chats saved before thumbnails existed).
 */
export function ImageThumb({
  name,
  thumb,
  id,
  loading,
  onRemove,
}: {
  name: string;
  thumb?: string;
  id?: string;
  loading?: boolean;
  onRemove?: () => void;
}) {
  return (
    <div className="group relative size-14 shrink-0 overflow-hidden rounded-md border border-border/50 bg-foreground/[0.04] animate-in fade-in-0 zoom-in-95 duration-150">
      {thumb ? (
        <button
          type="button"
          title={name}
          aria-label={`Enlarge ${name}`}
          onClick={() => usePreview.setState({ shown: { name, thumb, id } })}
          className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <img src={thumb} alt={name} draggable={false} className="size-full object-cover" />
        </button>
      ) : (
        <div className="grid size-full place-items-center text-muted-foreground" title={loading ? `${name} · preparing` : name}>
          {loading ? (
            <Spinner className="size-3.5" />
          ) : (
            <HugeiconsIcon icon={Image01Icon} size={16} strokeWidth={1.6} />
          )}
        </div>
      )}
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name}`}
          className="absolute top-0.5 right-0.5 grid size-4 place-items-center rounded-full bg-background/90 text-foreground/80 opacity-0 shadow-sm outline-none transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={9} strokeWidth={2.4} />
        </button>
      ) : null}
    </div>
  );
}

/** The composer's images above the input, and why any were refused. */
export function ImageTray() {
  const c = useComposer();
  const images = c.files.filter((f) => f.kind === "image");
  if (images.length === 0 && !c.notice) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {c.notice ? (
        <div role="alert" className="maurf-pill-in flex items-start gap-1.5 px-0.5 text-[11px] leading-snug text-foreground/80">
          <HugeiconsIcon icon={Alert02Icon} size={11} strokeWidth={1.9} className="mt-px shrink-0 text-warning" />
          <span className="min-w-0 flex-1">{c.notice}</span>
          <button
            type="button"
            onClick={c.dismissNotice}
            aria-label="Dismiss"
            className="shrink-0 rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HugeiconsIcon icon={Cancel01Icon} size={10} strokeWidth={2.2} />
          </button>
        </div>
      ) : null}
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {images.map((f) => (
            <ImageThumb
              key={f.id}
              name={f.name}
              thumb={f.url}
              id={f.imageId}
              loading={f.loading}
              onRemove={() => c.removeFile(f.id)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The enlarged image, docked over the AI panel. Esc or a click closes it. */
export function ImagePreview() {
  const shown = usePreview((s) => s.shown);
  const [stored, setStored] = useState<string | null>(null);

  useEffect(() => {
    setStored(null);
    if (!shown?.id) return;
    let url: string | null = null;
    let live = true;
    invoke<ArrayBuffer>("ai_image_preview", { id: shown.id })
      .then((bytes) => {
        if (!live) return;
        url = URL.createObjectURL(new Blob([bytes]));
        setStored(url);
      })
      .catch(() => {}); // The thumbnail stays.
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      usePreview.setState({ shown: null });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shown]);

  if (!shown) return null;
  const close = () => usePreview.setState({ shown: null });
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes it, from the window listener above
    <div
      role="dialog"
      aria-modal="true"
      aria-label={shown.name}
      onClick={close}
      className="absolute inset-0 z-40 flex cursor-zoom-out flex-col items-center justify-center gap-2 bg-background/92 p-4 backdrop-blur-sm animate-in fade-in-0 duration-150"
    >
      <img
        src={stored ?? shown.thumb}
        alt={shown.name}
        decoding="async"
        className={cn(
          "max-h-[calc(100%-2rem)] max-w-full rounded-md border border-border/50 object-contain shadow-lg",
          !stored && "min-w-[50%] blur-[1px]",
        )}
      />
      <span className="max-w-full truncate text-[11px] text-muted-foreground">{shown.name} · Esc to close</span>
    </div>
  );
}

/**
 * Warns before images go to a model not known to read them, with the ways on:
 * a connected model that can, without the images, or as they are (a model
 * Maurf knows nothing about may still read them).
 */
export function VisionWarning({ sessionId }: { sessionId: string }) {
  const c = useComposer();
  const setGap = c.setVisionGap;
  const prefs = useModelPrefs();
  const auto = useChatStore((s) => s.autoModel);
  const selected = useChatStore((s) => s.selectedModelId);
  const apiKeys = useChatStore((s) => s.apiKeys);
  const roleId = useTaskStore((s) => s.bySession[sessionId]?.role);
  const role = useAgentsStore((s) => s.roles.find((r) => r.id === roleId));
  const pinned = roleModel(role, apiKeys);
  // Auto picks a model that reads images by itself.
  const modelId = auto && !pinned ? null : (pinned ?? selected);
  const hasImages = c.files.some((f) => f.kind === "image");
  const caps = useCapsStore((s) => s.caps);
  const ref = modelId && hasImages ? modelRef(modelId, prefs) : null;
  const key = ref && refKey(ref);
  const gap = !!key && caps[key]?.vision === false;
  const options = useModelGroups().flatMap((g) => g.options);
  const better = gap ? options.find((o) => caps[refKey(optionRef(o, prefs))]?.vision) : undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the ref
  useEffect(() => {
    if (ref) void loadCaps([ref]);
  }, [key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per warning; the list is rebuilt every render
  useEffect(() => {
    if (gap) void loadCaps(options.map((o) => optionRef(o, prefs)));
  }, [gap]);
  useEffect(() => {
    setGap(gap);
    return () => setGap(false);
  }, [gap, setGap]);

  if (!gap || !modelId) return null;
  return (
    <div role="status" className="rounded-md border border-border/60 bg-card/50 px-2.5 py-2 text-[11.5px]">
      <p className="font-medium text-foreground">{modelLabel(modelId, prefs)} may not read images</p>
      <p className="mt-0.5 leading-snug text-muted-foreground">
        {better ? "Switch to a connected model that can, or send" : "Send"} the message without the images.
      </p>
      <div className="mt-1.5 flex flex-wrap justify-end gap-1">
        <LinkButton onClick={() => c.submit("force")}>Send anyway</LinkButton>
        <LinkButton strong={!better} onClick={() => c.submit("drop")}>
          Send without images
        </LinkButton>
        {better ? (
          <LinkButton strong onClick={() => pickModel(better)}>
            Switch to {better.label}
          </LinkButton>
        ) : null}
      </div>
    </div>
  );
}

/** Files dropped from the OS onto `ref`'s element; true while a drag is over it. */
export function useFileDrop(ref: RefObject<HTMLElement | null>, onPaths: (paths: string[]) => void): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef(onPaths);
  latest.current = onPaths;
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const inside = (position: { x: number; y: number }) => {
      const { x, y } = nativeDropClientPoint(position, IS_WINDOWS, window.devicePixelRatio);
      const r = ref.current?.getBoundingClientRect();
      return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    void getCurrentWebview()
      .onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === "leave") return setOver(false);
        const hit = inside(p.position);
        if (p.type !== "drop") return setOver(hit);
        setOver(false);
        if (hit && p.paths.length) latest.current(p.paths);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((err) => console.error("[maurf] AI panel drop listen failed:", err));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [ref]);
  return over;
}
