import "server-only";

import {
  fetchPresetModels,
  listCloudProviderConfigs,
  savePresetProviderConfig,
} from "@/lib/cloud-providers";
import { HUB_BY_ID } from "./catalog";
import { generatePkcePair, getPendingOAuthMap } from "./runtime";
import { listProvidersHubStatus } from "./status";
import { readHubStore, resolveGoogleOAuthApp, writeHubStore } from "./store";
import type { ProvidersHubStatusPayload } from "./types";

export function saveGoogleOAuthAppConfig(
  input: { clientId: string; clientSecret?: string; projectId?: string },
  baseDataDir?: string
): ProvidersHubStatusPayload {
  const cleanClientId = input.clientId.trim();
  if (!cleanClientId) {
    throw new Error("Google OAuth Client ID is required");
  }
  const store = readHubStore(baseDataDir);
  const existingSecret = store.googleOAuthApp?.clientSecret || "";
  store.googleOAuthApp = {
    clientId: cleanClientId,
    clientSecret:
      input.clientSecret && input.clientSecret.trim()
        ? input.clientSecret.trim()
        : existingSecret,
    projectId: input.projectId?.trim() || undefined,
  };
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

export function startGoogleOAuthFlow(
  origin: string,
  baseDataDir?: string
): {
  ok: boolean;
  authUrl?: string;
  needsConfig?: boolean;
  redirectUri: string;
  error?: string;
} {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const redirectUri = `${cleanOrigin}/api/providers/oauth/google/callback`;
  const appCfg = resolveGoogleOAuthApp(baseDataDir);
  if (!appCfg?.clientId) {
    return {
      ok: false,
      needsConfig: true,
      redirectUri,
      error: "Add your Google Cloud OAuth Client ID first.",
    };
  }

  const { codeVerifier, codeChallenge, state } = generatePkcePair();
  getPendingOAuthMap().set(state, {
    provider: "google",
    codeVerifier,
    redirectUri,
    createdAt: Date.now(),
  });

  const params = new URLSearchParams({
    client_id: appCfg.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope:
      "openid email profile https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/generative-language.retriever",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state,
  });

  return {
    ok: true,
    authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    redirectUri,
  };
}

async function fetchGoogleUserLabel(accessToken: string): Promise<string> {
  try {
    const userRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (userRes.ok) {
      const userJson = (await userRes.json()) as { email?: string; name?: string };
      if (userJson.email) return userJson.email;
      if (userJson.name) return userJson.name;
    }
  } catch {
    // Keep fallback label
  }
  return "Google account";
}

export async function completeGoogleOAuthCallback(
  input: { code: string; state: string },
  baseDataDir?: string
): Promise<{ ok: boolean; accountLabel?: string; modelsCount?: number; error?: string }> {
  const pendingMap = getPendingOAuthMap();
  const session = pendingMap.get(input.state);
  if (!session || session.provider !== "google") {
    return { ok: false, error: "Sign-in session expired. Please try Connect again." };
  }
  pendingMap.delete(input.state);

  const appCfg = resolveGoogleOAuthApp(baseDataDir);
  if (!appCfg?.clientId) {
    return { ok: false, error: "Google OAuth Client ID is not configured." };
  }

  try {
    const body = new URLSearchParams({
      code: input.code,
      client_id: appCfg.clientId,
      redirect_uri: session.redirectUri,
      grant_type: "authorization_code",
      code_verifier: session.codeVerifier,
    });
    if (appCfg.clientSecret) body.set("client_secret", appCfg.clientSecret);

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });

    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!tokenRes.ok || !tokenJson.access_token) {
      return {
        ok: false,
        error:
          tokenJson.error_description ||
          tokenJson.error ||
          `Google token exchange failed (${tokenRes.status})`,
      };
    }

    const accessToken = tokenJson.access_token;
    const expiresAt =
      Date.now() + Math.max(300, Number(tokenJson.expires_in) || 3500) * 1000;
    const accountLabel = await fetchGoogleUserLabel(accessToken);

    const store = readHubStore(baseDataDir);
    const prevRefresh = store.oauthTokens.gemini?.refreshToken;
    store.oauthTokens.gemini = {
      accessToken,
      refreshToken: tokenJson.refresh_token || prevRefresh,
      expiresAt,
      accountLabel,
      updatedAt: new Date().toISOString(),
    };
    delete store.disabledProviders.gemini;
    delete store.disconnectedLocalSessions.gemini;
    writeHubStore(store, baseDataDir);

    const geminiMeta = HUB_BY_ID.get("gemini")!;
    const customHeaders = appCfg.projectId
      ? { "x-goog-user-project": appCfg.projectId }
      : undefined;

    const fetched = await fetchPresetModels({
      id: "gemini",
      protocol: "openai",
      baseUrl: geminiMeta.baseUrl!,
      apiKey: accessToken,
      customHeaders,
    }).catch(() => ({ ok: false, models: [] as string[] }));

    const modelsList =
      fetched.models.length > 0 ? fetched.models : [...geminiMeta.curatedModels];

    savePresetProviderConfig(
      {
        id: "gemini",
        apiKey: accessToken,
        baseUrl: geminiMeta.baseUrl!,
        protocol: "openai",
        enabled: true,
        customHeaders,
        selectedModels: modelsList,
        lastFetchedModels: modelsList,
      },
      baseDataDir
    );

    return { ok: true, accountLabel, modelsCount: modelsList.length };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Google sign-in failed",
    };
  }
}

export async function refreshGoogleOAuthTokenIfNeeded(
  baseDataDir?: string
): Promise<boolean> {
  const store = readHubStore(baseDataDir);
  const tok = store.oauthTokens.gemini;
  if (!tok?.refreshToken) return false;
  if (tok.expiresAt && Date.now() < tok.expiresAt - 180_000) return false;

  const appCfg = resolveGoogleOAuthApp(baseDataDir);
  if (!appCfg?.clientId) return false;

  try {
    const body = new URLSearchParams({
      client_id: appCfg.clientId,
      refresh_token: tok.refreshToken,
      grant_type: "refresh_token",
    });
    if (appCfg.clientSecret) body.set("client_secret", appCfg.clientSecret);
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return false;
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) return false;

    const nextExpires =
      Date.now() + Math.max(300, Number(json.expires_in) || 3500) * 1000;
    store.oauthTokens.gemini = {
      ...tok,
      accessToken: json.access_token,
      expiresAt: nextExpires,
      updatedAt: new Date().toISOString(),
    };
    writeHubStore(store, baseDataDir);

    const existing = listCloudProviderConfigs(baseDataDir).find((c) => c.id === "gemini");
    if (existing?.connected) {
      savePresetProviderConfig(
        {
          id: "gemini",
          apiKey: json.access_token,
          baseUrl: existing.baseUrl,
          protocol: existing.protocol,
          enabled: existing.enabled,
          customHeaders: existing.customHeaders,
        },
        baseDataDir
      );
    }
    return true;
  } catch {
    return false;
  }
}
