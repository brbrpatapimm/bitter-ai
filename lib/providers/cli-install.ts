import "server-only";

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveAgyBinaryPath } from "@/lib/cli-provider-compat";
import { detectAgyVersion, discoverAgyModels } from "./agy-models";
import { HUB_BY_ID } from "./catalog";
import {
  buildAugmentedEnv,
  detectCliVersion,
  execCatalogCommand,
  hasLocalCliSession,
  readAgyAuthenticatedEmail,
  readLocalGeminiAccountEmail,
} from "./cli-env";
import { clearCachedCliVersion } from "./runtime";
import { listProvidersHubStatus } from "./status";
import { getProviderEnvMap, readHubStore, writeHubStore } from "./store";
import type { ProvidersHubStatusPayload } from "./types";

const execFileAsync = promisify(execFile);

const AGY_INSTALL_SCRIPT_URL = "https://antigravity.google/cli/install.ps1";
const AGY_DEFAULT_DOWNLOAD_BASE_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app";

export function extractAgyDownloadBaseUrl(scriptText: string): string {
  const match = scriptText.match(
    /\$DOWNLOAD_BASE_URL\s*=\s*["'](https:\/\/[^"'\s]+)["']/i
  );
  return match?.[1]?.replace(/\/+$/, "") || AGY_DEFAULT_DOWNLOAD_BASE_URL;
}

async function downloadAndVerifyAgyBinary(
  baseUrl: string,
  platform: string
): Promise<Buffer> {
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
  return buf;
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
    if (scriptRes.ok) scriptText = await scriptRes.text();
  } catch {
    // Fall back to default official download base URL
  }

  const baseUrl = extractAgyDownloadBaseUrl(scriptText);
  let directError: Error | null = null;

  try {
    const buf = await downloadAndVerifyAgyBinary(baseUrl, platform);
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
    if (/checksum/i.test(directError.message)) throw directError;
  }

  if (scriptText.trim()) {
    const tmpPs1 = path.join(os.tmpdir(), `bitter-agy-install-${process.pid}-${Date.now()}.ps1`);
    try {
      fs.writeFileSync(tmpPs1, scriptText, "utf8");
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmpPs1],
        { timeout: 180_000, windowsHide: true, env: buildAugmentedEnv() }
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

  if (directError) throw directError;
  return resolveAgyBinaryPath();
}

async function installGeminiAgyCli(): Promise<{
  ok: boolean;
  message: string;
  hub: ProvidersHubStatusPayload;
}> {
  try {
    let agyBin: string | null = null;
    if (process.platform === "win32") {
      agyBin = await installAntigravityCliWindows();
    } else {
      await execFileAsync(
        "/bin/sh",
        ["-c", "curl -fsSL https://antigravity.google/cli/install.sh | bash"],
        { timeout: 180_000, env: buildAugmentedEnv() }
      );
      agyBin = resolveAgyBinaryPath();
    }
    clearCachedCliVersion("gemini");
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
      message: `Antigravity CLI ${ver || ""} ready · ${models.length} models unlocked`
        .replace(/\s+/g, " ")
        .trim(),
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

export async function installHubProviderCli(
  providerId: string
): Promise<{ ok: boolean; message: string; hub: ProvidersHubStatusPayload }> {
  const entry = HUB_BY_ID.get(providerId);
  if (!entry || !entry.installCommand) {
    throw new Error("CLI install not available for this provider");
  }

  if (providerId === "gemini") {
    return installGeminiAgyCli();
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
  const env = buildAugmentedEnv(getProviderEnvMap(providerId));
  if (process.platform === "win32") {
    const comspec = process.env.ComSpec || "cmd.exe";
    const child = spawn(
      comspec,
      ["/c", "start", "", "cmd.exe", "/k", entry.loginCommand],
      { detached: true, stdio: "ignore", windowsHide: false, env }
    );
    child.unref();
    return { ok: true, message: `Opened ${entry.name} sign-in window` };
  }
  return { ok: false, message: `Run "${entry.loginCommand}" in terminal` };
}
