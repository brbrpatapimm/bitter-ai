"use client";

import type * as React from "react";
import { toast } from "sonner";
import { postProviderAction } from "./provider-helpers";
import type {
  BrowserOAuthWait,
  CodexDesktopWait,
  CopilotOAuthFlow,
  InlineStatus,
  ProviderHubItem,
  ProviderHubResponse,
} from "./types";

interface OAuthActionsParams {
  providers: ProviderHubItem[];
  googleClientIdDraft: string;
  googleClientSecretDraft: string;
  googleProjectIdDraft: string;
  applyHub: (hub: ProviderHubResponse) => void;
  setBusyAction: React.Dispatch<React.SetStateAction<string | null>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  setOauthFlow: React.Dispatch<React.SetStateAction<CopilotOAuthFlow | null>>;
  setWaitingForBrowserOAuth: React.Dispatch<React.SetStateAction<BrowserOAuthWait | null>>;
  setShowGoogleOAuthSetup: React.Dispatch<React.SetStateAction<boolean>>;
  setGoogleRedirectUri: React.Dispatch<React.SetStateAction<string>>;
  setGoogleClientSecretDraft: React.Dispatch<React.SetStateAction<string>>;
  setAgyConnecting: React.Dispatch<React.SetStateAction<boolean>>;
  setCodexDesktopWaiting: React.Dispatch<React.SetStateAction<CodexDesktopWait | null>>;
  onModelsUpdated?: () => void;
}

