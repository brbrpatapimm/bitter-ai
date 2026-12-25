import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import { HUB_BY_ID, getProviderGatewayId } from "./catalog";
import type {
  StoredGoogleOAuthApp,
  StoredProviderEnvVar,
  StoredProviderOAuthToken,
  StoredProvidersHubFile,
} from "./types";

function emptyHubStore(): StoredProvidersHubFile {
  return {
    defaultProviderId: "gemini",
    oauthTokens: {},
    disabledProviders: {},
    disconnectedLocalSessions: {},
    hiddenModels: {},
    envVars: {},
  };
}

export function getHubStorePath(baseDataDir?: string): string {
  const root = baseDataDir ?? getBitterDataDir();
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  return path.join(root, "providers-hub.json");
}

function decryptOAuthTokens(
  rawTokens: Record<string, StoredProviderOAuthToken> | undefined
): Record<string, StoredProviderOAuthToken> {
  const oauthTokens: Record<string, StoredProviderOAuthToken> = {};
  for (const [k, v] of Object.entries(rawTokens ?? {})) {
    if (!v || typeof v.accessToken !== "string") continue;
    oauthTokens[k] = {
      accessToken: decryptSecret(v.accessToken),
      refreshToken:
        typeof v.refreshToken === "string" && v.refreshToken
          ? decryptSecret(v.refreshToken)
          : undefined,
      expiresAt: typeof v.expiresAt === "number" ? v.expiresAt : undefined,
      accountLabel: v.accountLabel,
      updatedAt: v.updatedAt || new Date().toISOString(),
    };
  }
  return oauthTokens;
}

function decryptGoogleOAuthApp(
  raw: StoredGoogleOAuthApp | undefined
): StoredGoogleOAuthApp | undefined {
  if (!raw || typeof raw.clientId !== "string" || !raw.clientId.trim()) {
    return undefined;
  }
  return {
    clientId: raw.clientId.trim(),
    clientSecret:
      typeof raw.clientSecret === "string" && raw.clientSecret
        ? decryptSecret(raw.clientSecret)
        : "",
    projectId:
      typeof raw.projectId === "string" ? raw.projectId.trim() || undefined : undefined,
  };
}

function parseBoolFlags(raw: Record<string, boolean> | undefined): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (v === true) out[k] = true;
  }
  return out;
}

function parseHiddenModels(raw: Record<string, string[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [pid, list] of Object.entries(raw ?? {})) {
    if (!Array.isArray(list)) continue;
    const cleaned = list.filter((m): m is string => typeof m === "string" && m.trim().length > 0);
    if (cleaned.length > 0) out[pid] = cleaned;
  }
  return out;
}

function decryptEnvVars(
  raw: Record<string, StoredProviderEnvVar[]> | undefined
): Record<string, StoredProviderEnvVar[]> {
  const out: Record<string, StoredProviderEnvVar[]> = {};
  for (const [pid, list] of Object.entries(raw ?? {})) {
    if (!Array.isArray(list)) continue;
    const cleaned: StoredProviderEnvVar[] = [];
    for (const item of list) {
      if (!item || typeof item.key !== "string" || typeof item.value !== "string") continue;
      cleaned.push({
        key: item.key,
        value: decryptSecret(item.value),
        updatedAt: item.updatedAt || new Date().toISOString(),
      });
    }
    if (cleaned.length > 0) out[pid] = cleaned;
  }
  return out;
}

export function readHubStore(baseDataDir?: string): StoredProvidersHubFile {
  const filePath = getHubStorePath(baseDataDir);
  if (!fs.existsSync(filePath)) return emptyHubStore();
  try {
    const parsed = readJsonFileSync<Partial<StoredProvidersHubFile>>(filePath);
    return {
      defaultProviderId:
        typeof parsed.defaultProviderId === "string" && parsed.defaultProviderId.trim()
          ? parsed.defaultProviderId.trim()
          : "gemini",
      oauthTokens: decryptOAuthTokens(parsed.oauthTokens),
      googleOAuthApp: decryptGoogleOAuthApp(parsed.googleOAuthApp),
      disabledProviders: parseBoolFlags(parsed.disabledProviders),
      disconnectedLocalSessions: parseBoolFlags(parsed.disconnectedLocalSessions),
      hiddenModels: parseHiddenModels(parsed.hiddenModels),
      envVars: decryptEnvVars(parsed.envVars),
    };
  } catch {
    return emptyHubStore();
  }
}

