import "server-only";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getBitterDataDir } from "@/lib/mcp-store";

const execFileAsync = promisify(execFile);

export interface MonitorSettings {
  enabled: boolean;
  intervalSec: 5 | 10 | 20 | 30;
  captureScreenshots: boolean;
  includeInChat: boolean;
  allowAppControl: boolean;
  ambientAssistant: boolean;
}

export interface AmbientScreenHint {
  key: string;
  app: string;
  title: string;
  message: string;
  suggestedPrompt: string;
  detectedAt: string;
}

export interface OpenWindowInfo {
  app: string;
  title: string;
}

export interface ScreenActivityEntry {
  id: string;
  capturedAt: string;
  activeApp: string;
  activeTitle: string;
  openWindows: OpenWindowInfo[];
  capturedTarget?: "window" | "desktop";
  matchedApp?: string;
  width?: number;
  height?: number;
  originalWidth?: number;
  originalHeight?: number;
  windowLeft?: number;
  windowTop?: number;
  screenshotDataUrl?: string;
  annotatedDataUrl?: string;
  error?: string;
}

const DEFAULT_SETTINGS: MonitorSettings = {
  enabled: false,
  intervalSec: 10,
  captureScreenshots: true,
  includeInChat: true,
  allowAppControl: true,
  ambientAssistant: false,
};

const MAX_HISTORY = 20;
const MAX_STORED_IMAGES = 3;

interface ScreenMonitorGlobalState {
  activityHistory: ScreenActivityEntry[];
  captureInFlightMeta: Promise<ScreenActivityEntry> | null;
  captureInFlightVisual: Promise<ScreenActivityEntry> | null;
}

const gScreen = globalThis as unknown as {
  __bitterScreenMonitor?: ScreenMonitorGlobalState;
};
if (!gScreen.__bitterScreenMonitor) {
  gScreen.__bitterScreenMonitor = {
    activityHistory: [],
    captureInFlightMeta: null,
    captureInFlightVisual: null,
  };
}
const monitorState = gScreen.__bitterScreenMonitor;

function getNativeHelperDllPath(): string {
  const cacheDir = path.join(getBitterDataDir(), "cache");
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }
  return path.join(cacheDir, "BitterScreenNativeV3.dll");
}

function getMonitorConfigPath(): string {
  return path.join(getBitterDataDir(), "monitor-config.json");
}

