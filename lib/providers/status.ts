import "server-only";

import { resolveAgyBinaryPath } from "@/lib/cli-provider-compat";
import {
  listCloudProviderConfigs,
  type MergedCloudProviderConfig,
} from "@/lib/cloud-providers";
import { maskApiKey } from "@/lib/secret-mask";
import { PROVIDERS_HUB_CATALOG, getProviderGatewayId } from "./catalog";
import {
  hasLocalCliSession,
  isBinaryOnSystem,
  readLocalOpenCodeAuthMap,
} from "./cli-env";
import { resolveCodexDesktopInfo } from "./codex-desktop";
import { getAgyLoginRuntime, getCachedCliVersion } from "./runtime";
import {
  autoSyncGoogleOAuthGateway,
  buildProviderModels,
  canImportProviderAuth,
  resolveAccountLabel,
  resolveInstallCommand,
  resolveStatusLabel,
} from "./status-helpers";
import { readHubStore, resolveGoogleOAuthApp } from "./store";
import type {
  ProviderHubCatalogEntry,
  ProviderHubPublicItem,
  ProviderPublicEnvVar,
  ProvidersHubStatusPayload,
  StoredProviderOAuthToken,
  StoredProvidersHubFile,
} from "./types";

interface ProviderConnectionContext {
  savedGateway: MergedCloudProviderConfig | undefined;
  savedOAuth: StoredProviderOAuthToken | undefined;
  hasOAuth: boolean;
  isAgyCliOAuth: boolean;
  agyInstalled: boolean;
  codexDesktopInstalled: boolean;
  agyRuntime: ReturnType<typeof getAgyLoginRuntime> | null;
  cliInstalled: boolean;
  isDisconnectedLocal: boolean;
  localSession: boolean;
  agySessionActive: boolean;
  enabled: boolean;
  isDefault: boolean;
  hasSavedKey: boolean;
  connected: boolean;
}

function detectCliPresence(entry: ProviderHubCatalogEntry) {
  const isGemini = entry.id === "gemini";
  const isChatGpt = entry.id === "chatgpt";
  const agyInstalled = isGemini && Boolean(resolveAgyBinaryPath());
  const codexInfo = isChatGpt ? resolveCodexDesktopInfo() : null;
  const codexDesktopInstalled = Boolean(codexInfo?.installed);
  const agyRuntime = isGemini ? getAgyLoginRuntime() : null;
  const hasBinary = Boolean(
    codexInfo?.codexCliPath ||
      (entry.cliBinaries && isBinaryOnSystem(entry.cliBinaries, entry.windowsAppPaths))
  );
  return {
    agyInstalled,
    codexDesktopInstalled,
    agyRuntime,
    cliInstalled: agyInstalled || codexDesktopInstalled || hasBinary,
  };
}

function isLocalCliSessionSentinel(entryId: string, accessToken?: string): boolean {
  if (entryId === "chatgpt") {
    return accessToken === "codex-desktop-session" || accessToken === "codex-cli-session";
  }
  if (entryId === "claude") {
    return accessToken === "claude-cli-session";
  }
  return false;
}

function resolveProviderConnectionContext(params: {
  entry: ProviderHubCatalogEntry;
  hubStore: StoredProvidersHubFile;
  cloudById: Map<string, MergedCloudProviderConfig>;
  hasOpenCodeAuth: boolean;
  baseDataDir?: string;
}): ProviderConnectionContext {
  const { entry, hubStore, cloudById, hasOpenCodeAuth, baseDataDir } = params;
  const savedGateway = cloudById.get(getProviderGatewayId(entry));
  const savedOAuth = hubStore.oauthTokens[entry.id];
  const isAgyCliOAuth = entry.id === "gemini" && savedOAuth?.accessToken === "agy-cli-session";
  const isCliSentinel = isLocalCliSessionSentinel(entry.id, savedOAuth?.accessToken);
  const { agyInstalled, codexDesktopInstalled, agyRuntime, cliInstalled } = detectCliPresence(entry);
  const rawLocalSession = hasLocalCliSession(entry.id);
  const isDisconnectedLocal = Boolean(hubStore.disconnectedLocalSessions[entry.id]);
  const localSession = !isDisconnectedLocal && rawLocalSession;
  const hasOAuth = isCliSentinel ? localSession : Boolean(savedOAuth?.accessToken);
  const agySessionActive =
    agyInstalled && !isDisconnectedLocal && (isAgyCliOAuth || rawLocalSession);
  const enabled = !hubStore.disabledProviders[entry.id];
  const isDefault = hubStore.defaultProviderId === entry.id;

  const hasSavedKey = autoSyncGoogleOAuthGateway({
    entry,
    savedOAuth,
    isAgyCliOAuth,
    hasSavedKey: Boolean(savedGateway?.connected && savedGateway?.apiKey),
    enabled,
    baseDataDir,
  });

  const isOpenCodeConnected =
    entry.id === "opencode" && !isDisconnectedLocal && (cliInstalled || hasOpenCodeAuth);
  const connected =
    hasSavedKey || hasOAuth || agySessionActive || localSession || isOpenCodeConnected;

  return {
    savedGateway,
    savedOAuth,
    hasOAuth,
    isAgyCliOAuth,
    agyInstalled,
    codexDesktopInstalled,
    agyRuntime,
    cliInstalled,
    isDisconnectedLocal,
    localSession,
    agySessionActive,
    enabled,
    isDefault,
    hasSavedKey,
    connected,
  };
}

