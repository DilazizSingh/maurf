import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MediaPreview } from "./MediaPreview";

describe.each(["video", "audio"] as const)("%s preview", (kind) => {
  it.each([false, true])("renders the player with active=%s", (active) => {
    const html = renderToStaticMarkup(
      createElement(MediaPreview, {
        kind,
        path: "C:/media/clip.mp4",
        src: "asset://localhost/preview",
        active,
        onOpenAsText: () => {},
      }),
    );
    expect(html).toContain(`<${kind}`);
    expect(html).toContain('preload="metadata"');
    expect(html).toContain('src="asset://localhost/preview"');
    expect(html).not.toContain("autoplay");
    // Maurf's own controls, not the webview's.
    expect(html).not.toContain('controls=""');
    for (const label of [
      "Play",
      "Seek",
      "Loop",
      "Playback speed",
      "Mute",
      "Volume",
    ])
      expect(html).toContain(`aria-label="${label}"`);
    const media = html.slice(html.indexOf(`<${kind}`));
    const classes = media.slice(0, media.indexOf(">"));
    expect(classes.includes("hidden")).toBe(!active || kind === "audio");
  });
});
