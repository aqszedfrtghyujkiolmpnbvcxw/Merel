/**
 * Opslagbeheer voor Merel.
 *
 * WebLLM bewaart het model in IndexedDB (cacheBackend "indexeddb"). Oudere versies
 * gebruikten de Cache API, en de service worker bewaarde modelbestanden nog eens
 * apart. Die oude Cache API-kopieën ruimen we bij het opstarten op, zodat er maar
 * één kopie van het model overblijft. IndexedDB (het model en je gesprekken)
 * wordt hierbij nooit aangeraakt, zodat een onderbroken download kan hervatten.
 */

export const SHELL_CACHE = "merel-shell-v4";
// Cache van het fotomodel. Wordt bij het opstarten nooit gewist.
export const VISION_CACHE = "merel-vision-v1";

// Cache API-caches van oudere versies die modelbestanden bevatten.
const OLD_MODEL_CACHES = ["merel-models-v1", "webllm/model", "webllm/config", "webllm/wasm"];
// IndexedDB-databases van WebLLM (naam = cacheScope).
const WEBLLM_IDB = ["webllm/model", "webllm/config", "webllm/wasm"];
const TRANSFORMERS_CACHE = "transformers-cache";

export async function requestPersistentStorage() {
  try {
    if (!navigator.storage?.persist) return false;
    if (navigator.storage.persisted && (await navigator.storage.persisted())) return true;
    const granted = await navigator.storage.persist();
    console.info("[Merel] Permanente opslag:", granted ? "toegestaan" : "niet toegestaan");
    return granted;
  } catch (error) {
    console.info("[Merel] Permanente opslag niet beschikbaar:", error);
    return false;
  }
}

export async function estimateStorage() {
  try {
    if (!navigator.storage?.estimate) return null;
    const { usage, quota } = await navigator.storage.estimate();
    return { usage: usage ?? 0, quota: quota ?? 0 };
  } catch {
    return null;
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "?";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace(".", ",")} GB`;
}

export async function logStorage(label) {
  const info = await estimateStorage();
  if (info) {
    console.info(`[Merel] Opslag (${label}): ${formatBytes(info.usage)} gebruikt van ${formatBytes(info.quota)}`);
  }
  return info;
}

/**
 * Verwijdert oude Cache API-kopieën van modellen en oude shell-caches.
 * @param {{ keepTransformersCache?: boolean }} options keepTransformersCache = true
 *   als de app in de reservemodus (WASM) draait, want dan is transformers-cache
 *   de enige kopie van het model.
 */
export async function cleanupOldCaches({ keepTransformersCache = false } = {}) {
  if (!("caches" in window)) return [];
  const removed = [];
  try {
    const keys = await caches.keys();
    for (const key of keys) {
      const isOldShell = key.startsWith("merel-shell-") && key !== SHELL_CACHE;
      const isOldModel = OLD_MODEL_CACHES.includes(key);
      const isTransformers = key === TRANSFORMERS_CACHE && !keepTransformersCache;
      if (isOldShell || isOldModel || isTransformers) {
        if (await caches.delete(key)) removed.push(key);
      }
    }
  } catch (error) {
    console.info("[Merel] Opruimen van oude caches mislukt:", error);
  }
  if (removed.length) console.info("[Merel] Oude caches verwijderd:", removed.join(", "));
  return removed;
}

function deleteDatabase(name) {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve(true);
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/** Wist alle gedownloade modellen (IndexedDB van WebLLM, alle modelcaches en het fotomodel). Gesprekken blijven bewaard. */
export async function clearDownloadedModels() {
  if ("caches" in window) {
    try {
      const keys = await caches.keys();
      for (const key of keys) {
        if (OLD_MODEL_CACHES.includes(key) || key === TRANSFORMERS_CACHE || key === VISION_CACHE) await caches.delete(key);
      }
    } catch {
      // Ignore.
    }
  }
  for (const name of WEBLLM_IDB) await deleteDatabase(name);
  try {
    if (navigator.storage?.getDirectory) {
      const root = await navigator.storage.getDirectory();
      for (const name of WEBLLM_IDB) {
        try {
          await root.removeEntry(name, { recursive: true });
        } catch {
          // Not present.
        }
      }
    }
  } catch {
    // OPFS not used or unavailable.
  }
}
