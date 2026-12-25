import { resolveModel } from "./models.js";

let engine = null;
let engineKind = null;
let loadedModelId = null;
let stopping = false;
let wasmGenerator = null;
let wasmStreamerStop = null;

const FROM_PHONE = "Merel wordt geladen uit je iPhone…";

/**
 * WebLLM 0.2.89 kiest de opslag via cacheBackend ("cache" | "indexeddb" | "opfs").
 * De optie useIndexedDBCache bestaat in deze versie niet meer; we zetten ze toch,
 * zodat een oudere versie ook IndexedDB zou gebruiken. IndexedDB is op iOS
 * betrouwbaarder voor grote bestanden dan de Cache API.
 */
export async function getWebllmAppConfig(webllm) {
  return { ...webllm.prebuiltAppConfig, cacheBackend: "indexeddb", useIndexedDBCache: true };
}

/** Of het model al volledig op het toestel staat. */
export async function isModelStored({ choiceKey, backend }) {
  const resolved = resolveModel(choiceKey, backend);
  try {
    if (resolved.engine === "webllm") {
      const webllm = await import("@mlc-ai/web-llm");
      const appConfig = await getWebllmAppConfig(webllm);
      const ids = [resolved.modelId, resolved.modelId.replace("q4f16_1", "q4f32_1")];
      for (const id of new Set(ids)) {
        if (await webllm.hasModelInCache(id, appConfig)) return true;
      }
      return false;
    }
    if (!("caches" in window) || !(await caches.has("transformers-cache"))) return false;
    const cache = await caches.open("transformers-cache");
    const keys = await cache.keys();
    return keys.some((request) => request.url.includes(resolved.modelId));
  } catch {
    return false;
  }
}

function progressText(report, fromCache = false) {
  if (fromCache) {
    const ratio = progressRatio(report);
    if (ratio != null && ratio > 0 && ratio < 1) return `${FROM_PHONE} ${Math.round(ratio * 100)}%`;
    return FROM_PHONE;
  }
  if (!report) return "Merel wordt geladen…";
  if (typeof report === "string") return dutchProgress(report);
  if (report.text) return dutchProgress(report.text);
  if (report.status === "progress" && report.file) {
    const pct = report.progress != null ? ` ${Math.round(report.progress * 100)}%` : "";
    return `Downloaden: ${report.file}${pct}`;
  }
  return "Merel wordt geladen…";
}

function dutchProgress(text) {
  const value = String(text || "");
  if (/Finish loading/i.test(value)) return "Merel is klaar.";
  if (/Start to fetch/i.test(value)) return "Downloaden van Merel is begonnen…";
  if (/Loading model from cache/i.test(value)) {
    return value
      .replace("Loading model from cache", "Merel laden uit het geheugen")
      .replace("loaded", "geladen")
      .replace("completed", "klaar")
      .replace("secs elapsed", "seconden bezig");
  }
  if (/Fetching param cache/i.test(value)) {
    return value
      .replace("Fetching param cache", "Merel downloaden")
      .replace("fetched", "binnen")
      .replace("completed", "klaar")
      .replace("secs elapsed", "seconden bezig")
      .replace("It can take a while when we first visit this page to populate the cache. Later refreshes will become faster.", "De eerste keer duurt dit even. Daarna start ze sneller.");
  }
  if (/Loading GPU shader/i.test(value) || /shader/i.test(value)) return "Merel maakt zich klaar op dit toestel…";
  return value;
}

function progressRatio(report) {
  if (!report) return null;
  if (typeof report.progress === "number") {
    return report.progress > 1 ? report.progress / 100 : report.progress;
  }
  return null;
}

export function currentEngine() {
  return { engine, engineKind, loadedModelId };
}

export async function unloadEngine() {
  stopGeneration();
  if (engine && engineKind === "webllm") {
    try {
      await engine.unload();
    } catch {
      // Ignore unload errors while switching models.
    }
  }
  if (engineKind === "wasm" && engine?.dispose) {
    try {
      await engine.dispose();
    } catch {
      // Ignore dispose errors while switching models.
    }
  }
  if (engine?.worker) {
    try {
      engine.worker.terminate();
    } catch {
      // Worker may already be gone.
    }
  }
  engine = null;
  wasmGenerator = null;
  engineKind = null;
  loadedModelId = null;
}

