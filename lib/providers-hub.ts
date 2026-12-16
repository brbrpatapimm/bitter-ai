import "server-only";

import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AvailableModel } from "@/lib/models";
import {
  prewarmAgyAcpDaemon,
  resetAgyAcpDaemon,
  resolveAgyBinaryPath,
} from "@/lib/cli-provider-compat";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  fetchPresetModels,
  listCloudProviderConfigs,
  removeCloudProviderConfig,
  saveCustomCloudProviderConfig,
  savePresetProviderConfig,
  type BuiltinCloudProviderId,
  type CloudProviderId,
  type CustomProviderProtocol,
} from "@/lib/cloud-providers";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import { maskApiKey } from "@/lib/secret-mask";

const execFileAsync = promisify(execFile);

export type ProviderAuthKind = "oauth" | "cli" | "api";
export type ProviderOAuthKind = "google" | "openrouter" | "github";

export interface ProviderHubCatalogEntry {
  id: string;
  name: string;
  category: "featured" | "more";
  authKinds: ProviderAuthKind[];
  oauthKind?: ProviderOAuthKind;
  protocol: CustomProviderProtocol;
  baseUrl?: string;
  builtinCloudId?: BuiltinCloudProviderId;
  cliBinaries?: string[];
  windowsAppPaths?: string[];
  npmPackage?: string;
  signInVendor?: string;
  installCommand?: string;
  loginCommand?: string;
  docsUrl: string;
  defaultStatusWhenMissing: "Not downloaded" | "Not installed" | "Not connected";
  curatedModels: string[];
  accentColor: string;
  monogram: string;
}

export const PROVIDERS_HUB_CATALOG: readonly ProviderHubCatalogEntry[] = [
  {
    id: "opencode",
    name: "OpenCode",
    category: "featured",
    authKinds: ["cli"],
    protocol: "openai",
    cliBinaries: ["opencode"],
    npmPackage: "opencode-ai",
    signInVendor: "OpenCode",
    installCommand: "npm install -g opencode-ai",
    loginCommand: "opencode auth login",
    docsUrl: "https://opencode.ai",
    defaultStatusWhenMissing: "Not installed",
    curatedModels: [],
    accentColor: "#ededed",
    monogram: "OC",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    category: "featured",
    authKinds: ["cli", "api"],
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    cliBinaries: ["codex"],
    npmPackage: "@openai/codex",
    signInVendor: "OpenAI",
    installCommand: "npm install -g @openai/codex",
    loginCommand: "codex login",
    docsUrl: "https://platform.openai.com",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: ["gpt-5", "gpt-4.1", "gpt-4o", "o4-mini"],
    accentColor: "#10a37f",
    monogram: "OA",
  },
  {
    id: "claude",
    name: "Claude",
    category: "featured",
    authKinds: ["cli", "api"],
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    cliBinaries: ["claude"],
    npmPackage: "@anthropic-ai/claude-code",
    signInVendor: "Anthropic",
    installCommand: "npm install -g @anthropic-ai/claude-code",
    loginCommand: "claude",
    docsUrl: "https://claude.ai/code",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: ["claude-sonnet-4-5", "claude-opus-4-5", "claude-haiku-4-5"],
    accentColor: "#d97757",
    monogram: "CL",
  },
  {
    id: "grok",
    name: "Grok",
    category: "featured",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.x.ai/v1",
    signInVendor: "xAI",
    docsUrl: "https://console.x.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["grok-4", "grok-3", "grok-3-mini"],
    accentColor: "#ededed",
    monogram: "GK",
  },
  {
    id: "gemini",
    name: "Gemini",
    category: "featured",
    authKinds: ["oauth", "cli", "api"],
    oauthKind: "google",
    protocol: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    builtinCloudId: "gemini",
    cliBinaries: ["gemini"],
    npmPackage: "@google/gemini-cli",
    signInVendor: "Google",
    installCommand: "npm install -g @google/gemini-cli",
    loginCommand: "gemini",
    docsUrl: "https://aistudio.google.com/apikey",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["gemini-2.5-pro", "gemini-3.5-flash", "gemini-3.1-flash-lite", "gemini-2.5-flash"],
    accentColor: "#8b5cf6",
    monogram: "GM",
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    category: "featured",
    authKinds: ["oauth"],
    oauthKind: "github",
    protocol: "openai",
    baseUrl: "https://api.githubcopilot.com",
    signInVendor: "GitHub",
    docsUrl: "https://github.com/features/copilot",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["gpt-4o", "claude-sonnet-4", "gpt-4.1", "o3-mini"],
    accentColor: "#ededed",
    monogram: "GH",
  },
  {
    id: "cursor",
    name: "Cursor",
    category: "featured",
    authKinds: ["cli"],
    protocol: "openai",
    cliBinaries: ["cursor", "cursor-agent"],
    windowsAppPaths: ["%LOCALAPPDATA%\\Programs\\cursor\\Cursor.exe"],
    signInVendor: "Cursor",
    docsUrl: "https://cursor.com",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: [],
    accentColor: "#ededed",
    monogram: "CR",
  },
  {
    id: "cline",
    name: "Cline",
    category: "featured",
    authKinds: ["cli"],
    protocol: "openai",
    cliBinaries: ["cline"],
    npmPackage: "cline",
    signInVendor: "Cline",
    installCommand: "npm install -g cline",
    loginCommand: "cline auth",
    docsUrl: "https://cline.bot",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: [],
    accentColor: "#ededed",
    monogram: "CN",
  },
  {
    id: "pi",
    name: "Pi",
    category: "featured",
    authKinds: ["cli"],
    protocol: "openai",
    cliBinaries: ["pi"],
    npmPackage: "@mariozechner/pi-coding-agent",
    signInVendor: "Pi",
    installCommand: "npm install -g @mariozechner/pi-coding-agent",
    docsUrl: "https://github.com/badlogic/pi-mono",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: [],
    accentColor: "#a1a1aa",
    monogram: ">_",
  },
  {
    id: "muse",
    name: "Muse",
    category: "featured",
    authKinds: ["cli", "api"],
    protocol: "openai",
    cliBinaries: ["muse"],
    docsUrl: "https://muse.dev",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: [],
    accentColor: "#a1a1aa",
    monogram: ">_",
  },
  {
    id: "inception",
    name: "Inception",
    category: "featured",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.inceptionlabs.ai/v1",
    docsUrl: "https://platform.inceptionlabs.ai",
    defaultStatusWhenMissing: "Not installed",
    curatedModels: ["mercury-coder-small", "mercury"],
    accentColor: "#a1a1aa",
    monogram: "IN",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    category: "featured",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    builtinCloudId: "deepseek",
    docsUrl: "https://platform.deepseek.com",
    defaultStatusWhenMissing: "Not installed",
    curatedModels: ["deepseek-reasoner", "deepseek-chat"],
    accentColor: "#60a5fa",
    monogram: "DS",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    category: "featured",
    authKinds: ["oauth", "api"],
    oauthKind: "openrouter",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    builtinCloudId: "openrouter",
    signInVendor: "OpenRouter",
    docsUrl: "https://openrouter.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["openrouter/free", "qwen/qwen3-coder:free", "deepseek/deepseek-r1-0528:free"],
    accentColor: "#a1a1aa",
    monogram: "OR",
  },
  {
    id: "hermes",
    name: "Hermes",
    category: "featured",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://inference-api.nousresearch.com/v1",
    docsUrl: "https://portal.nousresearch.com",
    defaultStatusWhenMissing: "Not installed",
    curatedModels: ["Hermes-4-405B", "Hermes-3-Llama-3.1-70B"],
    accentColor: "#d4d4d8",
    monogram: "HM",
  },
  {
    id: "kimi",
    name: "Kimi",
    category: "featured",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.moonshot.ai/v1",
    docsUrl: "https://platform.moonshot.ai",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: ["kimi-k2-0905-preview", "kimi-k2-thinking", "moonshot-v1-128k"],
    accentColor: "#ededed",
    monogram: "K",
  },
  {
    id: "devin",
    name: "Devin",
    category: "featured",
    authKinds: ["cli", "api"],
    protocol: "openai",
    baseUrl: "https://api.devin.ai/v1",
    cliBinaries: ["devin"],
    docsUrl: "https://devin.ai",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: [],
    accentColor: "#38bdf8",
    monogram: "DV",
  },
  {
    id: "mistral",
    name: "Mistral",
    category: "featured",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.mistral.ai/v1",
    builtinCloudId: "mistral",
    docsUrl: "https://console.mistral.ai",
    defaultStatusWhenMissing: "Not downloaded",
    curatedModels: ["mistral-small-latest", "codestral-latest", "mistral-large-latest"],
    accentColor: "#fb923c",
    monogram: "M",
  },
  // Rising & lesser-known OpenAI/Anthropic-compatible providers
  {
    id: "sakelar",
    name: "Sakelar AI",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.sakelar.ai/v1",
    docsUrl: "https://sakelar.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["auto-hemat", "deepseek/deepseek-v4.1-flash"],
    accentColor: "#ededed",
    monogram: "SK",
  },
  {
    id: "groq",
    name: "Groq",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    builtinCloudId: "groq",
    docsUrl: "https://console.groq.com",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["llama-3.3-70b-versatile", "qwen/qwen3-32b"],
    accentColor: "#f97316",
    monogram: "GQ",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    builtinCloudId: "nvidia",
    docsUrl: "https://build.nvidia.com",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["deepseek-ai/deepseek-r1", "qwen/qwen3-235b-a22b"],
    accentColor: "#4ade80",
    monogram: "NV",
  },
  {
    id: "zai",
    name: "Z.AI (GLM)",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.z.ai/api/paas/v4",
    builtinCloudId: "zai",
    docsUrl: "https://z.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["glm-5.3", "glm-5.1", "glm-4.5-flash"],
    accentColor: "#60a5fa",
    monogram: "ZA",
  },
  {
    id: "mimo",
    name: "Xiaomi MiMo",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.xiaomimimo.com/v1",
    builtinCloudId: "mimo",
    docsUrl: "https://platform.xiaomimimo.com",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["mimo-v2.6-pro", "mimo-v2.6-flash"],
    accentColor: "#fb923c",
    monogram: "XM",
  },
  {
    id: "minimax",
    name: "MiniMax",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.minimax.io/v1",
    builtinCloudId: "minimax",
    docsUrl: "https://platform.minimax.io",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["MiniMax-M3", "MiniMax-M3.1-Flash"],
    accentColor: "#f472b6",
    monogram: "MM",
  },
  {
    id: "siliconflow",
    name: "SiliconFlow",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.siliconflow.com/v1",
    docsUrl: "https://cloud.siliconflow.com",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen3-32B"],
    accentColor: "#818cf8",
    monogram: "SF",
  },
  {
    id: "chutes",
    name: "Chutes AI",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://llm.chutes.ai/v1",
    docsUrl: "https://chutes.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["deepseek-ai/DeepSeek-R1", "Qwen/Qwen3-235B-A22B"],
    accentColor: "#38bdf8",
    monogram: "CH",
  },
  {
    id: "together",
    name: "Together AI",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.together.xyz/v1",
    docsUrl: "https://api.together.xyz",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "Qwen/Qwen2.5-Coder-32B-Instruct"],
    accentColor: "#60a5fa",
    monogram: "TG",
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    docsUrl: "https://fireworks.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["accounts/fireworks/models/deepseek-v3", "accounts/fireworks/models/qwen3-235b-a22b"],
    accentColor: "#fb923c",
    monogram: "FW",
  },
  {
    id: "perplexity",
    name: "Perplexity",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.perplexity.ai",
    docsUrl: "https://www.perplexity.ai/settings/api",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["sonar-pro", "sonar-reasoning-pro", "sonar"],
    accentColor: "#2dd4bf",
    monogram: "PX",
  },
  {
    id: "sambanova",
    name: "SambaNova",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.sambanova.ai/v1",
    docsUrl: "https://cloud.sambanova.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["Meta-Llama-3.3-70B-Instruct", "DeepSeek-R1"],
    accentColor: "#facc15",
    monogram: "SN",
  },
  {
    id: "deepinfra",
    name: "DeepInfra",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.deepinfra.com/v1/openai",
    docsUrl: "https://deepinfra.com",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["deepseek-ai/DeepSeek-V3", "meta-llama/Llama-3.3-70B-Instruct"],
    accentColor: "#818cf8",
    monogram: "DI",
  },
  {
    id: "hyperbolic",
    name: "Hyperbolic",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.hyperbolic.xyz/v1",
    docsUrl: "https://app.hyperbolic.xyz",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["deepseek-ai/DeepSeek-R1", "Qwen/Qwen2.5-Coder-32B-Instruct"],
    accentColor: "#c084fc",
    monogram: "HB",
  },
  {
    id: "venice",
    name: "Venice AI",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.venice.ai/api/v1",
    docsUrl: "https://venice.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["llama-3.3-70b", "qwen3-235b"],
    accentColor: "#f43f5e",
    monogram: "VN",
  },
  {
    id: "nebius",
    name: "Nebius AI",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.studio.nebius.com/v1",
    docsUrl: "https://studio.nebius.com",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["deepseek-ai/DeepSeek-R1", "Qwen/Qwen3-235B-A22B"],
    accentColor: "#38bdf8",
    monogram: "NB",
  },
  {
    id: "featherless",
    name: "Featherless",
    category: "more",
    authKinds: ["api"],
    protocol: "openai",
    baseUrl: "https://api.featherless.ai/v1",
    docsUrl: "https://featherless.ai",
    defaultStatusWhenMissing: "Not connected",
    curatedModels: ["Qwen/Qwen2.5-72B-Instruct", "meta-llama/Meta-Llama-3.1-70B-Instruct"],
    accentColor: "#a78bfa",
    monogram: "FL",
  },
];

