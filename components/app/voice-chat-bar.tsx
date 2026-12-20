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
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { VOICE_LANGUAGES } from "@/lib/voice-audio";
import type {
  LocalWhisperStatus,
  VoiceChatController,
  VoiceEngineMode,
} from "@/components/app/voice/types";
import { useVoiceChat } from "@/components/app/voice/use-voice-chat";

export { useVoiceChat };
export type { LocalWhisperStatus, VoiceChatController, VoiceEngineMode };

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
          onClick={() => voice.setEngineMode(voice.engineMode === "hybrid" ? "local" : "hybrid")}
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
