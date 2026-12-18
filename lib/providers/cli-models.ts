import "server-only";

import type { AvailableModel } from "@/lib/models";
import { prewarmAgyAcpDaemon, resolveAgyBinaryPath } from "@/lib/cli-provider-compat";
import { listCloudProviderConfigs, type MergedCloudProviderConfig } from "@/lib/cloud-providers";
import { discoverAgyModels } from "./agy-models";
import { HUB_BY_ID } from "./catalog";
import { execCatalogCommand, hasLocalCliSession, isBinaryOnSystem } from "./cli-env";
import {
  readCodexCachedModels,
  readCodexDesktopAuthInfo,
  resolveCodexDesktopInfo,
} from "./codex-desktop";
import { getProviderEnvMap, readHubStore } from "./store";
import type { StoredProvidersHubFile } from "./types";

let geminiCliModelsCache: { models: string[]; fetchedAt: number } | null = null;
const CLI_MODELS_CACHE_TTL_MS = 5 * 60_000;

async function discoverGeminiCliModels(): Promise<string[]> {
  if (
    geminiCliModelsCache &&
    Date.now() - geminiCliModelsCache.fetchedAt < CLI_MODELS_CACHE_TTL_MS
  ) {
    return geminiCliModelsCache.models;
  }
  const fallback = [
    "gemini-2.5-pro",
    "gemini-3.5-flash",
    "gemini-3.1-flash-lite",
  ];
  try {
    const { stdout } = await execCatalogCommand("gemini --list-models", 8000);
    const found: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.trim().match(/^(gemini-[a-z0-9.-]+)\s+\(/i);
      if (m && !found.includes(m[1])) found.push(m[1]);
    }
    const list = found.length > 0 ? found : fallback;
    geminiCliModelsCache = { models: list, fetchedAt: Date.now() };
    return list;
  } catch {
    geminiCliModelsCache = { models: fallback, fetchedAt: Date.now() };
    return fallback;
  }
}

function mapAgyModelsToAvailable(
  models: Array<{ id: string; label?: string }>,
  geminiHidden: Set<string>
): AvailableModel[] {
  const out: AvailableModel[] = [];
  for (const item of models) {
    if (geminiHidden.has(item.id)) continue;
    out.push({
      id: `antigravity::${item.id}`,
      name: item.label || item.id,
      contextWindow: 1_048_576,
      supportsTools: true,
      supportsReasoning: /medium|high|xhigh|pro|opus|sonnet|thinking|reason/i.test(item.id),
      available: true,
      executionStatus: "ready",
      providerId: "antigravity",
      providerName: "Gemini",
      providerTier: "local",
      excludeFromAutoPool: true,
    });
  }
  return out;
}

function mapGeminiCliModelsToAvailable(
  models: string[],
  geminiHidden: Set<string>
): AvailableModel[] {
  const out: AvailableModel[] = [];
  for (const rawId of models) {
    if (geminiHidden.has(rawId)) continue;
    out.push({
      id: `gemini-cli::${rawId}`,
      name: rawId,
      contextWindow: 1_048_576,
      supportsTools: false,
      supportsReasoning: /pro|thinking|reason/i.test(rawId),
      available: true,
      executionStatus: "ready",
      providerId: "gemini-cli",
      providerName: "Gemini",
      providerTier: "local",
      excludeFromAutoPool: true,
    });
  }
  return out;
}

async function collectGeminiCliModels(
  store: StoredProvidersHubFile,
  cloudById: Map<string, MergedCloudProviderConfig>,
  baseDataDir?: string
): Promise<AvailableModel[]> {
  const geminiEntry = HUB_BY_ID.get("gemini");
  if (!geminiEntry || store.disabledProviders.gemini || store.disconnectedLocalSessions.gemini) {
    return [];
  }

  const geminiHidden = new Set(store.hiddenModels.gemini ?? []);
  const agyBin = resolveAgyBinaryPath();
  const geminiAgySession = Boolean(
    store.oauthTokens.gemini?.accessToken === "agy-cli-session" ||
      hasLocalCliSession("gemini")
  );

  if (agyBin && geminiAgySession) {
    prewarmAgyAcpDaemon(getProviderEnvMap("gemini", baseDataDir));
    return mapAgyModelsToAvailable(await discoverAgyModels(false), geminiHidden);
  }

  const geminiGateway = cloudById.get("gemini");
  const geminiHasDirectApi = Boolean(geminiGateway?.connected && geminiGateway?.apiKey);
  if (
    !geminiHasDirectApi &&
    geminiEntry.cliBinaries &&
    isBinaryOnSystem(geminiEntry.cliBinaries, geminiEntry.windowsAppPaths) &&
    hasLocalCliSession("gemini")
  ) {
    return mapGeminiCliModelsToAvailable(await discoverGeminiCliModels(), geminiHidden);
  }
  return [];
}