const HUB_BY_ID = new Map(PROVIDERS_HUB_CATALOG.map((p) => [p.id, p]));

interface StoredProviderEnvVar {
  key: string;
  value: string;
  updatedAt: string;
}

interface StoredProviderOAuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  accountLabel?: string;
  updatedAt: string;
}

interface StoredGoogleOAuthApp {
  clientId: string;
  clientSecret: string;
  projectId?: string;
}

interface StoredProvidersHubFile {
  defaultProviderId: string;
  oauthTokens: Record<string, StoredProviderOAuthToken>;
  googleOAuthApp?: StoredGoogleOAuthApp;
  disabledProviders: Record<string, boolean>;
  disconnectedLocalSessions: Record<string, boolean>;
  hiddenModels: Record<string, string[]>;
  envVars: Record<string, StoredProviderEnvVar[]>;
}

export interface ProviderHubModelItem {
  id: string;
  label: string;
  visible: boolean;
}

interface AgyModelEntry {
  id: string;
  label: string;
}

interface AgyLoginRuntimeState {
  active: boolean;
  status: "idle" | "connecting" | "connected" | "error";
  error?: string;
  startedAt?: number;
  child?: ChildProcess | null;
}

interface PendingPkceSession {
  provider: "google" | "openrouter";
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

const globalForOAuth = globalThis as unknown as {
  __bitterProviderOAuthPending?: Map<string, PendingPkceSession>;
  __bitterAgyLoginState?: AgyLoginRuntimeState;
};

const FALLBACK_AGY_MODELS: AgyModelEntry[] = [
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
  { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
  { id: "gemini-pro-orchestrator-neon", label: "Gemini Pro Orchestrator (Neon)" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
];

let agyModelsCache: { models: AgyModelEntry[]; fetchedAt: number } | null = null;
let agyModelsInFlight: Promise<AgyModelEntry[]> | null = null;
const AGY_MODELS_CACHE_TTL_MS = 5 * 60_000;

function getAgyLoginRuntime(): AgyLoginRuntimeState {
  if (!globalForOAuth.__bitterAgyLoginState) {
    globalForOAuth.__bitterAgyLoginState = { active: false, status: "idle", child: null };
  }
  return globalForOAuth.__bitterAgyLoginState;
}

function getPendingOAuthMap(): Map<string, PendingPkceSession> {
  if (!globalForOAuth.__bitterProviderOAuthPending) {
    globalForOAuth.__bitterProviderOAuthPending = new Map();
  }
  const map = globalForOAuth.__bitterProviderOAuthPending;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.createdAt > 10 * 60_000) {
      map.delete(k);
    }
  }
  return map;
}

function generatePkcePair(): { codeVerifier: string; codeChallenge: string; state: string } {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  const state = crypto.randomBytes(18).toString("base64url");
  return { codeVerifier, codeChallenge, state };
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const versionCache = new Map<string, { version: string | null; checkedAt: number }>();
const VERSION_CACHE_TTL_MS = 120_000;

function getHubStorePath(baseDataDir?: string): string {
  const root = baseDataDir ?? getBitterDataDir();
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  return path.join(root, "providers-hub.json");
}

function readHubStore(baseDataDir?: string): StoredProvidersHubFile {
  const filePath = getHubStorePath(baseDataDir);
  if (!fs.existsSync(filePath)) {
    return {
      defaultProviderId: "gemini",
      oauthTokens: {},
      disabledProviders: {},
      disconnectedLocalSessions: {},
      hiddenModels: {},
      envVars: {},
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredProvidersHubFile>;
    const rawTokens = parsed.oauthTokens ?? {};
    const oauthTokens: StoredProvidersHubFile["oauthTokens"] = {};
    for (const [k, v] of Object.entries(rawTokens)) {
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

    let googleOAuthApp: StoredGoogleOAuthApp | undefined;
    if (
      parsed.googleOAuthApp &&
      typeof parsed.googleOAuthApp.clientId === "string" &&
      parsed.googleOAuthApp.clientId.trim()
    ) {
      googleOAuthApp = {
        clientId: parsed.googleOAuthApp.clientId.trim(),
        clientSecret:
          typeof parsed.googleOAuthApp.clientSecret === "string" &&
          parsed.googleOAuthApp.clientSecret
            ? decryptSecret(parsed.googleOAuthApp.clientSecret)
            : "",
        projectId:
          typeof parsed.googleOAuthApp.projectId === "string"
            ? parsed.googleOAuthApp.projectId.trim() || undefined
            : undefined,
      };
    }

    const rawDisabled = parsed.disabledProviders ?? {};
    const disabledProviders: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(rawDisabled)) {
      if (v === true) disabledProviders[k] = true;
    }

    const rawDisconnected = parsed.disconnectedLocalSessions ?? {};
    const disconnectedLocalSessions: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(rawDisconnected)) {
      if (v === true) disconnectedLocalSessions[k] = true;
    }

    const rawHidden = parsed.hiddenModels ?? {};
    const hiddenModels: Record<string, string[]> = {};
    for (const [pid, list] of Object.entries(rawHidden)) {
      if (!Array.isArray(list)) continue;
      const cleaned = list.filter((m): m is string => typeof m === "string" && m.trim().length > 0);
      if (cleaned.length > 0) hiddenModels[pid] = cleaned;
    }

    const rawEnvVars = parsed.envVars ?? {};
    const envVars: Record<string, StoredProviderEnvVar[]> = {};
    for (const [pid, list] of Object.entries(rawEnvVars)) {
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
      if (cleaned.length > 0) envVars[pid] = cleaned;
    }

    return {
      defaultProviderId:
        typeof parsed.defaultProviderId === "string" && parsed.defaultProviderId.trim()
          ? parsed.defaultProviderId.trim()
          : "gemini",
      oauthTokens,
      googleOAuthApp,
      disabledProviders,
      disconnectedLocalSessions,
      hiddenModels,
      envVars,
    };
  } catch {
    return {
      defaultProviderId: "gemini",
      oauthTokens: {},
      disabledProviders: {},
      disconnectedLocalSessions: {},
      hiddenModels: {},
      envVars: {},
    };
  }
}

function writeHubStore(data: StoredProvidersHubFile, baseDataDir?: string): void {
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

function resolveGoogleOAuthApp(baseDataDir?: string): StoredGoogleOAuthApp | null {
  const store = readHubStore(baseDataDir);
  if (store.googleOAuthApp?.clientId) {
    return store.googleOAuthApp;
  }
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

function getProviderGatewayId(entry: ProviderHubCatalogEntry): CloudProviderId {
  if (entry.builtinCloudId) return entry.builtinCloudId;
  return `custom-hub-${entry.id}` as CloudProviderId;
}

function expandWinEnv(raw: string): string {
  return raw.replace(/%([^%]+)%/g, (_m, name: string) => process.env[name] || "");
}

function isBinaryOnSystem(names: string[], winPaths?: string[]): boolean {
  const pathEnv = process.env.PATH || "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    if (appData) {
      const npmBin = path.join(appData, "npm");
      if (!dirs.includes(npmBin)) dirs.push(npmBin);
    }
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const localBin = path.join(localAppData, "Programs");
      if (!dirs.includes(localBin)) dirs.push(localBin);
    }
  }

  const exts =
    process.platform === "win32" ? [".exe", ".cmd", ".ps1", ".bat", ""] : [""];

  for (const bin of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, `${bin}${ext}`);
        try {
          if (fs.existsSync(candidate)) return true;
        } catch {
          // Skip unreadable directory
        }
      }
    }
  }

  if (process.platform === "win32" && winPaths) {
    for (const wp of winPaths) {
      const expanded = expandWinEnv(wp);
      try {
        if (expanded && fs.existsSync(expanded)) return true;
      } catch {
        // Ignore
      }
    }
  }

  return false;
}

