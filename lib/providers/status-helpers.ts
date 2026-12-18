import "server-only";

import {
  savePresetProviderConfig,
  type MergedCloudProviderConfig,
} from "@/lib/cloud-providers";
import {
  hasLocalCliSession,
  readAgyAuthenticatedEmail,
  readLocalGeminiAccountEmail,
} from "./cli-env";
import {
  readCodexCachedModels,
  readCodexDesktopAuthInfo,
} from "./codex-desktop";
import { FALLBACK_AGY_MODELS, getAgyModelsCache } from "./runtime";
import { resolveGoogleOAuthApp } from "./store";
import type {
  AgyLoginRuntimeState,
  ProviderHubCatalogEntry,
  ProviderHubModelItem,
  StoredProviderOAuthToken,
} from "./types";

export function autoSyncGoogleOAuthGateway(params: {
  entry: ProviderHubCatalogEntry;
  savedOAuth?: StoredProviderOAuthToken;
  isAgyCliOAuth: boolean;
  hasSavedKey: boolean;
  enabled: boolean;
  baseDataDir?: string;
}): boolean {
  const { entry, savedOAuth, isAgyCliOAuth, hasSavedKey, enabled, baseDataDir } = params;
  if (
    entry.id !== "gemini" ||
    !savedOAuth?.accessToken ||
    isAgyCliOAuth ||
    hasSavedKey ||
    !enabled ||
    !entry.baseUrl
  ) {
    return hasSavedKey;
  }
  const googleAppForSync = resolveGoogleOAuthApp(baseDataDir);
  savePresetProviderConfig(
    {
      id: "gemini",
      apiKey: savedOAuth.accessToken,
      baseUrl: entry.baseUrl,
      protocol: "openai",
      enabled: true,
      customHeaders: googleAppForSync?.projectId
        ? { "x-goog-user-project": googleAppForSync.projectId }
        : undefined,
      selectedModels: [...entry.curatedModels],
      lastFetchedModels: [...entry.curatedModels],
    },
    baseDataDir
  );
  return true;
}

export function buildProviderModels(params: {
  entry: ProviderHubCatalogEntry;
  agyInstalled: boolean;
  codexDesktopInstalled?: boolean;
  hasSavedKey: boolean;
  savedGateway?: MergedCloudProviderConfig;
  hiddenSet: Set<string>;
}): ProviderHubModelItem[] | undefined {
  const { entry, agyInstalled, codexDesktopInstalled, hasSavedKey, savedGateway, hiddenSet } = params;
  if (entry.id === "gemini" && agyInstalled) {
    const sourceModels = getAgyModelsCache()?.models ?? FALLBACK_AGY_MODELS;
    return sourceModels.map((m) => ({
      id: m.id,
      label: m.label,
      visible: !hiddenSet.has(m.id),
    }));
  }
  if (entry.id === "chatgpt" && !hasSavedKey && codexDesktopInstalled) {
    const cached = readCodexCachedModels();
    if (cached.length > 0) {
      return cached.map((m) => ({
        id: m.id,
        label: m.label,
        visible: !hiddenSet.has(m.id),
      }));
    }
  }
  if (hasSavedKey && savedGateway) {
    const rawList =
      savedGateway.selectedModels.length > 0
        ? savedGateway.selectedModels
        : savedGateway.lastFetchedModels.length > 0
          ? savedGateway.lastFetchedModels
          : entry.curatedModels;
    if (rawList.length > 0) {
      return rawList.slice(0, 60).map((m) => ({
        id: m,
        label: m,
        visible: !hiddenSet.has(m),
      }));
    }
    return undefined;
  }
  if (entry.curatedModels.length > 0) {
    return entry.curatedModels.map((m) => ({
      id: m,
      label: m,
      visible: !hiddenSet.has(m),
    }));
  }
  return undefined;
}

export function resolveStatusLabel(params: {
  entry: ProviderHubCatalogEntry;
  agyRuntime: AgyLoginRuntimeState | null;
  hasOAuth: boolean;
  agySessionActive: boolean;
  codexDesktopInstalled?: boolean;
  hasSavedKey: boolean;
  cliInstalled: boolean;
  agyInstalled: boolean;
  isDisconnectedLocal: boolean;
  localSession: boolean;
  resolvedAccountLabel?: string;
  visibleModelsCount: number;
}): string {
  const {
    entry,
    agyRuntime,
    hasOAuth,
    agySessionActive,
    codexDesktopInstalled,
    hasSavedKey,
    cliInstalled,
    agyInstalled,
    isDisconnectedLocal,
    localSession,
    resolvedAccountLabel,
    visibleModelsCount,
  } = params;

  if (agyRuntime?.active && agyRuntime.status === "connecting") return "Connecting";
  if (hasOAuth || agySessionActive || (entry.id === "chatgpt" && localSession)) {
    if (resolvedAccountLabel) return `Signed in · ${resolvedAccountLabel}`;
    return visibleModelsCount > 0 ? `Connected · ${visibleModelsCount} models` : "Connected";
  }
  if (hasSavedKey) {
    return visibleModelsCount > 0 ? `Connected · ${visibleModelsCount} models` : "Connected";
  }
  if (cliInstalled) {
    if ((agyInstalled || codexDesktopInstalled) && isDisconnectedLocal) return "Not connected";
    if (codexDesktopInstalled) return "Codex Desktop · Not signed in";
    return localSession ? "Available on this computer · Signed in" : "Available on this computer";
  }
  if (localSession) return "Session detected on PC";
  return entry.defaultStatusWhenMissing;
}

export function resolveAccountLabel(
  entryId: string,
  isAgyCliOAuth: boolean,
  agySessionActive: boolean,
  localSession: boolean,
  savedOAuth?: StoredProviderOAuthToken
): string | undefined {
  if (entryId === "chatgpt") {
    if (localSession) {
      const codexAuth = readCodexDesktopAuthInfo();
      return codexAuth.accountLabel || savedOAuth?.accountLabel || "Codex Desktop";
    }
    return undefined;
  }
  if (isAgyCliOAuth) {
    return readAgyAuthenticatedEmail() || savedOAuth?.accountLabel || "Google Antigravity";
  }
  if (savedOAuth?.accountLabel) return savedOAuth.accountLabel;
  if (agySessionActive) {
    return (
      readAgyAuthenticatedEmail() || readLocalGeminiAccountEmail() || "Google Antigravity"
    );
  }
  return undefined;
}

export function canImportProviderAuth(id: string, hasOpenCodeAuth: boolean): boolean {
  if (id === "opencode") return hasOpenCodeAuth;
  if (id === "chatgpt" || id === "gemini" || id === "claude") {
    return hasLocalCliSession(id);
  }
  return false;
}

export function resolveInstallCommand(entry: ProviderHubCatalogEntry): string | undefined {
  if (entry.id === "gemini") {
    return process.platform === "win32"
      ? "Google Antigravity CLI (agy.exe)"
      : "Google Antigravity CLI (agy)";
  }
  if (entry.id === "chatgpt") {
    return "Codex Desktop";
  }
  return entry.installCommand;
}