export async function loadEngine({ choiceKey, backend, onProgress }) {
  const resolved = resolveModel(choiceKey, backend);
  if (engine && loadedModelId === resolved.modelId && engineKind === resolved.engine) {
    onProgress?.({ text: "Merel is klaar.", progress: 1 });
    return resolved;
  }

  await unloadEngine();
  const fromCache = await isModelStored({ choiceKey, backend });
  onProgress?.({ text: fromCache ? FROM_PHONE : "Merel wordt wakker…", progress: 0 });

  if (resolved.engine === "webllm") {
    const webllm = await import("@mlc-ai/web-llm");
    const tryIds = [resolved.modelId];
    const fallbackId = resolved.modelId.replace("q4f16_1", "q4f32_1");
    if (fallbackId !== resolved.modelId) tryIds.push(fallbackId);

    const appConfig = await getWebllmAppConfig(webllm);
    let lastError = null;
    for (const modelId of tryIds) {
      const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
      try {
        engine = await webllm.CreateWebWorkerMLCEngine(worker, modelId, {
          appConfig,
          initProgressCallback: (report) => {
            onProgress?.({
              text: progressText(report, fromCache),
              progress: progressRatio(report),
            });
          },
        });
        engine.worker = worker;
        engineKind = "webllm";
        loadedModelId = modelId;
        onProgress?.({ text: "Merel is klaar.", progress: 1 });
        return { ...resolved, modelId };
      } catch (error) {
        lastError = error;
        worker.terminate();
        engine = null;
      }
    }
    throw lastError;
  }

  const transformers = await import("@huggingface/transformers");
  transformers.env.allowLocalModels = false;
  transformers.env.useBrowserCache = true;
  wasmGenerator = await transformers.pipeline("text-generation", resolved.modelId, {
    device: "wasm",
    dtype: resolved.dtype,
    progress_callback: (report) => {
      onProgress?.({
        text: progressText(report, fromCache),
        progress: progressRatio(report),
      });
    },
  });
  engine = wasmGenerator;
  engineKind = "wasm";
  loadedModelId = resolved.modelId;
  onProgress?.({ text: "Merel is klaar.", progress: 1 });
  return resolved;
}

export function stopGeneration() {
  stopping = true;
  if (engineKind === "webllm" && engine?.interruptGenerate) {
    engine.interruptGenerate();
  }
  if (typeof wasmStreamerStop === "function") wasmStreamerStop();
}

export async function generateReply({ messages, onToken }) {
  if (!engine) throw new Error("Merel is nog niet geladen.");
  stopping = false;

  if (engineKind === "webllm") {
    const chunks = await engine.chat.completions.create({
      messages,
      stream: true,
      temperature: 0.85,
      top_p: 0.9,
      max_tokens: 700,
    });
    let reply = "";
    for await (const chunk of chunks) {
      if (stopping) break;
      const delta = chunk.choices?.[0]?.delta?.content || "";
      if (delta) {
        reply += delta;
        onToken?.(reply);
      }
    }
    if (!stopping) {
      try {
        const full = await engine.getMessage();
        if (full) reply = full;
      } catch {
        // Keep the streamed text.
      }
    }
    return reply.trim();
  }

  const transformers = await import("@huggingface/transformers");
  let reply = "";
  const streamer = new transformers.TextStreamer(wasmGenerator.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (text) => {
      if (stopping) return;
      reply += text;
      onToken?.(reply);
    },
  });
  const stopper = new transformers.InterruptableStoppingCriteria();
  wasmStreamerStop = () => stopper.interrupt();
  await wasmGenerator(messages, {
    max_new_tokens: 512,
    do_sample: true,
    temperature: 0.85,
    top_p: 0.9,
    streamer,
    stopping_criteria: stopper,
  });
  wasmStreamerStop = null;
  return reply.trim();
}

export function buildModelMessages(systemPrompt, history) {
  const trimmed = history.slice(-16);
  return [{ role: "system", content: systemPrompt }, ...trimmed.map((message) => ({
    role: message.role,
    content: message.image
      ? `[Foto van schatje: ${message.photoDescription || "de foto kon niet goed bekeken worden"}]${message.content ? `
${message.content}` : ""}`
      : message.content,
  }))];
}