function getOpenCodeAuthFilePaths(): string[] {
  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "share", "opencode", "auth.json"),
    path.join(home, ".opencode", "auth.json"),
  ];
  if (process.env.XDG_DATA_HOME) {
    candidates.unshift(path.join(process.env.XDG_DATA_HOME, "opencode", "auth.json"));
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, "opencode", "auth.json"));
  }
  return candidates;
}

function readLocalOpenCodeAuthMap(): Record<string, { key?: string; access?: string; type?: string }> {
  for (const fp of getOpenCodeAuthFilePaths()) {
    try {
      if (!fs.existsSync(fp)) continue;
      const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return raw as Record<string, { key?: string; access?: string; type?: string }>;
      }
    } catch {
      // Skip malformed file
    }
  }
  return {};
}

function hasLocalCliSession(providerId: string): boolean {
  const home = os.homedir();
  if (providerId === "opencode") {
    return Object.keys(readLocalOpenCodeAuthMap()).length > 0;
  }
  if (providerId === "chatgpt") {
    return fs.existsSync(path.join(home, ".codex", "auth.json"));
  }
  if (providerId === "claude") {
    return (
      fs.existsSync(path.join(home, ".claude", ".credentials.json")) ||
      fs.existsSync(path.join(home, ".claude.json"))
    );
  }
  if (providerId === "gemini") {
    return fs.existsSync(path.join(home, ".gemini", "oauth_creds.json"));
  }
  return false;
}

export interface ProviderPublicEnvVar {
  key: string;
  maskedValue: string;
  updatedAt: string;
}

export interface ProviderHubPublicItem {
  id: string;
  name: string;
  signInVendor: string;
  category: "featured" | "more";
  authKinds: ProviderAuthKind[];
  oauthKind?: ProviderOAuthKind;
  hasOAuthAppConfig?: boolean;
  oauthClientIdPreview?: string;
  oauthProjectId?: string;
  protocol: CustomProviderProtocol;
  baseUrl: string;
  docsUrl: string;
  accentColor: string;
  monogram: string;
  connected: boolean;
  enabled: boolean;
  availableLocally: boolean;
  hasLocalSession: boolean;
  agyInstalled?: boolean;
  agyLoginActive?: boolean;
  installedVersion: string | null;
  npmPackage?: string;
  statusLabel: string;
  keyPreview: string;
  accountLabel?: string;
  modelsCount: number;
  models?: ProviderHubModelItem[];
  usedByAgentsCount: number;
  canInstallCli: boolean;
  canLaunchCliLogin: boolean;
  canImportLocalAuth: boolean;
  installCommand?: string;
  loginCommand?: string;
  envVars: ProviderPublicEnvVar[];
  isDefault: boolean;
}

function readLocalGeminiAccountEmail(): string | null {
  try {
    const accountsPath = path.join(os.homedir(), ".gemini", "google_accounts.json");
    if (!fs.existsSync(accountsPath)) return null;
    const acc = JSON.parse(fs.readFileSync(accountsPath, "utf8")) as { active?: string };
    if (typeof acc.active === "string" && acc.active.trim()) {
      return acc.active.trim();
    }
  } catch {
    // Ignore malformed file
  }
  return null;
}

const BITTER_AGY_APP_DATA_DIR = "bitter-ai-agy";

function readAgyAuthenticatedEmail(pid?: number): string | null {
  try {
    const candidateDirs = [
      path.join(os.homedir(), ".gemini", BITTER_AGY_APP_DATA_DIR, "log"),
      path.join(os.homedir(), ".gemini", "antigravity-cli", "log"),
    ];
    const entries: Array<{ name: string; full: string; mtimeMs: number }> = [];
    for (const logDir of candidateDirs) {
      if (!fs.existsSync(logDir)) continue;
      for (const name of fs.readdirSync(logDir)) {
        if (!/^(?:acp-server|cli)-.*\.log$/i.test(name)) continue;
        const full = path.join(logDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {
          // Ignore stat error
        }
        entries.push({ name, full, mtimeMs });
      }
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const ordered =
      typeof pid === "number"
        ? [
            ...entries.filter((e) => e.name.endsWith(`-${pid}.log`)),
            ...entries.filter((e) => !e.name.endsWith(`-${pid}.log`)).slice(0, 3),
          ]
        : entries.slice(0, 4);

    for (const file of ordered) {
      try {
        const content = fs.readFileSync(file.full, "utf8");
        const matches = [
          ...content.matchAll(/OAuth:\s+authenticated successfully as\s+([^\s,]+@[^\s,]+)/gi),
        ];
        if (matches.length > 0) {
          const email = matches[matches.length - 1]?.[1]?.trim();
          if (email) return email;
        }
      } catch {
        // Skip unreadable log
      }
    }
  } catch {
    // Ignore directory read error
  }
  return null;
}

function getCachedCliVersion(providerId: string): string | null {
  const hit = versionCache.get(providerId);
  if (!hit) return null;
  if (Date.now() - hit.checkedAt > VERSION_CACHE_TTL_MS) return null;
  return hit.version;
}

function extractSemver(raw: string): string | null {
  const m = raw.match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return m ? `v${m[1]}` : null;
}

export async function detectAgyVersion(): Promise<string | null> {
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) return null;
  const cached = getCachedCliVersion("gemini");
  if (cached) return cached;
  try {
    const { stdout, stderr } = await execFileAsync(agyBin, ["--version"], {
      timeout: 5000,
      windowsHide: true,
    });
    const ver = extractSemver(`${stdout}\n${stderr}`);
    if (ver) {
      versionCache.set("gemini", { version: ver, checkedAt: Date.now() });
      return ver;
    }
  } catch {
    // Ignore failure
  }
  return null;
}

export async function discoverAgyModels(forceRefresh = false): Promise<AgyModelEntry[]> {
  if (
    !forceRefresh &&
    agyModelsCache &&
    Date.now() - agyModelsCache.fetchedAt < AGY_MODELS_CACHE_TTL_MS
  ) {
    return agyModelsCache.models;
  }
  if (!forceRefresh && agyModelsInFlight) {
    return agyModelsInFlight;
  }
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) return [];
  const task = (async (): Promise<AgyModelEntry[]> => {
    try {
      const { stdout } = await execFileAsync(agyBin, ["models"], {
        timeout: 12_000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      const found: AgyModelEntry[] = [];
      const seen = new Set<string>();
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const tabIdx = line.indexOf("\t");
        const id = (tabIdx >= 0 ? line.slice(0, tabIdx) : line.split(/\s+/)[0] || "").trim();
        if (!id || id.startsWith("-") || seen.has(id)) continue;
        if (!/^[a-z0-9][a-z0-9._:/-]{1,80}$/i.test(id)) continue;
        const label = (tabIdx >= 0 ? line.slice(tabIdx + 1) : "").trim() || id;
        seen.add(id);
        found.push({ id, label });
      }
      const list = found.length > 0 ? found : FALLBACK_AGY_MODELS;
      agyModelsCache = { models: list, fetchedAt: Date.now() };
      return list;
    } catch {
      const fallback = agyModelsCache?.models ?? FALLBACK_AGY_MODELS;
      agyModelsCache = { models: fallback, fetchedAt: Date.now() };
      return fallback;
    }
  })();
  agyModelsInFlight = task;
  void task.finally(() => {
    if (agyModelsInFlight === task) {
      agyModelsInFlight = null;
    }
  });
  return task;
}

export async function warmAgyMetadata(): Promise<void> {
  if (!resolveAgyBinaryPath()) return;
  await Promise.allSettled([detectAgyVersion(), discoverAgyModels(false)]);
}

export async function logoutAgySession(baseDataDir?: string): Promise<void> {
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) return;
  const env = buildAugmentedEnv(getProviderEnvMap("gemini", baseDataDir));

  await new Promise<void>((resolve) => {
    let settled = false;
    let buffer = "";
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
      resolve();
    };

    const child = spawn(agyBin, ["acp", "--stdio", "--app-data-dir", BITTER_AGY_APP_DATA_DIR], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });

    const timer = setTimeout(finish, 25_000);
    child.on("error", finish);
    child.on("close", finish);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nlIdx = buffer.indexOf("\n");
      while (nlIdx >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        nlIdx = buffer.indexOf("\n");
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as { id?: number };
          if (msg.id === 1) {
            child.stdin?.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "logout",
                params: {},
              })}\n`
            );
          } else if (msg.id === 2) {
            finish();
            return;
          }
        } catch {
          // Ignore non-JSON log lines
        }
      }
    });

    try {
      child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: 1, clientCapabilities: {} },
        })}\n`
      );
    } catch {
      finish();
    }
  });
}

