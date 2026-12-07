import {
  type CustomEndpoint,
  customEndpointOf,
  type ProviderId,
} from "@/modules/ai/config";
import { useCapsStore } from "@/modules/ai/lib/modelCaps";
import type { Preferences } from "@/modules/settings/store";

export type AutocompleteChoice = {
  provider: ProviderId;
  modelId: string;
  endpoint?: CustomEndpoint;
};

/** The model inline completion uses: the one picked in Settings, or the
 *  fastest that is connected. Null when nothing is. */
export function autocompleteChoice(s: Preferences): AutocompleteChoice | null {
  const provider = s.autocompleteProvider;
  if (provider === "auto") {
    const auto = useCapsStore.getState().autocomplete;
    if (!auto) return null;
    const endpoint =
      auto.provider === "openai-compatible"
        ? s.customEndpoints.find(
            (e) => e.modelId.trim() === auto.model && e.baseURL.trim() === auto.baseUrl,
          )
        : undefined;
    return { provider: auto.provider, modelId: auto.model, endpoint };
  }
  if (provider === "openai-compatible") {
    // autocompleteModelId holds the compat- id of the chosen endpoint.
    const endpoint = customEndpointOf(s.autocompleteModelId, s.customEndpoints);
    return { provider, modelId: endpoint?.modelId ?? "", endpoint };
  }
  const own: Partial<Record<ProviderId, string>> = {
    lmstudio: s.lmstudioModelId,
    mlx: s.mlxModelId,
    ollama: s.ollamaModelId,
    openrouter: s.openrouterModelId,
  };
  return { provider, modelId: own[provider] ?? s.autocompleteModelId };
}
