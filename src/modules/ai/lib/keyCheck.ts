import { getProvider, type ProviderId } from "../config";
import { checkModel, type ModelCheck } from "./modelTarget";
import { nvidiaProbeModel } from "./providerModels";

/** Test Connection for a cloud provider's key. Never throws. */
export async function checkProviderKey(
  provider: ProviderId,
  key: string,
): Promise<ModelCheck> {
  try {
    return await checkModel({
      provider,
      label: getProvider(provider).label,
      apiKey: key.trim(),
      // NVIDIA's model list is public, so only a short prompt proves its key.
      model: provider === "nvidia" ? await nvidiaProbeModel() : "",
    });
  } catch (e) {
    return { status: "network", message: String(e) };
  }
}
