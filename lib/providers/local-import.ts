import "server-only";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  fetchPresetModels,
  saveCustomCloudProviderConfig,
  savePresetProviderConfig,
} from "@/lib/cloud-providers";
import { HUB_BY_ID } from "./catalog";
import { readLocalOpenCodeAuthMap } from "./cli-env";
import { readCodexDesktopAuthInfo } from "./codex-desktop";
import { listProvidersHubStatus } from "./status";
import { readHubStore, writeHubStore } from "./store";
import type { ProvidersHubStatusPayload } from "./types";

export interface LocalImportResult {
  ok: boolean;
  importedCount: number;
  message: string;
  hub: ProvidersHubStatusPayload;
}

const OPENCODE_KEY_MAPPING: Record<string, string> = {
  openai: "chatgpt",
  anthropic: "claude",
  openrouter: "openrouter",
  deepseek: "deepseek",
  google: "gemini",
  gemini: "gemini",
  groq: "groq",
  mistral: "mistral",
  xai: "grok",
  nvidia: "nvidia",
};

function importOpenCodeCredentials(baseDataDir?: string): LocalImportResult {
  const authMap = readLocalOpenCodeAuthMap();
  let importedCount = 0;

  for (const [rawKey, entryVal] of Object.entries(authMap)) {
    const targetHubId = OPENCODE_KEY_MAPPING[rawKey.toLowerCase()];
    if (!targetHubId) continue;
    const secret = (entryVal?.key || entryVal?.access || "").trim();
    if (!secret) continue;
    const hubMeta = HUB_BY_ID.get(targetHubId);
    if (!hubMeta || !hubMeta.baseUrl) continue;

    if (hubMeta.builtinCloudId) {
      savePresetProviderConfig(
        { id: hubMeta.builtinCloudId, apiKey: secret, enabled: true },
        baseDataDir
      );
    } else {
      saveCustomCloudProviderConfig(
        {
          id: `custom-hub-${hubMeta.id}`,
          name: hubMeta.name,
          protocol: hubMeta.protocol,
          baseUrl: hubMeta.baseUrl,
          apiKey: secret,
          enabled: true,
          manualModels: [...hubMeta.curatedModels],
          includeInAutoPool: false,
        },
        baseDataDir
      );
    }
    importedCount += 1;
  }

  if (importedCount > 0) {
    const store = readHubStore(baseDataDir);
    delete store.disconnectedLocalSessions.opencode;
    writeHubStore(store, baseDataDir);
  }

  return {
    ok: importedCount > 0,
    importedCount,
    message:
      importedCount > 0
        ? `Imported ${importedCount} provider${importedCount === 1 ? "" : "s"}`
        : "No API credentials found in OpenCode",
    hub: listProvidersHubStatus(baseDataDir),
  };
}

function importCodexCredentials(baseDataDir?: string): LocalImportResult {
  let importedCount = 0;
  const auth = readCodexDesktopAuthInfo();
  if (auth.signedIn) {
    const store = readHubStore(baseDataDir);
    if (auth.apiKey) {
      const meta = HUB_BY_ID.get("chatgpt")!;
      saveCustomCloudProviderConfig(
        {
          id: "custom-hub-chatgpt",
          name: "ChatGPT",
          protocol: "openai",
          baseUrl: meta.baseUrl!,
          apiKey: auth.apiKey,
          enabled: true,
          manualModels: [...meta.curatedModels],
          includeInAutoPool: false,
        },
        baseDataDir
      );
    } else {
      store.oauthTokens.chatgpt = {
        accessToken: "codex-desktop-session",
        accountLabel: auth.accountLabel || "Codex Desktop",
        updatedAt: new Date().toISOString(),
      };
    }
    delete store.disconnectedLocalSessions.chatgpt;
    delete store.disabledProviders.chatgpt;
    writeHubStore(store, baseDataDir);
    importedCount = 1;
  }
  return {
    ok: importedCount > 0,
    importedCount,
    message:
      importedCount > 0
        ? `Connected Codex Desktop (${auth.accountLabel || "ChatGPT"})`
        : "Not signed in to Codex Desktop yet",
    hub: listProvidersHubStatus(baseDataDir),
  };
}

function readGeminiAccountsActive(geminiDir: string): string {
  try {
    const accountsPath = path.join(geminiDir, "google_accounts.json");
    if (!fs.existsSync(accountsPath)) return "Google CLI session";
    const acc = JSON.parse(fs.readFileSync(accountsPath, "utf8").replace(/^\uFEFF/, "")) as { active?: string };
    if (acc.active && typeof acc.active === "string") return acc.active;
  } catch {
    // Keep default label
  }
  return "Google CLI session";
}