export function readMonitorSettings(): MonitorSettings {
  const filePath = getMonitorConfigPath();
  if (!fs.existsSync(filePath)) return { ...DEFAULT_SETTINGS };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<MonitorSettings>;
    const interval =
      raw.intervalSec === 5 ||
      raw.intervalSec === 10 ||
      raw.intervalSec === 20 ||
      raw.intervalSec === 30
        ? raw.intervalSec
        : DEFAULT_SETTINGS.intervalSec;
    return {
      enabled: Boolean(raw.enabled),
      intervalSec: interval,
      captureScreenshots:
        typeof raw.captureScreenshots === "boolean"
          ? raw.captureScreenshots
          : DEFAULT_SETTINGS.captureScreenshots,
      includeInChat:
        typeof raw.includeInChat === "boolean"
          ? raw.includeInChat
          : DEFAULT_SETTINGS.includeInChat,
      allowAppControl:
        typeof raw.allowAppControl === "boolean"
          ? raw.allowAppControl
          : DEFAULT_SETTINGS.allowAppControl,
      ambientAssistant:
        typeof raw.ambientAssistant === "boolean"
          ? raw.ambientAssistant
          : DEFAULT_SETTINGS.ambientAssistant,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function writeMonitorSettings(patch: Partial<MonitorSettings>): MonitorSettings {
  const current = readMonitorSettings();
  const next: MonitorSettings = {
    ...current,
    ...patch,
  };
  fs.writeFileSync(getMonitorConfigPath(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

export function clearMonitorHistory(): void {
  monitorState.activityHistory = [];
}

const AMBIENT_ERROR_TITLE_RE =
  /\b(error|exception|failed|crash|syntaxerror|typeerror|referenceerror|unhandled|build failed|404|500|502|503|fatal)\b/i;

const globalAmbientCooldown = globalThis as unknown as {
  __bitterAmbientCooldown?: Map<string, number>;
};

/**
 * Inspects the latest screen snapshot for obvious error/crash signals in dev/browser windows.
 * Only active when `ambientAssistant === true`, with a strict 3-minute cooldown per window signature.
 */
export function detectAmbientScreenHint(
  entry: ScreenActivityEntry | null,
  settings: MonitorSettings
): AmbientScreenHint | null {
  if (!settings.enabled || !settings.ambientAssistant || !entry) return null;
  const app = (entry.activeApp || "").trim();
  const title = (entry.activeTitle || "").trim();
  if (!title || /bitter ai/i.test(title)) return null;
  if (!AMBIENT_ERROR_TITLE_RE.test(title)) return null;

  const key = `${app.toLowerCase()}:${title.toLowerCase().slice(0, 60)}`;
  if (!globalAmbientCooldown.__bitterAmbientCooldown) {
    globalAmbientCooldown.__bitterAmbientCooldown = new Map();
  }
  const now = Date.now();
  const lastAt = globalAmbientCooldown.__bitterAmbientCooldown.get(key) ?? 0;
  if (now - lastAt < 3 * 60_000) {
    return null;
  }
  globalAmbientCooldown.__bitterAmbientCooldown.set(key, now);

  return {
    key,
    app,
    title,
    message: `Detected possible error in ${app}: "${title.slice(0, 56)}"`,
    suggestedPrompt: `Saya melihat error di ${app} ("${title.slice(0, 80)}"). Coba capture screenshot window ${app}, analisa penyebab error-nya, dan bantu perbaiki.`,
    detectedAt: new Date(now).toISOString(),
  };
}

export function getMonitorSnapshotState(): {
  settings: MonitorSettings;
  latestSnapshot: ScreenActivityEntry | null;
  latestVisualSnapshot: ScreenActivityEntry | null;
  history: Array<Omit<ScreenActivityEntry, "screenshotDataUrl"> & { hasScreenshot: boolean }>;
} {
  const settings = readMonitorSettings();
  const latestSnapshot = monitorState.activityHistory[0] ?? null;
  const latestVisualSnapshot =
    monitorState.activityHistory.find((e) => Boolean(e.screenshotDataUrl)) ?? null;
  const history = monitorState.activityHistory.map((e) => ({
    id: e.id,
    capturedAt: e.capturedAt,
    activeApp: e.activeApp,
    activeTitle: e.activeTitle,
    openWindows: e.openWindows,
    width: e.width,
    height: e.height,
    error: e.error,
    hasScreenshot: Boolean(e.screenshotDataUrl),
  }));
  return { settings, latestSnapshot, latestVisualSnapshot, history };
}

function buildCapturePowerShellScript(
  includeScreenshot: boolean,
  annotateGrid = false
): string {
  return `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$dllPath = $env:BITTER_DLL_PATH
if (Test-Path -LiteralPath $dllPath) {
  try { Add-Type -Path $dllPath } catch {}
}
if (-not ([System.Management.Automation.PSTypeName]'BitterScreenNativeV3').Type) {
  $src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class BitterScreenNativeV3 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  public static void EnableDpiAwareness() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }
}
"@
  try {
    Add-Type -TypeDefinition $src -OutputAssembly $dllPath -OutputType Library
    Add-Type -Path $dllPath
  } catch {
    Add-Type -TypeDefinition $src
  }
}
[void][BitterScreenNativeV3]::EnableDpiAwareness()

$hwnd = [BitterScreenNativeV3]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][BitterScreenNativeV3]::GetWindowText($hwnd, $sb, $sb.Capacity)
[uint32]$procId = 0
[void][BitterScreenNativeV3]::GetWindowThreadProcessId($hwnd, [ref]$procId)
$procName = ""
try {
  if ($procId -gt 0) {
    $procName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName
  }
} catch {}

$visibleProcs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
$openApps = @($visibleProcs | Select-Object -First 14 | ForEach-Object { @{ app = $_.ProcessName; title = $_.MainWindowTitle } })

$targetQuery = ([string]$env:BITTER_TARGET_APP).Trim().ToLower()
$capturedTarget = "desktop"
$matchedAppName = ""
$matchedTitle = ""
$b64 = ""
$annB64 = ""
$w = 0
$h = 0
$origW = 0
$origH = 0
$winLeft = 0
$winTop = 0
$capErr = ""

${
  includeScreenshot
    ? `
try {
  $bmp = $null

  if ($targetQuery.Length -gt 0) {
    $targetProc = $visibleProcs | Where-Object {
      $_.ProcessName.ToLower().Contains($targetQuery) -or $_.MainWindowTitle.ToLower().Contains($targetQuery)
    } | Select-Object -First 1

    if ($targetProc) {
      $thwnd = $targetProc.MainWindowHandle
      $matchedAppName = $targetProc.ProcessName
      $matchedTitle = $targetProc.MainWindowTitle
      if ([BitterScreenNativeV3]::IsIconic($thwnd)) {
        [void][BitterScreenNativeV3]::ShowWindow($thwnd, 9)
        Start-Sleep -Milliseconds 180
      }
      $rect = New-Object BitterScreenNativeV3+RECT
      if ([BitterScreenNativeV3]::GetWindowRect($thwnd, [ref]$rect)) {
        $rw = $rect.Right - $rect.Left
        $rh = $rect.Bottom - $rect.Top
        if ($rw -gt 40 -and $rh -gt 40) {
          $winLeft = $rect.Left
          $winTop = $rect.Top
          $wbmp = New-Object System.Drawing.Bitmap($rw, $rh)
          $wg = [System.Drawing.Graphics]::FromImage($wbmp)
          $hdc = $wg.GetHdc()
          $pwOk = [BitterScreenNativeV3]::PrintWindow($thwnd, $hdc, 2)
          $wg.ReleaseHdc($hdc)
          $wg.Dispose()

          # Verify PrintWindow did not return an all-black frame
          $hasPixels = $false
          if ($pwOk) {
            foreach ($fx in @(0.2, 0.5, 0.8)) {
              foreach ($fy in @(0.2, 0.5, 0.8)) {
                $px = $wbmp.GetPixel([int]($rw * $fx), [int]($rh * $fy))
                if (($px.R + $px.G + $px.B) -gt 12) { $hasPixels = $true; break }
              }
              if ($hasPixels) { break }
            }
          }

          if ($hasPixels) {
            $bmp = $wbmp
            $capturedTarget = "window"
          } else {
            $wbmp.Dispose()
            # Fallback to screen-cropping the window bounds
            $cbmp = New-Object System.Drawing.Bitmap($rw, $rh)
            $cg = [System.Drawing.Graphics]::FromImage($cbmp)
            $cg.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($rw, $rh)))
            $cg.Dispose()
            $bmp = $cbmp
            $capturedTarget = "window"
          }
        }
      }
    }
  }

  if (-not $bmp) {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $winLeft = $bounds.Left
    $winTop = $bounds.Top
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $g.Dispose()
    $capturedTarget = "desktop"
  }

  $origW = $bmp.Width
  $origH = $bmp.Height

  $maxW = 1024
  if ($bmp.Width -gt $maxW) {
    $newH = [int]([double]$bmp.Height * $maxW / $bmp.Width)
    $resized = New-Object System.Drawing.Bitmap($maxW, $newH)
    $rg = [System.Drawing.Graphics]::FromImage($resized)
    $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
    $rg.DrawImage($bmp, 0, 0, $maxW, $newH)
    $rg.Dispose()
    $bmp.Dispose()
    $bmp = $resized
  }

  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]72)

  $annotateGrid = ${annotateGrid ? "$true" : "$false"}
  if ($annotateGrid) {
    $abmp = New-Object System.Drawing.Bitmap($bmp)
    $ag = [System.Drawing.Graphics]::FromImage($abmp)
    $ag.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $aw = $abmp.Width
    $ah = $abmp.Height
    $penRed = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(145, 255, 55, 55), 1)
    $penRed.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
    $fontLbl = New-Object System.Drawing.Font('Consolas', 10, [System.Drawing.FontStyle]::Bold)
    $bgLbl = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(205, 16, 16, 20))
    $fgX = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 110, 110))
    $fgY = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 80, 235, 255))
    foreach ($pct in @(10, 20, 30, 40, 50, 60, 70, 80, 90)) {
      $gx = [int]([double]$aw * $pct / 100.0)
      $gy = [int]([double]$ah * $pct / 100.0)
      $ag.DrawLine($penRed, $gx, 0, $gx, $ah)
      $ag.DrawLine($penRed, 0, $gy, $aw, $gy)
      $ag.FillRectangle($bgLbl, $gx + 2, 2, 24, 15)
      $ag.DrawString("$pct", $fontLbl, $fgX, [float]($gx + 3), [float]2)
      $ag.FillRectangle($bgLbl, 2, $gy + 2, 24, 15)
      $ag.DrawString("$pct", $fontLbl, $fgY, [float]3, [float]($gy + 2))
    }
    $penRed.Dispose()
    $fontLbl.Dispose()
    $bgLbl.Dispose()
    $fgX.Dispose()
    $fgY.Dispose()
    $ag.Dispose()
    $ams = New-Object System.IO.MemoryStream
    $abmp.Save($ams, $codec, $ep)
    $annB64 = [Convert]::ToBase64String($ams.ToArray())
    $ams.Dispose()
    $abmp.Dispose()
  }

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, $codec, $ep)
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $w = $bmp.Width
  $h = $bmp.Height
  $ep.Dispose()
  $ms.Dispose()
  $bmp.Dispose()
} catch {
  $capErr = $_.Exception.Message
}
`
    : ""
}

@{
  activeApp = if ($matchedAppName) { $matchedAppName } else { $procName }
  activeTitle = if ($matchedTitle) { $matchedTitle } else { $sb.ToString() }
  capturedTarget = $capturedTarget
  matchedApp = $matchedAppName
  width = $w
  height = $h
  originalWidth = $origW
  originalHeight = $origH
  windowLeft = $winLeft
  windowTop = $winTop
  imageBase64 = $b64
  annotatedBase64 = $annB64
  openWindows = $openApps
  error = $capErr
} | ConvertTo-Json -Compress -Depth 4
`;
}

