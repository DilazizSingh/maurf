import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { currentWorkspaceEnv } from "@/modules/workspace";
import {
  FileVideoIcon,
  LinkSquare02Icon,
  MusicNote01Icon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  VolumeHighIcon,
  VolumeMute02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { fileName, formatBytes, openWithDefaultApp } from "./lib/fileActions";
import {
  bindMediaPlayback,
  formatDuration,
  mediaKeyAction,
  releaseMedia,
} from "./lib/mediaPreview";
import { FORCE_READ_LIMIT } from "./lib/useDocument";

type Props = {
  kind: "video" | "audio";
  path: string;
  src: string;
  /** False while the tab or the window is in the background: playback pauses. */
  active: boolean;
  onOpenAsText: () => void;
};

/** From the container headers, by Rust (fs/media.rs). */
type MediaInfo = {
  size: number;
  container: string | null;
  video: string | null;
  audio: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
};

const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const SEEK_SECONDS = 5;

const INITIAL = {
  playing: false,
  time: 0,
  duration: Number.NaN,
  ready: false,
  error: false,
  width: 0,
  height: 0,
};

/** Video and audio viewer on the webview's own decoders. */
export function MediaPreview({ kind, path, src, active, onOpenAsText }: Props) {
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const [state, setState] = useState(INITIAL);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [rate, setRate] = useState(1);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [poster, setPoster] = useState<string | null>(null);
  const name = fileName(path);

  const bindMedia = useCallback(
    (media: HTMLMediaElement | null) => {
      mediaRef.current = media;
      if (media) return bindMediaPlayback(media, active);
    },
    [active],
  );
  useEffect(() => {
    const media = mediaRef.current;
    return () => {
      if (media) releaseMedia(media);
    };
  }, []);

  useEffect(() => {
    let live = true;
    invoke<MediaInfo>("media_info", { path, workspace: currentWorkspaceEnv() })
      .then((value) => live && setInfo(value))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path]);

  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.volume = volume;
    media.muted = muted;
  }, [volume, muted]);
  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.defaultPlaybackRate = rate;
    media.playbackRate = rate;
  }, [rate]);

  // A video track the webview cannot decode plays as sound only: treat it as unplayable.
  const failed =
    state.error ||
    (kind === "video" && state.ready && state.width === 0 && !!info?.video);
  const audioOnly = kind === "audio" || (state.ready && state.width === 0);

  useEffect(() => {
    if (failed) mediaRef.current?.pause();
  }, [failed]);

  useEffect(() => {
    if (!failed || kind !== "video") return;
    let live = true;
    let url: string | null = null;
    invoke<ArrayBuffer>("media_poster", {
      path,
      workspace: currentWorkspaceEnv(),
    })
      .then((bytes) => {
        if (!live) return;
        url = URL.createObjectURL(new Blob([bytes], { type: "image/bmp" }));
        setPoster(url);
      })
      .catch(() => {});
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [failed, kind, path]);

  const toggle = useCallback(() => {
    const media = mediaRef.current;
    if (!media || failed) return;
    if (media.paused || media.ended) void media.play().catch(() => {});
    else media.pause();
  }, [failed]);

  const seekTo = useCallback((time: number) => {
    const media = mediaRef.current;
    if (!media || !Number.isFinite(media.duration)) return;
    media.currentTime = Math.min(Math.max(time, 0), media.duration);
    setState((s) => ({ ...s, time: media.currentTime }));
  }, []);

  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    const action = mediaKeyAction(e, e.target as Element);
    if (!action) return;
    // Capture phase, so the seek slider does not also step.
    e.preventDefault();
    e.stopPropagation();
    if (action === "toggle") toggle();
    else
      seekTo(
        (mediaRef.current?.currentTime ?? 0) +
          (action === "back" ? -SEEK_SECONDS : SEEK_SECONDS),
      );
  };

  const Media = kind;
  const width = state.width || info?.width || 0;
  const height = state.width ? state.height : (info?.height ?? 0);
  const duration = Number.isFinite(state.duration)
    ? state.duration
    : (info?.duration ?? Number.NaN);
  const codec = [info?.video, info?.audio].filter(Boolean).join(" / ");
  const facts: [string, string | null][] = [
    ["Resolution", width && height ? `${width}×${height}` : null],
    [
      "Duration",
      Number.isFinite(duration) && duration > 0
        ? formatDuration(duration)
        : null,
    ],
    ["Codec", codec || null],
    ["Format", info?.container ?? null],
    ["Size", info ? formatBytes(info.size) : null],
  ];
  const seekable = Number.isFinite(state.duration) && state.duration > 0;

  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focusing the player is what lets Space and the arrows control it
      tabIndex={0}
      aria-label={`${kind === "audio" ? "Audio" : "Video"} player: ${name}`}
      onKeyDownCapture={onKeyDownCapture}
      className="flex h-full min-h-0 flex-col bg-background outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/50"
    >
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
        <Media
          ref={bindMedia}
          src={src}
          preload="metadata"
          loop={loop}
          onClick={toggle}
          onLoadedMetadata={(e) => {
            const media = e.currentTarget;
            const video = media instanceof HTMLVideoElement ? media : null;
            setState((s) => ({
              ...s,
              ready: true,
              duration: media.duration,
              width: video?.videoWidth ?? 0,
              height: video?.videoHeight ?? 0,
            }));
          }}
          onDurationChange={(e) => {
            const value = e.currentTarget.duration;
            setState((s) => ({ ...s, duration: value }));
          }}
          onTimeUpdate={(e) => {
            const value = e.currentTarget.currentTime;
            setState((s) => ({ ...s, time: value }));
          }}
          onPlay={() => setState((s) => ({ ...s, playing: true }))}
          onPause={() => setState((s) => ({ ...s, playing: false }))}
          onError={() => setState((s) => ({ ...s, error: true }))}
          className={cn(
            "h-full w-full object-contain",
            (!active || audioOnly || failed) && "hidden",
          )}
        />
        {failed ? (
          <div className="flex max-w-md flex-col items-center gap-3 text-center">
            {poster ? (
              <img
                src={poster}
                alt={`First frame of ${name}`}
                className="max-h-[50vh] max-w-full rounded-md border border-border object-contain shadow-sm"
              />
            ) : (
              <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-muted/50 text-muted-foreground">
                <HugeiconsIcon
                  icon={kind === "audio" ? MusicNote01Icon : FileVideoIcon}
                  size={22}
                  strokeWidth={1.75}
                />
              </div>
            )}
            <div className="break-all text-sm font-medium text-foreground">
              {name}
            </div>
            <p className="text-xs text-muted-foreground">
              Maurf can't play this {kind === "audio" ? "audio" : "video"}{" "}
              format.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void openWithDefaultApp(path)}
              >
                <HugeiconsIcon
                  icon={LinkSquare02Icon}
                  data-icon="inline-start"
                />
                Open in default player
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!info || info.size > FORCE_READ_LIMIT}
                onClick={onOpenAsText}
              >
                Open as text
              </Button>
            </div>
          </div>
        ) : (
          audioOnly && (
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="flex size-16 items-center justify-center rounded-2xl border border-border bg-muted/50 text-muted-foreground">
                <HugeiconsIcon icon={MusicNote01Icon} size={28} />
              </div>
              <div className="break-all text-sm font-medium text-foreground">
                {name}
              </div>
            </div>
          )
        )}
        {!state.ready && !failed && (
          <Spinner className="absolute size-5 text-muted-foreground" />
        )}
      </div>
      {!failed && (
        <div className="flex flex-col gap-1 border-t border-border px-3 pt-2.5 pb-1.5 text-xs">
          <Slider
            aria-label="Seek"
            title="Seek (← →)"
            min={0}
            max={seekable ? state.duration : 1}
            step={0.1}
            value={[seekable ? state.time : 0]}
            disabled={!seekable}
            onValueChange={([value]) => seekTo(value)}
            className="px-1"
          />
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={state.playing ? "Pause" : "Play"}
              title={state.playing ? "Pause (Space)" : "Play (Space)"}
              disabled={!state.ready}
              onClick={toggle}
            >
              <HugeiconsIcon icon={state.playing ? PauseIcon : PlayIcon} />
            </Button>
            <span className="mr-auto shrink-0 tabular-nums text-muted-foreground">
              {formatDuration(state.time)} / {formatDuration(state.duration)}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Loop"
              aria-pressed={loop}
              title="Loop"
              onClick={() => setLoop((v) => !v)}
              className={cn(
                loop ? "bg-muted text-foreground" : "text-muted-foreground",
              )}
            >
              <HugeiconsIcon icon={RepeatIcon} />
            </Button>
            <Select
              value={String(rate)}
              onValueChange={(v) => setRate(Number(v))}
            >
              <SelectTrigger
                size="sm"
                aria-label="Playback speed"
                className="h-7 w-[4.5rem] text-[12px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RATES.map((value) => (
                  <SelectItem
                    key={value}
                    value={String(value)}
                    className="text-[12px]"
                  >
                    {value}×
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={muted ? "Unmute" : "Mute"}
              title={muted ? "Unmute" : "Mute"}
              onClick={() => setMuted((v) => !v)}
            >
              <HugeiconsIcon
                icon={muted || volume === 0 ? VolumeMute02Icon : VolumeHighIcon}
              />
            </Button>
            <div data-media-volume className="w-16 shrink-0 pr-1">
              <Slider
                aria-label="Volume"
                min={0}
                max={1}
                step={0.05}
                value={[muted ? 0 : volume]}
                onValueChange={([value]) => {
                  setVolume(value);
                  setMuted(value === 0);
                }}
              />
            </div>
          </div>
        </div>
      )}
      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-3 py-1.5 text-[11px]">
        {facts.map(
          ([label, value]) =>
            value && (
              <div key={label} className="flex gap-1.5">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="tabular-nums text-foreground/85">{value}</dd>
              </div>
            ),
        )}
      </dl>
    </section>
  );
}
