"use client";

import * as React from "react";
import {
  AudioLines,
  CheckCircle2,
  Cpu,
  Download,
  Globe,
  Loader2,
  Mic,
  MicOff,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_LOCAL_WHISPER_MODEL,
  VOICE_LANGUAGES,
  decodeBlobToMono16k,
  detectSpeechLang,
  encodePcmToWav,
  getVoiceLanguageOption,
  stripMarkdownForSpeech,
} from "@/lib/voice-audio";

export type VoiceEngineMode = "hybrid" | "local";
export type LocalWhisperStatus = "idle" | "loading" | "ready" | "error";

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecognitionConstructorLike {
  new (): SpeechRecognitionInstanceLike;
}

export interface VoiceChatController {
  voiceMode: boolean;
  setVoiceMode: React.Dispatch<React.SetStateAction<boolean>>;
  ttsMuted: boolean;
  setTtsMuted: React.Dispatch<React.SetStateAction<boolean>>;
  isRecording: boolean;
  recordingSec: number;
  isTranscribing: boolean;
  isSpeaking: boolean;
  voiceLang: string;
  setVoiceLang: (lang: string) => void;
  engineMode: VoiceEngineMode;
  setEngineMode: (mode: VoiceEngineMode) => void;
  whisperStatus: LocalWhisperStatus;
  whisperProgress: number;
  whisperError: string | null;
  lastEngineUsed: string | null;
  preloadLocalWhisper: () => void;
  toggleRecording: () => Promise<void>;
  speakText: (rawText: string) => Promise<void>;
  stopSpeaking: () => void;
}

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
  const [whisperStatus, setWhisperStatus] = React.useState<LocalWhisperStatus>("idle");
  const [whisperProgress, setWhisperProgress] = React.useState(0);
  const [whisperError, setWhisperError] = React.useState<string | null>(null);
  const [lastEngineUsed, setLastEngineUsed] = React.useState<string | null>(null);

  const workerRef = React.useRef<Worker | null>(null);
  const workerCallbacksRef = React.useRef<{
    resolveReady?: () => void;
    rejectReady?: (err: Error) => void;
    resolveTranscribe?: (text: string) => void;
    rejectTranscribe?: (err: Error) => void;
  }>({});

  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);
  const audioChunksRef = React.useRef<BlobPart[]>([]);
  const speechRecRef = React.useRef<SpeechRecognitionInstanceLike | null>(null);
  const webSpeechTranscriptRef = React.useRef("");
  const currentAudioRef = React.useRef<HTMLAudioElement | null>(null);
  const voiceModeRef = React.useRef(voiceMode);
  const voiceLangRef = React.useRef(voiceLang);
  const engineModeRef = React.useRef(engineMode);
  const whisperStatusRef = React.useRef(whisperStatus);

  React.useEffect(() => {
    voiceModeRef.current = voiceMode;
  }, [voiceMode]);

  React.useEffect(() => {
    voiceLangRef.current = voiceLang;
  }, [voiceLang]);

  React.useEffect(() => {
    engineModeRef.current = engineMode;
  }, [engineMode]);

  React.useEffect(() => {
    whisperStatusRef.current = whisperStatus;
  }, [whisperStatus]);

  React.useEffect(() => {
    try {
      const savedLang = window.localStorage.getItem("bitter_voice_lang");
      const savedEngine = window.localStorage.getItem("bitter_voice_engine");
      if (savedLang) setVoiceLangState(savedLang);
      if (savedEngine === "local" || savedEngine === "hybrid") {
        setEngineModeState(savedEngine);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const setVoiceLang = React.useCallback((next: string) => {
    setVoiceLangState(next);
    try {
      window.localStorage.setItem("bitter_voice_lang", next);
    } catch {
      // Ignore
    }
  }, []);

  const setEngineMode = React.useCallback((next: VoiceEngineMode) => {
    setEngineModeState(next);
    try {
      window.localStorage.setItem("bitter_voice_engine", next);
    } catch {
      // Ignore
    }
  }, []);

  React.useEffect(() => {
    if (!isRecording) {
      setRecordingSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      setRecordingSec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  const stopSpeaking = React.useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (currentAudioRef.current) {
      try {
        currentAudioRef.current.pause();
        currentAudioRef.current.currentTime = 0;
      } catch {
        // Ignore
      }
      currentAudioRef.current = null;
    }
    setIsSpeaking(false);
  }, []);

  React.useEffect(() => {
    return () => {
      stopSpeaking();
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      workerRef.current?.terminate();
    };
  }, [stopSpeaking]);

  const getOrInitWorker = React.useCallback((): Worker => {
    if (workerRef.current) return workerRef.current;
    const worker = new Worker("/workers/whisper-worker.mjs", { type: "module" });
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        progress?: number;
        text?: string;
        message?: string;
      };
      if (data.type === "progress") {
        setWhisperStatus("loading");
        if (typeof data.progress === "number") {
          setWhisperProgress(data.progress);
        }
      } else if (data.type === "ready") {
        setWhisperStatus("ready");
        setWhisperProgress(100);
        setWhisperError(null);
        workerCallbacksRef.current.resolveReady?.();
        workerCallbacksRef.current.resolveReady = undefined;
        workerCallbacksRef.current.rejectReady = undefined;
      } else if (data.type === "result") {
        workerCallbacksRef.current.resolveTranscribe?.(data.text || "");
        workerCallbacksRef.current.resolveTranscribe = undefined;
        workerCallbacksRef.current.rejectTranscribe = undefined;
      } else if (data.type === "error") {
        const err = new Error(data.message || "Local Whisper error");
        setWhisperError(err.message);
        if (workerCallbacksRef.current.rejectReady) {
          setWhisperStatus("error");
          workerCallbacksRef.current.rejectReady(err);
          workerCallbacksRef.current.resolveReady = undefined;
          workerCallbacksRef.current.rejectReady = undefined;
        }
        if (workerCallbacksRef.current.rejectTranscribe) {
          workerCallbacksRef.current.rejectTranscribe(err);
          workerCallbacksRef.current.resolveTranscribe = undefined;
          workerCallbacksRef.current.rejectTranscribe = undefined;
        }
      }
    };
    worker.onerror = () => {
      const err = new Error("Failed to start Local Whisper Web Worker.");
      setWhisperStatus("error");
      setWhisperError(err.message);
      workerCallbacksRef.current.rejectReady?.(err);
      workerCallbacksRef.current.rejectTranscribe?.(err);
      workerCallbacksRef.current.resolveReady = undefined;
      workerCallbacksRef.current.rejectReady = undefined;
      workerCallbacksRef.current.resolveTranscribe = undefined;
      workerCallbacksRef.current.rejectTranscribe = undefined;
    };
    workerRef.current = worker;
    return worker;
  }, []);

  const preloadLocalWhisper = React.useCallback(() => {
    if (whisperStatusRef.current === "loading" || whisperStatusRef.current === "ready") return;
    setWhisperStatus("loading");
    setWhisperProgress(0);
    setWhisperError(null);
    const worker = getOrInitWorker();
    worker.postMessage({ type: "load", modelId: DEFAULT_LOCAL_WHISPER_MODEL });
  }, [getOrInitWorker]);

  React.useEffect(() => {
    if (engineMode === "local" && whisperStatusRef.current === "idle") {
      preloadLocalWhisper();
    }
  }, [engineMode, preloadLocalWhisper]);

  const transcribeViaLocalWorker = React.useCallback(
    async (audioBlob: Blob): Promise<string> => {
      const pcm16k = await decodeBlobToMono16k(audioBlob);
      const worker = getOrInitWorker();
      const langOpt = getVoiceLanguageOption(voiceLangRef.current);
      return await new Promise<string>((resolve, reject) => {
        workerCallbacksRef.current.resolveTranscribe = resolve;
        workerCallbacksRef.current.rejectTranscribe = reject;
        worker.postMessage(
          {
            type: "transcribe",
            audio: pcm16k,
            modelId: DEFAULT_LOCAL_WHISPER_MODEL,
            ...(langOpt.whisperName ? { language: langOpt.whisperName } : {}),
          },
          [pcm16k.buffer]
        );
      });
    },
    [getOrInitWorker]
  );

  const transcribeAudioBlob = React.useCallback(
    async (rawBlob: Blob) => {
      setIsTranscribing(true);
      try {
        let finalText = "";
        let engineLabel = "";

        const useLocalFirst =
          engineModeRef.current === "local" || whisperStatusRef.current === "ready";

        if (useLocalFirst) {
          try {
            finalText = (await transcribeViaLocalWorker(rawBlob)).trim();
            if (finalText) engineLabel = "local-whisper-onnx";
          } catch (err) {
            if (engineModeRef.current === "local") {
              throw err;
            }
          }
        }

        if (!finalText && engineModeRef.current !== "local") {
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
          fd.append("language", voiceLangRef.current);

          const res = await fetch("/api/voice/transcribe", {
            method: "POST",
            body: fd,
          });
          const data = (await res.json()) as {
            ok?: boolean;
            text?: string;
            engine?: string;
            error?: string;
          };
          if (data.ok && data.text) {
            finalText = data.text.trim();
            engineLabel = data.engine || "hybrid-stt";
          } else if (webSpeechTranscriptRef.current.trim()) {
            finalText = webSpeechTranscriptRef.current.trim();
            engineLabel = "web-speech-fallback";
          } else if (data.error) {
            toast.error(data.error);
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

        if (voiceModeRef.current) {
          await onAutoSend(finalText);
        } else {
          onTranscript(finalText);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Voice transcription failed");
      } finally {
        setIsTranscribing(false);
        webSpeechTranscriptRef.current = "";
      }
    },
    [onAutoSend, onTranscript, transcribeViaLocalWorker]
  );

  const toggleRecording = React.useCallback(async () => {
    if (isRecording) {
      try {
        speechRecRef.current?.stop();
      } catch {
        // Ignore
      }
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
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        const blob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        audioChunksRef.current = [];
        if (blob.size > 0) {
          void transcribeAudioBlob(blob);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);

      // Parallel Web Speech fallback in hybrid mode (works offline/zero-key if browser supports it)
      if (engineModeRef.current === "hybrid") {
        const win = window as unknown as {
          SpeechRecognition?: SpeechRecognitionConstructorLike;
          webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
        };
        const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
        if (SpeechRec) {
          try {
            const rec = new SpeechRec();
            const langOpt = getVoiceLanguageOption(voiceLangRef.current);
            rec.lang =
              voiceLangRef.current === "auto"
                ? navigator.language || "id-ID"
                : langOpt.bcp47;
            rec.interimResults = false;
            rec.continuous = true;
            rec.onresult = (ev) => {
              const parts: string[] = [];
              for (let i = 0; i < ev.results.length; i += 1) {
                const seg = ev.results[i]?.[0]?.transcript;
                if (seg) parts.push(seg);
              }
              webSpeechTranscriptRef.current = parts.join(" ").trim();
            };
            rec.onerror = () => {};
            rec.start();
            speechRecRef.current = rec;
          } catch {
            // Ignore Web Speech errors; MediaRecorder blob handles STT
          }
        }
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Microphone access denied. Check Windows privacy permissions."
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
          utterance.onend = () => {
            setIsSpeaking(false);
            resolve();
          };
          utterance.onerror = () => {
            setIsSpeaking(false);
            resolve();
          };
          setIsSpeaking(true);
          synth.speak(utterance);
        });
        return;
      }

      // Offline Windows SAPI5 TTS fallback
      try {
        const res = await fetch("/api/voice/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: truncated, lang: bcp47 }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          audioBase64?: string;
          mimeType?: string;
        };
        if (data.ok && data.audioBase64) {
          const audio = new Audio(
            `data:${data.mimeType || "audio/wav"};base64,${data.audioBase64}`
          );
          currentAudioRef.current = audio;
          setIsSpeaking(true);
          audio.onended = () => {
            setIsSpeaking(false);
            currentAudioRef.current = null;
          };
          audio.onerror = () => {
            setIsSpeaking(false);
            currentAudioRef.current = null;
          };
          await audio.play().catch(() => {
            setIsSpeaking(false);
          });
        }
      } catch {
        setIsSpeaking(false);
      }
    },
    [stopSpeaking, ttsMuted]
  );

  return {
    voiceMode,
    setVoiceMode,
    ttsMuted,
    setTtsMuted,
    isRecording,
    recordingSec,
    isTranscribing,
    isSpeaking,
    voiceLang,
    setVoiceLang,
    engineMode,
    setEngineMode,
    whisperStatus,
    whisperProgress,
    whisperError,
    lastEngineUsed,
    preloadLocalWhisper,
    toggleRecording,
    speakText,
    stopSpeaking,
  };
}

export function VoiceComposerButtons({ voice }: { voice: VoiceChatController }) {
  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant={voice.isRecording ? "secondary" : "ghost"}
        size="xs"
        disabled={voice.isTranscribing}
        onClick={() => void voice.toggleRecording()}
        aria-label={voice.isRecording ? "Stop voice recording" : "Voice input"}
        title={
          voice.isRecording
            ? "Stop recording and transcribe"
            : "Speak prompt (multilingual local/hybrid STT)"
        }
        className={cn(
          "h-7 gap-1.5 rounded-lg px-2 text-xs font-normal transition-colors",
          voice.isRecording
            ? "border border-foreground/40 bg-secondary text-foreground"
            : "text-text-secondary hover:text-foreground"
        )}
      >
        {voice.isTranscribing ? (
          <Loader2 className="size-3.5 animate-spin stroke-[1.5]" />
        ) : voice.isRecording ? (
          <MicOff className="size-3.5 animate-pulse stroke-[1.5]" />
        ) : (
          <Mic className="size-3.5 stroke-[1.5]" />
        )}
        <span className="hidden sm:inline">
          {voice.isTranscribing
            ? "Transcribing..."
            : voice.isRecording
              ? `${voice.recordingSec}s`
              : "Mic"}
        </span>
      </Button>

      <button
        type="button"
        onClick={() => {
          const next = !voice.voiceMode;
          voice.setVoiceMode(next);
          if (!next) voice.stopSpeaking();
        }}
        title="Toggle Hands-Free Voice Chat (auto-send voice + spoken AI replies)"
        className={cn(
          "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-xs transition-colors",
          voice.voiceMode
            ? "border-foreground/40 bg-secondary font-medium text-foreground"
            : "border-border bg-transparent text-text-secondary hover:border-border hover:text-foreground"
        )}
      >
        <AudioLines className="size-3.5 stroke-[1.5]" />
        <span className="hidden sm:inline">Voice</span>
      </button>
    </div>
  );
}

export function VoiceChatBar({ voice }: { voice: VoiceChatController }) {
  const showBar =
    voice.voiceMode ||
    voice.isRecording ||
    voice.isTranscribing ||
    voice.isSpeaking ||
    voice.whisperStatus === "loading";

  if (!showBar) return null;

  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/85 px-3 py-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <span
            className={cn(
              "size-1.5 rounded-full",
              voice.isRecording
                ? "animate-pulse bg-foreground"
                : voice.isSpeaking
                  ? "animate-pulse bg-foreground/80"
                  : "bg-muted-foreground/60"
            )}
          />
          {voice.isRecording
            ? `Listening (${voice.recordingSec}s)...`
            : voice.isTranscribing
              ? "Transcribing..."
              : voice.isSpeaking
                ? "Speaking..."
                : "Ready"}
        </span>

        <label className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">
          <Globe className="size-3" />
          <select
            value={voice.voiceLang}
            onChange={(e) => voice.setVoiceLang(e.target.value)}
            aria-label="Voice language"
            className="bg-transparent text-[11px] text-foreground outline-none"
          >
            {VOICE_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code} className="bg-card text-foreground">
                {l.label}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={() =>
            voice.setEngineMode(voice.engineMode === "hybrid" ? "local" : "hybrid")
          }
          title="Switch STT engine"
          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-foreground transition-colors hover:bg-secondary/60"
        >
          <Cpu className="size-3 text-muted-foreground" />
          <span>{voice.engineMode === "local" ? "Local" : "Hybrid"}</span>
        </button>

        {voice.whisperStatus === "ready" ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary/70 px-2 py-0.5 text-[10.5px] text-foreground">
            <CheckCircle2 className="size-3" />
            Offline
          </span>
        ) : voice.whisperStatus === "loading" ? (
          <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary/50 px-2 py-0.5 font-mono text-[10.5px] text-foreground">
            <Loader2 className="size-3 animate-spin" />
            {voice.whisperProgress}%
          </span>
        ) : (
          <button
            type="button"
            onClick={voice.preloadLocalWhisper}
            title="Download local Whisper model (~40MB cached)"
            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-control-border-hover hover:text-foreground"
          >
            <Download className="size-3" />
            Load Local
          </button>
        )}

        {voice.lastEngineUsed && (
          <span className="hidden font-mono text-[10px] text-muted-foreground md:inline">
            {voice.lastEngineUsed}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        {voice.isSpeaking && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onClick={voice.stopSpeaking}
            className="h-6 gap-1 rounded-md px-2 text-[11px]"
          >
            <Square className="size-2.5 fill-current" />
            Stop
          </Button>
        )}

        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => {
            const nextMuted = !voice.ttsMuted;
            voice.setTtsMuted(nextMuted);
            if (nextMuted) voice.stopSpeaking();
          }}
          title={voice.ttsMuted ? "Unmute audio" : "Mute audio"}
          className="h-6 gap-1 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {voice.ttsMuted ? (
            <>
              <VolumeX className="size-3" />
              Muted
            </>
          ) : (
            <>
              <Volume2 className="size-3" />
              Audio
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
