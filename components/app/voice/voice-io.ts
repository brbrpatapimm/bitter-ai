"use client";

import {
  decodeBlobToMono16k,
  encodePcmToWav,
  getVoiceLanguageOption,
} from "@/lib/voice-audio";
import type {
  SpeechRecognitionConstructorLike,
  SpeechRecognitionInstanceLike,
} from "@/components/app/voice/types";

export function startWebSpeechFallback(
  voiceLang: string,
  onTranscriptUpdate: (text: string) => void
): SpeechRecognitionInstanceLike | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructorLike;
    webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
  };
  const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
  if (!SpeechRec) return null;
  try {
    const rec = new SpeechRec();
    const langOpt = getVoiceLanguageOption(voiceLang);
    rec.lang = voiceLang === "auto" ? navigator.language || "id-ID" : langOpt.bcp47;
    rec.interimResults = false;
    rec.continuous = true;
    rec.onresult = (ev) => {
      const parts: string[] = [];
      for (let i = 0; i < ev.results.length; i += 1) {
        const seg = ev.results[i]?.[0]?.transcript;
        if (seg) parts.push(seg);
      }
      onTranscriptUpdate(parts.join(" ").trim());
    };
    rec.onerror = () => {};
    rec.start();
    return rec;
  } catch {
    return null;
  }
}

export async function transcribeViaHybridApi(
  rawBlob: Blob,
  language: string
): Promise<{ text: string; engine: string; error?: string }> {
  let uploadBlob = rawBlob;
  let uploadName = "voice.webm";
  try {
    const pcm16k = await decodeBlobToMono16k(rawBlob);
    uploadBlob = encodePcmToWav(pcm16k, 16000);
    uploadName = "voice.wav";
  } catch {
    // Fall back to original WebM blob if AudioContext decoding fails
  }
  const fd = new FormData();
  fd.append("audio", uploadBlob, uploadName);
  fd.append("language", language);

  const res = await fetch("/api/voice/transcribe", { method: "POST", body: fd });
  const data = (await res.json()) as {
    ok?: boolean;
    text?: string;
    engine?: string;
    error?: string;
  };
  if (data.ok && data.text) {
    return { text: data.text.trim(), engine: data.engine || "hybrid-stt" };
  }
  return { text: "", engine: "", error: data.error };
}