export function startAgyLoginFlow(
  options?: { forceRelogin?: boolean; baseDataDir?: string }
): {
  ok: boolean;
  status: "connecting" | "connected" | "error";
  error?: string;
} {
  const baseDataDir = options?.baseDataDir;
  const forceRelogin = Boolean(options?.forceRelogin);
  const agyBin = resolveAgyBinaryPath();
  if (!agyBin) {
    return {
      ok: false,
      status: "error",
      error: "Google Antigravity CLI (agy) not found on this computer.",
    };
  }

  const runtime = getAgyLoginRuntime();
  if (runtime.child) {
    try {
      runtime.child.kill();
    } catch {
      // Ignore kill error
    }
    runtime.child = null;
  }

  const env = buildAugmentedEnv(getProviderEnvMap("gemini", baseDataDir));
  try {
    const child = spawn(agyBin, ["acp", "--stdio", "--app-data-dir", BITTER_AGY_APP_DATA_DIR], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });

    runtime.active = true;
    runtime.status = "connecting";
    runtime.error = undefined;
    runtime.startedAt = Date.now();
    runtime.child = child;

    let stdoutBuf = "";
    let stderrTail = "";
    let completed = false;

    const killSafely = () => {
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
    };

    const timeoutTimer = setTimeout(() => {
      if (runtime.child !== child || completed) return;
      runtime.active = false;
      runtime.status = "error";
      runtime.error = "Sign-in timed out. Please click Connect and try again.";
      runtime.child = null;
      killSafely();
    }, 3 * 60_000);

    const sendRpc = (id: number, method: string, params: Record<string, unknown>) => {
      try {
        child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch {
        // Handled by error/close events
      }
    };

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderrTail = (stderrTail + str).slice(-2048);
    });

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (runtime.child !== child || completed) return;
      stdoutBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nlIdx = stdoutBuf.indexOf("\n");
      while (nlIdx >= 0) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        nlIdx = stdoutBuf.indexOf("\n");
        if (!line) continue;

        let msg: {
          id?: number;
          result?: {
            _meta?: {
              antigravity?: {
                tier?: { name?: string };
              };
            };
          };
          error?: { message?: string };
        };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          continue;
        }

        if (msg.id === 1) {
          if (msg.error) {
            completed = true;
            clearTimeout(timeoutTimer);
            runtime.active = false;
            runtime.status = "error";
            runtime.error = msg.error.message || "Antigravity ACP initialization failed.";
            runtime.child = null;
            killSafely();
            return;
          }
          if (forceRelogin) {
            sendRpc(2, "logout", {});
          } else {
            sendRpc(3, "authenticate", { methodId: "oauth-personal" });
          }
        } else if (msg.id === 2) {
          // Logout finished (or was already logged out); now open Google sign-in
          sendRpc(3, "authenticate", { methodId: "oauth-personal" });
        } else if (msg.id === 3) {
          completed = true;
          clearTimeout(timeoutTimer);
          runtime.active = false;
          runtime.child = null;
          killSafely();

          if (msg.error) {
            runtime.status = "error";
            runtime.error =
              msg.error.message || "Google Antigravity sign-in was cancelled or failed.";
            return;
          }

          const tierName = msg.result?._meta?.antigravity?.tier?.name?.trim();
          const email =
            readAgyAuthenticatedEmail(child.pid) || readLocalGeminiAccountEmail();
          const accountLabel =
            email || (tierName ? `Google Antigravity · ${tierName}` : "Google Antigravity");

          const store = readHubStore(baseDataDir);
          delete store.disconnectedLocalSessions.gemini;
          delete store.disabledProviders.gemini;
          store.oauthTokens.gemini = {
            accessToken: "agy-cli-session",
            accountLabel,
            updatedAt: new Date().toISOString(),
          };
          writeHubStore(store, baseDataDir);
          resetAgyAcpDaemon();
          agyModelsCache = null;
          void discoverAgyModels(true);
          runtime.status = "connected";
          runtime.error = undefined;
          return;
        }
      }
    });

    child.on("error", (err) => {
      if (runtime.child !== child || completed) return;
      completed = true;
      clearTimeout(timeoutTimer);
      runtime.active = false;
      runtime.status = "error";
      runtime.error = err.message || "Failed to launch Google Antigravity sign-in.";
      runtime.child = null;
    });

    child.on("close", (code) => {
      clearTimeout(timeoutTimer);
      if (runtime.child !== child || completed) return;
      completed = true;
      runtime.active = false;
      runtime.child = null;
      const cleanErr = stderrTail.replace(/\s+/g, " ").trim().slice(0, 180);
      runtime.status = "error";
      runtime.error =
        cleanErr || `Google Antigravity sign-in stopped unexpectedly (code ${code ?? "unknown"}).`;
    });

    sendRpc(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    return { ok: true, status: "connecting" };
  } catch (err) {
    runtime.active = false;
    runtime.status = "error";
    runtime.child = null;
    runtime.error =
      err instanceof Error ? err.message : "Failed to start Google Antigravity login";
    return { ok: false, status: "error", error: runtime.error };
  }
}

export function cancelAgyLoginFlow(): {
  ok: boolean;
  status: "idle";
} {
  const runtime = getAgyLoginRuntime();
  if (runtime.child) {
    try {
      runtime.child.kill();
    } catch {
      // Ignore kill error
    }
    runtime.child = null;
  }
  runtime.active = false;
  runtime.status = "idle";
  runtime.error = undefined;
  return { ok: true, status: "idle" };
}

export function getAgyLoginFlowState(baseDataDir?: string): {
  active: boolean;
  status: "idle" | "connecting" | "connected" | "error";
  error?: string;
  hub?: { defaultProviderId: string; providers: ProviderHubPublicItem[] };
} {
  const runtime = getAgyLoginRuntime();
  if (runtime.status === "connected") {
    return {
      active: false,
      status: "connected",
      hub: listProvidersHubStatus(baseDataDir),
    };
  }
  return {
    active: runtime.active,
    status: runtime.status,
    error: runtime.error,
  };
}

