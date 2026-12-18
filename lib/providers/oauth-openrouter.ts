import "server-only";

import { fetchPresetModels, savePresetProviderConfig } from "@/lib/cloud-providers";
import { HUB_BY_ID } from "./catalog";
import { generatePkcePair, getPendingOAuthMap } from "./runtime";
import { readHubStore, writeHubStore } from "./store";

export function startOpenRouterOAuthFlow(origin: string): {
  ok: boolean;
  authUrl: string;
} {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const { codeVerifier, codeChallenge, state } = generatePkcePair();
  const redirectUri = `${cleanOrigin}/api/providers/oauth/openrouter/callback?state=${encodeURIComponent(state)}`;

  getPendingOAuthMap().set(state, {
    provider: "openrouter",
    codeVerifier,
    redirectUri,
    createdAt: Date.now(),
  });

  const params = new URLSearchParams({
    callback_url: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return {
    ok: true,
    authUrl: `https://openrouter.ai/auth?${params.toString()}`,
  };
}

export async function completeOpenRouterOAuthCallback(
  input: { code: string; state: string },
  baseDataDir?: string
): Promise<{ ok: boolean; modelsCount?: number; error?: string }> {
  const pendingMap = getPendingOAuthMap();
  const session = pendingMap.get(input.state);
  if (!session || session.provider !== "openrouter") {
    return { ok: false, error: "Sign-in session expired. Please try Connect again." };
  }
  pendingMap.delete(input.state);

  try {
    const res = await fetch("https://openrouter.ai/api/v1/auth/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: input.code,
        code_verifier: session.codeVerifier,
        code_challenge_method: "S256",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json()) as { key?: string; error?: string; message?: string };
    const apiKey = (json.key || "").trim();
    if (!res.ok || !apiKey) {
      return {
        ok: false,
        error: json.error || json.message || `OpenRouter auth failed (${res.status})`,
      };
    }

    const orMeta = HUB_BY_ID.get("openrouter")!;
    const fetched = await fetchPresetModels({
      id: "openrouter",
      protocol: "openai",
      baseUrl: orMeta.baseUrl!,
      apiKey,
    }).catch(() => ({ ok: false, models: [] as string[] }));

    const modelsList =
      fetched.models.length > 0 ? fetched.models : [...orMeta.curatedModels];

    savePresetProviderConfig(
      {
        id: "openrouter",
        apiKey,
        baseUrl: orMeta.baseUrl!,
        protocol: "openai",
        enabled: true,
        selectedModels: modelsList,
        lastFetchedModels: modelsList,
      },
      baseDataDir
    );

    const store = readHubStore(baseDataDir);
    store.oauthTokens.openrouter = {
      accessToken: apiKey,
      accountLabel: "OpenRouter account",
      updatedAt: new Date().toISOString(),
    };
    delete store.disabledProviders.openrouter;
    delete store.disconnectedLocalSessions.openrouter;
    writeHubStore(store, baseDataDir);

    return { ok: true, modelsCount: modelsList.length };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "OpenRouter sign-in failed",
    };
  }
}

export function renderOAuthCallbackHtml(input: {
  ok: boolean;
  title: string;
  detail: string;
}): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(input.title)} — Bitter AI</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #141415; color: #ededed; font-family: system-ui, -apple-system, sans-serif; padding: 24px; }
    .card { max-width: 420px; width: 100%; background: #19191b; border: 1px solid #262626; border-radius: 12px; padding: 24px; text-align: center; }
    .dot { width: 10px; height: 10px; border-radius: 999px; display: inline-block; margin-right: 8px; background: ${input.ok ? "#4cc38a" : "#e5484d"}; }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; display: flex; align-items: center; justify-content: center; }
    p { margin: 0 0 18px; font-size: 13px; color: #9c9ca4; line-height: 1.5; }
    button { background: #007aff; color: #fff; border: 0; border-radius: 8px; padding: 10px 18px; font-size: 13px; font-weight: 500; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1><span class="dot"></span>${esc(input.title)}</h1>
    <p>${esc(input.detail)}</p>
    <button onclick="window.close()">Close tab</button>
  </div>
  ${input.ok ? "<script>setTimeout(() => { try { window.close(); } catch {} }, 1800);</script>" : ""}
</body>
</html>`;
}