async function importGeminiCliCredentials(baseDataDir?: string): Promise<LocalImportResult> {
  let importedCount = 0;
  const geminiDir = path.join(os.homedir(), ".gemini");
  const geminiPath = path.join(geminiDir, "oauth_creds.json");
  if (fs.existsSync(geminiPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(geminiPath, "utf8").replace(/^\uFEFF/, "")) as {
        access_token?: string;
        refresh_token?: string;
        expiry_date?: number;
      };
      const secret = (parsed.access_token || parsed.refresh_token || "").trim();
      if (secret) {
        const accountLabel = readGeminiAccountsActive(geminiDir);
        const store = readHubStore(baseDataDir);
        store.oauthTokens.gemini = {
          accessToken: secret,
          expiresAt:
            typeof parsed.expiry_date === "number" && Number.isFinite(parsed.expiry_date)
              ? parsed.expiry_date
              : Date.now() + 3600_000,
          accountLabel,
          updatedAt: new Date().toISOString(),
        };
        delete store.disconnectedLocalSessions.gemini;
        delete store.disabledProviders.gemini;
        writeHubStore(store, baseDataDir);

        const geminiMeta = HUB_BY_ID.get("gemini")!;
        const fetched = await fetchPresetModels({
          id: "gemini",
          protocol: "openai",
          baseUrl: geminiMeta.baseUrl!,
          apiKey: secret,
        }).catch(() => ({ ok: false, models: [] as string[] }));
        const modelsList =
          fetched.models.length > 0 ? fetched.models : [...geminiMeta.curatedModels];
        savePresetProviderConfig(
          {
            id: "gemini",
            apiKey: secret,
            baseUrl: geminiMeta.baseUrl!,
            protocol: "openai",
            enabled: true,
            selectedModels: modelsList,
            lastFetchedModels: modelsList,
          },
          baseDataDir
        );
        importedCount = 1;
      }
    } catch {
      // Ignore malformed credentials
    }
  }
  return {
    ok: importedCount > 0,
    importedCount,
    message: importedCount > 0 ? "Imported Gemini CLI login" : "No Gemini CLI login found",
    hub: listProvidersHubStatus(baseDataDir),
  };
}

function importClaudeCliCredentials(baseDataDir?: string): LocalImportResult {
  let importedCount = 0;
  let accountLabel = "Claude CLI session";
  const credPath = path.join(os.homedir(), ".claude", ".credentials.json");
  const claudeJsonPath = path.join(os.homedir(), ".claude.json");

  let detected = false;
  if (fs.existsSync(credPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credPath, "utf8").replace(/^\uFEFF/, "")) as {
        claudeAiOauth?: { accessToken?: string };
        accessToken?: string;
      };
      if ((parsed.claudeAiOauth?.accessToken || parsed.accessToken || "").trim()) {
        detected = true;
      }
    } catch {
      // Ignore malformed credentials
    }
  }
  if (fs.existsSync(claudeJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(claudeJsonPath, "utf8").replace(/^\uFEFF/, "")) as {
        oauthAccount?: { emailAddress?: string; displayName?: string };
      };
      const email = parsed.oauthAccount?.emailAddress?.trim();
      const name = parsed.oauthAccount?.displayName?.trim();
      if (email || name) {
        accountLabel = email || name || accountLabel;
        detected = true;
      }
    } catch {
      // Ignore malformed ~/.claude.json
    }
  }

  if (detected) {
    const store = readHubStore(baseDataDir);
    store.oauthTokens.claude = {
      accessToken: "claude-cli-session",
      accountLabel,
      updatedAt: new Date().toISOString(),
    };
    delete store.disconnectedLocalSessions.claude;
    delete store.disabledProviders.claude;
    writeHubStore(store, baseDataDir);
    importedCount = 1;
  }

  return {
    ok: importedCount > 0,
    importedCount,
    message: importedCount > 0 ? `Imported Claude CLI login (${accountLabel})` : "No Claude CLI login found",
    hub: listProvidersHubStatus(baseDataDir),
  };
}

export async function importLocalProviderCredentials(
  providerId: string,
  baseDataDir?: string
): Promise<LocalImportResult> {
  if (providerId === "opencode") return importOpenCodeCredentials(baseDataDir);
  if (providerId === "chatgpt") return importCodexCredentials(baseDataDir);
  if (providerId === "gemini") return importGeminiCliCredentials(baseDataDir);
  if (providerId === "claude") return importClaudeCliCredentials(baseDataDir);

  return {
    ok: false,
    importedCount: 0,
    message: "No local session available",
    hub: listProvidersHubStatus(baseDataDir),
  };
}