export async function toggleHubProviderModelVisibility(
  input: { id: string; modelId: string; visible: boolean },
  baseDataDir?: string
): Promise<{ defaultProviderId: string; providers: ProviderHubPublicItem[] }> {
  const entry = HUB_BY_ID.get(input.id);
  if (!entry) {
    throw new Error("Unknown provider");
  }
  const store = readHubStore(baseDataDir);
  if (input.modelId === "__all__") {
    if (input.visible) {
      delete store.hiddenModels[input.id];
    } else {
      let allIds: string[] = [];
      if (input.id === "gemini" && resolveAgyBinaryPath()) {
        const agyModels = await discoverAgyModels(false);
        allIds = agyModels.map((m) => m.id);
      } else {
        const gatewayId = getProviderGatewayId(entry);
        const saved = listCloudProviderConfigs(baseDataDir).find((c) => c.id === gatewayId);
        allIds =
          saved?.lastFetchedModels.length
            ? saved.lastFetchedModels
            : [...entry.curatedModels];
      }
      store.hiddenModels[input.id] = allIds;
    }
  } else {
    const current = new Set(store.hiddenModels[input.id] ?? []);
    if (input.visible) {
      current.delete(input.modelId);
    } else {
      current.add(input.modelId);
    }
    if (current.size === 0) {
      delete store.hiddenModels[input.id];
    } else {
      store.hiddenModels[input.id] = [...current];
    }
  }
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

function buildAugmentedEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(extra ?? {}) };
  if (process.platform === "win32") {
    const pathKey =
      Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    const current = env[pathKey] || "";
    const parts = current.split(path.delimiter).filter(Boolean);
    const extras = [
      process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : "",
      "C:\\Program Files\\nodejs",
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs") : "",
    ].filter(Boolean);
    for (const dir of extras) {
      if (!parts.some((p) => p.toLowerCase() === dir.toLowerCase())) {
        parts.unshift(dir);
      }
    }
    env[pathKey] = parts.join(path.delimiter);
  }
  return env;
}

async function execCatalogCommand(
  commandLine: string,
  timeoutMs: number,
  extraEnv?: Record<string, string>
): Promise<{ stdout: string; stderr: string }> {
  const env = buildAugmentedEnv(extraEnv);
  if (process.platform === "win32") {
    const comspec = process.env.ComSpec || "cmd.exe";
    return execFileAsync(comspec, ["/d", "/s", "/c", commandLine], {
      timeout: timeoutMs,
      windowsHide: true,
      env,
    });
  }
  return execFileAsync("/bin/sh", ["-c", commandLine], {
    timeout: timeoutMs,
    env,
  });
}

async function detectCliVersion(entry: ProviderHubCatalogEntry): Promise<string | null> {
  if (!entry.cliBinaries || entry.cliBinaries.length === 0) return null;
  for (const bin of entry.cliBinaries) {
    try {
      const { stdout, stderr } = await execCatalogCommand(`${bin} --version`, 5000);
      const ver = extractSemver(`${stdout}\n${stderr}`);
      if (ver) {
        versionCache.set(entry.id, { version: ver, checkedAt: Date.now() });
        return ver;
      }
    } catch {
      // Try next binary alias
    }
  }
  versionCache.set(entry.id, { version: null, checkedAt: Date.now() });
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

export function listProvidersHubStatus(baseDataDir?: string): {
  defaultProviderId: string;
  providers: ProviderHubPublicItem[];
} {
  const hubStore = readHubStore(baseDataDir);
  const cloudConfigs = listCloudProviderConfigs(baseDataDir);
  const cloudById = new Map(cloudConfigs.map((c) => [c.id, c]));
  const openCodeAuth = readLocalOpenCodeAuthMap();
  const hasOpenCodeAuth = Object.keys(openCodeAuth).length > 0;

  const providers: ProviderHubPublicItem[] = PROVIDERS_HUB_CATALOG.map((entry) => {
    const gatewayId = getProviderGatewayId(entry);
    const savedGateway = cloudById.get(gatewayId);
    const savedOAuth = hubStore.oauthTokens[entry.id];
    let hasSavedKey = Boolean(savedGateway?.connected && savedGateway?.apiKey);
    const hasOAuth = Boolean(savedOAuth?.accessToken);
    const isAgyCliOAuth =
      entry.id === "gemini" && savedOAuth?.accessToken === "agy-cli-session";
    const agyInstalled = entry.id === "gemini" && Boolean(resolveAgyBinaryPath());
    const agyRuntime = entry.id === "gemini" ? getAgyLoginRuntime() : null;
    const cliInstalled = Boolean(
      agyInstalled ||
        (entry.cliBinaries && isBinaryOnSystem(entry.cliBinaries, entry.windowsAppPaths))
    );
    const rawLocalSession = hasLocalCliSession(entry.id);
    const isDisconnectedLocal = Boolean(hubStore.disconnectedLocalSessions[entry.id]);
    const localSession = !isDisconnectedLocal && rawLocalSession;
    const agySessionActive =
      agyInstalled && !isDisconnectedLocal && (isAgyCliOAuth || rawLocalSession);
    const enabled = !hubStore.disabledProviders[entry.id];
    const isDefault = hubStore.defaultProviderId === entry.id;

    // Auto-sync any previously saved Google Cloud OAuth token (NOT agy-cli-session) into cloud-providers
    if (
      entry.id === "gemini" &&
      hasOAuth &&
      !isAgyCliOAuth &&
      !hasSavedKey &&
      enabled &&
      entry.baseUrl
    ) {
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
      hasSavedKey = true;
    }

    const connected =
      hasSavedKey ||
      hasOAuth ||
      agySessionActive ||
      localSession ||
      (entry.id === "opencode" && !isDisconnectedLocal && (cliInstalled || hasOpenCodeAuth));

    const hiddenSet = new Set(hubStore.hiddenModels[entry.id] ?? []);
    let models: ProviderHubModelItem[] | undefined;
    if (entry.id === "gemini" && agyInstalled) {
      const sourceModels = agyModelsCache?.models ?? FALLBACK_AGY_MODELS;
      models = sourceModels.map((m) => ({
        id: m.id,
        label: m.label,
        visible: !hiddenSet.has(m.id),
      }));
    } else if (hasSavedKey && savedGateway) {
      const rawList =
        savedGateway.selectedModels.length > 0
          ? savedGateway.selectedModels
          : savedGateway.lastFetchedModels.length > 0
            ? savedGateway.lastFetchedModels
            : entry.curatedModels;
      if (rawList.length > 0) {
        models = rawList.slice(0, 60).map((m) => ({
          id: m,
          label: m,
          visible: !hiddenSet.has(m),
        }));
      }
    } else if (entry.curatedModels.length > 0) {
      models = entry.curatedModels.map((m) => ({
        id: m,
        label: m,
        visible: !hiddenSet.has(m),
      }));
    }

    const visibleModelsCount = models
      ? models.filter((m) => m.visible).length
      : entry.curatedModels.length;

    const resolvedAccountLabel = isAgyCliOAuth
      ? readAgyAuthenticatedEmail() ||
        savedOAuth?.accountLabel ||
        "Google Antigravity"
      : savedOAuth?.accountLabel ||
        (agySessionActive
          ? readAgyAuthenticatedEmail() ||
            readLocalGeminiAccountEmail() ||
            "Google Antigravity"
          : undefined);

    let statusLabel: string = entry.defaultStatusWhenMissing;
    if (agyRuntime?.active && agyRuntime.status === "connecting") {
      statusLabel = "Connecting";
    } else if (hasOAuth || agySessionActive) {
      statusLabel = resolvedAccountLabel
        ? `Signed in · ${resolvedAccountLabel}`
        : visibleModelsCount > 0
          ? `Connected · ${visibleModelsCount} models`
          : "Connected";
    } else if (hasSavedKey) {
      statusLabel =
        visibleModelsCount > 0 ? `Connected · ${visibleModelsCount} models` : "Connected";
    } else if (cliInstalled) {
      if (agyInstalled && isDisconnectedLocal) {
        statusLabel = "Not connected";
      } else {
        statusLabel = localSession
          ? "Available on this computer · Signed in"
          : "Available on this computer";
      }
    } else if (localSession) {
      statusLabel = "Session detected on PC";
    }

    const modelsCount = visibleModelsCount;

    const storedEnv = hubStore.envVars[entry.id] ?? [];
    const envVars: ProviderPublicEnvVar[] = storedEnv.map((v) => ({
      key: v.key,
      maskedValue: v.value ? maskApiKey(v.value) : "",
      updatedAt: v.updatedAt,
    }));

    const googleApp = entry.id === "gemini" ? resolveGoogleOAuthApp(baseDataDir) : null;

    return {
      id: entry.id,
      name: entry.name,
      signInVendor: entry.signInVendor || entry.name,
      category: entry.category,
      authKinds: entry.authKinds,
      oauthKind: entry.oauthKind,
      hasOAuthAppConfig:
        entry.oauthKind === "google"
          ? Boolean(googleApp?.clientId)
          : Boolean(entry.oauthKind),
      oauthClientIdPreview:
        googleApp?.clientId ? maskApiKey(googleApp.clientId) : undefined,
      oauthProjectId: googleApp?.projectId,
      protocol: entry.protocol,
      baseUrl: savedGateway?.baseUrl || entry.baseUrl || "",
      docsUrl: entry.docsUrl,
      accentColor: entry.accentColor,
      monogram: entry.monogram,
      connected,
      enabled,
      availableLocally: cliInstalled,
      hasLocalSession: localSession,
      agyInstalled,
      agyLoginActive: Boolean(agyRuntime?.active && agyRuntime.status === "connecting"),
      installedVersion: cliInstalled ? getCachedCliVersion(entry.id) : null,
      npmPackage: entry.npmPackage,
      statusLabel,
      keyPreview: hasSavedKey ? maskApiKey(savedGateway!.apiKey) : "",
      accountLabel: resolvedAccountLabel,
      modelsCount,
      models,
      usedByAgentsCount: isDefault ? 1 : 0,
      canInstallCli: Boolean(entry.installCommand),
      canLaunchCliLogin: Boolean((entry.loginCommand || agyInstalled) && cliInstalled),
      canImportLocalAuth:
        (entry.id === "opencode" && hasOpenCodeAuth) ||
        (entry.id === "chatgpt" && hasLocalCliSession("chatgpt")) ||
        (entry.id === "gemini" && hasLocalCliSession("gemini")) ||
        (entry.id === "claude" && hasLocalCliSession("claude")),
      installCommand:
        entry.id === "gemini"
          ? process.platform === "win32"
            ? "Google Antigravity CLI (agy.exe)"
            : "Google Antigravity CLI (agy)"
          : entry.installCommand,
      loginCommand: agyInstalled ? "agy acp --login" : entry.loginCommand,
      envVars,
      isDefault,
    };
  });

  return {
    defaultProviderId: hubStore.defaultProviderId,
    providers,
  };
}

export function setDefaultHubProvider(
  providerId: string,
  baseDataDir?: string
): { defaultProviderId: string; providers: ProviderHubPublicItem[] } {
  if (!HUB_BY_ID.has(providerId)) {
    throw new Error("Unknown provider");
  }
  const store = readHubStore(baseDataDir);
  store.defaultProviderId = providerId;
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
  hub: { defaultProviderId: string; providers: ProviderHubPublicItem[] };
}> {
  const entry = HUB_BY_ID.get(input.id);
  if (!entry) {
    throw new Error("Unknown provider");
  }
  const cleanKey = input.apiKey.trim();
  if (!cleanKey) {
    throw new Error("API key is required");
  }
  const targetUrl = (input.baseUrl || entry.baseUrl || "").trim();
  if (!targetUrl) {
    throw new Error("Base URL is required");
  }
  const protocol: CustomProviderProtocol = input.protocol || entry.protocol;

  // Test & fetch models cleanly before saving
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
    // Clear any stale OAuth token for this provider so background OAuth refresh cannot overwrite the explicit API key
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
): { defaultProviderId: string; providers: ProviderHubPublicItem[] } {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry) {
    throw new Error("Unknown provider");
  }
  const gatewayId = getProviderGatewayId(entry);
  removeCloudProviderConfig(gatewayId, baseDataDir);

  // Also clean up any legacy slugified duplicates (e.g. custom-chatgpt, custom-chatgpt-2)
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
    agyModelsCache = null;
  }

  const store = readHubStore(baseDataDir);
  delete store.oauthTokens[providerId];
  store.disconnectedLocalSessions[providerId] = true;
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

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

