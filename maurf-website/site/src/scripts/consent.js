// Agreement to the Terms and Privacy policy before a download, remembered per version of those documents.
export const KEY = 'maurf-legal-agreed';

/** localStorage, or null where the browser blocks it (then visitors agree on every download). */
export function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function hasAgreed(store, version) {
  try {
    return !!version && store?.getItem(KEY) === version;
  } catch {
    return false;
  }
}

export function rememberAgreement(store, version) {
  try {
    store?.setItem(KEY, version);
  } catch {}
}
