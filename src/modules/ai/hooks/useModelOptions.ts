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
import { accessOf, CHECKED_PROVIDERS, useAccessStore } from "../lib/modelAccess";
import {
  buildModelGroups,
  fallbackOption,
  type ModelGroup,
  type ModelOption,
  type ModelPrefs,
  modelLabel,
  modelRef,
  providerOfModel,
  pushRecentKey,
  type RemoteLists,
  selectedOptionKey,
} from "../lib/modelOptions";
import { knownModels } from "../lib/providerModels";
import { bestModel } from "../lib/routing";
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

/** Connected models, live: keys, rejections, settings and checks all update
 *  it. `locked` adds those the key may not use. */
export function useModelGroups(remote: RemoteLists = NO_LISTS, locked = false): ModelGroup[] {
  const apiKeys = useChatStore((s) => s.apiKeys);
  const invalid = useChatStore((s) => s.invalidProviders);
  const access = useAccessStore((s) => s.reports);
  const prefs = useModelPrefs();
  return useMemo(
    () => buildModelGroups({ apiKeys, invalid, prefs, remote, access, locked }),
    [apiKeys, invalid, prefs, remote, access, locked],
  );
}

/** Set while the first key is new and Maurf still picks its model. */
const firstPick = { pending: false };

/** The user picks a model for the chat, which ends Auto. */
export function pickModel(o: ModelOption): void {
  firstPick.pending = false;
  selectModel(o);
  useChatStore.getState().setAutoModel(false);
}

/** The usable models, gateways' whole lists included once loaded. */
export function usableOptions(): ModelOption[] {
  const { apiKeys, invalidProviders: invalid } = useChatStore.getState();
  const prefs = usePreferencesStore.getState();
  const remote = { openrouter: knownModels("openrouter"), nvidia: knownModels("nvidia") };
  return buildModelGroups({ apiKeys, invalid, prefs, remote }).flatMap((g) => g.options);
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
  const access = useAccessStore((s) => s.reports);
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
    const next = fallbackOption(options);
    if (!next) return;
    const provider = providerOfModel(selected);
    const rejected =
      provider !== null &&
      useChatStore.getState().invalidProviders.includes(provider);
    const ref = modelRef(selected, prefs);
    const locked = provider && accessOf(access, ref.provider, ref.model);
    selectModel(next);
    // Auto only falls back to it, and a first key's model is still being picked.
    if (useChatStore.getState().autoModel || firstPick.pending) return;
    toast(`Switched to ${next.label}`, {
      id: "model-fallback",
      description: `${modelLabel(selected, prefs)} is unavailable: ${
        rejected
          ? "its API key was rejected"
          : locked === "needs-credits"
            ? "it needs a paid plan or credits"
            : locked === "unavailable"
              ? "your key can't use it"
              : "its provider isn't connected"
      }.`,
    });
  }, [keysLoaded, prefsHydrated, groups, selected, access]);

  // The first key: once its models are checked, the best free one (else the
  // best paid one) is picked, so the user can start prompting.
  const known = useRef(false);
  useEffect(() => {
    if (!keysLoaded || !prefsHydrated || known.current) return;
    known.current = true;
    firstPick.pending = groups.length === 0;
  }, [keysLoaded, prefsHydrated, groups]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new models and new checks re-run it; the rest is read fresh
  useEffect(() => {
    if (!firstPick.pending) return;
    const options = usableOptions();
    const free = options.filter((o) => o.free);
    const pool = free.length > 0 ? free : options.filter((o) => o.access === "paid");
    if (pool.length === 0) return;
    const { apiKeys } = useChatStore.getState();
    const done = CHECKED_PROVIDERS.every((p) => !apiKeys[p] || access[p]?.running === false);
    // A free model that works now, while the rest are checked.
    if (!done) {
      const key = selectedOptionKey(useChatStore.getState().selectedModelId, usePreferencesStore.getState());
      if (!pool.some((o) => o.key === key)) selectModel(fallbackOption(pool) ?? pool[0]);
      return;
    }
    void bestModel(pool).then((best) => {
      if (!best || !firstPick.pending) return;
      firstPick.pending = false;
      selectModel(best);
      toast(`Ready: ${best.label}`, {
        id: "model-fallback",
        description: best.free
          ? "A free model that works with your key. Change it any time in the model menu."
          : "The best model your key can use. Change it any time in the model menu.",
      });
    });
  }, [groups, access]);
}