export async function pollCopilotOAuthDeviceFlow(
  deviceCode: string,
  baseDataDir?: string
): Promise<{
  status: "pending" | "slow_down" | "connected" | "error";
  message?: string;
  hub?: { defaultProviderId: string; providers: ProviderHubPublicItem[] };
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

    if (json.error === "authorization_pending") {
      return { status: "pending" };
    }
    if (json.error === "slow_down") {
      return { status: "slow_down" };
    }
    if (json.error || !json.access_token) {
      return {
        status: "error",
        message: json.error_description || json.error || "Authorization failed",
      };
    }

    const oauthToken = json.access_token;

    // Fetch GitHub username for clean account display
    let accountLabel = "GitHub";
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
        if (userJson.login) accountLabel = `@${userJson.login}`;
      }
    } catch {
      // Ignore profile lookup failure
    }

    // Exchange OAuth token for Copilot API bearer token when account has Copilot entitlement
    let copilotApiToken = oauthToken;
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
        const cpJson = (await cpRes.json()) as { token?: string };
        if (cpJson.token) copilotApiToken = cpJson.token;
      }
    } catch {
      // Fallback to oauth token
    }

    const store = readHubStore(baseDataDir);
    store.oauthTokens.copilot = {
      accessToken: oauthToken,
      accountLabel,
      updatedAt: new Date().toISOString(),
    };
    delete store.disconnectedLocalSessions.copilot;
    delete store.disabledProviders.copilot;
    writeHubStore(store, baseDataDir);

    // Save Copilot gateway into cloud-providers so its models work live in Bitter AI
    const copilotEntry = HUB_BY_ID.get("copilot")!;
    saveCustomCloudProviderConfig(
      {
        id: "custom-hub-copilot",
        name: "GitHub Copilot",
        protocol: "openai",
        baseUrl: "https://api.githubcopilot.com",
        apiKey: copilotApiToken,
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

export async function importLocalProviderCredentials(
  providerId: string,
  baseDataDir?: string
): Promise<{
  ok: boolean;
  importedCount: number;
  message: string;
  hub: { defaultProviderId: string; providers: ProviderHubPublicItem[] };
}> {
  let importedCount = 0;

  if (providerId === "opencode") {
    const authMap = readLocalOpenCodeAuthMap();
    const mapping: Record<string, string> = {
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

    for (const [rawKey, entryVal] of Object.entries(authMap)) {
      const targetHubId = mapping[rawKey.toLowerCase()];
      if (!targetHubId) continue;
      const secret = (entryVal?.key || entryVal?.access || "").trim();
      if (!secret) continue;
      const hubMeta = HUB_BY_ID.get(targetHubId);
      if (!hubMeta || !hubMeta.baseUrl) continue;
      if (hubMeta.builtinCloudId) {
        savePresetProviderConfig(
          {
            id: hubMeta.builtinCloudId,
            apiKey: secret,
            enabled: true,
          },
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

  if (providerId === "chatgpt") {
    const codexPath = path.join(os.homedir(), ".codex", "auth.json");
    if (fs.existsSync(codexPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(codexPath, "utf8")) as {
          OPENAI_API_KEY?: string;
          tokens?: { access_token?: string };
        };
        const apiKey = (parsed.OPENAI_API_KEY || "").trim();
        const oauthTok = (parsed.tokens?.access_token || "").trim();
        if (apiKey) {
          const meta = HUB_BY_ID.get("chatgpt")!;
          saveCustomCloudProviderConfig(
            {
              id: "custom-hub-chatgpt",
              name: "ChatGPT",
              protocol: "openai",
              baseUrl: meta.baseUrl!,
              apiKey,
              enabled: true,
              manualModels: [...meta.curatedModels],
              includeInAutoPool: false,
            },
            baseDataDir
          );
          importedCount = 1;
          const store = readHubStore(baseDataDir);
          delete store.disconnectedLocalSessions.chatgpt;
          delete store.disabledProviders.chatgpt;
          writeHubStore(store, baseDataDir);
        } else if (oauthTok) {
          // Codex OAuth login runs via local `codex exec`, not api.openai.com API key
          const store = readHubStore(baseDataDir);
          store.oauthTokens.chatgpt = {
            accessToken: "codex-cli-session",
            accountLabel: "Codex CLI session",
            updatedAt: new Date().toISOString(),
          };
          delete store.disconnectedLocalSessions.chatgpt;
          delete store.disabledProviders.chatgpt;
          writeHubStore(store, baseDataDir);
          importedCount = 1;
        }
      } catch {
        // Ignore parse error
      }
    }
    return {
      ok: importedCount > 0,
      importedCount,
      message: importedCount > 0 ? "Imported Codex session" : "No Codex session found",
      hub: listProvidersHubStatus(baseDataDir),
    };
  }

  if (providerId === "gemini") {
    const geminiDir = path.join(os.homedir(), ".gemini");
    const geminiPath = path.join(geminiDir, "oauth_creds.json");
    if (fs.existsSync(geminiPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(geminiPath, "utf8")) as {
          access_token?: string;
          refresh_token?: string;
          id_token?: string;
          expiry_date?: number;
        };
        const secret = (parsed.access_token || parsed.refresh_token || "").trim();
        if (secret) {
          let accountLabel = "Google CLI session";
          try {
            const accountsPath = path.join(geminiDir, "google_accounts.json");
            if (fs.existsSync(accountsPath)) {
              const acc = JSON.parse(fs.readFileSync(accountsPath, "utf8")) as {
                active?: string;
              };
              if (acc.active && typeof acc.active === "string") {
                accountLabel = acc.active;
              }
            }
          } catch {
            // Keep default label
          }
          const store = readHubStore(baseDataDir);
          // Do not attach Gemini CLI's refresh_token to Bitter's Google OAuth app client ID
          // (different OAuth clients cannot refresh each other's tokens and would fail on every catalog poll).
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

  if (providerId === "claude") {
    const credPath = path.join(os.homedir(), ".claude", ".credentials.json");
    if (fs.existsSync(credPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(credPath, "utf8")) as {
          claudeAiOauth?: { accessToken?: string };
          accessToken?: string;
        };
        const secret = (parsed.claudeAiOauth?.accessToken || parsed.accessToken || "").trim();
        if (secret) {
          const store = readHubStore(baseDataDir);
          store.oauthTokens.claude = {
            accessToken: secret,
            accountLabel: "Claude CLI session",
            updatedAt: new Date().toISOString(),
          };
          delete store.disconnectedLocalSessions.claude;
          delete store.disabledProviders.claude;
          writeHubStore(store, baseDataDir);
          importedCount = 1;
        }
      } catch {
        // Ignore malformed credentials
      }
    }
    return {
      ok: importedCount > 0,
      importedCount,
      message: importedCount > 0 ? "Imported Claude CLI login" : "No Claude CLI login found",
      hub: listProvidersHubStatus(baseDataDir),
    };
  }

  return {
    ok: false,
    importedCount: 0,
    message: "No local session available",
    hub: listProvidersHubStatus(baseDataDir),
  };
}

export function setHubProviderEnabled(
  providerId: string,
  enabled: boolean,
  baseDataDir?: string
): { defaultProviderId: string; providers: ProviderHubPublicItem[] } {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry) {
    throw new Error("Unknown provider");
  }
  const store = readHubStore(baseDataDir);
  if (enabled) {
    delete store.disabledProviders[providerId];
  } else {
    store.disabledProviders[providerId] = true;
  }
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

export function saveHubProviderEnvVar(
  input: { id: string; key: string; value: string },
  baseDataDir?: string
): { defaultProviderId: string; providers: ProviderHubPublicItem[] } {
  if (!HUB_BY_ID.has(input.id)) {
    throw new Error("Unknown provider");
  }
  const cleanKey = input.key.trim();
  if (!ENV_KEY_PATTERN.test(cleanKey)) {
    throw new Error("Invalid variable name (use A-Z, 0-9, _)");
  }
  const store = readHubStore(baseDataDir);
  const list = [...(store.envVars[input.id] ?? [])];
  const idx = list.findIndex((item) => item.key === cleanKey);
  const record: StoredProviderEnvVar = {
    key: cleanKey,
    value: input.value.trim(),
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) {
    list[idx] = record;
  } else {
    list.push(record);
  }
  store.envVars[input.id] = list;
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

export function deleteHubProviderEnvVar(
  input: { id: string; key: string },
  baseDataDir?: string
): { defaultProviderId: string; providers: ProviderHubPublicItem[] } {
  if (!HUB_BY_ID.has(input.id)) {
    throw new Error("Unknown provider");
  }
  const store = readHubStore(baseDataDir);
  const list = (store.envVars[input.id] ?? []).filter(
    (item) => item.key !== input.key.trim()
  );
  if (list.length > 0) {
    store.envVars[input.id] = list;
  } else {
    delete store.envVars[input.id];
  }
  writeHubStore(store, baseDataDir);
  return listProvidersHubStatus(baseDataDir);
}

export async function checkHubProviderUpdates(
  providerId: string,
  baseDataDir?: string
): Promise<{
  ok: boolean;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  message: string;
  hub: { defaultProviderId: string; providers: ProviderHubPublicItem[] };
}> {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry) {
    throw new Error("Unknown provider");
  }
  if (providerId === "gemini" && resolveAgyBinaryPath()) {
    versionCache.delete("gemini");
    const installedVersion = await detectAgyVersion();
    await discoverAgyModels(true);
    return {
      ok: true,
      installedVersion,
      latestVersion: installedVersion,
      updateAvailable: false,
      message: installedVersion
        ? `${installedVersion} · Google Antigravity CLI`
        : "Google Antigravity CLI ready",
      hub: listProvidersHubStatus(baseDataDir),
    };
  }
  const cliInstalled = Boolean(
    entry.cliBinaries && isBinaryOnSystem(entry.cliBinaries, entry.windowsAppPaths)
  );
  const installedVersion = cliInstalled ? await detectCliVersion(entry) : null;

  let latestVersion: string | null = null;
  if (entry.npmPackage) {
    try {
      const res = await fetch(
        `https://registry.npmjs.org/${encodeURIComponent(entry.npmPackage)}/latest`,
        {
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        }
      );
      if (res.ok) {
        const json = (await res.json()) as { version?: string };
        if (json.version) latestVersion = `v${json.version}`;
      }
    } catch {
      // Offline or unreachable registry
    }
  }

  const updateAvailable = Boolean(
    installedVersion && latestVersion && installedVersion !== latestVersion
  );

  let message = "Up to date";
  if (!cliInstalled) {
    message = latestVersion
      ? `Not installed · latest ${latestVersion}`
      : "CLI not installed on this PC";
  } else if (updateAvailable) {
    message = `Update available: ${installedVersion} → ${latestVersion}`;
  } else if (installedVersion) {
    message = `${installedVersion} · up to date`;
  } else if (latestVersion) {
    message = `Installed · latest ${latestVersion}`;
  }

  return {
    ok: true,
    installedVersion,
    latestVersion,
    updateAvailable,
    message,
    hub: listProvidersHubStatus(baseDataDir),
  };
}

const AGY_INSTALL_SCRIPT_URL = "https://antigravity.google/cli/install.ps1";
const AGY_DEFAULT_DOWNLOAD_BASE_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app";

export function extractAgyDownloadBaseUrl(scriptText: string): string {
  const match = scriptText.match(
    /\$DOWNLOAD_BASE_URL\s*=\s*["'](https:\/\/[^"'\s]+)["']/i
  );
  return match?.[1]?.replace(/\/+$/, "") || AGY_DEFAULT_DOWNLOAD_BASE_URL;
}

async function installAntigravityCliWindows(): Promise<string | null> {
  const existing = resolveAgyBinaryPath();
  if (existing) return existing;

  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const targetDir = path.join(localAppData, "agy", "bin");
  const binaryPath = path.join(targetDir, "agy.exe");
  const stagingDir = path.join(localAppData, "antigravity", "staging");
  const stagingPath = path.join(stagingDir, `agy-${process.pid}-${Date.now()}.exe`);
  const platform = process.arch === "arm64" ? "windows_arm64" : "windows_amd64";

  let scriptText = "";
  try {
    const scriptRes = await fetch(AGY_INSTALL_SCRIPT_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (scriptRes.ok) {
      scriptText = await scriptRes.text();
    }
  } catch {
    // Fall back to default official download base URL
  }

  const baseUrl = extractAgyDownloadBaseUrl(scriptText);
  let directError: Error | null = null;

  try {
    const manifestRes = await fetch(`${baseUrl}/manifests/${platform}.json`, {
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!manifestRes.ok) {
      throw new Error(`Manifest request failed (HTTP ${manifestRes.status})`);
    }
    const manifest = (await manifestRes.json()) as {
      version?: string;
      url?: string;
      sha512?: string;
    };
    if (
      typeof manifest.url !== "string" ||
      !manifest.url.startsWith("https://") ||
      typeof manifest.sha512 !== "string" ||
      !/^[a-f0-9]{128}$/i.test(manifest.sha512.trim())
    ) {
      throw new Error("Invalid Antigravity CLI release manifest");
    }

    const binRes = await fetch(manifest.url, {
      cache: "no-store",
      signal: AbortSignal.timeout(120_000),
    });
    if (!binRes.ok) {
      throw new Error(`Binary download failed (HTTP ${binRes.status})`);
    }
    const buf = Buffer.from(await binRes.arrayBuffer());
    if (buf.length < 1_000_000) {
      throw new Error("Downloaded Antigravity CLI binary appears truncated");
    }

    const actualSha512 = crypto.createHash("sha512").update(buf).digest("hex").toLowerCase();
    if (actualSha512 !== manifest.sha512.trim().toLowerCase()) {
      throw new Error("Checksum verification failed for Antigravity CLI binary");
    }

    fs.mkdirSync(stagingDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    try {
      fs.writeFileSync(stagingPath, buf);
      fs.copyFileSync(stagingPath, binaryPath);
    } finally {
      try {
        if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      } catch {
        // Ignore staging cleanup error
      }
    }

    // Run official post-install setup directly (no cmd.exe / PowerShell download cradle)
    try {
      await execFileAsync(binaryPath, ["install"], {
        timeout: 30_000,
        windowsHide: true,
        env: buildAugmentedEnv(),
      });
    } catch {
      // Absorb non-fatal PATH warnings, matching Google's official install.ps1
    }

    return resolveAgyBinaryPath() || (fs.existsSync(binaryPath) ? binaryPath : null);
  } catch (err) {
    directError = err instanceof Error ? err : new Error(String(err));
    if (/checksum/i.test(directError.message)) {
      throw directError;
    }
  }

  // Fallback: execute official install.ps1 directly via powershell.exe -File (never via cmd.exe)
  if (scriptText.trim()) {
    const tmpPs1 = path.join(os.tmpdir(), `bitter-agy-install-${process.pid}-${Date.now()}.ps1`);
    try {
      fs.writeFileSync(tmpPs1, scriptText, "utf8");
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmpPs1],
        {
          timeout: 180_000,
          windowsHide: true,
          env: buildAugmentedEnv(),
        }
      );
      const found = resolveAgyBinaryPath();
      if (found) return found;
    } finally {
      try {
        if (fs.existsSync(tmpPs1)) fs.unlinkSync(tmpPs1);
      } catch {
        // Ignore temp script cleanup error
      }
    }
  }

  if (directError) {
    throw directError;
  }
  return resolveAgyBinaryPath();
}

export async function installHubProviderCli(
  providerId: string
): Promise<{ ok: boolean; message: string; hub: { defaultProviderId: string; providers: ProviderHubPublicItem[] } }> {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry || !entry.installCommand) {
    throw new Error("CLI install not available for this provider");
  }

  // Gemini uses the official Google Antigravity CLI (agy) to unlock all Google AI Pro / Antigravity models (~20 models)
  if (providerId === "gemini") {
    try {
      let agyBin: string | null = null;
      if (process.platform === "win32") {
        agyBin = await installAntigravityCliWindows();
      } else {
        await execFileAsync(
          "/bin/sh",
          ["-c", "curl -fsSL https://antigravity.google/cli/install.sh | bash"],
          {
            timeout: 180_000,
            env: buildAugmentedEnv(),
          }
        );
        agyBin = resolveAgyBinaryPath();
      }
      versionCache.delete("gemini");
      agyBin = agyBin || resolveAgyBinaryPath();
      if (!agyBin) {
        return {
          ok: false,
          message:
            "Antigravity CLI installer finished, but agy.exe was not found. Restart Bitter AI or run `irm https://antigravity.google/cli/install.ps1 | iex` in PowerShell.",
          hub: listProvidersHubStatus(),
        };
      }
      const ver = await detectAgyVersion();
      const models = await discoverAgyModels(true);
      const email = readAgyAuthenticatedEmail() || readLocalGeminiAccountEmail();
      if (email || hasLocalCliSession("gemini")) {
        const store = readHubStore();
        delete store.disconnectedLocalSessions.gemini;
        delete store.disabledProviders.gemini;
        store.oauthTokens.gemini = {
          accessToken: "agy-cli-session",
          accountLabel: email || store.oauthTokens.gemini?.accountLabel || "Google Antigravity",
          updatedAt: new Date().toISOString(),
        };
        writeHubStore(store);
      }
      return {
        ok: true,
        message: `Antigravity CLI ${ver || ""} ready · ${models.length} models unlocked`.replace(/\s+/g, " ").trim(),
        hub: listProvidersHubStatus(),
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Install failed";
      return {
        ok: false,
        message: raw.replace(/\s+/g, " ").slice(0, 180),
        hub: listProvidersHubStatus(),
      };
    }
  }

  try {
    await execCatalogCommand(entry.installCommand, 180_000);
    await detectCliVersion(entry);
    return {
      ok: true,
      message: `${entry.name} CLI installed`,
      hub: listProvidersHubStatus(),
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : "Install failed";
    const friendly = /not recognized|ENOENT/i.test(raw)
      ? "Node.js / npm not found. Install Node.js first or use API key."
      : raw.replace(/\s+/g, " ").slice(0, 140);
    return {
      ok: false,
      message: friendly,
      hub: listProvidersHubStatus(),
    };
  }
}

export function launchHubProviderCliLogin(providerId: string): {
  ok: boolean;
  message: string;
} {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry || !entry.loginCommand) {
    throw new Error("CLI login not available for this provider");
  }
  const providerEnv = getProviderEnvMap(providerId);
  const env = buildAugmentedEnv(providerEnv);
  if (process.platform === "win32") {
    const comspec = process.env.ComSpec || "cmd.exe";
    const child = spawn(
      comspec,
      ["/c", "start", "", "cmd.exe", "/k", entry.loginCommand],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        env,
      }
    );
    child.unref();
    return { ok: true, message: `Opened ${entry.name} sign-in window` };
  }
  return { ok: false, message: `Run "${entry.loginCommand}" in terminal` };
}

// ---------------------------------------------------------------------------
// Official Documented Browser OAuth 2.0 Flows (Google Gemini + OpenRouter PKCE)
// ---------------------------------------------------------------------------

export function saveGoogleOAuthAppConfig(
  input: { clientId: string; clientSecret?: string; projectId?: string },
  baseDataDir?: string
): { defaultProviderId: string; providers: ProviderHubPublicItem[] } {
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
    if (appCfg.clientSecret) {
      body.set("client_secret", appCfg.clientSecret);
    }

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

    // Fetch Google email label
    let accountLabel = "Google account";
    try {
      const userRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { email?: string; name?: string };
        if (userJson.email) accountLabel = userJson.email;
        else if (userJson.name) accountLabel = userJson.name;
      }
    } catch {
      // Keep fallback label
    }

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

    return {
      ok: true,
      accountLabel,
      modelsCount: modelsList.length,
    };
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
  if (tok.expiresAt && Date.now() < tok.expiresAt - 180_000) {
    return false;
  }
  const appCfg = resolveGoogleOAuthApp(baseDataDir);
  if (!appCfg?.clientId) return false;

  try {
    const body = new URLSearchParams({
      client_id: appCfg.clientId,
      refresh_token: tok.refreshToken,
      grant_type: "refresh_token",
    });
    if (appCfg.clientSecret) {
      body.set("client_secret", appCfg.clientSecret);
    }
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

    return {
      ok: true,
      modelsCount: modelsList.length,
    };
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

// ---------------------------------------------------------------------------
// Live Model Discovery for Signed-in Local CLI Providers (Gemini, Claude, Codex)
// ---------------------------------------------------------------------------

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
      if (m && !found.includes(m[1])) {
        found.push(m[1]);
      }
    }
    const list = found.length > 0 ? found : fallback;
    geminiCliModelsCache = { models: list, fetchedAt: Date.now() };
    return list;
  } catch {
    geminiCliModelsCache = { models: fallback, fetchedAt: Date.now() };
    return fallback;
  }
}

export async function fetchSignedInCliModels(
  baseDataDir?: string
): Promise<AvailableModel[]> {
  const store = readHubStore(baseDataDir);
  const cloudConfigs = listCloudProviderConfigs(baseDataDir);
  const cloudById = new Map(cloudConfigs.map((c) => [c.id, c]));
  const out: AvailableModel[] = [];

  // 1. Gemini via official Google Antigravity CLI (agy.exe) — preferred over deprecated gemini-cli
  const geminiEntry = HUB_BY_ID.get("gemini");
  const geminiGateway = cloudById.get("gemini");
  const geminiHasDirectApi = Boolean(geminiGateway?.connected && geminiGateway?.apiKey);
  const geminiHidden = new Set(store.hiddenModels.gemini ?? []);
  const agyBin = resolveAgyBinaryPath();
  const geminiDisconnected = Boolean(store.disconnectedLocalSessions.gemini);
  const geminiAgySession = Boolean(
    store.oauthTokens.gemini?.accessToken === "agy-cli-session" ||
      hasLocalCliSession("gemini")
  );

  if (
    geminiEntry &&
    !store.disabledProviders.gemini &&
    !geminiDisconnected &&
    agyBin &&
    geminiAgySession
  ) {
    // Pre-warm the persistent Antigravity ACP daemon in the background so the first chat turn has 0ms boot wait
    prewarmAgyAcpDaemon(getProviderEnvMap("gemini", baseDataDir));
    const models = await discoverAgyModels(false);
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
  } else if (
    geminiEntry &&
    !store.disabledProviders.gemini &&
    !geminiDisconnected &&
    !geminiHasDirectApi &&
    geminiEntry.cliBinaries &&
    isBinaryOnSystem(geminiEntry.cliBinaries, geminiEntry.windowsAppPaths) &&
    hasLocalCliSession("gemini")
  ) {
    const models = await discoverGeminiCliModels();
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
  }

  // 2. Claude Code CLI (if installed + signed in locally and no direct API key gateway already connected)
  const claudeEntry = HUB_BY_ID.get("claude");
  const claudeGateway = cloudById.get("custom-hub-claude");
  const claudeHidden = new Set(store.hiddenModels.claude ?? []);
  if (
    claudeEntry &&
    !store.disabledProviders.claude &&
    !store.disconnectedLocalSessions.claude &&
    !(claudeGateway?.connected && claudeGateway?.apiKey) &&
    claudeEntry.cliBinaries &&
    isBinaryOnSystem(claudeEntry.cliBinaries, claudeEntry.windowsAppPaths) &&
    hasLocalCliSession("claude")
  ) {
    for (const rawId of claudeEntry.curatedModels) {
      if (claudeHidden.has(rawId)) continue;
      out.push({
        id: `claude-cli::${rawId}`,
        name: rawId,
        contextWindow: 200_000,
        supportsTools: false,
        supportsReasoning: true,
        available: true,
        executionStatus: "ready",
        providerId: "claude-cli",
        providerName: "Claude",
        providerTier: "local",
        excludeFromAutoPool: true,
      });
    }
  }

  // 3. ChatGPT / Codex CLI (if installed + signed in locally and no direct API key gateway already connected)
  const chatgptEntry = HUB_BY_ID.get("chatgpt");
  const hasDirectChatgptGateway = cloudConfigs.some(
    (c) =>
      c.connected &&
      Boolean(c.apiKey) &&
      (c.id === "custom-hub-chatgpt" || /^custom-chatgpt(?:-\d+)?$/i.test(c.id))
  );
  const chatgptHidden = new Set(store.hiddenModels.chatgpt ?? []);
  if (
    chatgptEntry &&
    !store.disabledProviders.chatgpt &&
    !store.disconnectedLocalSessions.chatgpt &&
    !hasDirectChatgptGateway &&
    chatgptEntry.cliBinaries &&
    isBinaryOnSystem(chatgptEntry.cliBinaries, chatgptEntry.windowsAppPaths) &&
    hasLocalCliSession("chatgpt")
  ) {
    for (const rawId of chatgptEntry.curatedModels) {
      if (chatgptHidden.has(rawId)) continue;
      out.push({
        id: `codex-cli::${rawId}`,
        name: rawId,
        contextWindow: 200_000,
        supportsTools: false,
        supportsReasoning: /gpt-5|o[34]/i.test(rawId),
        available: true,
        executionStatus: "ready",
        providerId: "codex-cli",
        providerName: "ChatGPT",
        providerTier: "local",
        excludeFromAutoPool: true,
      });
    }
  }

  return out;
}
