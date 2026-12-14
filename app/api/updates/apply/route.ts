import { NextResponse } from "next/server";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { readAgentPreferences } from "@/lib/agent-context";
import { BITTER_APP_VERSION } from "@/lib/app-version";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GITHUB_LATEST_RELEASE_API =
  "https://api.github.com/repos/brbrpatapimm/bitter-ai/releases/latest";
const ALLOWED_RELEASE_DOWNLOAD_PREFIX =
  "https://github.com/brbrpatapimm/bitter-ai/releases/download/";

interface ReleaseInfoCache {
  ts: number;
  latestVersion: string | null;
  releaseUrl: string | null;
  installerUrl: string | null;
  hasUpdate: boolean;
}

let cachedRelease: ReleaseInfoCache | null = null;
const CACHE_TTL_MS = 30 * 60_000;

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function fetchLatestReleaseInfo(force = false): Promise<ReleaseInfoCache> {
  const prefs = readAgentPreferences();
  if (prefs.localOnlyPrivacyMode) {
    return {
      ts: Date.now(),
      latestVersion: null,
      releaseUrl: null,
      installerUrl: null,
      hasUpdate: false,
    };
  }
  if (!force && cachedRelease && Date.now() - cachedRelease.ts < CACHE_TTL_MS) {
    return cachedRelease;
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 4_000);
  try {
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `bitter-ai/${BITTER_APP_VERSION}`,
      },
      signal: ac.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      cachedRelease = {
        ts: Date.now(),
        latestVersion: null,
        releaseUrl: null,
        installerUrl: null,
        hasUpdate: false,
      };
      return cachedRelease;
    }

    const json = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };

    const latest =
      typeof json.tag_name === "string" ? json.tag_name.replace(/^v/i, "").trim() : null;
    const hasUpdate = Boolean(latest && compareSemver(latest, BITTER_APP_VERSION) > 0);
    const setupAsset = Array.isArray(json.assets)
      ? json.assets.find(
          (a) =>
            typeof a.name === "string" &&
            /_x64-setup\.exe$/i.test(a.name) &&
            typeof a.browser_download_url === "string" &&
            a.browser_download_url.startsWith(ALLOWED_RELEASE_DOWNLOAD_PREFIX)
        )
      : undefined;

    cachedRelease = {
      ts: Date.now(),
      latestVersion: latest,
      releaseUrl: typeof json.html_url === "string" ? json.html_url : null,
      installerUrl: setupAsset?.browser_download_url ?? null,
      hasUpdate,
    };
    return cachedRelease;
  } catch {
    cachedRelease = {
      ts: Date.now(),
      latestVersion: null,
      releaseUrl: null,
      installerUrl: null,
      hasUpdate: false,
    };
    return cachedRelease;
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const force = searchParams.get("force") === "1";
  const info = await fetchLatestReleaseInfo(force);

  return NextResponse.json({
    ok: true,
    currentVersion: BITTER_APP_VERSION,
    latestVersion: info.latestVersion,
    releaseUrl: info.releaseUrl,
    hasUpdate: info.hasUpdate,
    canAutoInstall: Boolean(info.hasUpdate && info.installerUrl && isLocalDesktopRuntime()),
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime() || process.platform !== "win32") {
    return NextResponse.json(
      { error: "Auto-update is only supported in Windows desktop mode" },
      { status: 403 }
    );
  }

  const info = await fetchLatestReleaseInfo(true);
  if (!info.hasUpdate || !info.latestVersion || !info.installerUrl) {
    return NextResponse.json(
      {
        ok: false,
        error: info.hasUpdate
          ? "Windows setup asset not found on latest GitHub release"
          : "Bitter AI is already up to date",
        releaseUrl: info.releaseUrl,
      },
      { status: 400 }
    );
  }

  if (!info.installerUrl.startsWith(ALLOWED_RELEASE_DOWNLOAD_PREFIX)) {
    return NextResponse.json({ error: "Untrusted installer origin" }, { status: 400 });
  }

  const safeVer = info.latestVersion.replace(/[^0-9A-Za-z._-]/g, "");
  const installerPath = path.join(os.tmpdir(), `BitterAI-update-${safeVer}.exe`);

  const ac = new AbortController();
  const dlTimer = setTimeout(() => ac.abort(), 120_000);
  try {
    const dlRes = await fetch(info.installerUrl, {
      headers: { "User-Agent": `bitter-ai/${BITTER_APP_VERSION}` },
      signal: ac.signal,
      redirect: "follow",
    });
    if (!dlRes.ok) {
      return NextResponse.json(
        { error: `Failed to download update (${dlRes.status})`, releaseUrl: info.releaseUrl },
        { status: 502 }
      );
    }
    const buf = Buffer.from(await dlRes.arrayBuffer());
    if (buf.length < 1_000_000) {
      return NextResponse.json(
        { error: "Downloaded installer looks incomplete", releaseUrl: info.releaseUrl },
        { status: 502 }
      );
    }
    fs.writeFileSync(installerPath, buf);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to download installer",
        releaseUrl: info.releaseUrl,
      },
      { status: 502 }
    );
  } finally {
    clearTimeout(dlTimer);
  }

  // Write a self-contained updater script to %TEMP% and launch it OUTSIDE Bitter AI's
  // Windows Job Object via Win32_Process.Create (WMI spawns under WmiPrvSE.exe, so stopping
  // bitter-ai.exe with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE NEVER kills the updater itself!).
  const updaterScriptPath = path.join(os.tmpdir(), `BitterAI-updater-${safeVer}.ps1`);
  const logDir = path.join(os.homedir(), ".bitter-ai", "logs");
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    // ignore
  }
  const logFilePath = path.join(logDir, "updater.log");
  const escPs = (p: string) => p.replace(/'/g, "''");
  const scriptContent = [
    "$ErrorActionPreference = 'Continue'",
    `$installer = '${escPs(installerPath)}'`,
    `$logFile = '${escPs(logFilePath)}'`,
    `$selfScript = '${escPs(updaterScriptPath)}'`,
    "function Log($m) { Add-Content -Path $logFile -Value \"$(Get-Date -Format 'o') $m\" -ErrorAction SilentlyContinue }",
    "Log 'Updater started (out-of-job)'",
    "Start-Sleep -Milliseconds 900",
    "Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
    "Start-Sleep -Milliseconds 700",
    "if (Test-Path $installer) {",
    "  Log \"Running silent installer: $installer\"",
    "  $p = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru",
    "  Log \"Installer exited with code $($p.ExitCode)\"",
    "} else {",
    "  Log 'ERROR: installer file missing'",
    "}",
    "$exe = Join-Path $env:LOCALAPPDATA 'Bitter AI\\bitter-ai.exe'",
    "if (Test-Path $exe) {",
    "  Log \"Relaunching $exe\"",
    "  Start-Process -FilePath $exe",
    "} else {",
    "  Log \"ERROR: bitter-ai.exe not found at $exe\"",
    "}",
    "Remove-Item -Path $installer -Force -ErrorAction SilentlyContinue",
    "Remove-Item -Path $selfScript -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");

  fs.writeFileSync(updaterScriptPath, scriptContent, "utf8");

  // Launch via WMI Win32_Process.Create so the child lives completely outside Tauri's Job Object
  const launcherCmd = [
    `$cmd = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${updaterScriptPath.replace(/'/g, "''")}"'`,
    "try {",
    "  $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd } -ErrorAction Stop",
    "  if ($res.ReturnValue -ne 0) { throw \"WMI ReturnValue=$($res.ReturnValue)\" }",
    "} catch {",
    "  Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',$env:BITTER_UPDATER_SCRIPT) -WindowStyle Hidden",
    "}",
  ].join("; ");

  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", launcherCmd],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        BITTER_UPDATER_SCRIPT: updaterScriptPath,
      },
    }
  );
  child.unref();

  return NextResponse.json({
    ok: true,
    updating: true,
    latestVersion: info.latestVersion,
  });
}
