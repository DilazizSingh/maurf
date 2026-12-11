import { usePreferencesStore } from "@/modules/settings/preferences";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { getProvider, MODELS, type ProviderId } from "../config";
import {
  type AccessReport,
  CHECKED_PROVIDERS,
  useAccessStore,
} from "../lib/modelAccess";
import { listProviderModels } from "../lib/providerModels";
import { useChatStore } from "../store/chatStore";

/** Each provider's key now, by fingerprint: reports for an older key are dropped. */
const current = new Map<ProviderId, string>();

function accept(r: AccessReport): void {
  if (current.get(r.provider) !== r.fingerprint) return;
  useAccessStore.setState((s) => {
    const before = s.reports[r.provider]?.models ?? {};
    const refused = Object.entries(r.models).some(
      ([m, a]) => a === "needs-credits" && before[m] !== "needs-credits",
    );
    return { reports: { ...s.reports, [r.provider]: r }, refused: refused ? r.provider : s.refused };
  });
  // Shown on the provider card, not on each model.
  if (r.account === "invalid") useChatStore.getState().markProviderInvalid(r.provider);
}

function forget(provider: ProviderId): void {
  current.delete(provider);
  if (!useAccessStore.getState().reports[provider]) return;
  useAccessStore.setState(({ reports: { [provider]: _gone, ...rest } }) => ({ reports: rest }));
}

let listening: Promise<unknown> | null = null;

/** The models the user could pick from a provider, with what its list says
 *  about price. */
async function candidatesOf(p: ProviderId): Promise<{ id: string; free: boolean }[]> {
  if (p !== "openrouter" && p !== "nvidia")
    return MODELS.filter((m) => m.provider === p).map((m) => ({ id: m.id, free: false }));
  const { models } = await listProviderModels(p);
  const prefs = usePreferencesStore.getState();
  const saved = (p === "openrouter" ? prefs.openrouterModelId : prefs.nvidiaModelId).trim();
  const all = models.map((m) => ({ id: m.id, free: m.free }));
  if (saved && !all.some((m) => m.id === saved))
    all.push({ id: saved, free: saved.endsWith(":free") });
  return all;
}

/**
 * Asks Rust what each connected key may use. Answers come at once from the
 * cache; a check that is due runs in the background and updates the store
 * model by model. `force` checks again now (after adding credits).
 */
export async function checkAccess(only?: ProviderId, force = false): Promise<void> {
  listening ??= listen<AccessReport>("ai-access", (e) => accept(e.payload));
  await listening;
  const providers = only ? [only] : CHECKED_PROVIDERS;
  await Promise.all(
    providers.map(async (p) => {
      const key = useChatStore.getState().apiKeys[p];
      if (!key || !CHECKED_PROVIDERS.includes(p)) return forget(p);
      const models = await candidatesOf(p);
      if (useChatStore.getState().apiKeys[p] !== key) return;
      const target = { provider: p, model: "", label: getProvider(p).label, apiKey: key };
      try {
        const r = await invoke<AccessReport>("ai_access_check", { target, models, force });
        current.set(p, r.fingerprint);
        accept(r);
      } catch {
        // Asked again with the next check.
      }
    }),
  );
}

const HOURLY = 60 * 60 * 1000;

/** Checks each key once it is loaded or changed, and hourly: Rust redoes a
 *  check after a day, and asks nothing before. */
export function useModelAccess(keysLoaded: boolean): void {
  const apiKeys = useChatStore((s) => s.apiKeys);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a saved or removed key is checked again
  useEffect(() => {
    if (keysLoaded) void checkAccess();
  }, [keysLoaded, apiKeys]);
  useEffect(() => {
    if (!keysLoaded) return;
    const timer = setInterval(() => void checkAccess(), HOURLY);
    return () => clearInterval(timer);
  }, [keysLoaded]);
}