function collectClaudeCliModels(
  store: StoredProvidersHubFile,
  cloudById: Map<string, MergedCloudProviderConfig>
): AvailableModel[] {
  const claudeEntry = HUB_BY_ID.get("claude");
  const claudeGateway = cloudById.get("custom-hub-claude");
  if (
    !claudeEntry ||
    store.disabledProviders.claude ||
    store.disconnectedLocalSessions.claude ||
    (claudeGateway?.connected && claudeGateway?.apiKey) ||
    !claudeEntry.cliBinaries ||
    !isBinaryOnSystem(claudeEntry.cliBinaries, claudeEntry.windowsAppPaths) ||
    !hasLocalCliSession("claude")
  ) {
    return [];
  }

  const claudeHidden = new Set(store.hiddenModels.claude ?? []);
  return claudeEntry.curatedModels
    .filter((rawId) => !claudeHidden.has(rawId))
    .map((rawId) => ({
      id: `claude-cli::${rawId}`,
      name: rawId,
      contextWindow: 200_000,
      supportsTools: false,
      supportsReasoning: true,
      available: true,
      executionStatus: "ready" as const,
      providerId: "claude-cli",
      providerName: "Claude",
      providerTier: "local" as const,
      excludeFromAutoPool: true,
    }));
}

function collectCodexCliModels(
  store: StoredProvidersHubFile,
  cloudConfigs: MergedCloudProviderConfig[]
): AvailableModel[] {
  const chatgptEntry = HUB_BY_ID.get("chatgpt");
  const hasDirectChatgptGateway = cloudConfigs.some(
    (c) =>
      c.connected &&
      Boolean(c.apiKey) &&
      (c.id === "custom-hub-chatgpt" || /^custom-chatgpt(?:-\d+)?$/i.test(c.id))
  );
  const codexInfo = resolveCodexDesktopInfo();
  const hasCodexRuntime = Boolean(
    codexInfo.codexCliPath ||
      (chatgptEntry?.cliBinaries &&
        isBinaryOnSystem(chatgptEntry.cliBinaries, chatgptEntry.windowsAppPaths))
  );
  if (
    !chatgptEntry ||
    store.disabledProviders.chatgpt ||
    store.disconnectedLocalSessions.chatgpt ||
    hasDirectChatgptGateway ||
    !hasCodexRuntime ||
    !readCodexDesktopAuthInfo().signedIn
  ) {
    return [];
  }

  const chatgptHidden = new Set(store.hiddenModels.chatgpt ?? []);
  const cachedModels = readCodexCachedModels();
  const sourceList =
    cachedModels.length > 0
      ? cachedModels
      : chatgptEntry.curatedModels.map((rawId) => ({
          id: rawId,
          label: rawId,
          contextWindow: 200_000,
          supportsReasoning: /gpt-[56]|o[34]/i.test(rawId),
        }));

  return sourceList
    .filter((item) => !chatgptHidden.has(item.id))
    .map((item) => ({
      id: `codex-cli::${item.id}`,
      name: item.label || item.id,
      contextWindow: item.contextWindow,
      supportsTools: false,
      supportsReasoning: item.supportsReasoning,
      available: true,
      executionStatus: "ready" as const,
      providerId: "codex-cli",
      providerName: "ChatGPT",
      providerTier: "local" as const,
      excludeFromAutoPool: true,
    }));
}

export async function fetchSignedInCliModels(
  baseDataDir?: string
): Promise<AvailableModel[]> {
  const store = readHubStore(baseDataDir);
  const cloudConfigs = listCloudProviderConfigs(baseDataDir);
  const cloudById = new Map(cloudConfigs.map((c) => [c.id, c]));

  const [geminiModels, claudeModels, codexModels] = await Promise.all([
    collectGeminiCliModels(store, cloudById, baseDataDir),
    Promise.resolve(collectClaudeCliModels(store, cloudById)),
    Promise.resolve(collectCodexCliModels(store, cloudConfigs)),
  ]);

  return [...geminiModels, ...claudeModels, ...codexModels];
}
