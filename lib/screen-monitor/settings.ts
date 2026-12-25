import "server-only";
import fs from "fs";
import path from "path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";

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

export const MAX_HISTORY = 20;
export const MAX_STORED_IMAGES = 3;

interface ScreenMonitorGlobalState {
  activityHistory: ScreenActivityEntry[];
  captureInFlightMeta: Promise<ScreenActivityEntry> | null;
  captureInFlightVisual: Promise<ScreenActivityEntry> | null;
}

const gScreen = globalThis as unknown as {
  __bitterScreenMonitor?: ScreenMonitorGlobalState;
  __bitterAmbientCooldown?: Map<string, number>;
};
if (!gScreen.__bitterScreenMonitor) {
  gScreen.__bitterScreenMonitor = {
    activityHistory: [],
    captureInFlightMeta: null,
    captureInFlightVisual: null,
  };
}
export const monitorState = gScreen.__bitterScreenMonitor;

export function getNativeHelperDllPath(): string {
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
    const raw = readJsonFileSync<Partial<MonitorSettings>>(filePath);
    const interval =
      raw.intervalSec === 5 || raw.intervalSec === 10 || raw.intervalSec === 20 || raw.intervalSec === 30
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
        typeof raw.includeInChat === "boolean" ? raw.includeInChat : DEFAULT_SETTINGS.includeInChat,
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
  const next: MonitorSettings = { ...readMonitorSettings(), ...patch };
  fs.writeFileSync(getMonitorConfigPath(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

export function clearMonitorHistory(): void {
  monitorState.activityHistory = [];
}

const AMBIENT_ERROR_TITLE_RE =
  /\b(error|exception|failed|crash|syntaxerror|typeerror|referenceerror|unhandled|build failed|404|500|502|503|fatal)\b/i;

export function detectAmbientScreenHint(
  entry: ScreenActivityEntry | null,
  settings: MonitorSettings
): AmbientScreenHint | null {
  if (!settings.enabled || !settings.ambientAssistant || !entry) return null;
  const app = (entry.activeApp || "").trim();
  const title = (entry.activeTitle || "").trim();
  if (!title || /bitter ai/i.test(title) || !AMBIENT_ERROR_TITLE_RE.test(title)) return null;

  const key = `${app.toLowerCase()}:${title.toLowerCase().slice(0, 60)}`;
  if (!gScreen.__bitterAmbientCooldown) gScreen.__bitterAmbientCooldown = new Map();
  const now = Date.now();
  const lastAt = gScreen.__bitterAmbientCooldown.get(key) ?? 0;
  if (now - lastAt < 3 * 60_000) return null;
  gScreen.__bitterAmbientCooldown.set(key, now);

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

export function buildLiveScreenContextPrompt(): string {
  const settings = readMonitorSettings();
  if (!settings.enabled || !settings.includeInChat) return "";
  if (monitorState.activityHistory.length === 0) return "";

  const latest = monitorState.activityHistory[0];
  const recentLines = monitorState.activityHistory.slice(0, 6).map((e) => {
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
