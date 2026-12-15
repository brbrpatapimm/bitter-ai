import { NextResponse } from "next/server";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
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

  let launchMode: "tauri_ipc" | "server" = "server";
  try {
    const body = (await request.json()) as { launchMode?: unknown } | null;
    if (body && body.launchMode === "tauri_ipc") {
      launchMode = "tauri_ipc";
    }
  } catch {
    // Empty or non-JSON POST body defaults to server-side launch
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

  // Write a self-contained updater script to %TEMP% that runs in the user's interactive
  // Session 1 desktop (outside Tauri's Job Object and outside server.js's process tree),
  // installs NSIS silently, and reliably re-opens Bitter AI visibly on the desktop.
  const updaterScriptPath = path.join(os.tmpdir(), `BitterAI-updater-${safeVer}.ps1`);
  const logDir = path.join(os.homedir(), ".bitter-ai", "logs");
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    // ignore
  }
  const logFilePath = path.join(logDir, "updater.log");
  const expectedLocalExe = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "Bitter AI",
    "bitter-ai.exe"
  );
  const expectedProgFilesExe = path.join(
    process.env.ProgramFiles || "C:\\Program Files",
    "Bitter AI",
    "bitter-ai.exe"
  );
  const escPs = (p: string) => p.replace(/'/g, "''");
  const scriptContent = [
    "$ErrorActionPreference = 'Continue'",
    `$installer = '${escPs(installerPath)}'`,
    `$logFile = '${escPs(logFilePath)}'`,
    `$selfScript = '${escPs(updaterScriptPath)}'`,
    `$candidateExes = @('${escPs(expectedLocalExe)}', '${escPs(expectedProgFilesExe)}')`,
    "function Log($m) { Add-Content -Path $logFile -Value \"$(Get-Date -Format 'o') $m\" -ErrorAction SilentlyContinue }",
    "$mySess = (Get-Process -Id $PID -ErrorAction SilentlyContinue).SessionId",
    "Log \"Updater started PID=$PID SessionId=$mySess target=${safeVer}\"",
    "# Wait briefly for Bitter AI to exit gracefully after app.exit(0)",
    "for ($w = 0; $w -lt 16; $w++) {",
    "  if (-not (Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 350",
    "}",
    "# Ensure no lingering bitter-ai or bundled node.exe processes lock files during NSIS /S",
    "Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
    "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'Bitter AI\\\\resources\\\\(server|freellmapi)' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    "for ($w = 0; $w -lt 15; $w++) {",
    "  if (-not (Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "Start-Sleep -Milliseconds 400",
    "$installExit = -1",
    "if (Test-Path $installer) {",
    "  Log \"Running silent installer: $installer\"",
    "  $p = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru",
    "  $installExit = $p.ExitCode",
    "  Log \"Installer exited with code $installExit\"",
    "} else {",
    "  Log 'ERROR: installer file missing'",
    "}",
    "Start-Sleep -Milliseconds 600",
    "$exe = $candidateExes | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1",
    "if ($exe) {",
    "  $exeDir = Split-Path -Parent $exe",
    "  Log \"Relaunching visibly in Session $mySess: $exe\"",
    "  Start-Process -FilePath $exe -WorkingDirectory $exeDir",
    "  $alive = $false",
    "  for ($r = 0; $r -lt 20; $r++) {",
    "    Start-Sleep -Milliseconds 500",
    "    $bp = Get-Process -Name 'bitter-ai' -ErrorAction SilentlyContinue | Select-Object -First 1",
    "    if ($bp) {",
    "      $alive = $true",
    "      if ($bp.MainWindowHandle -ne 0 -or $r -ge 8) {",
    "        Log \"Relaunch confirmed: PID=$($bp.Id) SessionId=$($bp.SessionId) MainWindowHandle=$($bp.MainWindowHandle)\"",
    "        break",
    "      }",
    "    } elseif ($r -eq 7) {",
    "      Log 'First launch not detected yet; retrying via explorer.exe'",
    "      Start-Process -FilePath 'explorer.exe' -ArgumentList \"`\"$exe`\"\"",
    "    }",
    "  }",
    "  if (-not $alive) { Log 'WARNING: bitter-ai process not detected after relaunch attempts' }",
    "} else {",
    "  Log \"ERROR: bitter-ai.exe not found in candidates: $($candidateExes -join ', ')\"",
    "}",
    "Remove-Item -Path $installer -Force -ErrorAction SilentlyContinue",
    "Remove-Item -Path $selfScript -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");

  fs.writeFileSync(updaterScriptPath, scriptContent, "utf8");

  if (launchMode === "tauri_ipc") {
    return NextResponse.json({
      ok: true,
      updating: true,
      latestVersion: info.latestVersion,
      updaterScriptPath,
    });
  }

  // Fallback for non-IPC callers: spawn synchronously using Win32 CreateProcessW with
  // CREATE_BREAKAWAY_FROM_JOB (0x01000000) | CREATE_NO_WINDOW (0x08000000) so the updater
  // stays in the interactive Session 1 desktop, escapes Tauri's Job Object, AND is 100%
  // alive in the OS process table BEFORE HTTP 200 is returned!
  const breakawayLauncher = [
    "$sig = 'using System; using System.Runtime.InteropServices; public static class BitterBreakaway { [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct STARTUPINFO { public int cb; public string lpReserved; public string lpDesktop; public string lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; } [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; } [DllImport(\"kernel32.dll\", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool CreateProcessW(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi); [DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(IntPtr h); public static int Spawn(string cmd) { var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO)); PROCESS_INFORMATION pi; if (!CreateProcessW(null, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x09000200u, IntPtr.Zero, null, ref si, out pi)) return -Marshal.GetLastWin32Error(); CloseHandle(pi.hThread); CloseHandle(pi.hProcess); return pi.dwProcessId; } }'",
    "Add-Type -TypeDefinition $sig -ErrorAction Stop",
    "$cmd = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File \"' + $env:BITTER_UPDATER_SCRIPT + '\"'",
    "$pidOut = [BitterBreakaway]::Spawn($cmd)",
    "if ($pidOut -le 0) { throw \"CreateProcessW failed: $pidOut\" }",
    "Write-Output $pidOut",
  ].join("; ");

  try {
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", breakawayLauncher],
      {
        timeout: 15_000,
        windowsHide: true,
        env: {
          ...process.env,
          BITTER_UPDATER_SCRIPT: updaterScriptPath,
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? `Failed to launch updater: ${err.message}` : "Failed to launch updater",
        releaseUrl: info.releaseUrl,
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    updating: true,
    latestVersion: info.latestVersion,
    updaterScriptPath,
  });
}
