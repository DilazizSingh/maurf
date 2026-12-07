import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  setNvidiaModelId,
  setOpenrouterModelId,
} from "@/modules/settings/store";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { PROVIDERS, providerNeedsKey } from "../config";
import { checkProviderKey } from "../lib/keyCheck";
import {
  buildModelGroups,
  type ModelGroup,
  type ModelOption,
  type ModelPrefs,
  modelLabel,
  providerOfModel,
  pushRecentKey,
  type RemoteLists,
  readRecentKeys,
  selectedOptionKey,
} from "../lib/modelOptions";
import { readStoredModelId, useChatStore } from "../store/chatStore";

const pickPrefs = (s: ModelPrefs): ModelPrefs => ({
  lmstudioBaseURL: s.lmstudioBaseURL,
  lmstudioModelId: s.lmstudioModelId,
  mlxBaseURL: s.mlxBaseURL,
  mlxModelId: s.mlxModelId,
  ollamaBaseURL: s.ollamaBaseURL,
  ollamaModelId: s.ollamaModelId,
  openaiCompatibleBaseURL: s.openaiCompatibleBaseURL,
  openaiCompatibleModelId: s.openaiCompatibleModelId,
  openaiCompatibleContextLimit: s.openaiCompatibleContextLimit,
  openrouterModelId: s.openrouterModelId,
  openrouterContextLimit: s.openrouterContextLimit,
  nvidiaModelId: s.nvidiaModelId,
  customEndpoints: s.customEndpoints,
});

export function useModelPrefs(): ModelPrefs {
  return usePreferencesStore(useShallow(pickPrefs));
}

const NO_LISTS: RemoteLists = {};

/** Connected models, live: keys, rejections and settings all update it. */
export function useModelGroups(remote: RemoteLists = NO_LISTS): ModelGroup[] {
  const apiKeys = useChatStore((s) => s.apiKeys);
  const invalid = useChatStore((s) => s.invalidProviders);
  const prefs = useModelPrefs();
  return useMemo(
    () => buildModelGroups({ apiKeys, invalid, prefs, remote }),
    [apiKeys, invalid, prefs, remote],
  );
}

/** The user picks a model for the chat, which ends Auto. */
export function pickModel(o: ModelOption): void {
  selectModel(o);
  useChatStore.getState().setAutoModel(false);
}

/** The chat selection, plus a gateway's model. */
function selectModel(o: ModelOption): void {
  if (o.remoteId) {
    const openrouter = o.provider === "openrouter";
    const save = openrouter ? setOpenrouterModelId : setNvidiaModelId;
    // Shown and used at once; the saved value comes back through the prefs event.
    usePreferencesStore.setState(
      openrouter
        ? {
            openrouterModelId: o.remoteId,
            openrouterContextLimit: o.context ?? 0,
          }
        : { nvidiaModelId: o.remoteId },
    );
    save(o.remoteId, o.context).catch((e) =>
      toast.error("Could not save the model", { description: String(e) }),
    );
  }
  useChatStore.getState().setSelectedModelId(o.modelId);
  pushRecentKey(o.key);
}

/**
 * Keeps the chat's model usable: mirrors Settings' default model, tests each
 * saved key once at launch, and moves off a model whose provider is gone.
 */
export function useModelGuard(keysLoaded: boolean): void {
  const prefsHydrated = usePreferencesStore((s) => s.hydrated);
  const prefDefaultModel = usePreferencesStore((s) => s.defaultModelId);
  const selected = useChatStore((s) => s.selectedModelId);
  const groups = useModelGroups();

  // Launch restores the model picked in chat last run; changing the default
  // in Settings later still switches the chat to it.
  const seenDefault = useRef<string | null>(null);
  useEffect(() => {
    if (!prefsHydrated || seenDefault.current === prefDefaultModel) return;
    const launch = seenDefault.current === null;
    seenDefault.current = prefDefaultModel;
    if (launch && readStoredModelId()) return;
    useChatStore.getState().setSelectedModelId(prefDefaultModel);
  }, [prefsHydrated, prefDefaultModel]);

  // One request per saved key at launch (NVIDIA's test uses one request of its
  // free allowance). Only a clear rejection counts; offline keeps the key.
  const tested = useRef(false);
  useEffect(() => {
    if (!keysLoaded || tested.current) return;
    tested.current = true;
    const { apiKeys } = useChatStore.getState();
    for (const p of PROVIDERS) {
      const key = apiKeys[p.id];
      if (!key || !providerNeedsKey(p.id)) continue;
      void checkProviderKey(p.id, key).then((r) => {
        const s = useChatStore.getState();
        if (r.status === "invalid" && s.apiKeys[p.id] === key)
          s.markProviderInvalid(p.id);
      });
    }
  }, [keysLoaded]);

  useEffect(() => {
    if (!keysLoaded || !prefsHydrated) return;
    // The default-model effect above may have just changed it; the render that
    // follows checks again.
    if (useChatStore.getState().selectedModelId !== selected) return;
    const options = groups.flatMap((g) => g.options);
    const prefs = usePreferencesStore.getState();
    const key = selectedOptionKey(selected, prefs);
    if (options.length === 0 || options.some((o) => o.key === key)) return;
    const recent = readRecentKeys();
    const next =
      recent.map((k) => options.find((o) => o.key === k)).find(Boolean) ??
      options[0];
    const provider = providerOfModel(selected);
    const rejected =
      provider !== null &&
      useChatStore.getState().invalidProviders.includes(provider);
    selectModel(next);
    // Auto only falls back to it.
    if (useChatStore.getState().autoModel) return;
    toast(`Switched to ${next.label}`, {
      id: "model-fallback",
      description: `${modelLabel(selected, prefs)} is unavailable: ${
        rejected ? "its API key was rejected" : "its provider isn't connected"
      }.`,
    });
  }, [keysLoaded, prefsHydrated, groups, selected]);
}
