import type * as React from "react";

export type VoiceEngineMode = "hybrid" | "local";
export type LocalWhisperStatus = "idle" | "loading" | "ready" | "error";

export interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

export interface SpeechRecognitionResultLike {
  0?: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export interface SpeechRecognitionConstructorLike {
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
