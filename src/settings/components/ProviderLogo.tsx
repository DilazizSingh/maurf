import { cn } from "@/lib/utils";
import type { ProviderId } from "@/modules/ai/config";
// 128px derivatives of provider_logos/ (shown at <=22 CSS px). Kept as files:
// inlined, their base64 would land in the AI panel's JS chunk.
import anthropic from "@/assets/provider-logos/claude.webp?no-inline";
import cerebras from "@/assets/provider-logos/cerebras.webp?no-inline";
import deepseek from "@/assets/provider-logos/deepseek.webp?no-inline";
import google from "@/assets/provider-logos/gemini.webp?no-inline";
import groq from "@/assets/provider-logos/groq.webp?no-inline";
import mistral from "@/assets/provider-logos/mistral.webp?no-inline";
import nvidia from "@/assets/provider-logos/nvidia.webp?no-inline";
import openrouter from "@/assets/provider-logos/open_router.webp?no-inline";
import openai from "@/assets/provider-logos/openai.webp?no-inline";
import xai from "@/assets/provider-logos/XAI_Logo.webp?no-inline";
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
