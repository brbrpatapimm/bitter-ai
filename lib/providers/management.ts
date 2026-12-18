import "server-only";

import { resetAgyAcpDaemon, resolveAgyBinaryPath } from "@/lib/cli-provider-compat";
import {
  fetchPresetModels,
  listCloudProviderConfigs,
  removeCloudProviderConfig,
  saveCustomCloudProviderConfig,
  savePresetProviderConfig,
  type CustomProviderProtocol,
} from "@/lib/cloud-providers";
import { cancelAgyLoginFlow } from "./agy-auth";
import { discoverAgyModels } from "./agy-models";
import { HUB_BY_ID, getProviderGatewayId } from "./catalog";
import { readCodexCachedModels } from "./codex-desktop";
import { clearAgyModelsCache } from "./runtime";
import { listProvidersHubStatus } from "./status";
import { readHubStore, writeHubStore } from "./store";
import type { ProvidersHubStatusPayload } from "./types";

export function setDefaultHubProvider(
  providerId: string,
  baseDataDir?: string
): ProvidersHubStatusPayload {
  if (!HUB_BY_ID.has(providerId)) {
    throw new Error("Unknown provider");
  }
  const store = readHubStore(baseDataDir);
  store.defaultProviderId = providerId;
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

export async function toggleHubProviderModelVisibility(
  input: { id: string; modelId: string; visible: boolean },
  baseDataDir?: string
): Promise<ProvidersHubStatusPayload> {
  const entry = HUB_BY_ID.get(input.id);
  if (!entry) throw new Error("Unknown provider");

  const store = readHubStore(baseDataDir);
  if (input.modelId === "__all__") {
    if (input.visible) {
      delete store.hiddenModels[input.id];
    } else {
      let allIds: string[] = [];
      if (input.id === "gemini" && resolveAgyBinaryPath()) {
        allIds = (await discoverAgyModels(false)).map((m) => m.id);
      } else if (input.id === "chatgpt") {
        const cached = readCodexCachedModels();
        allIds = cached.length > 0 ? cached.map((m) => m.id) : [...entry.curatedModels];
      } else {
        const saved = listCloudProviderConfigs(baseDataDir).find(
          (c) => c.id === getProviderGatewayId(entry)
        );
        allIds = saved?.lastFetchedModels.length
          ? saved.lastFetchedModels
          : [...entry.curatedModels];
      }
      store.hiddenModels[input.id] = allIds;
    }
  } else {
    const current = new Set(store.hiddenModels[input.id] ?? []);
    if (input.visible) current.delete(input.modelId);
    else current.add(input.modelId);
    if (current.size === 0) delete store.hiddenModels[input.id];
    else store.hiddenModels[input.id] = [...current];
  }
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

export async function connectHubProviderWithApiKey(
  input: {
    id: string;
    apiKey: string;
    baseUrl?: string;
    protocol?: CustomProviderProtocol;
  },
  baseDataDir?: string
): Promise<{
  ok: boolean;
  message: string;
  modelsCount: number;
  hub: ProvidersHubStatusPayload;
}> {
  const entry = HUB_BY_ID.get(input.id);
  if (!entry) throw new Error("Unknown provider");

  const cleanKey = input.apiKey.trim();
  if (!cleanKey) throw new Error("API key is required");

  const targetUrl = (input.baseUrl || entry.baseUrl || "").trim();
  if (!targetUrl) throw new Error("Base URL is required");

  const protocol: CustomProviderProtocol = input.protocol || entry.protocol;
  const fetched = await fetchPresetModels({
    id: entry.builtinCloudId || entry.id,
    protocol,
    baseUrl: targetUrl,
    apiKey: cleanKey,
  });

  if (!fetched.ok && fetched.errorCode === "invalid_key") {
    return {
      ok: false,
      message: "Invalid key",
      modelsCount: 0,
      hub: listProvidersHubStatus(baseDataDir),
    };
  }

  const discoveredModels =
    fetched.models.length > 0 ? fetched.models : [...entry.curatedModels];

  if (entry.builtinCloudId) {
    savePresetProviderConfig(
      {
        id: entry.builtinCloudId,
        apiKey: cleanKey,
        baseUrl: targetUrl,
        protocol,
        enabled: true,
        lastFetchedModels: discoveredModels,
      },
      baseDataDir
    );
  } else {
    saveCustomCloudProviderConfig(
      {
        id: `custom-hub-${entry.id}`,
        name: entry.name,
        protocol,
        baseUrl: targetUrl,
        apiKey: cleanKey,
        enabled: true,
        manualModels: discoveredModels.slice(0, 40),
        lastFetchedModels: discoveredModels,
        includeInAutoPool: false,
      },
      baseDataDir
    );
  }

  const hubStoreAfterKey = readHubStore(baseDataDir);
  if (
    hubStoreAfterKey.disconnectedLocalSessions[entry.id] ||
    hubStoreAfterKey.disabledProviders[entry.id] ||
    hubStoreAfterKey.oauthTokens[entry.id]
  ) {
    delete hubStoreAfterKey.disconnectedLocalSessions[entry.id];
    delete hubStoreAfterKey.disabledProviders[entry.id];
    delete hubStoreAfterKey.oauthTokens[entry.id];
    writeHubStore(hubStoreAfterKey, baseDataDir);
  }

  return {
    ok: true,
    message:
      discoveredModels.length > 0
        ? `Connected · ${discoveredModels.length} models`
        : "Connected",
    modelsCount: discoveredModels.length,
    hub: listProvidersHubStatus(baseDataDir),
  };
}

export function disconnectHubProvider(
  providerId: string,
  baseDataDir?: string
): ProvidersHubStatusPayload {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry) throw new Error("Unknown provider");

  removeCloudProviderConfig(getProviderGatewayId(entry), baseDataDir);

  if (!entry.builtinCloudId) {
    const slugPattern = new RegExp(`^custom-${entry.id}(?:-\\d+)?$`, "i");
    for (const cfg of listCloudProviderConfigs(baseDataDir)) {
      if (
        slugPattern.test(cfg.id) &&
        cfg.name.toLowerCase() === entry.name.toLowerCase()
      ) {
        removeCloudProviderConfig(cfg.id, baseDataDir);
      }
    }
  }

  if (providerId === "gemini") {
    cancelAgyLoginFlow();
    resetAgyAcpDaemon();
    clearAgyModelsCache();
  }

  const store = readHubStore(baseDataDir);
  delete store.oauthTokens[providerId];
  store.disconnectedLocalSessions[providerId] = true;
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

export function setHubProviderEnabled(
  providerId: string,
  enabled: boolean,
  baseDataDir?: string
): ProvidersHubStatusPayload {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry) throw new Error("Unknown provider");

  const store = readHubStore(baseDataDir);
  if (enabled) delete store.disabledProviders[providerId];
  else store.disabledProviders[providerId] = true;
  writeHubStore(store, baseDataDir);

  const gatewayId = getProviderGatewayId(entry);
  const existing = listCloudProviderConfigs(baseDataDir).find((c) => c.id === gatewayId);
  if (existing && existing.connected) {
    if (entry.builtinCloudId) {
      savePresetProviderConfig(
        {
          id: entry.builtinCloudId,
          apiKey: existing.apiKey,
          baseUrl: existing.baseUrl,
          protocol: existing.protocol,
          enabled,
        },
        baseDataDir
      );
    } else {
      saveCustomCloudProviderConfig(
        {
          id: gatewayId,
          name: existing.name,
          protocol: existing.protocol,
          baseUrl: existing.baseUrl,
          apiKey: existing.apiKey,
          enabled,
        },
        baseDataDir
      );
    }
  }

  return listProvidersHubStatus(baseDataDir);
}
