import "server-only";

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";

const DPAPI_PREFIX = "dpapi:v1:";
const AES_PREFIX = "enc:v1:";

interface SecretCryptoState {
  decryptedCache: Map<string, string>;
  encryptedCache: Map<string, string>;
  dpapiAvailable: boolean | null;
}

const gCrypto = globalThis as unknown as {
  __bitterSecretCryptoState?: SecretCryptoState;
};

if (!gCrypto.__bitterSecretCryptoState) {
  gCrypto.__bitterSecretCryptoState = {
    decryptedCache: new Map<string, string>(),
    encryptedCache: new Map<string, string>(),
    dpapiAvailable: null,
  };
}

const cryptoState = gCrypto.__bitterSecretCryptoState;

function getLocalKeyFilePath(): string {
  const dir = getBitterDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, ".keyfile");
}

function getOrCreateLocalAesKey(): Buffer {
  const keyPath = getLocalKeyFilePath();
  try {
    if (fs.existsSync(keyPath)) {
      const raw = fs.readFileSync(keyPath, "utf8").trim();
      const buf = Buffer.from(raw, "base64");
      if (buf.length === 32) return buf;
    }
  } catch {
    // Regenerate below if unreadable
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString("base64"), {
    encoding: "utf8",
    mode: 0o600,
  });
  return key;
}

function runWindowsDpapi(mode: "protect" | "unprotect", input: string): string {
  const psScript =
    mode === "protect"
      ? [
          "Add-Type -AssemblyName System.Security;",
          "$raw = [System.Text.Encoding]::UTF8.GetBytes($env:BITTER_DPAPI_INPUT);",
          "$enc = [System.Security.Cryptography.ProtectedData]::Protect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
          "[Console]::Out.Write([Convert]::ToBase64String($enc));",
        ].join(" ")
      : [
          "Add-Type -AssemblyName System.Security;",
          "$enc = [Convert]::FromBase64String($env:BITTER_DPAPI_INPUT);",
          "$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
          "[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($raw));",
        ].join(" ");

  const env = { ...process.env, BITTER_DPAPI_INPUT: input };
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", psScript],
    {
      env,
      encoding: "utf8",
      timeout: 4500,
      windowsHide: true,
    }
  ).trim();
}

function encryptAesFallback(plaintext: string): string {
  const key = getOrCreateLocalAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${AES_PREFIX}${iv.toString("base64")}.${tag.toString("base64")}.${encrypted.toString("base64")}`;
}

function decryptAesFallback(payload: string): string {
  const body = payload.slice(AES_PREFIX.length);
  const parts = body.split(".");
  if (parts.length !== 3) return "";
  const [ivB64, tagB64, dataB64] = parts;
  const key = getOrCreateLocalAesKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64")
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function encryptSecret(plaintext: string): string {
  const clean = (plaintext || "").trim();
  if (!clean) return "";

  const cached = cryptoState.encryptedCache.get(clean);
  if (cached) return cached;

  let result = "";
  if (process.platform === "win32" && cryptoState.dpapiAvailable !== false) {
    try {
      const protectedB64 = runWindowsDpapi("protect", clean);
      if (protectedB64) {
        cryptoState.dpapiAvailable = true;
        result = `${DPAPI_PREFIX}${protectedB64}`;
      }
    } catch {
      cryptoState.dpapiAvailable = false;
    }
  }

  if (!result) {
    result = encryptAesFallback(clean);
  }

  cryptoState.encryptedCache.set(clean, result);
  cryptoState.decryptedCache.set(result, clean);
  return result;
}

export function decryptSecret(stored: string): string {
  const raw = (stored || "").trim();
  if (!raw) return "";

  const cached = cryptoState.decryptedCache.get(raw);
  if (cached !== undefined) return cached;

  if (raw.startsWith(DPAPI_PREFIX)) {
    const b64 = raw.slice(DPAPI_PREFIX.length);
    try {
      const plain = runWindowsDpapi("unprotect", b64);
      cryptoState.dpapiAvailable = true;
      cryptoState.decryptedCache.set(raw, plain);
      return plain;
    } catch {
      return "";
    }
  }

  if (raw.startsWith(AES_PREFIX)) {
    try {
      const plain = decryptAesFallback(raw);
      cryptoState.decryptedCache.set(raw, plain);
      return plain;
    } catch {
      return "";
    }
  }

  // Legacy plaintext stored before encryption was introduced
  cryptoState.decryptedCache.set(raw, raw);
  return raw;
}

export function fingerprintSecret(apiKey: string): string {
  const clean = (apiKey || "").trim();
  if (!clean) return "nokey";
  return crypto.createHash("sha256").update(clean).digest("hex").slice(0, 10);
}
