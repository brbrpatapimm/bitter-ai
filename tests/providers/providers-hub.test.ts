import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PROVIDERS_HUB_CATALOG,
  deleteHubProviderEnvVar,
  disconnectHubProvider,
  extractAgyDownloadBaseUrl,
  getHiddenHubModelsByGateway,
  getProviderEnvMap,
  listProvidersHubStatus,
  renderOAuthCallbackHtml,
  saveGoogleOAuthAppConfig,
  saveHubProviderEnvVar,
  setDefaultHubProvider,
  setHubProviderEnabled,
  startGoogleOAuthFlow,
  startOpenRouterOAuthFlow,
  toggleHubProviderModelVisibility,
} from "@/lib/providers-hub";

describe("providers-hub characterization", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-providers-test-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup issues on Windows
    }
  });

  it("exposes catalog with unique ids and both featured & more categories", () => {
    expect(PROVIDERS_HUB_CATALOG.length).toBeGreaterThanOrEqual(30);
    const ids = new Set(PROVIDERS_HUB_CATALOG.map((p) => p.id));
    expect(ids.size).toBe(PROVIDERS_HUB_CATALOG.length);
    expect(PROVIDERS_HUB_CATALOG.some((p) => p.category === "featured" && p.id === "gemini")).toBe(
      true
    );
    expect(PROVIDERS_HUB_CATALOG.some((p) => p.category === "more" && p.id === "groq")).toBe(true);
  });

  it("extracts official Antigravity download base URL and falls back safely", () => {
    const custom = extractAgyDownloadBaseUrl(
      '$DOWNLOAD_BASE_URL = "https://example.googleapis.com/releases/"'
    );
    expect(custom).toBe("https://example.googleapis.com/releases");
    const fallback = extractAgyDownloadBaseUrl("# no url here");
    expect(fallback).toContain("https://");
  });

  it("escapes HTML in OAuth callback pages and auto-closes only on success", () => {
    const okHtml = renderOAuthCallbackHtml({
      ok: true,
      title: "Signed in <ok>",
      detail: 'Connected "user" & ready',
    });
    expect(okHtml).toContain("Signed in &lt;ok&gt;");
    expect(okHtml).toContain("Connected &quot;user&quot; &amp; ready");
    expect(okHtml).toContain("window.close()");
    expect(okHtml).toContain("setTimeout");

    const errHtml = renderOAuthCallbackHtml({
      ok: false,
      title: "Failed",
      detail: "Denied",
    });
    expect(errHtml).not.toContain("setTimeout");
  });

  it("persists default provider, enabled flags, hidden models, encrypted env vars, and OAuth state in isolated baseDataDir", async () => {
    const initial = listProvidersHubStatus(tmpDir);
    expect(initial.defaultProviderId).toBe("gemini");
    expect(initial.providers.length).toBe(PROVIDERS_HUB_CATALOG.length);

    // Default provider
    const updatedDefault = setDefaultHubProvider("deepseek", tmpDir);
    expect(updatedDefault.defaultProviderId).toBe("deepseek");
    expect(updatedDefault.providers.find((p) => p.id === "deepseek")?.isDefault).toBe(true);
    expect(() => setDefaultHubProvider("nonexistent-provider", tmpDir)).toThrow("Unknown provider");

    // Env var roundtrip (encrypted on disk, plaintext via getProviderEnvMap, masked in public status)
    const afterEnv = saveHubProviderEnvVar(
      { id: "deepseek", key: "CUSTOM_BASE_TOKEN", value: "sk-secret-value-98765" },
      tmpDir
    );
    const dsPub = afterEnv.providers.find((p) => p.id === "deepseek");
    expect(dsPub?.envVars).toHaveLength(1);
    expect(dsPub?.envVars[0].key).toBe("CUSTOM_BASE_TOKEN");
    expect(dsPub?.envVars[0].maskedValue).not.toContain("sk-secret-value-98765");
    expect(getProviderEnvMap("deepseek", tmpDir)).toEqual({
      CUSTOM_BASE_TOKEN: "sk-secret-value-98765",
    });

    deleteHubProviderEnvVar({ id: "deepseek", key: "CUSTOM_BASE_TOKEN" }, tmpDir);
    expect(getProviderEnvMap("deepseek", tmpDir)).toEqual({});

    // Model visibility & gateway mapping
    await toggleHubProviderModelVisibility(
      { id: "deepseek", modelId: "deepseek-chat", visible: false },
      tmpDir
    );
    const hiddenMap = getHiddenHubModelsByGateway(tmpDir);
    expect(hiddenMap.get("deepseek")?.has("deepseek-chat")).toBe(true);

    await toggleHubProviderModelVisibility(
      { id: "deepseek", modelId: "__all__", visible: true },
      tmpDir
    );
    expect(getHiddenHubModelsByGateway(tmpDir).has("deepseek")).toBe(false);

    // Enable / disable & disconnect
    const disabled = setHubProviderEnabled("deepseek", false, tmpDir);
    expect(disabled.providers.find((p) => p.id === "deepseek")?.enabled).toBe(false);
    const disconnected = disconnectHubProvider("deepseek", tmpDir);
    expect(disconnected.providers.find((p) => p.id === "deepseek")?.connected).toBe(false);

    // Google OAuth config + PKCE start + OpenRouter PKCE start
    const unconfigured = startGoogleOAuthFlow("http://127.0.0.1:3000", tmpDir);
    if (!process.env.GOOGLE_OAUTH_CLIENT_ID) {
      expect(unconfigured.ok).toBe(false);
      expect(unconfigured.needsConfig).toBe(true);
    }

    saveGoogleOAuthAppConfig(
      { clientId: "12345.apps.googleusercontent.com", clientSecret: "sec-123", projectId: "proj-1" },
      tmpDir
    );
    const googleStart = startGoogleOAuthFlow("http://127.0.0.1:3000/", tmpDir);
    expect(googleStart.ok).toBe(true);
    expect(googleStart.authUrl).toContain("accounts.google.com/o/oauth2/v2/auth");
    expect(googleStart.authUrl).toContain("code_challenge_method=S256");

    const orStart = startOpenRouterOAuthFlow("http://127.0.0.1:3000/");
    expect(orStart.ok).toBe(true);
    expect(orStart.authUrl).toContain("openrouter.ai/auth?");
  });
});
