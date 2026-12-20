"use client";

import * as React from "react";
import { toast } from "sonner";
import { postProviderAction } from "./provider-helpers";
import type {
  CodexDesktopWait,
  InlineStatus,
  ProviderHubResponse,
} from "./types";

interface AgyPollParams {
  agyConnecting: boolean;
  applyHub: (hub: ProviderHubResponse) => void;
  loadHub: (quiet?: boolean) => Promise<void>;
  setAgyConnecting: React.Dispatch<React.SetStateAction<boolean>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  onModelsUpdated?: () => void;
}

export function useAgyLoginPoll({
  agyConnecting,
  applyHub,
  loadHub,
  setAgyConnecting,
  setInlineStatus,
  onModelsUpdated,
}: AgyPollParams) {
  React.useEffect(() => {
    if (!agyConnecting) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const pollAgy = async () => {
      if (cancelled) return;
      try {
        const { data } = await postProviderAction<{
          active?: boolean;
          status?: "idle" | "connecting" | "connected" | "error";
          error?: string;
          hub?: ProviderHubResponse;
        }>({ action: "poll_agy_login" });
        if (cancelled) return;
        if (data.status === "connected") {
          setAgyConnecting(false);
          if (data.hub) {
            applyHub(data.hub);
          } else {
            await loadHub(true);
          }
          setInlineStatus({ ok: true, message: "Signed in with Google Antigravity" });
          onModelsUpdated?.();
          toast.success("Gemini connected");
          return;
        }
        if (data.status === "error") {
          setAgyConnecting(false);
          setInlineStatus({
            ok: false,
            message: data.error || "Google Antigravity sign-in failed",
          });
          return;
        }
        if (data.status === "idle") {
          setAgyConnecting(false);
          return;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled) {
        timer = setTimeout(() => void pollAgy(), 1500);
      }
    };

    timer = setTimeout(() => void pollAgy(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [agyConnecting, applyHub, loadHub, setAgyConnecting, setInlineStatus, onModelsUpdated]);
}

interface CodexPollParams {
  codexDesktopWaiting: CodexDesktopWait | null;
  applyHub: (hub: ProviderHubResponse) => void;
  loadHub: (quiet?: boolean) => Promise<void>;
  setCodexDesktopWaiting: React.Dispatch<React.SetStateAction<CodexDesktopWait | null>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  onModelsUpdated?: () => void;
}

export function useCodexDesktopPoll({
  codexDesktopWaiting,
  applyHub,
  loadHub,
  setCodexDesktopWaiting,
  setInlineStatus,
  onModelsUpdated,
}: CodexPollParams) {
  React.useEffect(() => {
    if (!codexDesktopWaiting) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const maxAttempts = 120;

    const pollCodex = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const payload: Record<string, unknown> = { action: "poll_codex_desktop_login" };
        if (typeof codexDesktopWaiting.prevMtimeMs === "number") {
          payload.prevMtimeMs = codexDesktopWaiting.prevMtimeMs;
        }
        const { data } = await postProviderAction<{
          status?: "connected" | "waiting";
          accountLabel?: string;
          hub?: ProviderHubResponse;
        }>(payload);
        if (cancelled) return;
        if (data.status === "connected") {
          setCodexDesktopWaiting(null);
          if (data.hub) {
            applyHub(data.hub);
          } else {
            await loadHub(true);
          }
          setInlineStatus({
            ok: true,
            message: `Signed in via Codex Desktop (${data.accountLabel || "ChatGPT"})`,
          });
          onModelsUpdated?.();
          toast.success("ChatGPT connected via Codex Desktop");
          return;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled && attempts < maxAttempts) {
        timer = setTimeout(() => void pollCodex(), 1500);
      } else if (!cancelled) {
        setCodexDesktopWaiting(null);
      }
    };

    timer = setTimeout(() => void pollCodex(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [
    codexDesktopWaiting,
    applyHub,
    loadHub,
    setCodexDesktopWaiting,
    setInlineStatus,
    onModelsUpdated,
  ]);
}