export function useProviderOAuthActions(params: OAuthActionsParams) {
  const {
    providers,
    googleClientIdDraft,
    googleClientSecretDraft,
    googleProjectIdDraft,
    applyHub,
    setBusyAction,
    setInlineStatus,
    setOauthFlow,
    setWaitingForBrowserOAuth,
    setShowGoogleOAuthSetup,
    setGoogleRedirectUri,
    setGoogleClientSecretDraft,
    setAgyConnecting,
    setCodexDesktopWaiting,
    onModelsUpdated,
  } = params;

  const handleStartCopilotOAuth = async () => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const { data } = await postProviderAction<{
        ok?: boolean;
        deviceCode?: string;
        userCode?: string;
        verificationUri?: string;
        interval?: number;
        error?: string;
      }>({ action: "start_copilot_oauth" });
      if (!data.ok || !data.deviceCode || !data.userCode || !data.verificationUri) {
        setInlineStatus({ ok: false, message: data.error || "Failed to start GitHub login" });
        return;
      }
      setOauthFlow({
        deviceCode: data.deviceCode,
        userCode: data.userCode,
        verificationUri: data.verificationUri,
        interval: data.interval ?? 5,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartGoogleOAuth = async () => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const { data } = await postProviderAction<{
        ok?: boolean;
        authUrl?: string;
        needsConfig?: boolean;
        redirectUri?: string;
        error?: string;
      }>({ action: "start_google_oauth" });
      if (data.redirectUri) setGoogleRedirectUri(data.redirectUri);
      if (data.needsConfig) {
        setShowGoogleOAuthSetup(true);
        return;
      }
      if (!data.ok || !data.authUrl) {
        setInlineStatus({ ok: false, message: data.error || "Could not start Google sign-in" });
        return;
      }
      const snap = providers.find((p) => p.id === "gemini");
      setShowGoogleOAuthSetup(false);
      setWaitingForBrowserOAuth({
        id: "gemini",
        authUrl: data.authUrl,
        prevConnected: Boolean(snap?.connected),
        prevLabel: snap?.statusLabel || "",
      });
      window.open(data.authUrl, "_blank", "noopener,noreferrer");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveGoogleOAuthAndConnect = async () => {
    if (!googleClientIdDraft.trim()) {
      setInlineStatus({ ok: false, message: "Enter your Google OAuth Client ID" });
      return;
    }
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const { ok, data: saveData } = await postProviderAction<{
        ok?: boolean;
        error?: string;
        hub?: ProviderHubResponse;
      }>({
        action: "save_google_oauth_app",
        clientId: googleClientIdDraft.trim(),
        clientSecret: googleClientSecretDraft.trim() || undefined,
        projectId: googleProjectIdDraft.trim() || undefined,
      });
      if (!ok || !saveData.ok) {
        setInlineStatus({
          ok: false,
          message: saveData.error || "Failed to save Google OAuth config",
        });
        return;
      }
      if (saveData.hub) applyHub(saveData.hub);
      setGoogleClientSecretDraft("");
    } finally {
      setBusyAction(null);
    }
    await handleStartGoogleOAuth();
  };

  const handleStartOpenRouterOAuth = async () => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const { data } = await postProviderAction<{
        ok?: boolean;
        authUrl?: string;
        error?: string;
      }>({ action: "start_openrouter_oauth" });
      if (!data.ok || !data.authUrl) {
        setInlineStatus({
          ok: false,
          message: data.error || "Could not start OpenRouter sign-in",
        });
        return;
      }
      const snap = providers.find((p) => p.id === "openrouter");
      setWaitingForBrowserOAuth({
        id: "openrouter",
        authUrl: data.authUrl,
        prevConnected: Boolean(snap?.connected),
        prevLabel: snap?.statusLabel || "",
      });
      window.open(data.authUrl, "_blank", "noopener,noreferrer");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartAgyLogin = async (forceRelogin = false) => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const { ok, data } = await postProviderAction<{
        ok?: boolean;
        status?: "connecting" | "connected" | "error";
        error?: string;
      }>({ action: "start_agy_login", forceRelogin });
      if (!ok || !data.ok) {
        setAgyConnecting(false);
        setInlineStatus({
          ok: false,
          message: data.error || "Could not start Google Antigravity sign-in",
        });
        return;
      }
      setAgyConnecting(true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelAgyLogin = async () => {
    setBusyAction("cancel_agy");
    try {
      await postProviderAction<unknown>({ action: "cancel_agy_login" });
      setAgyConnecting(false);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartCodexDesktopLogin = async (forceRelogin = false) => {
    setBusyAction("oauth");
    setInlineStatus(null);
    try {
      const { ok, data } = await postProviderAction<{
        ok?: boolean;
        status?: "connected" | "waiting" | "error";
        accountLabel?: string;
        prevMtimeMs?: number;
        message?: string;
        error?: string;
        hub?: ProviderHubResponse;
      }>({ action: "start_codex_desktop_login", forceRelogin });
      if (data.hub) applyHub(data.hub);
      if (!ok || !data.ok || data.status === "error") {
        setCodexDesktopWaiting(null);
        setInlineStatus({
          ok: false,
          message: data.message || data.error || "Could not connect to Codex Desktop",
        });
        return;
      }
      if (data.status === "connected") {
        setCodexDesktopWaiting(null);
        setInlineStatus({
          ok: true,
          message: data.message || "Connected via Codex Desktop",
        });
        onModelsUpdated?.();
        toast.success("ChatGPT connected via Codex Desktop");
        return;
      }
      setCodexDesktopWaiting({ prevMtimeMs: data.prevMtimeMs });
      setInlineStatus({
        ok: true,
        message:
          data.message ||
          "Opened Codex Desktop — sign in there and Bitter AI will connect automatically.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenCodexDesktop = async () => {
    const { data } = await postProviderAction<{ ok?: boolean; message?: string }>({
      action: "open_codex_desktop",
    });
    if (data.ok) {
      toast.success("Opened Codex Desktop");
    } else {
      setInlineStatus({ ok: false, message: data.message || "Codex Desktop not found" });
    }
  };

  return {
    handleStartCopilotOAuth,
    handleStartGoogleOAuth,
    handleSaveGoogleOAuthAndConnect,
    handleStartOpenRouterOAuth,
    handleStartAgyLogin,
    handleCancelAgyLogin,
    handleStartCodexDesktopLogin,
    handleOpenCodexDesktop,
  };
}
