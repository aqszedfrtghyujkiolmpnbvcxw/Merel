/** Model choices that fit a phone browser. Sizes are the one-time download. */

export const MODELS = {
  small: {
    key: "small",
    label: "Klein en snel",
    detail: "Qwen2.5 0.5B, ongeveer 276 MB. Het veiligst op een iPhone.",
    downloadLabel: "ongeveer 276 MB",
    webllm: {
      f16: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
      f32: "Qwen2.5-0.5B-Instruct-q4f32_1-MLC",
    },
    wasm: {
      id: "onnx-community/Qwen2.5-0.5B-Instruct",
      dtype: "q4",
      downloadLabel: "ongeveer 750 MB",
    },
  },
  smart: {
    key: "smart",
    label: "Groter en slimmer",
    detail: "Qwen2.5 1.5B, ongeveer 840 MB. Beter Nederlands, zwaarder voor het geheugen.",
    downloadLabel: "ongeveer 840 MB",
    webllm: {
      f16: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
      f32: "Qwen2.5-1.5B-Instruct-q4f32_1-MLC",
    },
    wasm: {
      id: "onnx-community/Qwen2.5-1.5B-Instruct",
      dtype: "q4",
      downloadLabel: "ongeveer 1,7 GB",
    },
  },
};

export function isAppleMobile() {
  const ua = navigator.userAgent || "";
  const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return iOS;
}

export async function detectBackend() {
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        return {
          kind: "webgpu",
          f16: adapter.features.has("shader-f16"),
          label: "WebGPU",
        };
      }
    } catch {
      // Fall through to WASM.
    }
  }
  if (typeof WebAssembly === "object") {
    return { kind: "wasm", f16: false, label: "WASM" };
  }
  return { kind: "none", f16: false, label: "geen" };
}

export function resolveModel(choiceKey, backend) {
  const choice = MODELS[choiceKey] || MODELS.small;
  if (backend.kind === "webgpu") {
    return {
      choice,
      engine: "webllm",
      modelId: backend.f16 ? choice.webllm.f16 : choice.webllm.f32,
      downloadLabel: choice.downloadLabel,
    };
  }
  return {
    choice,
    engine: "wasm",
    modelId: choice.wasm.id,
    dtype: choice.wasm.dtype,
    downloadLabel: choice.wasm.downloadLabel,
  };
}

export function defaultModelKey() {
  return isAppleMobile() ? "small" : "small";
}
