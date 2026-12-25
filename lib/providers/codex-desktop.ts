import "server-only";

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface CodexDesktopInfo {
  installed: boolean;
  packageFamilyName: string | null;
  codexCliPath: string | null;
  desktopAppExePath: string | null;
}

export interface CodexAuthInfo {
  signedIn: boolean;
  authMode: "chatgpt" | "api_key" | "oauth" | null;
  apiKey?: string;
  email?: string;
  name?: string;
  planType?: string;
  accountLabel?: string;
  mtimeMs?: number;
}

export interface CodexCachedModel {
  id: string;
  label: string;
  contextWindow: number;
  supportsReasoning: boolean;
}

const DEFAULT_CODEX_PACKAGE_FAMILY = "OpenAI.Codex_2p2nqsd0c76g0";
const CODEX_INFO_CACHE_TTL_MS = 10_000;

let cachedDesktopInfo: { info: CodexDesktopInfo; checkedAt: number } | null = null;

export function getCodexHomeDir(): string {
  return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex");
}

function readConfigTomlCodexCliPath(codexHome: string): string | null {
  try {
    const cfgPath = path.join(codexHome, "config.toml");
    if (!fs.existsSync(cfgPath)) return null;
    const raw = fs.readFileSync(cfgPath, "utf8");
    const match = raw.match(/CODEX_CLI_PATH\s*=\s*['"]([^'"]+)['"]/);
    const candidate = match?.[1]?.trim();
    if (candidate && fs.existsSync(candidate)) return candidate;
  } catch {
    // Ignore malformed or missing config.toml
  }
  return null;
}

function findWindowsCodexPackageDir(): {
  installDir: string | null;
  packageFamilyName: string | null;
  hasMsixData: boolean;
} {
  let packageFamilyName: string | null = null;
  let hasMsixData = false;
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    try {
      const pkgsDir = path.join(localAppData, "Packages");
      if (fs.existsSync(pkgsDir)) {
        const match = fs
          .readdirSync(pkgsDir)
          .find((name) => /^OpenAI\.Codex_[a-z0-9]+$/i.test(name));
        if (match) {
          packageFamilyName = match;
          hasMsixData = true;
        }
      }
    } catch {
      // Ignore Packages read errors
    }
  }

  let installDir: string | null = null;
  try {
    const winAppsDir = path.join(process.env.ProgramFiles || "C:\\Program Files", "WindowsApps");
    const matches = fs
      .readdirSync(winAppsDir)
      .filter((name) => /^OpenAI\.Codex_\d/i.test(name))
      .sort()
      .reverse();
    if (matches.length > 0) {
      installDir = path.join(winAppsDir, matches[0]);
      if (!packageFamilyName) {
        const suffix = matches[0].split("__")[1];
        packageFamilyName = suffix ? `OpenAI.Codex_${suffix}` : DEFAULT_CODEX_PACKAGE_FAMILY;
      }
    }
  } catch {
    // WindowsApps may restrict directory listing on non-admin accounts
  }

  return { installDir, packageFamilyName, hasMsixData };
}

function resolveWindowsCodexDesktopInfo(codexHome: string): CodexDesktopInfo {
  const configCli = readConfigTomlCodexCliPath(codexHome);
  const { installDir, packageFamilyName, hasMsixData } = findWindowsCodexPackageDir();
  const bundledCli = installDir ? path.join(installDir, "app", "resources", "codex.exe") : null;
  const bundledExe = installDir ? path.join(installDir, "app", "Codex.exe") : null;
  const codexCliPath =
    (bundledCli && fs.existsSync(bundledCli) ? bundledCli : null) || configCli;
  const desktopAppExePath = bundledExe && fs.existsSync(bundledExe) ? bundledExe : null;
  const isMsixCli = Boolean(codexCliPath && /WindowsApps[\\/]OpenAI\.Codex_/i.test(codexCliPath));
  const installed = Boolean(desktopAppExePath || hasMsixData || isMsixCli);
  return {
    installed,
    packageFamilyName: installed ? packageFamilyName || DEFAULT_CODEX_PACKAGE_FAMILY : null,
    codexCliPath,
    desktopAppExePath,
  };
}

export function resolveCodexDesktopInfo(forceRefresh = false): CodexDesktopInfo {
  if (
    !forceRefresh &&
    cachedDesktopInfo &&
    Date.now() - cachedDesktopInfo.checkedAt < CODEX_INFO_CACHE_TTL_MS
  ) {
    return cachedDesktopInfo.info;
  }

  let info: CodexDesktopInfo;
  if (process.platform === "win32") {
    info = resolveWindowsCodexDesktopInfo(getCodexHomeDir());
  } else if (process.platform === "darwin") {
    const macApp = "/Applications/Codex.app";
    const macCli = "/Applications/Codex.app/Contents/Resources/codex";
    const installed = fs.existsSync(macApp);
    info = {
      installed,
      packageFamilyName: null,
      codexCliPath: fs.existsSync(macCli) ? macCli : null,
      desktopAppExePath: installed ? macApp : null,
    };
  } else {
    info = { installed: false, packageFamilyName: null, codexCliPath: null, desktopAppExePath: null };
  }

  cachedDesktopInfo = { info, checkedAt: Date.now() };
  return info;
}