export async function captureDesktopSnapshot(options?: {
  includeScreenshot?: boolean;
  recordInHistory?: boolean;
  targetApp?: string;
  annotateGrid?: boolean;
}): Promise<ScreenActivityEntry> {
  const wantsVisual = options?.includeScreenshot ?? true;
  const canDedupe = !options?.targetApp && !options?.annotateGrid;
  if (canDedupe) {
    // Visual requests never coalesce onto a metadata-only flight (which has screenshotDataUrl: undefined)
    const inFlight = wantsVisual
      ? monitorState.captureInFlightVisual
      : (monitorState.captureInFlightMeta ?? monitorState.captureInFlightVisual);
    if (inFlight) return inFlight;
  }
  const run = runCaptureDesktopSnapshot(options);
  if (canDedupe) {
    if (wantsVisual) {
      monitorState.captureInFlightVisual = run;
    } else {
      monitorState.captureInFlightMeta = run;
    }
  }
  try {
    return await run;
  } finally {
    if (wantsVisual && monitorState.captureInFlightVisual === run) {
      monitorState.captureInFlightVisual = null;
    } else if (!wantsVisual && monitorState.captureInFlightMeta === run) {
      monitorState.captureInFlightMeta = null;
    }
  }
}

async function runCaptureDesktopSnapshot(options?: {
  includeScreenshot?: boolean;
  recordInHistory?: boolean;
  targetApp?: string;
  annotateGrid?: boolean;
}): Promise<ScreenActivityEntry> {
  const includeScreenshot = options?.includeScreenshot ?? true;
  const recordInHistory = options?.recordInHistory ?? true;
  const annotateGrid = Boolean(options?.annotateGrid);

  if (process.platform !== "win32") {
    return {
      id: `snap_${Date.now()}`,
      capturedAt: new Date().toISOString(),
      activeApp: "",
      activeTitle: "",
      openWindows: [],
      error: "Native screen capture is only supported on Windows desktop.",
    };
  }

  try {
    const script = buildCapturePowerShellScript(
      includeScreenshot,
      annotateGrid
    );
    const cacheDir = path.join(getBitterDataDir(), "cache");
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
    const tmpScriptPath = path.join(
      cacheDir,
      `screen-cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`
    );
    fs.writeFileSync(tmpScriptPath, "\uFEFF" + script, "utf8");
    let stdout = "";
    try {
      const execRes = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          tmpScriptPath,
        ],
        {
          encoding: "utf8",
          timeout: 14_000,
          maxBuffer: 12 * 1024 * 1024,
          windowsHide: true,
          env: {
            ...process.env,
            BITTER_DLL_PATH: getNativeHelperDllPath(),
            BITTER_TARGET_APP: (options?.targetApp || "").trim(),
          },
        }
      );
      stdout = execRes.stdout;
    } finally {
      try {
        fs.unlinkSync(tmpScriptPath);
      } catch {
        // Ignore cleanup errors
      }
    }

    const parsed = JSON.parse(stdout.trim() || "{}") as {
      activeApp?: string;
      activeTitle?: string;
      capturedTarget?: "window" | "desktop";
      matchedApp?: string;
      width?: number;
      height?: number;
      originalWidth?: number;
      originalHeight?: number;
      windowLeft?: number;
      windowTop?: number;
      imageBase64?: string;
      annotatedBase64?: string;
      openWindows?: OpenWindowInfo[] | OpenWindowInfo;
      error?: string;
    };

    const normalizedWindows: OpenWindowInfo[] = Array.isArray(parsed.openWindows)
      ? parsed.openWindows
      : parsed.openWindows && typeof parsed.openWindows === "object"
        ? [parsed.openWindows]
        : [];

    const entry: ScreenActivityEntry = {
      id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      capturedAt: new Date().toISOString(),
      activeApp: parsed.activeApp || "Desktop",
      activeTitle: parsed.activeTitle || "",
      openWindows: normalizedWindows,
      capturedTarget: parsed.capturedTarget === "window" ? "window" : "desktop",
      ...(parsed.matchedApp ? { matchedApp: parsed.matchedApp } : {}),
      ...(parsed.width ? { width: parsed.width } : {}),
      ...(parsed.height ? { height: parsed.height } : {}),
      ...(parsed.originalWidth ? { originalWidth: parsed.originalWidth } : {}),
      ...(parsed.originalHeight ? { originalHeight: parsed.originalHeight } : {}),
      ...(typeof parsed.windowLeft === "number" ? { windowLeft: parsed.windowLeft } : {}),
      ...(typeof parsed.windowTop === "number" ? { windowTop: parsed.windowTop } : {}),
      ...(parsed.imageBase64
        ? { screenshotDataUrl: `data:image/jpeg;base64,${parsed.imageBase64}` }
        : {}),
      ...(parsed.annotatedBase64
        ? { annotatedDataUrl: `data:image/jpeg;base64,${parsed.annotatedBase64}` }
        : {}),
      ...(parsed.error ? { error: parsed.error } : {}),
    };

    if (recordInHistory) {
      const historyEntry: ScreenActivityEntry = { ...entry };
      delete historyEntry.annotatedDataUrl;
      monitorState.activityHistory.unshift(historyEntry);
      if (monitorState.activityHistory.length > MAX_HISTORY) {
        monitorState.activityHistory = monitorState.activityHistory.slice(0, MAX_HISTORY);
      }
      // Keep base64 image payloads only on the latest few visual snapshots to keep RAM low
      let keptImages = 0;
      for (const item of monitorState.activityHistory) {
        if (item.screenshotDataUrl) {
          keptImages++;
          if (keptImages > MAX_STORED_IMAGES) {
            delete item.screenshotDataUrl;
          }
        }
      }
    }

    return entry;
  } catch (err) {
    return {
      id: `snap_${Date.now()}`,
      capturedAt: new Date().toISOString(),
      activeApp: "",
      activeTitle: "",
      openWindows: [],
      error: err instanceof Error ? err.message : "Screen capture failed",
    };
  }
}

export function buildLiveScreenContextPrompt(): string {
  const settings = readMonitorSettings();
  if (!settings.enabled || !settings.includeInChat) return "";
  if (monitorState.activityHistory.length === 0) return "";

  const latest = monitorState.activityHistory[0];
  const recentLines = monitorState.activityHistory
    .slice(0, 6)
    .map((e) => {
      const time = e.capturedAt.slice(11, 19);
      const label = e.activeTitle ? `${e.activeApp} — "${e.activeTitle}"` : e.activeApp;
      return `- [${time}] ${label}`;
    });

  const openList = latest.openWindows
    .slice(0, 8)
    .map((w) => `${w.app} (${w.title})`)
    .join(", ");

  return [
    "",
    "<live_screen_context>",
    "Background Screen Monitor is currently ACTIVE (user opt-in).",
    `Current foreground window: ${latest.activeApp}${latest.activeTitle ? ` — "${latest.activeTitle}"` : ""}`,
    ...(openList ? [`Visible desktop windows: ${openList}`] : []),
    "Recent background activity timeline:",
    ...recentLines,
    "If you need to visually inspect what is on the user's screen right now, call capture_screenshot(question).",
    "</live_screen_context>",
  ].join("\n");
}