function resolveOAuthDisplayFields(entry: ProviderHubCatalogEntry, baseDataDir?: string) {
  const googleApp = entry.id === "gemini" ? resolveGoogleOAuthApp(baseDataDir) : null;
  return {
    hasOAuthAppConfig:
      entry.oauthKind === "google" ? Boolean(googleApp?.clientId) : Boolean(entry.oauthKind),
    oauthClientIdPreview: googleApp?.clientId ? maskApiKey(googleApp.clientId) : undefined,
    oauthProjectId: googleApp?.projectId,
  };
}

function buildProviderPublicItem(params: {
  entry: ProviderHubCatalogEntry;
  hubStore: StoredProvidersHubFile;
  cloudById: Map<string, MergedCloudProviderConfig>;
  hasOpenCodeAuth: boolean;
  baseDataDir?: string;
}): ProviderHubPublicItem {
  const { entry, hubStore, hasOpenCodeAuth, baseDataDir } = params;
  const ctx = resolveProviderConnectionContext(params);

  const models = buildProviderModels({
    entry,
    agyInstalled: ctx.agyInstalled,
    codexDesktopInstalled: ctx.codexDesktopInstalled,
    hasSavedKey: ctx.hasSavedKey,
    savedGateway: ctx.savedGateway,
    hiddenSet: new Set(hubStore.hiddenModels[entry.id] ?? []),
  });
  const visibleModelsCount = models
    ? models.filter((m) => m.visible).length
    : entry.curatedModels.length;

  const resolvedAccountLabel = resolveAccountLabel(
    entry.id,
    ctx.isAgyCliOAuth,
    ctx.agySessionActive,
    ctx.localSession,
    ctx.savedOAuth
  );
  const statusLabel = resolveStatusLabel({
    entry,
    agyRuntime: ctx.agyRuntime,
    hasOAuth: ctx.hasOAuth,
    agySessionActive: ctx.agySessionActive,
    codexDesktopInstalled: ctx.codexDesktopInstalled,
    hasSavedKey: ctx.hasSavedKey,
    cliInstalled: ctx.cliInstalled,
    agyInstalled: ctx.agyInstalled,
    isDisconnectedLocal: ctx.isDisconnectedLocal,
    localSession: ctx.localSession,
    resolvedAccountLabel,
    visibleModelsCount,
  });

  const envVars: ProviderPublicEnvVar[] = (hubStore.envVars[entry.id] ?? []).map((v) => ({
    key: v.key,
    maskedValue: v.value ? maskApiKey(v.value) : "",
    updatedAt: v.updatedAt,
  }));
  const oauthFields = resolveOAuthDisplayFields(entry, baseDataDir);
  const canLaunchCliLogin = Boolean((entry.loginCommand || ctx.agyInstalled) && ctx.cliInstalled);
  const agyLoginActive = Boolean(ctx.agyRuntime?.active && ctx.agyRuntime.status === "connecting");

  return {
    id: entry.id,
    name: entry.name,
    signInVendor: entry.signInVendor || entry.name,
    category: entry.category,
    authKinds: entry.authKinds,
    oauthKind: entry.oauthKind,
    ...oauthFields,
    protocol: entry.protocol,
    baseUrl: ctx.savedGateway?.baseUrl || entry.baseUrl || "",
    docsUrl: entry.docsUrl,
    accentColor: entry.accentColor,
    monogram: entry.monogram,
    connected: ctx.connected,
    enabled: ctx.enabled,
    availableLocally: ctx.cliInstalled,
    hasLocalSession: ctx.localSession,
    agyInstalled: ctx.agyInstalled,
    agyLoginActive,
    codexDesktopInstalled: ctx.codexDesktopInstalled,
    installedVersion: ctx.cliInstalled ? getCachedCliVersion(entry.id) : null,
    npmPackage: entry.npmPackage,
    statusLabel,
    keyPreview: ctx.hasSavedKey ? maskApiKey(ctx.savedGateway!.apiKey) : "",
    accountLabel: resolvedAccountLabel,
    modelsCount: visibleModelsCount,
    models,
    usedByAgentsCount: ctx.isDefault ? 1 : 0,
    canInstallCli: Boolean(entry.installCommand),
    canLaunchCliLogin,
    canImportLocalAuth: canImportProviderAuth(entry.id, hasOpenCodeAuth),
    installCommand: resolveInstallCommand(entry),
    loginCommand: ctx.agyInstalled ? "agy acp --login" : entry.loginCommand,
    envVars,
    isDefault: ctx.isDefault,
  };
}

export function listProvidersHubStatus(baseDataDir?: string): ProvidersHubStatusPayload {
  const hubStore = readHubStore(baseDataDir);
  const cloudConfigs = listCloudProviderConfigs(baseDataDir);
  const cloudById = new Map(cloudConfigs.map((c) => [c.id, c]));
  const hasOpenCodeAuth = Object.keys(readLocalOpenCodeAuthMap()).length > 0;

  const providers: ProviderHubPublicItem[] = PROVIDERS_HUB_CATALOG.map((entry) =>
    buildProviderPublicItem({ entry, hubStore, cloudById, hasOpenCodeAuth, baseDataDir })
  );

  return { defaultProviderId: hubStore.defaultProviderId, providers };
}
