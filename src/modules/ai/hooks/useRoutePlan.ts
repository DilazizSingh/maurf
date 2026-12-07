import { usePreferencesStore } from "@/modules/settings/preferences";
import { useEffect, useState } from "react";
import { useCapsStore } from "../lib/modelCaps";
import { loadGatewayModels, planRoutes, type RoutePlan } from "../lib/routing";
import { useChatStore } from "../store/chatStore";
import { useModelPrefs } from "./useModelOptions";

type State = { plan: RoutePlan | null; error: string | null };

/** Which model Auto would use for each kind of work; an error when it has none. */
export function useRoutePlan(enabled = true): State {
  const [state, setState] = useState<State>({ plan: null, error: null });
  const apiKeys = useChatStore((s) => s.apiKeys);
  const invalid = useChatStore((s) => s.invalidProviders);
  const selected = useChatStore((s) => s.selectedModelId);
  const prefs = useModelPrefs();
  const routing = usePreferencesStore((s) => s.routing);
  const caps = useCapsStore((s) => s.caps);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key may be a gateway's
  useEffect(() => {
    if (enabled) loadGatewayModels().catch(() => {});
  }, [enabled, apiKeys]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: what the plan is made from
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    planRoutes().then(
      (plan) => live && setState({ plan, error: null }),
      (e) => live && setState({ plan: null, error: String(e) }),
    );
    return () => {
      live = false;
    };
  }, [enabled, apiKeys, invalid, selected, prefs, routing, caps]);

  return state;
}
