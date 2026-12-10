import { describe, expect, it, vi } from "vitest";
import {
  bindMediaPlayback,
  formatDuration,
  mediaKeyAction,
  releaseMedia,
} from "./mediaPreview";

describe("formatDuration", () => {
  it("formats minutes and hours, and unknown durations", () => {
    expect(formatDuration(5.9)).toBe("0:05");
    expect(formatDuration(240)).toBe("4:00");
    expect(formatDuration(3723)).toBe("1:02:03");
    expect(formatDuration(Number.NaN)).toBe("--:--");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("--:--");
  });
});

describe("mediaKeyAction", () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
    key: k,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods,
  });
  // `closest` matches when the selector list names the element's own selector.
  const inside = (selector: string) => ({
    closest: (list: string) =>
      list.split(",").some((s) => s.trim() === selector) ? {} : null,
  });

  it("toggles on Space and seeks on the arrows", () => {
    expect(mediaKeyAction(key(" "), inside("div"))).toBe("toggle");
    expect(mediaKeyAction(key("ArrowLeft"), inside("div"))).toBe("back");
    expect(mediaKeyAction(key("ArrowRight"), null)).toBe("forward");
    expect(mediaKeyAction(key("Enter"), null)).toBeNull();
  });

  it("leaves keys to the focused control that owns them", () => {
    expect(mediaKeyAction(key(" "), inside("button"))).toBeNull();
    expect(mediaKeyAction(key("ArrowRight"), inside("button"))).toBe("forward");
    expect(
      mediaKeyAction(key("ArrowLeft"), inside("[data-media-volume]")),
    ).toBeNull();
    expect(mediaKeyAction(key(" "), inside('[role="combobox"]'))).toBeNull();
    expect(
      mediaKeyAction(key("ArrowLeft", { ctrlKey: true }), null),
    ).toBeNull();
  });
});

describe("releaseMedia", () => {
  it("pauses, drops the source and reloads so the decoder is freed", () => {
    const calls: string[] = [];
    releaseMedia({
      pause: () => calls.push("pause"),
      removeAttribute: (name: string) => calls.push(`remove ${name}`),
      load: () => calls.push("load"),
    });
    expect(calls).toEqual(["pause", "remove src", "load"]);
  });
});

describe("media playback lifecycle", () => {
  function mediaElement() {
    return Object.assign(new EventTarget(), {
      pause: vi.fn(),
      play: vi.fn(),
      currentTime: 42,
    });
  }

  it("pauses a preview that mounts while inactive and rejects later playback", () => {
    const media = mediaElement();
    const dispose = bindMediaPlayback(media, false);
    expect(media.pause).toHaveBeenCalledOnce();
    media.dispatchEvent(new Event("play"));
    expect(media.pause).toHaveBeenCalledTimes(2);
    expect(media.currentTime).toBe(42);
    dispose();
  });

  it("allows active playback and pauses when the preview closes", () => {
    const media = mediaElement();
    const dispose = bindMediaPlayback(media, true);
    media.dispatchEvent(new Event("play"));
    expect(media.pause).not.toHaveBeenCalled();
    dispose();
    expect(media.pause).toHaveBeenCalledOnce();
  });

  it("pauses on tab switch and requires explicit playback after returning", () => {
    const media = mediaElement();
    const leaveActive = bindMediaPlayback(media, true);
    leaveActive();
    const leaveHidden = bindMediaPlayback(media, false);
    expect(media.pause).toHaveBeenCalled();
    leaveHidden();
    const close = bindMediaPlayback(media, true);
    media.pause.mockClear();
    expect(media.play).not.toHaveBeenCalled();
    media.dispatchEvent(new Event("play"));
    expect(media.pause).not.toHaveBeenCalled();
    expect(media.currentTime).toBe(42);
    close();
  });

  it("removes the playback listener when an inactive preview is detached", () => {
    const media = mediaElement();
    const dispose = bindMediaPlayback(media, false);
    dispose();
    media.pause.mockClear();
    media.dispatchEvent(new Event("play"));
    expect(media.pause).not.toHaveBeenCalled();
  });
});