export function decodeJwtClaimsUnsafe(jwt: string | undefined): Record<string, unknown> | null {
  if (!jwt || typeof jwt !== "string") return null;
  const parts = jwt.split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function formatCodexAccountLabel(params: {
  email?: string;
  name?: string;
  planType?: string;
  desktopInstalled: boolean;
}): string {
  const identity = params.email || params.name;
  if (identity) {
    if (params.planType && params.planType !== "free") {
      const capPlan = params.planType.charAt(0).toUpperCase() + params.planType.slice(1);
      return `${identity} · ${capPlan}`;
    }
    return identity;
  }
  return params.desktopInstalled ? "Codex Desktop" : "Codex CLI session";
}

function extractJwtIdentity(idToken: string | undefined): {
  email?: string;
  name?: string;
  planType?: string;
} {
  const claims = decodeJwtClaimsUnsafe(idToken);
  const email = typeof claims?.email === "string" ? claims.email.trim() : undefined;
  const name = typeof claims?.name === "string" ? claims.name.trim() : undefined;
  const authClaim = claims?.["https://api.openai.com/auth"] as
    | { chatgpt_plan_type?: string }
    | undefined;
  const planType =
    typeof authClaim?.chatgpt_plan_type === "string"
      ? authClaim.chatgpt_plan_type.trim().toLowerCase()
      : undefined;
  return { email, name, planType };
}

export function readCodexDesktopAuthInfo(codexHomeOverride?: string): CodexAuthInfo {
  const authPath = path.join(codexHomeOverride || getCodexHomeDir(), "auth.json");
  if (!fs.existsSync(authPath)) return { signedIn: false, authMode: null };

  try {
    const stat = fs.statSync(authPath);
    const parsed = JSON.parse(fs.readFileSync(authPath, "utf8").replace(/^\uFEFF/, "")) as {
      auth_mode?: string;
      OPENAI_API_KEY?: string | null;
      tokens?: { id_token?: string; access_token?: string; refresh_token?: string };
    };
    const apiKey = typeof parsed.OPENAI_API_KEY === "string" ? parsed.OPENAI_API_KEY.trim() : "";
    const hasOAuth = Boolean(parsed.tokens?.access_token?.trim() || parsed.tokens?.refresh_token?.trim());
    if (!apiKey && !hasOAuth) return { signedIn: false, authMode: null, mtimeMs: stat.mtimeMs };

    const { email, name, planType } = extractJwtIdentity(parsed.tokens?.id_token);
    const desktopInstalled = resolveCodexDesktopInfo().installed;
    return {
      signedIn: true,
      authMode: apiKey ? "api_key" : parsed.auth_mode === "chatgpt" ? "chatgpt" : "oauth",
      ...(apiKey ? { apiKey } : {}),
      email,
      name,
      planType,
      accountLabel: formatCodexAccountLabel({ email, name, planType, desktopInstalled }),
      mtimeMs: stat.mtimeMs,
    };
  } catch {
    return { signedIn: false, authMode: null };
  }
}

export function readCodexCachedModels(codexHomeOverride?: string): CodexCachedModel[] {
  const codexHome = codexHomeOverride || getCodexHomeDir();
  const cachePath = path.join(codexHome, "models_cache.json");
  if (!fs.existsSync(cachePath)) return [];

  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8").replace(/^\uFEFF/, "")) as {
      models?: Array<{
        slug?: string;
        id?: string;
        display_name?: string;
        visibility?: string;
        context_window?: number;
        supported_reasoning_levels?: unknown[];
      }>;
    };
    if (!Array.isArray(parsed.models)) return [];

    const seen = new Set<string>();
    const out: CodexCachedModel[] = [];
    for (const item of parsed.models) {
      const slug = (item.slug || item.id || "").trim();
      if (!slug || seen.has(slug)) continue;
      if (item.visibility && item.visibility !== "list") continue;
      seen.add(slug);
      out.push({
        id: slug,
        label: (item.display_name || slug).trim(),
        contextWindow:
          typeof item.context_window === "number" && item.context_window > 0
            ? item.context_window
            : 272_000,
        supportsReasoning:
          Array.isArray(item.supported_reasoning_levels) &&
          item.supported_reasoning_levels.length > 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function launchCodexDesktopApp(): { ok: boolean; launchedDesktop: boolean; message: string } {
  const info = resolveCodexDesktopInfo(true);
  if (process.platform === "win32") {
    if (info.installed && info.packageFamilyName) {
      try {
        const child = spawn(
          "explorer.exe",
          [`shell:AppsFolder\\${info.packageFamilyName}!App`],
          { detached: true, stdio: "ignore", windowsHide: true }
        );
        child.unref();
        return {
          ok: true,
          launchedDesktop: true,
          message: "Opened Codex Desktop — sign in there and Bitter AI will connect automatically.",
        };
      } catch {
        // Fall through to codex app command
      }
    }
    if (info.codexCliPath) {
      try {
        const child = spawn(info.codexCliPath, ["app"], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        child.unref();
        return {
          ok: true,
          launchedDesktop: true,
          message: "Opened Codex Desktop — sign in there and Bitter AI will connect automatically.",
        };
      } catch {
        // Ignore launch error
      }
    }
    return {
      ok: false,
      launchedDesktop: false,
      message: "Codex Desktop is not installed on this PC.",
    };
  }
  if (process.platform === "darwin" && info.installed) {
    spawn("open", ["-a", "Codex"], { detached: true, stdio: "ignore" }).unref();
    return {
      ok: true,
      launchedDesktop: true,
      message: "Opened Codex Desktop — sign in there and Bitter AI will connect automatically.",
    };
  }
  return { ok: false, launchedDesktop: false, message: "Codex Desktop is not installed on this computer." };
}
