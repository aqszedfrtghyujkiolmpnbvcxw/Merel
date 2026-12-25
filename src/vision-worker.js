/**
 * Worker die foto's bekijkt met SmolVLM-256M-Instruct (transformers.js, WASM).
 * Draait apart zodat de interface niet bevriest. Het model wordt bewaard in de
 * Cache API-cache "merel-vision-v1", los van transformers-cache.
 */
import { env, AutoProcessor, AutoModelForImageTextToText, RawImage } from "@huggingface/transformers";

export const VISION_MODEL_ID = "HuggingFaceTB/SmolVLM-256M-Instruct";
export const VISION_CACHE = "merel-vision-v1";

let loading = null;

async function load(onProgress) {
  if (loading) return loading;
  loading = (async () => {
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    if (typeof caches !== "undefined") {
      env.useCustomCache = true;
      env.customCache = await caches.open(VISION_CACHE);
    }
    try {
      env.backends.onnx.wasm.numThreads = 1;
    } catch {
      // Default threads.
    }
    const processor = await AutoProcessor.from_pretrained(VISION_MODEL_ID);
    const model = await AutoModelForImageTextToText.from_pretrained(VISION_MODEL_ID, {
      device: "wasm",
      dtype: { embed_tokens: "q8", vision_encoder: "q4", decoder_model_merged: "q4" },
      progress_callback: onProgress,
    });
    return { processor, model };
  })();
  try {
    return await loading;
  } catch (error) {
    loading = null;
    throw error;
  }
}

self.onmessage = async (event) => {
  const { id, type, blob } = event.data || {};
  const progress = (report) => self.postMessage({ id, type: "progress", report });
  try {
    if (type === "describe") {
      const { processor, model } = await load(progress);
      self.postMessage({ id, type: "status", text: "looking" });
      const image = await RawImage.fromBlob(blob);
      const messages = [
        {
          role: "user",
          content: [{ type: "image" }, { type: "text", text: "What is in this image? Describe it in one or two short sentences." }],
        },
      ];
      const prompt = processor.apply_chat_template(messages, { add_generation_prompt: true });
      const inputs = await processor(prompt, [image], { do_image_splitting: false });
      const output = await model.generate({ ...inputs, max_new_tokens: 60, do_sample: false });
      const decoded = processor.batch_decode(output.slice(null, [inputs.input_ids.dims[1], null]), {
        skip_special_tokens: true,
      });
      const text = String(decoded[0] || "").replace(/\s+/g, " ").trim();
      self.postMessage({ id, type: "result", text });
      return;
    }
    throw new Error("Onbekende opdracht");
  } catch (error) {
    self.postMessage({ id, type: "error", message: String(error?.message || error) });
  }
};
