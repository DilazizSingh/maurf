// What each model can do, as the Rust registry (ai_models) says. Loaded at
// startup: must not import the AI SDK.
import { usePreferencesStore } from "@/modules/settings/preferences";
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { create } from "zustand";
import type { Effort } from "../config";
import type { ModelRef } from "./modelOptions";
import type { ModelTarget } from "./modelTarget";

export const CATEGORIES = ["coding", "general", "reasoning", "fast"] as const;
export type ModelCategory = (typeof CATEGORIES)[number];
export const isCategory = (s: string): s is ModelCategory =>
  (CATEGORIES as readonly string[]).includes(s);

export type ModelCaps = {
  contextWindow: number;
  maxOutput: number | null;
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
  streaming: boolean;
  category: ModelCategory;
  /** What the effort control offers; empty when it can't be changed. */
  efforts: Effort[];
  defaultEffort: Effort | null;
  /** The output limit the user set; it is sent with every request. */
  outputLimit: number | null;
  /** Runs on this computer or the user's own network. */
  local: boolean;
};

/** What the user set for a model; the rest is detected. */
export type ModelOverride = Partial<
  Pick<
    ModelCaps,
    "contextWindow" | "tools" | "vision" | "reasoning" | "streaming" | "category"
  > & { maxOutput: number }
>;

type State = {
  caps: Record<string, ModelCaps>;
  /** The fast model inline completion uses until the user picks one. */
  autocomplete: ModelRef | null;
};

export const useCapsStore = create<State>(() => ({ caps: {}, autocomplete: null }));

export const refKey = (r: ModelRef): string =>
  JSON.stringify([r.provider, r.baseUrl, r.model, r.contextWindow]);

const asked = new Map<string, ModelRef>();

async function resolve(refs: ModelRef[]): Promise<void> {
  if (refs.length === 0) return;
  try {
    const found = await invoke<ModelCaps[]>("ai_models_resolve", { models: refs });
    const next = Object.fromEntries(refs.map((r, i) => [refKey(r), found[i]]));
    useCapsStore.setState((s) => ({ caps: { ...s.caps, ...next } }));
  } catch {
    for (const r of refs) asked.delete(refKey(r));
  }
}

/** Fetches what isn't known yet; the store has it once this is done. */
export function loadCaps(refs: readonly ModelRef[]): Promise<void> {
  const fresh = refs.filter((r) => !asked.has(refKey(r)));
  for (const r of fresh) asked.set(refKey(r), r);
  return resolve(fresh);
}

/** After an override or a provider's list changed the answers. */
export const reloadCaps = (): Promise<void> => resolve([...asked.values()]);

export function useModelCaps(ref: ModelRef): ModelCaps | undefined {
  const key = refKey(ref);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the ref
  useEffect(() => void loadCaps([ref]), [key]);
  return useCapsStore((s) => s.caps[key]);
}

export async function fetchCaps(ref: ModelRef): Promise<ModelCaps> {
  const [caps] = await invoke<ModelCaps[]>("ai_models_resolve", { models: [ref] });
  return caps;
}

/** A model's abilities and Maurf's instructions in the form that suits it. */
export const fetchProfile = (model: ModelRef) =>
  invoke<{ caps: ModelCaps; prompt: string }>("ai_model_profile", { model });

export const fetchDetail = (model: ModelRef) =>
  invoke<{ set: ModelOverride; detected: ModelCaps }>("ai_model_detail", { model });

export const saveOverride = (model: ModelRef, set: ModelOverride) =>
  invoke<void>("ai_model_override", { model, set });

export const refreshLists = (targets: ModelTarget[]) =>
  invoke<void>("ai_models_refresh", { targets });

export const loadAdapters = () =>
  invoke<{ path: string; error: string | null }>("ai_adapters_load");

/** Where the effort picked for a model is saved. */
export const effortKey = (r: ModelRef): string => `${r.provider}/${r.model}`;

/** Sent with a request: Rust turns it into what the model's provider takes. */
export function reasoningOptions(ref: ModelRef, thoughts: boolean) {
  const effort = usePreferencesStore.getState().reasoningEfforts[effortKey(ref)];
  return { maurf: { thoughts, ...(effort ? { effort } : {}) } };
}
