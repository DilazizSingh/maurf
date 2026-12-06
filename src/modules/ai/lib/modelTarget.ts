// Loaded at startup: must not import the AI SDK (see nativeModel.ts).
import { invoke } from "@tauri-apps/api/core";
import {
  type ApiFormat,
  type CustomEndpoint,
  maxOutputFor,
  type ProviderId,
} from "../config";
import { type CustomEndpointKeys, headersSlot, parseHeaders } from "./keyring";

/** The model to call and the user's settings for it (`Target` in ai_providers). */
export type ModelTarget = {
  provider: ProviderId;
  model: string;
  /** What the user calls it, for error messages. */
  label: string;
  apiKey?: string;
  /** Only for servers the user runs or picks; the others are fixed in Rust. */
  baseUrl?: string;
  format?: ApiFormat;
  headers?: Record<string, string>;
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
};

/** A custom model as configured, with its key and headers from the keychain. */
export function endpointTarget(
  e: CustomEndpoint,
  secrets: CustomEndpointKeys,
  /** The key older versions kept for their single endpoint. */
  sharedKey?: string | null,
): ModelTarget {
  return {
    provider: "openai-compatible",
    model: e.modelId.trim(),
    label: e.name.trim() || e.modelId.trim() || "Custom model",
    apiKey: secrets[e.id] || sharedKey || undefined,
    baseUrl: e.baseURL,
    format: e.format,
    headers: parseHeaders(secrets[headersSlot(e.id)]),
    temperature: e.temperature,
    topP: e.topP,
    maxOutputTokens: maxOutputFor(e),
  };
}

export type ModelCheck =
  | { status: "connected" }
  | { status: "invalid"; httpStatus: number }
  | { status: "network"; message: string }
  | { status: "unavailable"; httpStatus: number; message: string };

/** Whether the provider accepts the key. For a model the user configured, also
 *  whether its address, format and model ID work. */
export const checkModel = (target: ModelTarget) =>
  invoke<ModelCheck>("ai_provider_check", { target });
