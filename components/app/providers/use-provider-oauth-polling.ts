"use client";

import * as React from "react";
import { toast } from "sonner";
import { fetchProvidersHub, postProviderAction } from "./provider-helpers";
import type {
  BrowserOAuthWait,
  CopilotOAuthFlow,
  InlineStatus,
  ProviderHubResponse,
} from "./types";

interface CopilotPollParams {
  oauthFlow: CopilotOAuthFlow | null;
  applyHub: (hub: ProviderHubResponse) => void;
  setOauthFlow: React.Dispatch<React.SetStateAction<CopilotOAuthFlow | null>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  onModelsUpdated?: () => void;
}

export function useCopilotOAuthPoll({
  oauthFlow,
  applyHub,
  setOauthFlow,
  setInlineStatus,
  onModelsUpdated,
}: CopilotPollParams) {
  React.useEffect(() => {
    if (!oauthFlow) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let delayMs = Math.max(4000, oauthFlow.interval * 1000);

    const poll = async () => {
      if (cancelled) return;
      try {
        const { data } = await postProviderAction<{
          status?: "pending" | "slow_down" | "connected" | "error";
          message?: string;
          hub?: ProviderHubResponse;
        }>({ action: "poll_copilot_oauth", deviceCode: oauthFlow.deviceCode });
        if (cancelled) return;
        if (data.status === "connected") {
          setOauthFlow(null);
          if (data.hub) applyHub(data.hub);
          setInlineStatus({ ok: true, message: data.message || "Connected" });
          onModelsUpdated?.();
          toast.success(data.message || "GitHub Copilot connected");
          return;
        }
        if (data.status === "error") {
          setOauthFlow(null);
          setInlineStatus({ ok: false, message: data.message || "Login failed" });
          return;
        }
        if (data.status === "slow_down") {
          delayMs += 5000;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled) {
        timer = setTimeout(() => void poll(), delayMs);
      }
    };

    timer = setTimeout(() => void poll(), delayMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [oauthFlow, applyHub, setOauthFlow, setInlineStatus, onModelsUpdated]);
}

interface CliLoginPollParams {
  waitingForCliLogin: string | null;
  applyHub: (hub: ProviderHubResponse) => void;
  setWaitingForCliLogin: React.Dispatch<React.SetStateAction<string | null>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  onModelsUpdated?: () => void;
}

async function tryImportCliSession(targetId: string) {
  const data = await fetchProvidersHub();
  if (!data) return null;
  const found = data.providers.find((p) => p.id === targetId);
  if (!found?.hasLocalSession && !found?.canImportLocalAuth) return null;
  const { data: impData } = await postProviderAction<{
    ok?: boolean;
    message?: string;
    hub?: ProviderHubResponse;
  }>({ action: "import_local_auth", id: targetId });
  return { found, hub: impData.hub ?? data, message: impData.message };
}

export function useCliLoginPoll({
  waitingForCliLogin,
  applyHub,
  setWaitingForCliLogin,
  setInlineStatus,
  onModelsUpdated,
}: CliLoginPollParams) {
  React.useEffect(() => {
    if (!waitingForCliLogin) return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 60;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const checkSession = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const result = await tryImportCliSession(waitingForCliLogin);
        if (result && !cancelled) {
          applyHub(result.hub);
          setWaitingForCliLogin(null);
          setInlineStatus({
            ok: true,
            message: result.message || `${result.found.name} connected`,
          });
          onModelsUpdated?.();
          toast.success(`${result.found.name} connected`);
          return;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled && attempts < maxAttempts) {
        timer = setTimeout(() => void checkSession(), 3000);
      } else if (!cancelled) {
        setWaitingForCliLogin(null);
      }
    };

    timer = setTimeout(() => void checkSession(), 3000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [waitingForCliLogin, applyHub, setWaitingForCliLogin, setInlineStatus, onModelsUpdated]);
}

interface BrowserOAuthPollParams {
  waitingForBrowserOAuth: BrowserOAuthWait | null;
  applyHub: (hub: ProviderHubResponse) => void;
  setWaitingForBrowserOAuth: React.Dispatch<React.SetStateAction<BrowserOAuthWait | null>>;
  setShowGoogleOAuthSetup: React.Dispatch<React.SetStateAction<boolean>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  onModelsUpdated?: () => void;
}

async function checkBrowserOAuthReady(wait: BrowserOAuthWait, attempts: number) {
  const data = await fetchProvidersHub();
  if (!data) return null;
  const found = data.providers.find((p) => p.id === wait.id);
  if (!found || !found.connected) return null;
  const isUpdated =
    !wait.prevConnected ||
    found.statusLabel !== wait.prevLabel ||
    (attempts >= 3 && found.modelsCount > 0 && Boolean(found.accountLabel));
  return isUpdated ? { data, found } : null;
}

export function useBrowserOAuthPoll({
  waitingForBrowserOAuth,
  applyHub,
  setWaitingForBrowserOAuth,
  setShowGoogleOAuthSetup,
  setInlineStatus,
  onModelsUpdated,
}: BrowserOAuthPollParams) {
  React.useEffect(() => {
    if (!waitingForBrowserOAuth) return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 90;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const pollBrowserOAuth = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const result = await checkBrowserOAuthReady(waitingForBrowserOAuth, attempts);
        if (result && !cancelled) {
          applyHub(result.data);
          setWaitingForBrowserOAuth(null);
          setShowGoogleOAuthSetup(false);
          setInlineStatus({
            ok: true,
            message: `${result.found.name} connected · ${result.found.modelsCount} models ready`,
          });
          onModelsUpdated?.();
          toast.success(`${result.found.name} connected`);
          return;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled && attempts < maxAttempts) {
        timer = setTimeout(() => void pollBrowserOAuth(), 2000);
      } else if (!cancelled) {
        setWaitingForBrowserOAuth(null);
      }
    };

    timer = setTimeout(() => void pollBrowserOAuth(), 2000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [
    waitingForBrowserOAuth,
    applyHub,
    setWaitingForBrowserOAuth,
    setShowGoogleOAuthSetup,
    setInlineStatus,
    onModelsUpdated,
  ]);
}
