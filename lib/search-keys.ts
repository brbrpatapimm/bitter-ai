import "server-only";
import fs from "fs";
import path from "path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";

export type SearchApiProvider = "tavily" | "brave" | "serpapi" | "tineye";

export interface StoredSearchKeys {
  tavily?: string;
  brave?: string;
  serpapi?: string;
  tineye?: string;
}

export interface SearchKeyStatus {
  provider: SearchApiProvider;
  configured: boolean;
  source: "settings" | "env" | "none";
  masked: string;
}

const ENV_KEY_MAP: Record<SearchApiProvider, string> = {
  tavily: "TAVILY_API_KEY",
  brave: "BRAVE_SEARCH_API_KEY",
  serpapi: "SERPAPI_API_KEY",
  tineye: "TINEYE_API_KEY",
};

const ALL_PROVIDERS: SearchApiProvider[] = ["tavily", "brave", "serpapi", "tineye"];

function getSearchKeysFilePath(): string {
  return path.join(getBitterDataDir(), "search-keys.json");
}

export function maskSecretKey(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

function readStoredSearchKeys(): StoredSearchKeys {
  const filePath = getSearchKeysFilePath();
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = readJsonFileSync<Record<string, unknown>>(filePath);
    const out: StoredSearchKeys = {};
    for (const p of ALL_PROVIDERS) {
      if (typeof parsed[p] === "string" && parsed[p].trim()) {
        out[p] = parsed[p].trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getSearchApiKey(provider: SearchApiProvider): string {
  const stored = readStoredSearchKeys()[provider];
  if (stored && stored.trim()) return stored.trim();
  const envVal = process.env[ENV_KEY_MAP[provider]];
  return typeof envVal === "string" ? envVal.trim() : "";
}

export function saveSearchApiKey(provider: SearchApiProvider, apiKey: string): SearchKeyStatus[] {
  const current = readStoredSearchKeys();
  const clean = apiKey.trim();
  if (clean) {
    current[provider] = clean;
  } else {
    delete current[provider];
  }
  const filePath = getSearchKeysFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(current, null, 2), "utf8");
  return getMaskedSearchKeysStatus();
}

export function getMaskedSearchKeysStatus(): SearchKeyStatus[] {
  const stored = readStoredSearchKeys();
  return ALL_PROVIDERS.map((provider) => {
    const fromFile = stored[provider]?.trim() || "";
    if (fromFile) {
      return {
        provider,
        configured: true,
        source: "settings",
        masked: maskSecretKey(fromFile),
      };
    }
    const fromEnv = (process.env[ENV_KEY_MAP[provider]] || "").trim();
    if (fromEnv) {
      return {
        provider,
        configured: true,
        source: "env",
        masked: maskSecretKey(fromEnv),
      };
    }
    return {
      provider,
      configured: false,
      source: "none",
      masked: "",
    };
  });
}
