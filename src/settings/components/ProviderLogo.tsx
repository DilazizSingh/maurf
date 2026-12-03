import { cn } from "@/lib/utils";
import type { ProviderId } from "@/modules/ai/config";
import anthropic from "../../../provider_logos/claude.png";
import cerebras from "../../../provider_logos/cerebras.webp";
import deepseek from "../../../provider_logos/deepseek.webp";
import google from "../../../provider_logos/gemini.webp";
import groq from "../../../provider_logos/groq.png";
import mistral from "../../../provider_logos/mistral.png";
import nvidia from "../../../provider_logos/nvidia.png";
import openrouter from "../../../provider_logos/open_router.png";
import openai from "../../../provider_logos/openai.webp";
import xai from "../../../provider_logos/XAI_Logo.svg.webp";
import { ProviderIcon } from "./ProviderIcon";

/** Brand marks from provider_logos/. Local and custom providers have none and
 *  keep their glyph. */
const LOGOS: Partial<Record<ProviderId, string>> = {
  openai,
  anthropic,
  google,
  xai,
  cerebras,
  groq,
  deepseek,
  mistral,
  openrouter,
  nvidia,
};

// Cerebras ships a full orange tile; it fills the chip instead of sitting in it.
const FULL_BLEED: ReadonlySet<ProviderId> = new Set(["cerebras"]);

/**
 * A provider's logo on a neutral white chip in both themes: OpenAI, xAI and
 * Groq ship black-only marks that would vanish on dark surfaces, and one chip
 * for every logo keeps the list even. Marks are never recolored.
 */
export function ProviderLogo({
  provider,
  size = 22,
  className,
}: {
  provider: ProviderId;
  size?: number;
  className?: string;
}) {
  const src = LOGOS[provider];
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden rounded-[6px] ring-1",
        src
          ? "bg-white ring-black/10 dark:ring-white/15"
          : "bg-muted text-muted-foreground ring-border",
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className={
            FULL_BLEED.has(provider)
              ? "size-full object-cover"
              : "size-[76%] object-contain"
          }
        />
      ) : (
        <ProviderIcon provider={provider} size={Math.round(size * 0.62)} />
      )}
    </span>
  );
}
