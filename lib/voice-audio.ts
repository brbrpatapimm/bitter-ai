export interface VoiceLanguageOption {
  code: string;
  label: string;
  shortLabel: string;
  bcp47: string;
  whisperName: string | null;
}

export const VOICE_LANGUAGES: readonly VoiceLanguageOption[] = [
  { code: "auto", label: "Auto Detect", shortLabel: "Auto", bcp47: "en-US", whisperName: null },
  { code: "id", label: "Indonesian", shortLabel: "ID", bcp47: "id-ID", whisperName: "indonesian" },
  { code: "en", label: "English", shortLabel: "EN", bcp47: "en-US", whisperName: "english" },
  { code: "ja", label: "Japanese", shortLabel: "JA", bcp47: "ja-JP", whisperName: "japanese" },
  { code: "zh", label: "Chinese", shortLabel: "ZH", bcp47: "zh-CN", whisperName: "chinese" },
  { code: "ko", label: "Korean", shortLabel: "KO", bcp47: "ko-KR", whisperName: "korean" },
  { code: "ar", label: "Arabic", shortLabel: "AR", bcp47: "ar-SA", whisperName: "arabic" },
  { code: "es", label: "Spanish", shortLabel: "ES", bcp47: "es-ES", whisperName: "spanish" },
  { code: "fr", label: "French", shortLabel: "FR", bcp47: "fr-FR", whisperName: "french" },
  { code: "de", label: "German", shortLabel: "DE", bcp47: "de-DE", whisperName: "german" },
];

export const DEFAULT_LOCAL_WHISPER_MODEL = "onnx-community/whisper-tiny";

export function getVoiceLanguageOption(code?: string): VoiceLanguageOption {
  const clean = (code || "auto").toLowerCase();
  return VOICE_LANGUAGES.find((l) => l.code === clean) ?? VOICE_LANGUAGES[0];
}

/**
 * Encodes mono Float32 PCM samples (-1..1) into a standard 16-bit RIFF/WAVE Blob.
 */
export function encodePcmToWav(samples: Float32Array, sampleRate = 16000): Blob {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeString(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] || 0));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) {
    return input;
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcIdx - idx0;
    out[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return out;
}

/**
 * Decodes an arbitrary browser audio Blob (WebM/Opus/WAV/OGG) into 16kHz mono Float32Array PCM.
 */
export async function decodeBlobToMono16k(blob: Blob): Promise<Float32Array> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("Web Audio API is not supported in this browser runtime.");
  }
  const arrayBuffer = await blob.arrayBuffer();
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channelCount = decoded.numberOfChannels;
    const len = decoded.length;
    const mono = new Float32Array(len);
    for (let ch = 0; ch < channelCount; ch += 1) {
      const chData = decoded.getChannelData(ch);
      for (let i = 0; i < len; i += 1) {
        mono[i] += chData[i] / channelCount;
      }
    }
    return resampleLinear(mono, decoded.sampleRate, 16000);
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Strips code blocks, Markdown syntax, URLs, and formatting artifacts for clean TTS playback.
 */
export function stripMarkdownForSpeech(text: string): string {
  if (!text) return "";
  return text
    .replace(/```[\s\S]*?```/g, " Code snippet omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/file:\/\/\/\S+/gi, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const INDONESIAN_SPEECH_HINT_RE =
  /\b(?:yang|dan|untuk|dengan|tidak|sudah|belum|bisa|saya|aku|kamu|anda|di|ke|dari|ini|itu|ada|akan|atau|juga|selesai|sedang|membuka|menjalankan|tolong|coba|sekarang|berhasil|gagal)\b/i;

/**
 * Resolves the best BCP-47 speech locale for assistant TTS from explicit preference or output text.
 */
export function detectSpeechLang(text: string, preferred = "auto"): string {
  const cleanPref = (preferred || "auto").toLowerCase();
  if (cleanPref !== "auto") {
    return getVoiceLanguageOption(cleanPref).bcp47;
  }
  const sample = text || "";
  if (/[\u3040-\u30ff]/.test(sample)) return "ja-JP";
  if (/[\uac00-\ud7af]/.test(sample)) return "ko-KR";
  if (/[\u4e00-\u9fff]/.test(sample)) return "zh-CN";
  if (/[\u0600-\u06ff]/.test(sample)) return "ar-SA";
  if (INDONESIAN_SPEECH_HINT_RE.test(sample)) return "id-ID";
  return "en-US";
}
