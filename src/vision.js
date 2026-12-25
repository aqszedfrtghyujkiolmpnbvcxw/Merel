/** Foto's bekijken: verkleinen, modelstatus en beschrijving via de vision-worker. */

export const VISION_CACHE = "merel-vision-v1";
export const VISION_MODEL_ID = "HuggingFaceTB/SmolVLM-256M-Instruct";
/** Werkelijke download: 182.318.347 bytes modelbestanden + 26.914.834 bytes ONNX-runtime (wasm) = 209.233.181 bytes. */
export const VISION_DOWNLOAD_LABEL = "209 MB";
const CONSENT_KEY = "merel-vision-consent-v1";

let worker = null;
let nextId = 1;
const pending = new Map();

export async function isVisionModelCached() {
  try {
    if (!("caches" in window) || !(await caches.has(VISION_CACHE))) return false;
    const cache = await caches.open(VISION_CACHE);
    const keys = await cache.keys();
    const urls = keys.map((request) => request.url);
    return ["embed_tokens_quantized.onnx", "vision_encoder_q4.onnx", "decoder_model_merged_q4.onnx"].every((file) =>
      urls.some((url) => url.includes(VISION_MODEL_ID) && url.endsWith(file)),
    );
  } catch {
    return false;
  }
}

export function hasVisionConsent() {
  try {
    return localStorage.getItem(CONSENT_KEY) === "yes";
  } catch {
    return false;
  }
}

export function setVisionConsent(value) {
  try {
    if (value) localStorage.setItem(CONSENT_KEY, "yes");
    else localStorage.removeItem(CONSENT_KEY);
  } catch {
    // Ignore.
  }
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./vision-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (event) => {
    const { id, type } = event.data || {};
    const entry = pending.get(id);
    if (!entry) return;
    if (type === "progress") {
      entry.onProgress?.(event.data.report);
      return;
    }
    if (type === "status") {
      entry.onStatus?.(event.data.text);
      return;
    }
    pending.delete(id);
    if (type === "result") entry.resolve(event.data.text);
    else entry.reject(new Error(event.data.message || "Vision error"));
  };
  worker.onerror = (event) => {
    const error = new Error(event?.message || "Vision worker error");
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    unloadVision();
  };
  return worker;
}

/** Stopt de worker en geeft het geheugen van het fotomodel vrij. */
export function unloadVision() {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  for (const entry of pending.values()) entry.reject(new Error("Vision stopped"));
  pending.clear();
}

export function describeImage(blob, { onProgress, onStatus, timeoutMs = 240000 } = {}) {
  const w = getWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      unloadVision();
      reject(new Error("Vision timeout"));
    }, timeoutMs);
    pending.set(id, {
      onProgress,
      onStatus,
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    w.postMessage({ id, type: "describe", blob });
  });
}

/** Verkleint een foto tot max. maxSide pixels en maakt er een JPEG van. */
export async function downscaleImage(file, maxSide = 768, quality = 0.82) {
  let source;
  let width;
  let height;
  if (typeof createImageBitmap === "function") {
    try {
      source = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      source = await createImageBitmap(file);
    }
    width = source.width;
    height = source.height;
  } else {
    const url = URL.createObjectURL(file);
    try {
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Afbeelding kon niet gelezen worden"));
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
    width = source.naturalWidth;
    height = source.naturalHeight;
  }
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new Error("Afbeelding kon niet omgezet worden");
  return blob;
}