export function writeHubStore(data: StoredProvidersHubFile, baseDataDir?: string): void {
  const filePath = getHubStorePath(baseDataDir);
  const encryptedTokens: StoredProvidersHubFile["oauthTokens"] = {};
  for (const [k, v] of Object.entries(data.oauthTokens)) {
    encryptedTokens[k] = {
      accessToken: v.accessToken ? encryptSecret(v.accessToken) : "",
      ...(v.refreshToken ? { refreshToken: encryptSecret(v.refreshToken) } : {}),
      ...(typeof v.expiresAt === "number" ? { expiresAt: v.expiresAt } : {}),
      accountLabel: v.accountLabel,
      updatedAt: v.updatedAt,
    };
  }
  const encryptedEnvVars: Record<string, StoredProviderEnvVar[]> = {};
  for (const [pid, list] of Object.entries(data.envVars)) {
    if (!Array.isArray(list) || list.length === 0) continue;
    encryptedEnvVars[pid] = list.map((item) => ({
      key: item.key,
      value: item.value ? encryptSecret(item.value) : "",
      updatedAt: item.updatedAt,
    }));
  }
  const encryptedGoogleApp = data.googleOAuthApp?.clientId
    ? {
        clientId: data.googleOAuthApp.clientId.trim(),
        clientSecret: data.googleOAuthApp.clientSecret
          ? encryptSecret(data.googleOAuthApp.clientSecret)
          : "",
        ...(data.googleOAuthApp.projectId
          ? { projectId: data.googleOAuthApp.projectId.trim() }
          : {}),
      }
    : undefined;
  const payload = JSON.stringify(
    {
      defaultProviderId: data.defaultProviderId,
      oauthTokens: encryptedTokens,
      ...(encryptedGoogleApp ? { googleOAuthApp: encryptedGoogleApp } : {}),
      disabledProviders: data.disabledProviders,
      disconnectedLocalSessions: data.disconnectedLocalSessions,
      hiddenModels: data.hiddenModels,
      envVars: encryptedEnvVars,
    },
    null,
    2
  );
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}

export function resolveGoogleOAuthApp(baseDataDir?: string): StoredGoogleOAuthApp | null {
  const store = readHubStore(baseDataDir);
  if (store.googleOAuthApp?.clientId) return store.googleOAuthApp;
  const envClientId = (process.env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  if (envClientId) {
    return {
      clientId: envClientId,
      clientSecret: (process.env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim(),
      projectId: (process.env.GOOGLE_CLOUD_PROJECT || "").trim() || undefined,
    };
  }
  return null;
}

export function getProviderEnvMap(
  providerId: string,
  baseDataDir?: string
): Record<string, string> {
  const store = readHubStore(baseDataDir);
  const list = store.envVars[providerId] ?? [];
  const out: Record<string, string> = {};
  for (const item of list) {
    out[item.key] = item.value;
  }
  return out;
}

export function getHiddenHubModelsByGateway(
  baseDataDir?: string
): Map<string, Set<string>> {
  const store = readHubStore(baseDataDir);
  const map = new Map<string, Set<string>>();
  for (const [hubId, hiddenList] of Object.entries(store.hiddenModels)) {
    if (!hiddenList || hiddenList.length === 0) continue;
    const entry = HUB_BY_ID.get(hubId);
    const set = new Set(hiddenList);
    map.set(hubId, set);
    if (entry) {
      map.set(getProviderGatewayId(entry), set);
    }
  }
  return map;
}
