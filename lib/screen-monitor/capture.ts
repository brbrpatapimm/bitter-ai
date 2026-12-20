import "server-only";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  MAX_HISTORY,
  MAX_STORED_IMAGES,
  type OpenWindowInfo,
  type ScreenActivityEntry,
  getNativeHelperDllPath,
  monitorState,
} from "@/lib/screen-monitor/settings";
import { buildCapturePowerShellScript } from "@/lib/screen-monitor/ps-script";

const execFileAsync = promisify(execFile);

interface RawCapturePayload {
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
}

function normalizeCapturePayload(parsed: RawCapturePayload): ScreenActivityEntry {
  const normalizedWindows: OpenWindowInfo[] = Array.isArray(parsed.openWindows)
    ? parsed.openWindows
    : parsed.openWindows && typeof parsed.openWindows === "object"
      ? [parsed.openWindows]
      : [];

  return {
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
    ...(parsed.imageBase64 ? { screenshotDataUrl: `data:image/jpeg;base64,${parsed.imageBase64}` } : {}),
    ...(parsed.annotatedBase64 ? { annotatedDataUrl: `data:image/jpeg;base64,${parsed.annotatedBase64}` } : {}),
    ...(parsed.error ? { error: parsed.error } : {}),
  };
}

function recordEntryInHistory(entry: ScreenActivityEntry): void {
  const historyEntry: ScreenActivityEntry = { ...entry };
  delete historyEntry.annotatedDataUrl;
  monitorState.activityHistory.unshift(historyEntry);
  if (monitorState.activityHistory.length > MAX_HISTORY) {
    monitorState.activityHistory = monitorState.activityHistory.slice(0, MAX_HISTORY);
  }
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
    const script = buildCapturePowerShellScript(includeScreenshot, annotateGrid);
    const cacheDir = path.join(getBitterDataDir(), "cache");
    if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
    const tmpScriptPath = path.join(
      cacheDir,
      `screen-cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`
    );
    fs.writeFileSync(tmpScriptPath, "\uFEFF" + script, "utf8");
    let stdout = "";
    try {
      const execRes = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", tmpScriptPath],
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
      try { fs.unlinkSync(tmpScriptPath); } catch { /* ignore */ }
    }

    const parsed = JSON.parse(stdout.trim() || "{}") as RawCapturePayload;
    const entry = normalizeCapturePayload(parsed);
    if (recordInHistory) recordEntryInHistory(entry);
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

export async function captureDesktopSnapshot(options?: {
  includeScreenshot?: boolean;
  recordInHistory?: boolean;
  targetApp?: string;
  annotateGrid?: boolean;
}): Promise<ScreenActivityEntry> {
  const wantsVisual = options?.includeScreenshot ?? true;
  const canDedupe = !options?.targetApp && !options?.annotateGrid;
  if (canDedupe) {
    const inFlight = wantsVisual
      ? monitorState.captureInFlightVisual
      : (monitorState.captureInFlightMeta ?? monitorState.captureInFlightVisual);
    if (inFlight) return inFlight;
  }
  const run = runCaptureDesktopSnapshot(options);
  if (canDedupe) {
    if (wantsVisual) monitorState.captureInFlightVisual = run;
    else monitorState.captureInFlightMeta = run;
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
