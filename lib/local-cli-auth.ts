import "server-only";
import { createHash } from "crypto";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";

export interface LocalCliSessionPair {
  access_token: string;
  refresh_token: string;
}

export interface LocalCliTokenBinding {
  id: string;
  tokenHash: string;
  tokenPrefix: string;
  userId: string;
  email: string | null;
  encryptedSession: string;
  updatedAt: string;
}

interface LocalCliAuthStoreFile {
  tokens: LocalCliTokenBinding[];
}

export function hashLocalCliToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function getLocalCliAuthFilePath(baseDataDir?: string): string {
  const dir = baseDataDir ?? getBitterDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "local-cli-auth.json");
}

function getLocalMcpTokenFilePath(baseDataDir?: string): string {
  return path.join(baseDataDir ?? getBitterDataDir(), "local-mcp-token.json");
}

function readStore(baseDataDir?: string): LocalCliAuthStoreFile {
  const fp = getLocalCliAuthFilePath(baseDataDir);
  if (!fs.existsSync(fp)) return { tokens: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as { tokens?: unknown };
    if (!Array.isArray(raw.tokens)) return { tokens: [] };
    return {
      tokens: raw.tokens.filter(
        (t): t is LocalCliTokenBinding =>
          Boolean(t && typeof t === "object") &&
          typeof (t as LocalCliTokenBinding).id === "string" &&
          typeof (t as LocalCliTokenBinding).tokenHash === "string" &&
          typeof (t as LocalCliTokenBinding).userId === "string" &&
          typeof (t as LocalCliTokenBinding).encryptedSession === "string"
      ),
    };
  } catch {
    return { tokens: [] };
  }
}

function writeStore(store: LocalCliAuthStoreFile, baseDataDir?: string): void {
  const fp = getLocalCliAuthFilePath(baseDataDir);
  const json = JSON.stringify(store, null, 2);
  const tmp = `${fp}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  fs.writeFileSync(tmp, json, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmp, fp);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EPERM" || code === "EBUSY" || code === "EXDEV") {
      fs.writeFileSync(fp, json, { encoding: "utf8", mode: 0o600 });
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure
      }
      return;
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

/**
 * Encrypts and stores a desktop CLI token -> Supabase user session binding locally
 * so `btr_...` CLI/MCP authentication works securely on standalone Windows installs
 * without shipping a Supabase `SUPABASE_SERVICE_ROLE_KEY`.
 */
export function saveLocalCliTokenBinding(
  input: {
    id: string;
    rawToken?: string;
    tokenHash?: string;
    tokenPrefix: string;
    userId: string;
    email?: string | null;
    session: LocalCliSessionPair;
  },
  baseDataDir?: string
): boolean {
  const hash = input.tokenHash || (input.rawToken ? hashLocalCliToken(input.rawToken) : "");
  if (!input.id || !hash || !input.userId || !input.session.access_token || !input.session.refresh_token) {
    return false;
  }

  const encryptedSession = encryptSecret(JSON.stringify(input.session));
  if (!encryptedSession) return false;

  const store = readStore(baseDataDir);
  const nextEntry: LocalCliTokenBinding = {
    id: input.id,
    tokenHash: hash,
    tokenPrefix: input.tokenPrefix,
    userId: input.userId,
    email: input.email ?? null,
    encryptedSession,
    updatedAt: new Date().toISOString(),
  };

  const filtered = store.tokens.filter((t) => t.id !== input.id && t.tokenHash !== hash);
  filtered.unshift(nextEntry);
  writeStore({ tokens: filtered.slice(0, 25) }, baseDataDir);
  return true;
}

export function findLocalCliTokenBinding(
  rawToken: string,
  baseDataDir?: string
): { binding: LocalCliTokenBinding; session: LocalCliSessionPair } | null {
  const clean = (rawToken || "").trim();
  if (!clean.startsWith("btr_")) return null;
  const hash = hashLocalCliToken(clean);
  const store = readStore(baseDataDir);
  const binding = store.tokens.find((t) => t.tokenHash === hash);
  if (!binding) return null;

  try {
    const decrypted = decryptSecret(binding.encryptedSession);
    if (!decrypted) return null;
    const parsed = JSON.parse(decrypted) as Partial<LocalCliSessionPair>;
    if (
      typeof parsed.access_token !== "string" ||
      !parsed.access_token ||
      typeof parsed.refresh_token !== "string" ||
      !parsed.refresh_token
    ) {
      return null;
    }
    return {
      binding,
      session: {
        access_token: parsed.access_token,
        refresh_token: parsed.refresh_token,
      },
    };
  } catch {
    return null;
  }
}

export function removeLocalCliTokenBinding(tokenId: string, baseDataDir?: string): void {
  if (!tokenId) return;
  const store = readStore(baseDataDir);
  const next = store.tokens.filter((t) => t.id !== tokenId);
  if (next.length !== store.tokens.length) {
    writeStore({ tokens: next }, baseDataDir);
  }
  const mcpTokenPath = getLocalMcpTokenFilePath(baseDataDir);
  if (fs.existsSync(mcpTokenPath)) {
    try {
      const cur = JSON.parse(fs.readFileSync(mcpTokenPath, "utf8")) as { id?: string };
      if (cur.id === tokenId) {
        fs.unlinkSync(mcpTokenPath);
      }
    } catch {
      // Ignore malformed cache file
    }
  }
}

export function readMirroredLocalMcpToken(
  baseDataDir?: string
): { id?: string; token: string } | null {
  const fp = getLocalMcpTokenFilePath(baseDataDir);
  if (!fs.existsSync(fp)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as { id?: unknown; token?: unknown };
    if (typeof parsed.token !== "string" || !parsed.token.trim().startsWith("btr_")) {
      return null;
    }
    return {
      id: typeof parsed.id === "string" ? parsed.id : undefined,
      token: parsed.token.trim(),
    };
  } catch {
    return null;
  }
}

export function needsLocalCliBindingRefresh(
  rawToken: string,
  userId: string,
  maxAgeMs = 5 * 60 * 1000,
  baseDataDir?: string
): boolean {
  const hash = hashLocalCliToken(rawToken.trim());
  const store = readStore(baseDataDir);
  const existing = store.tokens.find((t) => t.tokenHash === hash && t.userId === userId);
  if (!existing) return true;
  const updatedMs = Date.parse(existing.updatedAt);
  if (!Number.isFinite(updatedMs)) return true;
  return Date.now() - updatedMs > maxAgeMs;
}
