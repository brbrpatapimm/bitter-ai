"use client";

import type * as React from "react";
import { toast } from "sonner";
import { postProviderAction } from "./provider-helpers";
import type {
  CodexDesktopWait,
  InlineStatus,
  ProviderHubItem,
  ProviderHubResponse,
  RuntimeNote,
} from "./types";

interface CliActionsParams {
  applyHub: (hub: ProviderHubResponse) => void;
  setBusyAction: React.Dispatch<React.SetStateAction<string | null>>;
  setInlineStatus: React.Dispatch<React.SetStateAction<InlineStatus | null>>;
  setRuntimeNote: React.Dispatch<React.SetStateAction<RuntimeNote | null>>;
  setWaitingForCliLogin: React.Dispatch<React.SetStateAction<string | null>>;
  setCodexDesktopWaiting: React.Dispatch<React.SetStateAction<CodexDesktopWait | null>>;
  setConfirmAgySwitch: React.Dispatch<React.SetStateAction<boolean>>;
  setShowKeyForm: React.Dispatch<React.SetStateAction<boolean>>;
  onStartAgyLogin: (forceRelogin?: boolean) => Promise<void>;
  onStartCodexDesktopLogin: (forceRelogin?: boolean) => Promise<void>;
  onStartGoogleOAuth: () => Promise<void>;
  onStartOpenRouterOAuth: () => Promise<void>;
  onStartCopilotOAuth: () => Promise<void>;
  onModelsUpdated?: () => void;
}

export function useProviderCliActions(params: CliActionsParams) {
  const {
    applyHub,
    setBusyAction,
    setInlineStatus,
    setRuntimeNote,
    setWaitingForCliLogin,
    setCodexDesktopWaiting,
    setConfirmAgySwitch,
    setShowKeyForm,
    onStartAgyLogin,
    onStartCodexDesktopLogin,
    onStartGoogleOAuth,
    onStartOpenRouterOAuth,
    onStartCopilotOAuth,
    onModelsUpdated,
  } = params;

  const handleInstallCli = async (id: string, providerName?: string): Promise<boolean> => {
    setBusyAction("install");
    setInlineStatus({
      ok: true,
      message: `Installing ${providerName || id} CLI... this may take up to a minute.`,
    });
    try {
      const { data } = await postProviderAction<{
        ok?: boolean;
        message?: string;
        error?: string;
        hub?: ProviderHubResponse;
      }>({ action: "install_cli", id });
      if (data.hub) applyHub(data.hub);
      const msg = data.message || data.error || (data.ok ? "Installed" : "Install failed");
      setInlineStatus({ ok: Boolean(data.ok), message: msg });
      if (data.ok) {
        setRuntimeNote({ message: msg, updateAvailable: false });
        toast.success(msg);
        onModelsUpdated?.();
        return true;
      }
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const handleLaunchCliLogin = async (id: string) => {
    setBusyAction("cli_login");
    setInlineStatus(null);
    try {
      const { data } = await postProviderAction<{
        ok?: boolean;
        message?: string;
        error?: string;
      }>({ action: "launch_cli_login", id });
      if (data.ok) {
        setWaitingForCliLogin(id);
        setInlineStatus({
          ok: true,
          message: `${data.message || "Sign-in window opened"}. Complete sign-in to connect automatically.`,
        });
        toast.success(data.message || "Sign-in window opened");
      } else {
        setInlineStatus({
          ok: false,
          message: data.message || data.error || "Failed to open login",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportLocalAuth = async (id: string) => {
    setBusyAction("import");
    setInlineStatus(null);
    try {
      const { data } = await postProviderAction<{
        ok?: boolean;
        message?: string;
        hub?: ProviderHubResponse;
      }>({ action: "import_local_auth", id });
      if (data.hub) applyHub(data.hub);
      setInlineStatus({
        ok: Boolean(data.ok),
        message: data.message || (data.ok ? "Imported" : "No credentials found"),
      });
      if (data.ok) {
        if (id === "chatgpt") setCodexDesktopWaiting(null);
        onModelsUpdated?.();
        toast.success(data.message || "Credentials imported");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const connectGemini = async (provider: ProviderHubItem) => {
    if (provider.agyInstalled) {
      if (provider.connected) {
        setConfirmAgySwitch(true);
        return;
      }
      await onStartAgyLogin(false);
      return;
    }
    const installed = await handleInstallCli("gemini", "Antigravity");
    if (installed) await onStartAgyLogin(false);
  };

  const connectOAuthKind = async (provider: ProviderHubItem): Promise<boolean> => {
    if (provider.oauthKind === "google") {
      await onStartGoogleOAuth();
      return true;
    }
    if (provider.oauthKind === "openrouter") {
      await onStartOpenRouterOAuth();
      return true;
    }
    if (provider.oauthKind === "github" || provider.authKinds.includes("oauth")) {
      await onStartCopilotOAuth();
      return true;
    }
    return false;
  };

  const handlePrimaryConnect = async (provider: ProviderHubItem) => {
    if (provider.id === "chatgpt") {
      await onStartCodexDesktopLogin(Boolean(provider.connected));
      return;
    }
    if (provider.id === "gemini") {
      await connectGemini(provider);
      return;
    }
    if (await connectOAuthKind(provider)) return;
    if (!provider.connected && provider.canImportLocalAuth) {
      await handleImportLocalAuth(provider.id);
      return;
    }
    if (provider.canLaunchCliLogin) {
      await handleLaunchCliLogin(provider.id);
      return;
    }
    if (provider.canImportLocalAuth) {
      await handleImportLocalAuth(provider.id);
      return;
    }
    if (provider.canInstallCli && !provider.availableLocally) {
      const installed = await handleInstallCli(provider.id, provider.name);
      if (installed && provider.loginCommand) {
        await handleLaunchCliLogin(provider.id);
      }
      return;
    }
    if (provider.authKinds.includes("api")) {
      setShowKeyForm(true);
      return;
    }
    window.open(provider.docsUrl, "_blank", "noopener,noreferrer");
  };

  return {
    handleInstallCli,
    handleLaunchCliLogin,
    handleImportLocalAuth,
    handlePrimaryConnect,
  };
}
