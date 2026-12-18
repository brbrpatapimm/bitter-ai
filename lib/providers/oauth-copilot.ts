import "server-only";

import { saveCustomCloudProviderConfig } from "@/lib/cloud-providers";
import { HUB_BY_ID } from "./catalog";
import { listProvidersHubStatus } from "./status";
import { readHubStore, writeHubStore } from "./store";
import type { ProvidersHubStatusPayload } from "./types";

// GitHub Copilot public OAuth Device Flow (RFC 8628, same protocol used by OpenCode / Copilot CLI)
const GITHUB_COPILOT_CLIENT_ID = "Iv1.b507a08c87ecfe98";

export async function startCopilotOAuthDeviceFlow(): Promise<{
  ok: boolean;
  deviceCode?: string;
  userCode?: string;
  verificationUri?: string;
  expiresIn?: number;
  interval?: number;
  error?: string;
}> {
  try {
    const res = await fetch("https://github.com/login/device/code", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "BitterAI/1.0",
      },
      body: JSON.stringify({
        client_id: GITHUB_COPILOT_CLIENT_ID,
        scope: "read:user",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      return { ok: false, error: `GitHub OAuth error (${res.status})` };
    }
    const json = (await res.json()) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      expires_in?: number;
      interval?: number;
      error_description?: string;
    };
    if (!json.device_code || !json.user_code || !json.verification_uri) {
      return {
        ok: false,
        error: json.error_description || "Failed to start GitHub device flow",
      };
    }
    return {
      ok: true,
      deviceCode: json.device_code,
      userCode: json.user_code,
      verificationUri: json.verification_uri,
      expiresIn: json.expires_in ?? 900,
      interval: json.interval ?? 5,
    };
  } catch {
    return { ok: false, error: "Not reachable" };
  }
}

async function fetchGitHubAccountLabel(oauthToken: string): Promise<string> {
  try {
    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${oauthToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "BitterAI/1.0",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (userRes.ok) {
      const userJson = (await userRes.json()) as { login?: string };
      if (userJson.login) return `@${userJson.login}`;
    }
  } catch {
    // Ignore profile lookup failure
  }
  return "GitHub";
}

async function exchangeCopilotApiToken(oauthToken: string): Promise<{
  token: string;
  expiresAt: number;
  baseUrl: string;
}> {
  const fallback = {
    token: oauthToken,
    expiresAt: Date.now() + 25 * 60_000,
    baseUrl: "https://api.githubcopilot.com",
  };
  try {
    const cpRes = await fetch("https://api.github.com/copilot_internal/v2/token", {
      headers: {
        Authorization: `token ${oauthToken}`,
        Accept: "application/json",
        "Editor-Version": "vscode/1.99.0",
        "Editor-Plugin-Version": "copilot-chat/0.26.0",
        "User-Agent": "GitHubCopilotChat/0.26.0",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (cpRes.ok) {
      const cpJson = (await cpRes.json()) as {
        token?: string;
        expires_at?: number;
        endpoints?: { api?: string };
      };
      if (cpJson.token) {
        const expiresAt =
          typeof cpJson.expires_at === "number" && cpJson.expires_at > 1_000_000_000
            ? cpJson.expires_at * 1000
            : Date.now() + 25 * 60_000;
        const baseUrl =
          typeof cpJson.endpoints?.api === "string" && cpJson.endpoints.api.startsWith("https://")
            ? cpJson.endpoints.api.replace(/\/+$/, "")
            : "https://api.githubcopilot.com";
        return { token: cpJson.token, expiresAt, baseUrl };
      }
    }
  } catch {
    // Fallback to oauth token
  }
  return fallback;
}

export async function pollCopilotOAuthDeviceFlow(
  deviceCode: string,
  baseDataDir?: string
): Promise<{
  status: "pending" | "slow_down" | "connected" | "error";
  message?: string;
  hub?: ProvidersHubStatusPayload;
}> {
  try {
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "BitterAI/1.0",
      },
      body: JSON.stringify({
        client_id: GITHUB_COPILOT_CLIENT_ID,
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };

    if (json.error === "authorization_pending") return { status: "pending" };
    if (json.error === "slow_down") return { status: "slow_down" };
    if (json.error || !json.access_token) {
      return {
        status: "error",
        message: json.error_description || json.error || "Authorization failed",
      };
    }

    const oauthToken = json.access_token;
    const accountLabel = await fetchGitHubAccountLabel(oauthToken);
    const exchanged = await exchangeCopilotApiToken(oauthToken);

    const store = readHubStore(baseDataDir);
    store.oauthTokens.copilot = {
      accessToken: oauthToken,
      expiresAt: exchanged.expiresAt,
      accountLabel,
      updatedAt: new Date().toISOString(),
    };
    delete store.disconnectedLocalSessions.copilot;
    delete store.disabledProviders.copilot;
    writeHubStore(store, baseDataDir);

    const copilotEntry = HUB_BY_ID.get("copilot")!;
    saveCustomCloudProviderConfig(
      {
        id: "custom-hub-copilot",
        name: "GitHub Copilot",
        protocol: "openai",
        baseUrl: exchanged.baseUrl,
        apiKey: exchanged.token,
        enabled: true,
        manualModels: [...copilotEntry.curatedModels],
        selectedModels: [...copilotEntry.curatedModels],
        lastFetchedModels: [...copilotEntry.curatedModels],
        includeInAutoPool: false,
        customHeaders: {
          "Editor-Version": "vscode/1.99.0",
          "Copilot-Integration-Id": "vscode-chat",
        },
      },
      baseDataDir
    );

    return {
      status: "connected",
      message: `Signed in as ${accountLabel}`,
      hub: listProvidersHubStatus(baseDataDir),
    };
  } catch {
    return { status: "error", message: "Not reachable" };
  }
}

export async function refreshCopilotApiTokenIfNeeded(baseDataDir?: string): Promise<boolean> {
  const store = readHubStore(baseDataDir);
  if (store.disabledProviders.copilot || store.disconnectedLocalSessions.copilot) return false;
  const tok = store.oauthTokens.copilot;
  if (!tok?.accessToken) return false;
  // Refresh 3 minutes before the ~30-minute Copilot JWT expires
  if (tok.expiresAt && Date.now() < tok.expiresAt - 180_000) return false;

  const exchanged = await exchangeCopilotApiToken(tok.accessToken);
  if (!exchanged.token || exchanged.token === tok.accessToken) return false;

  store.oauthTokens.copilot = {
    ...tok,
    expiresAt: exchanged.expiresAt,
    updatedAt: new Date().toISOString(),
  };
  writeHubStore(store, baseDataDir);

  const copilotEntry = HUB_BY_ID.get("copilot")!;
  saveCustomCloudProviderConfig(
    {
      id: "custom-hub-copilot",
      name: "GitHub Copilot",
      protocol: "openai",
      baseUrl: exchanged.baseUrl,
      apiKey: exchanged.token,
      enabled: true,
      manualModels: [...copilotEntry.curatedModels],
      customHeaders: {
        "Editor-Version": "vscode/1.99.0",
        "Copilot-Integration-Id": "vscode-chat",
      },
    },
    baseDataDir
  );
  return true;
}
