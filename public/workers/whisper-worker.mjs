// Local offline multilingual Whisper ONNX Web Worker (cached in browser CacheStorage)
const TRANSFORMERS_CDN =
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js";

let transcriberPromise = null;
let loadedModelId = null;

async function ensureTranscriber(modelId) {
  const targetModel = modelId || "onnx-community/whisper-tiny";
  if (transcriberPromise && loadedModelId === targetModel) {
    return transcriberPromise;
  }

  loadedModelId = targetModel;
  transcriberPromise = (async () => {
    const mod = await import(TRANSFORMERS_CDN);
    const { pipeline, env } = mod;
    env.allowLocalModels = false;
    env.useBrowserCache = true;

    const pipe = await pipeline("automatic-speech-recognition", targetModel, {
      dtype: "q8",
      progress_callback: (info) => {
        if (!info) return;
        const rawProgress =
          typeof info.progress === "number"
            ? Math.max(0, Math.min(100, Math.round(info.progress)))
            : undefined;
        self.postMessage({
          type: "progress",
          status: String(info.status || "downloading"),
          file: info.file ? String(info.file) : undefined,
          progress: rawProgress,
        });
      },
    });
    return pipe;
  })();

  try {
    const pipe = await transcriberPromise;
    self.postMessage({ type: "ready", modelId: targetModel });
    return pipe;
  } catch (err) {
    transcriberPromise = null;
    loadedModelId = null;
    throw err;
  }
}

self.addEventListener("message", async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === "load") {
      await ensureTranscriber(msg.modelId);
      return;
    }

    if (msg.type === "transcribe") {
      const pipe = await ensureTranscriber(msg.modelId);
      const audio = msg.audio;
      if (!(audio instanceof Float32Array) || audio.length === 0) {
        self.postMessage({ type: "error", message: "Empty audio buffer." });
        return;
      }

      const opts = {
        task: "transcribe",
        chunk_length_s: 30,
        stride_length_s: 5,
      };
      if (msg.language && typeof msg.language === "string") {
        opts.language = msg.language;
      }

      const out = await pipe(audio, opts);
      const text =
        out && typeof out.text === "string"
          ? out.text.trim()
          : Array.isArray(out) && out[0]?.text
            ? String(out[0].text).trim()
            : "";

      self.postMessage({ type: "result", text });
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : "Local Whisper worker failed.",
    });
  }
});
