import { usePreferencesStore } from "@/modules/settings/preferences";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import type { ProviderId } from "../config";
import { loadCaps, refreshLists, reloadCaps, useCapsStore } from "../lib/modelCaps";
import { type ModelRef, modelRef, optionRef } from "../lib/modelOptions";
import { endpointTarget, type ModelTarget } from "../lib/modelTarget";
import { loadGatewayModels } from "../lib/routing";
import { useChatStore } from "../store/chatStore";
import { useModelGroups, useModelPrefs } from "./useModelOptions";

/** Startup and typing come before asking providers about their models. */
const REFRESH_DELAY_MS = 2_500;

/**
 * Keeps what is known about the connected models current: asks the registry
 * again when keys, models or overrides change, and has it read the providers'
 * own lists in the background.
 */
export function useModelRegistry(keysLoaded: boolean): void {
  const hydrated = usePreferencesStore((s) => s.hydrated);
  const ready = keysLoaded && hydrated;
  const apiKeys = useChatStore((s) => s.apiKeys);
  const endpointKeys = useChatStore((s) => s.customEndpointKeys);
  // A local server is asked again when its model is picked.
  const selected = useChatStore((s) => s.selectedModelId);
  const prefs = useModelPrefs();
  const groups = useModelGroups();

  useEffect(() => {
    if (!ready) return;
    const update = () => {
      const connected: ModelRef[] = groups.flatMap((g) =>
        g.options
          .filter((o) => o.modelId !== "openai-compatible-custom")
          .map((o) => optionRef(o, prefs)),
      );
      void loadCaps(connected);
      invoke<ModelRef | null>("ai_autocomplete_model", { connected })
        .then((autocomplete) => useCapsStore.setState({ autocomplete }))
        .catch(() => {});
    };
    update();
    const unlisten = listen("maurf:models-changed", () => {
      void reloadCaps();
      update();
    });
    return () => void unlisten.then((un) => un());
  }, [ready, groups, prefs]);

  const auto = useChatStore((s) => s.autoModel);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key may be a gateway's
  useEffect(() => {
    if (ready && auto) loadGatewayModels().catch(() => {});
  }, [ready, auto, apiKeys]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: see `selected`
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      const keyed: ProviderId[] = ["openrouter", "anthropic", "google", "mistral", "groq", "xai"];
      const targets: ModelTarget[] = [
        ...keyed.flatMap((provider) => {
          const apiKey = apiKeys[provider];
          return apiKey ? [{ provider, model: "", label: "", apiKey }] : [];
        }),
        ...["ollama-local", "lmstudio-local"].map((id) => ({ ...modelRef(id, prefs), label: "" })),
        ...prefs.customEndpoints.map((e) =>
          endpointTarget(e, endpointKeys, apiKeys["openai-compatible"]),
        ),
      ];
      const usable = targets.filter((t) => t.apiKey || (t.model && t.baseUrl));
      if (usable.length > 0) refreshLists(usable).catch(() => {});
    }, REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ready, apiKeys, endpointKeys, prefs, selected]);
}
