import "server-only";

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { readCodexDesktopAuthInfo, resolveCodexDesktopInfo } from "./codex-desktop";
import { BITTER_AGY_APP_DATA_DIR, setCachedCliVersion } from "./runtime";
import type { ProviderHubCatalogEntry } from "./types";

const execFileAsync = promisify(execFile);

export function expandWinEnv(raw: string): string {
  return raw.replace(/%([^%]+)%/g, (_m, name: string) => process.env[name] || "");
}

function getSearchDirs(): string[] {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  if (process.platform !== "win32") return dirs;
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
  return dirs;
}

function hasCandidateInDirs(bin: string, dirs: string[], exts: string[]): boolean {
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        if (fs.existsSync(path.join(dir, `${bin}${ext}`))) return true;
      } catch {
        // Skip unreadable directory
      }
    }
  }
  return false;
}

export function isBinaryOnSystem(names: string[], winPaths?: string[]): boolean {
  const dirs = getSearchDirs();
  const exts =
    process.platform === "win32" ? [".exe", ".cmd", ".ps1", ".bat", ""] : [""];

  for (const bin of names) {
    if (hasCandidateInDirs(bin, dirs, exts)) return true;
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

export function getOpenCodeAuthFilePaths(): string[] {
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

export function readLocalOpenCodeAuthMap(): Record<
  string,
  { key?: string; access?: string; type?: string }
> {
  for (const fp of getOpenCodeAuthFilePaths()) {
    try {
      if (!fs.existsSync(fp)) continue;
      const raw = JSON.parse(fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, "")) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return raw as Record<string, { key?: string; access?: string; type?: string }>;
      }
    } catch {
      // Skip malformed file
    }
  }
  return {};
}

export function hasLocalCliSession(providerId: string): boolean {
  const home = os.homedir();
  if (providerId === "opencode") {
    return Object.keys(readLocalOpenCodeAuthMap()).length > 0;
  }
  if (providerId === "chatgpt") {
    return readCodexDesktopAuthInfo().signedIn;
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

export function readLocalGeminiAccountEmail(): string | null {
  try {
    const accountsPath = path.join(os.homedir(), ".gemini", "google_accounts.json");
    if (!fs.existsSync(accountsPath)) return null;
    const acc = JSON.parse(fs.readFileSync(accountsPath, "utf8").replace(/^\uFEFF/, "")) as { active?: string };
    if (typeof acc.active === "string" && acc.active.trim()) {
      return acc.active.trim();
    }
  } catch {
    // Ignore malformed file
  }
  return null;
}

function collectAgyLogFiles(): Array<{ name: string; full: string; mtimeMs: number }> {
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
  return entries;
}

export function readAgyAuthenticatedEmail(pid?: number): string | null {
  try {
    const entries = collectAgyLogFiles();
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
        const email = matches.length > 0 ? matches[matches.length - 1]?.[1]?.trim() : null;
        if (email) return email;
      } catch {
        // Skip unreadable log
      }
    }
  } catch {
    // Ignore directory read error
  }
  return null;
}

export function extractSemver(raw: string): string | null {
  const m = raw.match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return m ? `v${m[1]}` : null;
}

export function buildAugmentedEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(extra ?? {}) };
  if (process.platform === "win32") {
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    const parts = (env[pathKey] || "").split(path.delimiter).filter(Boolean);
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

export async function execCatalogCommand(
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

export async function detectCliVersion(entry: ProviderHubCatalogEntry): Promise<string | null> {
  if (entry.id === "chatgpt") {
    const codexCli = resolveCodexDesktopInfo().codexCliPath;
    if (codexCli) {
      try {
        const { stdout, stderr } = await execFileAsync(codexCli, ["--version"], {
          timeout: 5000,
          windowsHide: true,
          env: buildAugmentedEnv(),
        });
        const ver = extractSemver(`${stdout}\n${stderr}`);
        if (ver) {
          setCachedCliVersion(entry.id, ver);
          return ver;
        }
      } catch {
        // Fall back to PATH aliases below
      }
    }
  }
  if (!entry.cliBinaries || entry.cliBinaries.length === 0) return null;
  for (const bin of entry.cliBinaries) {
    try {
      const { stdout, stderr } = await execCatalogCommand(`${bin} --version`, 5000);
      const ver = extractSemver(`${stdout}\n${stderr}`);
      if (ver) {
        setCachedCliVersion(entry.id, ver);
        return ver;
      }
    } catch {
      // Try next binary alias
    }
  }
  setCachedCliVersion(entry.id, null);
  return null;
}
