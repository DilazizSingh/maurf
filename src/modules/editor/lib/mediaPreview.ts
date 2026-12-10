type MediaPlayback = Pick<
  HTMLMediaElement,
  "pause" | "addEventListener" | "removeEventListener"
>;

export function bindMediaPlayback(media: MediaPlayback, active: boolean) {
  const pause = () => media.pause();
  if (!active) {
    pause();
    media.addEventListener("play", pause);
  }
  return () => {
    media.removeEventListener("play", pause);
    pause();
  };
}

/** A closed viewer drops its decoder and buffers now, not at garbage collection. */
export function releaseMedia(
  media: Pick<HTMLMediaElement, "pause" | "removeAttribute" | "load">,
) {
  media.pause();
  media.removeAttribute("src");
  media.load();
}

/** 0:05, 4:00, 1:02:03; "--:--" while unknown. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export type MediaKeyAction = "toggle" | "back" | "forward";

type Keys = Pick<
  KeyboardEvent,
  "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
>;

/** Space plays or pauses and the arrows seek, unless the focused control
 * owns the key: Space presses a button, volume and speed keep their arrows. */
export function mediaKeyAction(
  e: Keys,
  target: Pick<Element, "closest"> | null,
): MediaKeyAction | null {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (
    target?.closest(
      '[data-media-volume], [role="combobox"], [role="listbox"], input, select, textarea',
    )
  )
    return null;
  if (e.key === " ") return target?.closest("button") ? null : "toggle";
  if (e.key === "ArrowLeft") return "back";
  if (e.key === "ArrowRight") return "forward";
  return null;
}
