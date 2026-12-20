"use client";

import * as React from "react";
import { toast } from "sonner";
import { detectSpeechLang, stripMarkdownForSpeech } from "@/lib/voice-audio";
import type {
  SpeechRecognitionInstanceLike,
  VoiceChatController,
  VoiceEngineMode,
} from "@/components/app/voice/types";
import { useWhisperWorker } from "@/components/app/voice/use-whisper-worker";
import { startWebSpeechFallback, transcribeViaHybridApi } from "@/components/app/voice/voice-io";

export function useVoiceChat(options: {
  onTranscript: (text: string) => void;
  onAutoSend: (text: string) => void | Promise<void>;
}): VoiceChatController {
  const { onTranscript, onAutoSend } = options;

  const [voiceMode, setVoiceMode] = React.useState(false);
  const [ttsMuted, setTtsMuted] = React.useState(false);
  const [isRecording, setIsRecording] = React.useState(false);
  const [recordingSec, setRecordingSec] = React.useState(0);
  const [isTranscribing, setIsTranscribing] = React.useState(false);
  const [isSpeaking, setIsSpeaking] = React.useState(false);
  const [voiceLang, setVoiceLangState] = React.useState("auto");
  const [engineMode, setEngineModeState] = React.useState<VoiceEngineMode>("hybrid");
  const [lastEngineUsed, setLastEngineUsed] = React.useState<string | null>(null);

  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);
  const audioChunksRef = React.useRef<BlobPart[]>([]);
  const speechRecRef = React.useRef<SpeechRecognitionInstanceLike | null>(null);
  const webSpeechTranscriptRef = React.useRef("");
  const currentAudioRef = React.useRef<HTMLAudioElement | null>(null);
  const voiceModeRef = React.useRef(voiceMode);
  const voiceLangRef = React.useRef(voiceLang);
  const engineModeRef = React.useRef(engineMode);

  const {
    whisperStatus,
    whisperStatusRef,
    whisperProgress,
    whisperError,
    preloadLocalWhisper,
    transcribeViaLocalWorker,
  } = useWhisperWorker(engineMode, voiceLangRef);

  React.useEffect(() => { voiceModeRef.current = voiceMode; }, [voiceMode]);
  React.useEffect(() => { voiceLangRef.current = voiceLang; }, [voiceLang]);
  React.useEffect(() => { engineModeRef.current = engineMode; }, [engineMode]);

  React.useEffect(() => {
    try {
      const savedLang = window.localStorage.getItem("bitter_voice_lang");
      const savedEngine = window.localStorage.getItem("bitter_voice_engine");
      if (savedLang) setVoiceLangState(savedLang);
      if (savedEngine === "local" || savedEngine === "hybrid") setEngineModeState(savedEngine);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const setVoiceLang = React.useCallback((next: string) => {
    setVoiceLangState(next);
    try { window.localStorage.setItem("bitter_voice_lang", next); } catch { /* ignore */ }
  }, []);

  const setEngineMode = React.useCallback((next: VoiceEngineMode) => {
    setEngineModeState(next);
    try { window.localStorage.setItem("bitter_voice_engine", next); } catch { /* ignore */ }
  }, []);

  React.useEffect(() => {
    if (!isRecording) {
      setRecordingSec(0);
      return;
    }
    const timer = window.setInterval(() => setRecordingSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  const stopSpeaking = React.useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
    if (currentAudioRef.current) {
      try {
        currentAudioRef.current.pause();
        currentAudioRef.current.currentTime = 0;
      } catch { /* ignore */ }
      currentAudioRef.current = null;
    }
    setIsSpeaking(false);
  }, []);

  React.useEffect(() => {
    return () => {
      stopSpeaking();
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [stopSpeaking]);

  const transcribeAudioBlob = React.useCallback(
    async (rawBlob: Blob) => {
      setIsTranscribing(true);
      try {
        let finalText = "";
        let engineLabel = "";
        const useLocalFirst = engineModeRef.current === "local" || whisperStatusRef.current === "ready";

        if (useLocalFirst) {
          try {
            finalText = (await transcribeViaLocalWorker(rawBlob)).trim();
            if (finalText) engineLabel = "local-whisper-onnx";
          } catch (err) {
            if (engineModeRef.current === "local") throw err;
          }
        }

        if (!finalText && engineModeRef.current !== "local") {
          const apiRes = await transcribeViaHybridApi(rawBlob, voiceLangRef.current);
          if (apiRes.text) {
            finalText = apiRes.text;
            engineLabel = apiRes.engine;
          } else if (webSpeechTranscriptRef.current.trim()) {
            finalText = webSpeechTranscriptRef.current.trim();
            engineLabel = "web-speech-fallback";
          } else if (apiRes.error) {
            toast.error(apiRes.error);
          }
        }

        if (!finalText && webSpeechTranscriptRef.current.trim()) {
          finalText = webSpeechTranscriptRef.current.trim();
          engineLabel = "web-speech-fallback";
        }

        if (!finalText) {
          toast.message("No speech detected");
          return;
        }
        if (engineLabel) setLastEngineUsed(engineLabel);
        if (voiceModeRef.current) await onAutoSend(finalText);
        else onTranscript(finalText);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Voice transcription failed");
      } finally {
        setIsTranscribing(false);
        webSpeechTranscriptRef.current = "";
      }
    },
    [onAutoSend, onTranscript, transcribeViaLocalWorker, whisperStatusRef]
  );

  const toggleRecording = React.useCallback(async () => {
    if (isRecording) {
      try { speechRecRef.current?.stop(); } catch { /* ignore */ }
      speechRecRef.current = null;
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      setIsRecording(false);
      return;
    }

    stopSpeaking();
    webSpeechTranscriptRef.current = "";

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.error("Microphone recording is not supported in this runtime.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];

      const mimeCandidate = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find((m) =>
        MediaRecorder.isTypeSupported(m)
      );
      const recorder = mimeCandidate
        ? new MediaRecorder(stream, { mimeType: mimeCandidate })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        audioChunksRef.current = [];
        if (blob.size > 0) void transcribeAudioBlob(blob);
      };

      recorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);

      if (engineModeRef.current === "hybrid") {
        speechRecRef.current = startWebSpeechFallback(voiceLangRef.current, (t) => {
          webSpeechTranscriptRef.current = t;
        });
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Microphone access denied. Check Windows privacy permissions."
      );
    }
  }, [isRecording, stopSpeaking, transcribeAudioBlob]);

  const speakText = React.useCallback(
    async (rawText: string) => {
      if (ttsMuted || !voiceModeRef.current) return;
      const clean = stripMarkdownForSpeech(rawText);
      if (!clean) return;

      stopSpeaking();
      const bcp47 = detectSpeechLang(clean, voiceLangRef.current);
      const langPrefix = bcp47.split("-")[0].toLowerCase();
      const truncated = clean.length > 900 ? `${clean.slice(0, 900)}...` : clean;

      const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
      const voices = synth ? synth.getVoices() : [];
      if (synth && voices.length > 0) {
        await new Promise<void>((resolve) => {
          const utterance = new SpeechSynthesisUtterance(truncated);
          utterance.lang = bcp47;
          const matchingVoice =
            voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix)) ||
            voices.find((v) => v.default);
          if (matchingVoice) utterance.voice = matchingVoice;
          utterance.onstart = () => setIsSpeaking(true);
          utterance.onend = () => { setIsSpeaking(false); resolve(); };
          utterance.onerror = () => { setIsSpeaking(false); resolve(); };
          setIsSpeaking(true);
          synth.speak(utterance);
        });
        return;
      }

      try {
        const res = await fetch("/api/voice/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: truncated, lang: bcp47 }),
        });
        const data = (await res.json()) as { ok?: boolean; audioBase64?: string; mimeType?: string };
        if (data.ok && data.audioBase64) {
          const audio = new Audio(`data:${data.mimeType || "audio/wav"};base64,${data.audioBase64}`);
          currentAudioRef.current = audio;
          setIsSpeaking(true);
          audio.onended = () => { setIsSpeaking(false); currentAudioRef.current = null; };
          audio.onerror = () => { setIsSpeaking(false); currentAudioRef.current = null; };
          await audio.play().catch(() => setIsSpeaking(false));
        }
      } catch {
        setIsSpeaking(false);
      }
    },
    [stopSpeaking, ttsMuted]
  );

  return {
    voiceMode, setVoiceMode, ttsMuted, setTtsMuted, isRecording, recordingSec,
    isTranscribing, isSpeaking, voiceLang, setVoiceLang, engineMode, setEngineMode,
    whisperStatus, whisperProgress, whisperError, lastEngineUsed,
    preloadLocalWhisper, toggleRecording, speakText, stopSpeaking,
  };
}
