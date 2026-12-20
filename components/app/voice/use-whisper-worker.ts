"use client";

import * as React from "react";
import {
  DEFAULT_LOCAL_WHISPER_MODEL,
  decodeBlobToMono16k,
  getVoiceLanguageOption,
} from "@/lib/voice-audio";
import type { LocalWhisperStatus, VoiceEngineMode } from "@/components/app/voice/types";

interface WorkerCallbacks {
  resolveReady?: () => void;
  rejectReady?: (err: Error) => void;
  resolveTranscribe?: (text: string) => void;
  rejectTranscribe?: (err: Error) => void;
}

export function useWhisperWorker(
  engineMode: VoiceEngineMode,
  voiceLangRef: React.MutableRefObject<string>
) {
  const [whisperStatus, setWhisperStatus] = React.useState<LocalWhisperStatus>("idle");
  const [whisperProgress, setWhisperProgress] = React.useState(0);
  const [whisperError, setWhisperError] = React.useState<string | null>(null);

  const workerRef = React.useRef<Worker | null>(null);
  const workerCallbacksRef = React.useRef<WorkerCallbacks>({});
  const whisperStatusRef = React.useRef(whisperStatus);

  React.useEffect(() => {
    whisperStatusRef.current = whisperStatus;
  }, [whisperStatus]);

  React.useEffect(() => {
    return () => {
      workerRef.current?.terminate();
    };
  }, []);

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
      const cbs = workerCallbacksRef.current;
      if (data.type === "progress") {
        setWhisperStatus("loading");
        if (typeof data.progress === "number") setWhisperProgress(data.progress);
      } else if (data.type === "ready") {
        setWhisperStatus("ready");
        setWhisperProgress(100);
        setWhisperError(null);
        cbs.resolveReady?.();
        cbs.resolveReady = undefined;
        cbs.rejectReady = undefined;
      } else if (data.type === "result") {
        cbs.resolveTranscribe?.(data.text || "");
        cbs.resolveTranscribe = undefined;
        cbs.rejectTranscribe = undefined;
      } else if (data.type === "error") {
        const err = new Error(data.message || "Local Whisper error");
        setWhisperError(err.message);
        if (cbs.rejectReady) {
          setWhisperStatus("error");
          cbs.rejectReady(err);
          cbs.resolveReady = undefined;
          cbs.rejectReady = undefined;
        }
        if (cbs.rejectTranscribe) {
          cbs.rejectTranscribe(err);
          cbs.resolveTranscribe = undefined;
          cbs.rejectTranscribe = undefined;
        }
      }
    };
    worker.onerror = () => {
      const err = new Error("Failed to start Local Whisper Web Worker.");
      setWhisperStatus("error");
      setWhisperError(err.message);
      const cbs = workerCallbacksRef.current;
      cbs.rejectReady?.(err);
      cbs.rejectTranscribe?.(err);
      workerCallbacksRef.current = {};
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
    [getOrInitWorker, voiceLangRef]
  );

  return {
    whisperStatus,
    whisperStatusRef,
    whisperProgress,
    whisperError,
    preloadLocalWhisper,
    transcribeViaLocalWorker,
  };
}
