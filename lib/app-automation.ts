import "server-only";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  captureDesktopSnapshot,
  type OpenWindowInfo,
  type ScreenActivityEntry,
} from "@/lib/screen-monitor";
import {
  clampDurationMs,
  clampScrollAmount,
  isBlockedFatalWindow,
  isFatalTargetLabel,
  type MouseSequenceStep,
} from "@/lib/mouse-control";
import {
  cdpBatchActions,
  cdpCheckPageHealth,
  cdpClickText,
  cdpControlVideo,
  cdpEvalJs,
  cdpExtractPageContent,
  cdpGoogleFormsBuild,
  cdpInspectDom,
  cdpNavigate,
  cdpPressKey,
  cdpScroll,
  cdpSearchYouTube,
  cdpTypeText,
  cdpWhatsAppSend,
  enableBrowserBackgroundControl,
  getCdpStatus,
  type CdpBatchStep,
  type GoogleFormQuestionInput,
} from "@/lib/browser-cdp";

export interface AppUiElement {
  name: string;
  controlType: string;
  tag?: string;
  value?: string;
  x: number;
  y: number;
  xPct: number;
  yPct: number;
  canInvoke: boolean;
  canToggle: boolean;
  canSetValue: boolean;
}

export interface InspectAppUiResult {
  ok: boolean;
  method?: string;
  app?: string;
  url?: string;
  title?: string;
  windowRect?: { left: number; top: number; width: number; height: number };
  summary?: string;
  elements: AppUiElement[];
  totalMatched?: number;
  error?: string;
}

export interface ControlAppParams {
  app?: string;
  action:
    | "list_apps"
    | "list_tabs"
    | "enable_browser_cdp"
    | "navigate_url"
    | "search_youtube"
    | "click_element"
    | "click_xy"
    | "mouse_position"
    | "mouse_move"
    | "mouse_click"
    | "mouse_drag"
    | "mouse_sequence"
    | "type_text"
    | "press_key"
    | "media"
    | "scroll"
    | "window"
    | "launch"
    | "batch"
    | "eval_js"
    | "whatsapp_send"
    | "google_forms_build"
    | "check_page_health"
    | "extract_page";
  search?: string;
  url?: string;
  openNewTab?: boolean;
  query?: string;
  autoplay?: boolean;
  tabMatch?: string;
  elementName?: string;
  selector?: string;
  clearFirst?: boolean;
  screen?: boolean;
  x?: number;
  y?: number;
  xPct?: number;
  yPct?: number;
  fromX?: number;
  fromY?: number;
  fromXPct?: number;
  fromYPct?: number;
  toX?: number;
  toY?: number;
  toXPct?: number;
  toYPct?: number;
  durationMs?: number;
  button?: "left" | "right" | "double" | "triple" | "middle";
  text?: string;
  pressEnter?: boolean;
  keys?: string;
  mediaAction?:
    | "play"
    | "pause"
    | "play_pause"
    | "next"
    | "previous"
    | "mute"
    | "volume_up"
    | "volume_down";
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  windowAction?: "focus" | "minimize" | "maximize" | "restore" | "close";
  target?: string;
  script?: string;
  steps?: CdpBatchStep[];
  mouseSteps?: MouseSequenceStep[];
  keepFocus?: boolean;
  contact?: string;
  messages?: string[];
  extractMode?: "auto" | "article" | "tables" | "items" | "forms" | "links";
  formTitle?: string;
  formDescription?: string;
  questions?: GoogleFormQuestionInput[];
}

export interface ControlAppResult {
  ok: boolean;
  method?: string;
  app?: string;
  title?: string;
  titleBefore?: string;
  titleAfter?: string;
  url?: string;
  verifiedChanged?: boolean;
  detail?: string;
  restoredPreviousWindow?: boolean;
  runningApps?: Array<{ app: string; title: string }>;
  installedApps?: Array<{ name: string; appId: string }>;
  tabs?: Array<{ id: string; title: string; url: string }>;
  results?: Array<{ index: number; title: string; url: string }>;
  videoState?: { paused: boolean; currentTime: number; duration: number; muted: boolean };
  data?: unknown;
  completedSteps?: number;
  totalSteps?: number;
  ambiguousContacts?: string[];
  elapsedMs?: number;
  abortedByKillSwitch?: boolean;
  killSwitchReason?: string;
  blockedFatalWindow?: boolean;
  cursor?: { x: number; y: number };
  screenBounds?: {
    left: number;
    top: number;
    width: number;
    height: number;
    primaryWidth: number;
    primaryHeight: number;
  };
  activeWindow?: {
    app: string;
    title: string;
    left: number;
    top: number;
    width: number;
    height: number;
  };
  error?: string;
}

const SENSITIVE_ELEMENT_RE =
  /\b(buy|pay|checkout|purchase|place order|transfer|send money|confirm payment|delete|remove permanently|uninstall|format|erase|wipe|shut ?down|restart|sign out|log ?out|bayar|beli sekarang|hapus permanen|kirim formulir|submit form|kirim jawaban|send email|kirim email|publish)\b/i;

const SENSITIVE_SCRIPT_RE =
  /\b(checkout|purchase|placeOrder|transferMoney|confirmPayment|deleteAccount|removeAccount|signOut|logOut|bayar|hapusPermanen)\b|\.(submit)\s*\(/i;

const SENSITIVE_KEY_RE = /\b(alt\+f4|ctrl\+alt\+del|win\+l)\b/i;
const SENSITIVE_LAUNCH_RE = /\b(format|diskpart|regedit|shutdown|bcdedit|cipher)\b/i;

/**
 * Evaluates whether a desktop/browser control request is sensitive or fatal and should require
 * explicit user confirmation (or be hard-blocked for UAC / OS security dialogs).
 */
export function evaluateAppControlSafety(params: ControlAppParams): {
  sensitive: boolean;
  hardBlocked?: boolean;
  reason?: string;
} {
  if (
    params.action === "mouse_move" ||
    params.action === "mouse_click" ||
    params.action === "mouse_drag" ||
    params.action === "mouse_sequence" ||
    params.action === "click_xy"
  ) {
    const winBlock = isBlockedFatalWindow(params.app, params.target || params.elementName);
    if (winBlock.blocked) {
      return {
        sensitive: true,
        hardBlocked: true,
        reason: winBlock.reason,
      };
    }
  }

  if (params.action === "window" && params.windowAction === "close") {
    return {
      sensitive: true,
      reason: `Closing application "${params.app || "window"}" requires your confirmation to avoid losing unsaved work.`,
    };
  }

  if (params.action === "press_key" && params.keys && SENSITIVE_KEY_RE.test(params.keys)) {
    return {
      sensitive: true,
      reason: `Hotkey "${params.keys}" can close or lock your session and requires confirmation.`,
    };
  }

  if (
    (params.action === "click_element" ||
      params.action === "type_text" ||
      params.action === "mouse_click") &&
    params.elementName &&
    (isFatalTargetLabel(params.elementName) || SENSITIVE_ELEMENT_RE.test(params.elementName))
  ) {
    return {
      sensitive: true,
      reason: `Interacting with sensitive control "${params.elementName}" requires your confirmation.`,
    };
  }

  if (params.action === "eval_js" && params.script && SENSITIVE_SCRIPT_RE.test(params.script)) {
    return {
      sensitive: true,
      reason: "This browser script appears to submit, pay, or delete data and requires your confirmation.",
    };
  }

  if (params.action === "mouse_sequence" && Array.isArray(params.mouseSteps)) {
    for (const s of params.mouseSteps) {
      if (
        s.label &&
        (isFatalTargetLabel(s.label) || SENSITIVE_ELEMENT_RE.test(s.label))
      ) {
        return {
          sensitive: true,
          reason: `Mouse sequence includes sensitive target "${s.label}" and requires your confirmation.`,
        };
      }
      if (s.keys && SENSITIVE_KEY_RE.test(s.keys)) {
        return {
          sensitive: true,
          reason: `Mouse sequence includes sensitive hotkey "${s.keys}" and requires your confirmation.`,
        };
      }
    }
  }

  if (params.action === "batch" && Array.isArray(params.steps)) {
    for (const s of params.steps) {
      if (s.elementName && SENSITIVE_ELEMENT_RE.test(s.elementName)) {
        return {
          sensitive: true,
          reason: `Batch contains a sensitive action on "${s.elementName}" and requires your confirmation.`,
        };
      }
      if (s.script && SENSITIVE_SCRIPT_RE.test(s.script)) {
        return {
          sensitive: true,
          reason: "Batch contains a browser script that may submit, pay, or delete data and requires confirmation.",
        };
      }
    }
  }

  if (params.action === "launch" && params.target && SENSITIVE_LAUNCH_RE.test(params.target)) {
    return {
      sensitive: true,
      reason: `Launching system utility "${params.target}" requires your confirmation.`,
    };
  }

  return { sensitive: false };
}

function getAppControlDllPath(): string {
  const cacheDir = path.join(getBitterDataDir(), "cache");
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }
  return path.join(cacheDir, "BitterAppControlV6.dll");
}

function getWorkerScriptPath(): string {
  const cacheDir = path.join(getBitterDataDir(), "cache");
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }
  return path.join(cacheDir, "bitter-app-worker-v7.ps1");
}

function buildPersistentWorkerScript(): string {
  const dllPath = getAppControlDllPath().replace(/'/g, "''");
  return `$ErrorActionPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$dllPath = '${dllPath}'
if (Test-Path -LiteralPath $dllPath) {
  try { Add-Type -Path $dllPath } catch {}
}
if (-not ([System.Management.Automation.PSTypeName]'BitterAppControlV6').Type) {
  $src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class BitterAppControlV6 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion u;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT pt);
  [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr hwndParent, POINT pt, uint uFlags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public static void EnableDpiAwareness() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }

  public static RECT GetVirtualScreenRect() {
    int vx = GetSystemMetrics(76);
    int vy = GetSystemMetrics(77);
    int vw = GetSystemMetrics(78);
    int vh = GetSystemMetrics(79);
    if (vw <= 0) vw = GetSystemMetrics(0);
    if (vh <= 0) vh = GetSystemMetrics(1);
    if (vw <= 0) vw = 1920;
    if (vh <= 0) vh = 1080;
    RECT r = new RECT();
    r.Left = vx;
    r.Top = vy;
    r.Right = vx + vw;
    r.Bottom = vy + vh;
    return r;
  }

  public static POINT GetPrimaryScreenSize() {
    int pw = GetSystemMetrics(0);
    int ph = GetSystemMetrics(1);
    if (pw <= 0) pw = 1920;
    if (ph <= 0) ph = 1080;
    POINT p = new POINT();
    p.X = pw;
    p.Y = ph;
    return p;
  }

  public static string GetForegroundTitle() {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return "";
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(fg, sb, sb.Capacity);
    return sb.ToString();
  }

  public static string CheckKillSwitch(int expectedX, int expectedY, bool checkManualMove) {
    if ((GetAsyncKeyState(0x1B) & 0x8000) != 0) {
      return "esc_pressed";
    }
    POINT cur;
    if (GetCursorPos(out cur)) {
      if (cur.X >= 0 && cur.X <= 4 && cur.Y >= 0 && cur.Y <= 4) {
        return "corner_failsafe";
      }
      if (checkManualMove && (Math.Abs(cur.X - expectedX) > 38 || Math.Abs(cur.Y - expectedY) > 38)) {
        return "manual_mouse_override";
      }
    }
    return "ok";
  }

  public static void MoveCursorAbsolute(int x, int y) {
    SetCursorPos(x, y);
    RECT vr = GetVirtualScreenRect();
    int vw = Math.Max(1, vr.Right - vr.Left - 1);
    int vh = Math.Max(1, vr.Bottom - vr.Top - 1);
    int absX = (int)Math.Round(((double)(x - vr.Left) * 65535.0) / (double)vw);
    int absY = (int)Math.Round(((double)(y - vr.Top) * 65535.0) / (double)vh);
    absX = Math.Max(0, Math.Min(65535, absX));
    absY = Math.Max(0, Math.Min(65535, absY));
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dx = absX;
    inp[0].u.mi.dy = absY;
    inp[0].u.mi.dwFlags = 0x0001u | 0x8000u | 0x4000u;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static string SmoothMoveMouse(int targetX, int targetY, int durationMs) {
    POINT start;
    if (!GetCursorPos(out start)) {
      start.X = targetX;
      start.Y = targetY;
    }
    string initCheck = CheckKillSwitch(start.X, start.Y, false);
    if (initCheck != "ok") return initCheck;

    double dist = Math.Sqrt(Math.Pow(targetX - start.X, 2) + Math.Pow(targetY - start.Y, 2));
    int steps = Math.Max(8, Math.Min(32, (int)Math.Round(dist / 28.0)));
    int clampedDur = Math.Max(80, Math.Min(1500, durationMs));
    int stepDelay = Math.Max(6, clampedDur / steps);

    int lastX = start.X;
    int lastY = start.Y;
    for (int i = 1; i <= steps; i++) {
      string ks = CheckKillSwitch(lastX, lastY, true);
      if (ks != "ok") return ks;

      double t = (double)i / (double)steps;
      double ease = t < 0.5 ? 4.0 * t * t * t : 1.0 - Math.Pow(-2.0 * t + 2.0, 3) / 2.0;
      int nx = (i == steps) ? targetX : (int)Math.Round(start.X + (targetX - start.X) * ease);
      int ny = (i == steps) ? targetY : (int)Math.Round(start.Y + (targetY - start.Y) * ease);
      MoveCursorAbsolute(nx, ny);
      lastX = nx;
      lastY = ny;
      System.Threading.Thread.Sleep(stepDelay);
    }
    return CheckKillSwitch(targetX, targetY, true);
  }

  public static void SendMouseButtonFlag(string button, bool isDown) {
    uint flag;
    if (button == "right") flag = isDown ? 0x0008u : 0x0010u;
    else if (button == "middle") flag = isDown ? 0x0020u : 0x0040u;
    else flag = isDown ? 0x0002u : 0x0004u;
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dwFlags = flag;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static string SendMouseClickSmooth(int screenX, int screenY, string button, int durationMs) {
    string moveRes = SmoothMoveMouse(screenX, screenY, durationMs);
    if (moveRes != "ok") return moveRes;
    System.Threading.Thread.Sleep(65);
    string preClickKs = CheckKillSwitch(screenX, screenY, true);
    if (preClickKs != "ok") return preClickKs;

    int clicks = button == "triple" ? 3 : (button == "double" ? 2 : 1);
    string btnName = (button == "right" || button == "middle") ? button : "left";
    for (int i = 0; i < clicks; i++) {
      SendMouseButtonFlag(btnName, true);
      System.Threading.Thread.Sleep(45);
      SendMouseButtonFlag(btnName, false);
      if (i < clicks - 1) System.Threading.Thread.Sleep(55);
    }
    return "ok";
  }

  public static string SmoothDragMouse(int fromX, int fromY, int toX, int toY, string button, int durationMs) {
    string moveStart = SmoothMoveMouse(fromX, fromY, Math.Max(80, durationMs / 2));
    if (moveStart != "ok") return moveStart;
    System.Threading.Thread.Sleep(25);
    string ksBefore = CheckKillSwitch(fromX, fromY, true);
    if (ksBefore != "ok") return ksBefore;

    string btnName = (button == "right" || button == "middle") ? button : "left";
    SendMouseButtonFlag(btnName, true);
    System.Threading.Thread.Sleep(45);
    try {
      string moveDrag = SmoothMoveMouse(toX, toY, Math.Max(120, durationMs));
      if (moveDrag != "ok") return moveDrag;
      System.Threading.Thread.Sleep(35);
      return CheckKillSwitch(toX, toY, true);
    } finally {
      SendMouseButtonFlag(btnName, false);
    }
  }

  public static string SendMouseWheelSmooth(int screenX, int screenY, int delta, bool horizontal, int durationMs) {
    string moveRes = SmoothMoveMouse(screenX, screenY, Math.Max(80, durationMs / 2));
    if (moveRes != "ok") return moveRes;
    System.Threading.Thread.Sleep(15);
    string ks = CheckKillSwitch(screenX, screenY, true);
    if (ks != "ok") return ks;
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dwFlags = horizontal ? 0x1000u : 0x0800u;
    inp[0].u.mi.mouseData = unchecked((uint)delta);
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    return "ok";
  }

  public static bool ForceFocus(IntPtr target) {
    if (target == IntPtr.Zero) return false;
    if (IsIconic(target)) {
      ShowWindow(target, 9);
      System.Threading.Thread.Sleep(90);
    }
    if (GetForegroundWindow() == target) return true;
    IntPtr fg = GetForegroundWindow();
    uint pid;
    uint curThread = GetCurrentThreadId();
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out pid) : 0;
    uint targetThread = GetWindowThreadProcessId(target, out pid);
    bool attachedFg = false;
    bool attachedTarget = false;
    try {
      if (fgThread != 0 && fgThread != curThread) attachedFg = AttachThreadInput(curThread, fgThread, true);
      if (targetThread != 0 && targetThread != curThread) attachedTarget = AttachThreadInput(curThread, targetThread, true);
      SendVk(0x12, false);
      SendVk(0x12, true);
      SwitchToThisWindow(target, true);
      BringWindowToTop(target);
      SetForegroundWindow(target);
    } finally {
      if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
      if (attachedFg) AttachThreadInput(curThread, fgThread, false);
    }
    for (int i = 0; i < 6; i++) {
      if (GetForegroundWindow() == target) return true;
      System.Threading.Thread.Sleep(20);
    }
    return GetForegroundWindow() == target;
  }

  public static void SendMouseClick(int screenX, int screenY, string button) {
    SetCursorPos(screenX, screenY);
    System.Threading.Thread.Sleep(20);
    uint down = button == "right" ? 0x0008u : (button == "middle" ? 0x0020u : 0x0002u);
    uint up   = button == "right" ? 0x0010u : (button == "middle" ? 0x0040u : 0x0004u);
    int clicks = button == "triple" ? 3 : (button == "double" ? 2 : 1);
    for (int i = 0; i < clicks; i++) {
      INPUT[] inp = new INPUT[2];
      inp[0].type = 0; inp[0].u.mi.dwFlags = down;
      inp[1].type = 0; inp[1].u.mi.dwFlags = up;
      SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
      if (i < clicks - 1) System.Threading.Thread.Sleep(40);
    }
  }

  public static void SendMouseWheel(int screenX, int screenY, int delta) {
    SetCursorPos(screenX, screenY);
    System.Threading.Thread.Sleep(15);
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dwFlags = 0x0800u;
    inp[0].u.mi.mouseData = unchecked((uint)delta);
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendVk(ushort vk, bool keyUp) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = 1;
    inp[0].u.ki.wVk = vk;
    inp[0].u.ki.dwFlags = keyUp ? 0x0002u : 0u;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendVkTap(ushort vk) {
    SendVk(vk, false);
    System.Threading.Thread.Sleep(15);
    SendVk(vk, true);
  }

  public static void SendUnicodeText(string text) {
    if (string.IsNullOrEmpty(text)) return;
    foreach (char ch in text) {
      INPUT[] inp = new INPUT[2];
      inp[0].type = 1; inp[0].u.ki.wScan = ch; inp[0].u.ki.dwFlags = 0x0004u;
      inp[1].type = 1; inp[1].u.ki.wScan = ch; inp[1].u.ki.dwFlags = 0x0004u | 0x0002u;
      SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
    }
  }

  public static bool PostBackgroundClick(IntPtr rootHwnd, int screenX, int screenY, string button) {
    POINT pt = new POINT { X = screenX, Y = screenY };
    if (!ScreenToClient(rootHwnd, ref pt)) return false;
    IntPtr target = ChildWindowFromPointEx(rootHwnd, pt, 0x0001 | 0x0002);
    if (target == IntPtr.Zero) target = rootHwnd;
    POINT childPt = new POINT { X = screenX, Y = screenY };
    ScreenToClient(target, ref childPt);
    IntPtr lParam = (IntPtr)((childPt.Y << 16) | (childPt.X & 0xFFFF));
    uint down = button == "right" ? 0x0204u : 0x0201u;
    uint up   = button == "right" ? 0x0205u : 0x0202u;
    IntPtr wDown = button == "right" ? (IntPtr)0x0002 : (IntPtr)0x0001;
    PostMessage(target, down, wDown, lParam);
    System.Threading.Thread.Sleep(18);
    PostMessage(target, up, IntPtr.Zero, lParam);
    return true;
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
[BitterAppControlV6]::EnableDpiAwareness()

function Find-TargetWindow([string]$query) {
  $procs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
  if (-not $query -or $query.Trim().Length -eq 0) {
    $fg = [BitterAppControlV6]::GetForegroundWindow()
    $m = $procs | Where-Object { $_.MainWindowHandle -eq $fg } | Select-Object -First 1
    if ($m) { return $m }
    return ($procs | Select-Object -First 1)
  }
  $q = $query.Trim().ToLower()
  $exact = $procs | Where-Object { $_.ProcessName.ToLower() -eq $q } | Select-Object -First 1
  if ($exact) { return $exact }
  $sub = $procs | Where-Object { $_.ProcessName.ToLower().Contains($q) -or $_.MainWindowTitle.ToLower().Contains($q) } | Select-Object -First 1
  return $sub
}

function Map-KeyToVk([string]$k) {
  $lk = $k.Trim().ToLower()
  switch ($lk) {
    'enter' { return 0x0D }
    'return' { return 0x0D }
    'space' { return 0x20 }
    'tab' { return 0x09 }
    'esc' { return 0x1B }
    'escape' { return 0x1B }
    'backspace' { return 0x08 }
    'delete' { return 0x2E }
    'del' { return 0x2E }
    'up' { return 0x26 }
    'down' { return 0x28 }
    'left' { return 0x25 }
    'right' { return 0x27 }
    'home' { return 0x24 }
    'end' { return 0x23 }
    'pageup' { return 0x21 }
    'pagedown' { return 0x22 }
    'ctrl' { return 0x11 }
    'control' { return 0x11 }
    'alt' { return 0x12 }
    'shift' { return 0x10 }
    'win' { return 0x5B }
    'f1' { return 0x70 }
    'f2' { return 0x71 }
    'f3' { return 0x72 }
    'f4' { return 0x73 }
    'f5' { return 0x74 }
    'f6' { return 0x75 }
    'f7' { return 0x76 }
    'f8' { return 0x77 }
    'f9' { return 0x78 }
    'f10' { return 0x79 }
    'f11' { return 0x7A }
    'f12' { return 0x7B }
    'media_play_pause' { return 0xB3 }
    'media_next' { return 0xB0 }
    'media_prev' { return 0xB1 }
    'volume_mute' { return 0xAD }
    'volume_up' { return 0xAF }
    'volume_down' { return 0xAE }
    default {
      if ($lk.Length -eq 1) {
        $ch = [int][char]($lk.ToUpper()[0])
        if (($ch -ge 48 -and $ch -le 57) -or ($ch -ge 65 -and $ch -le 90)) {
          return $ch
        }
      }
      return 0
    }
  }
}

function Send-KeyCombo([string]$combo) {
  $parts = @($combo -split '\\+' | ForEach-Object { $_.Trim() } | Where-Object { $_.Length -gt 0 })
  if ($parts.Count -eq 0) { return $false }
  $vks = @()
  foreach ($p in $parts) {
    $vk = Map-KeyToVk $p
    if ($vk -eq 0) { return $false }
    $vks += [uint16]$vk
  }
  for ($i = 0; $i -lt $vks.Count; $i++) {
    [BitterAppControlV6]::SendVk($vks[$i], $false)
    Start-Sleep -Milliseconds 12
  }
  for ($i = $vks.Count - 1; $i -ge 0; $i--) {
    [BitterAppControlV6]::SendVk($vks[$i], $true)
    Start-Sleep -Milliseconds 10
  }
  return $true
}

function Invoke-UiaElement([IntPtr]$hwnd, [string]$searchName) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if (-not $root) { return $null }
  $q = $searchName.Trim().ToLower()
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $best = $null
  for ($i = 0; $i -lt $all.Count; $i++) {
    $el = $all.Item($i)
    if (-not $el) { continue }
    $nm = ""
    try { $nm = ($el.Current.Name + "").Trim() } catch {}
    if ($nm.Length -eq 0) { continue }
    $lnm = $nm.ToLower()
    if ($lnm -eq $q) { $best = $el; break }
    if (-not $best -and $lnm.Contains($q)) { $best = $el }
  }
  return $best
}

function With-HybridRestore([IntPtr]$targetHwnd, [scriptblock]$actionBlock) {
  $prevHwnd = [BitterAppControlV6]::GetForegroundWindow()
  $prevPt = New-Object BitterAppControlV6+POINT
  [void][BitterAppControlV6]::GetCursorPos([ref]$prevPt)
  $needRestore = ($prevHwnd -ne [IntPtr]::Zero -and $prevHwnd -ne $targetHwnd)
  $focused = [BitterAppControlV6]::ForceFocus($targetHwnd)
  if (-not $focused) {
    return @{ focused = $false; restored = $false }
  }
  try {
    Start-Sleep -Milliseconds 70
    & $actionBlock
    Start-Sleep -Milliseconds 60
  } finally {
    if ($needRestore) {
      [void][BitterAppControlV6]::SetCursorPos($prevPt.X, $prevPt.Y)
      [void][BitterAppControlV6]::ForceFocus($prevHwnd)
    }
  }
  return @{ focused = $true; restored = $needRestore }
}

function Handle-Inspect($req) {
  $targetApp = ($req.app + "").Trim()
  $searchQ = ($req.search + "").Trim().ToLower()
  $cap = if ($req.maxElements) { [Math]::Min(80, [Math]::Max(10, [int]$req.maxElements)) } else { 45 }

  $proc = Find-TargetWindow $targetApp
  if (-not $proc) {
    return @{ ok = $false; method = 'win32_uia_worker'; elements = @(); error = "No visible window found matching '$targetApp'." }
  }
  $hwnd = $proc.MainWindowHandle
  $rect = New-Object BitterAppControlV6+RECT
  [void][BitterAppControlV6]::GetWindowRect($hwnd, [ref]$rect)
  $rw = [Math]::Max(1, $rect.Right - $rect.Left)
  $rh = [Math]::Max(1, $rect.Bottom - $rect.Top)

  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if (-not $root) {
    return @{ ok = $false; method = 'win32_uia_worker'; app = $proc.ProcessName; title = $proc.MainWindowTitle; elements = @(); error = "Could not attach Windows UI Automation to window." }
  }

  $allowedTypes = @(
    [System.Windows.Automation.ControlType]::Button,
    [System.Windows.Automation.ControlType]::Hyperlink,
    [System.Windows.Automation.ControlType]::TabItem,
    [System.Windows.Automation.ControlType]::MenuItem,
    [System.Windows.Automation.ControlType]::Edit,
    [System.Windows.Automation.ControlType]::CheckBox,
    [System.Windows.Automation.ControlType]::RadioButton,
    [System.Windows.Automation.ControlType]::ComboBox,
    [System.Windows.Automation.ControlType]::Slider,
    [System.Windows.Automation.ControlType]::ListItem
  )
  $conds = @($allowedTypes | ForEach-Object { New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $_) })
  $orCond = New-Object System.Windows.Automation.OrCondition($conds)

  $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
  $items = New-Object System.Collections.Generic.List[object]
  $totalMatched = 0

  for ($i = 0; $i -lt $found.Count; $i++) {
    $el = $found.Item($i)
    if (-not $el) { continue }
    $name = ""
    try { $name = ($el.Current.Name + "").Trim() } catch {}
    if ($name.Length -eq 0) { continue }
    $ctype = ""
    try { $ctype = ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\\.', '') } catch {}
    if ($searchQ.Length -gt 0 -and -not $name.ToLower().Contains($searchQ) -and -not $ctype.ToLower().Contains($searchQ)) {
      continue
    }
    $br = $el.Current.BoundingRectangle
    if ([double]::IsInfinity($br.Left) -or [double]::IsNaN($br.Left) -or $br.Width -le 1 -or $br.Height -le 1) {
      continue
    }
    $totalMatched++
    if ($items.Count -ge $cap) { continue }
    $cx = [int]($br.Left + ($br.Width / 2) - $rect.Left)
    $cy = [int]($br.Top + ($br.Height / 2) - $rect.Top)
    $xp = [Math]::Round(($cx / $rw) * 100, 1)
    $yp = [Math]::Round(($cy / $rh) * 100, 1)
    $canInvoke = $false
    $canToggle = $false
    $canSetValue = $false
    try {
      $pats = $el.GetSupportedPatterns()
      foreach ($p in $pats) {
        if ($p.Id -eq [System.Windows.Automation.InvokePattern]::Pattern.Id) { $canInvoke = $true }
        if ($p.Id -eq [System.Windows.Automation.TogglePattern]::Pattern.Id) { $canToggle = $true }
        if ($p.Id -eq [System.Windows.Automation.ValuePattern]::Pattern.Id) { $canSetValue = $true }
      }
    } catch {}
    $items.Add(@{
      name = if ($name.Length -gt 90) { $name.Substring(0, 90) } else { $name }
      controlType = $ctype
      x = $cx
      y = $cy
      xPct = $xp
      yPct = $yp
      canInvoke = $canInvoke
      canToggle = $canToggle
      canSetValue = $canSetValue
    })
  }

  return @{
    ok = $true
    method = 'win32_uia_worker'
    app = $proc.ProcessName
    title = $proc.MainWindowTitle
    windowRect = @{ left = $rect.Left; top = $rect.Top; width = $rw; height = $rh }
    totalMatched = $totalMatched
    elements = $items.ToArray()
  }
}

function Resolve-CoordBounds($x, $y, $xPct, $yPct, $left, $top, $w, $h, [bool]$absoluteScreen) {
  $safeW = [Math]::Max(1, [int]$w)
  $safeH = [Math]::Max(1, [int]$h)
  $minX = [int]$left
  $maxX = $minX + $safeW - 1
  $minY = [int]$top
  $maxY = $minY + $safeH - 1
  if ($null -ne $xPct) {
    $px = [Math]::Max(0.0, [Math]::Min(100.0, [double]$xPct))
    $rx = $minX + ($safeW * $px) / 100.0
  } elseif ($null -ne $x) {
    $rx = if ($absoluteScreen) { [double]$x } else { $minX + [double]$x }
  } else {
    $rx = $minX + ($safeW / 2.0)
  }
  if ($null -ne $yPct) {
    $py = [Math]::Max(0.0, [Math]::Min(100.0, [double]$yPct))
    $ry = $minY + ($safeH * $py) / 100.0
  } elseif ($null -ne $y) {
    $ry = if ($absoluteScreen) { [double]$y } else { $minY + [double]$y }
  } else {
    $ry = $minY + ($safeH / 2.0)
  }
  $cx = [int][Math]::Round([Math]::Max($minX, [Math]::Min($maxX, $rx)))
  $cy = [int][Math]::Round([Math]::Max($minY, [Math]::Min($maxY, $ry)))
  return @{ x = $cx; y = $cy }
}

function Test-FatalForegroundWindow {
  $fg = [BitterAppControlV6]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return @{ blocked = $false } }
  $title = ([BitterAppControlV6]::GetForegroundTitle() + "").Trim()
  $procName = ""
  try {
    [uint32]$fgPid = 0
    [void][BitterAppControlV6]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    if ($fgPid -gt 0) {
      $fp = Get-Process -Id $fgPid -ErrorAction SilentlyContinue
      if ($fp) { $procName = ($fp.ProcessName + "").Trim() }
    }
  } catch {}
  if ($procName -match '^(consent|credentialuibroker|secinit|smartscreen|diskpart|regedit|bcdedit)$') {
    return @{ blocked = $true; reason = "Blocked: cannot automate elevated or protected OS process '$procName'." }
  }
  if ($title -match '(?i)\\b(user account control|windows security|keamanan windows|bitlocker|format disk|registry editor)\\b') {
    return @{ blocked = $true; reason = "Blocked: cannot automate elevated OS security dialog '$title'." }
  }
  return @{ blocked = $false; app = $procName; title = $title }
}

function Get-ActiveWindowMeta {
  $fg = [BitterAppControlV6]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return $null }
  $fgTitle = ([BitterAppControlV6]::GetForegroundTitle() + "").Trim()
  $fgApp = ""
  try {
    [uint32]$fgPid = 0
    [void][BitterAppControlV6]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    if ($fgPid -gt 0) {
      $fp = Get-Process -Id $fgPid -ErrorAction SilentlyContinue
      if ($fp) { $fgApp = ($fp.ProcessName + "").Trim() }
    }
    $wr = New-Object BitterAppControlV6+RECT
    if ([BitterAppControlV6]::GetWindowRect($fg, [ref]$wr)) {
      return @{
        app = $fgApp
        title = $fgTitle
        left = $wr.Left
        top = $wr.Top
        width = [Math]::Max(1, $wr.Right - $wr.Left)
        height = [Math]::Max(1, $wr.Bottom - $wr.Top)
      }
    }
  } catch {}
  if ($fgApp -or $fgTitle) {
    return @{ app = $fgApp; title = $fgTitle; left = 0; top = 0; width = 0; height = 0 }
  }
  return $null
}

function Get-MouseBounds($req) {
  $appQ = ($req.app + "").Trim()
  if (-not $req.screen -and $appQ.Length -gt 0) {
    $proc = Find-TargetWindow $appQ
    if (-not $proc) {
      return @{ ok = $false; error = "No open window found matching '$appQ'." }
    }
    $hwnd = $proc.MainWindowHandle
    [void][BitterAppControlV6]::ForceFocus($hwnd)
    Start-Sleep -Milliseconds 60
    $r = New-Object BitterAppControlV6+RECT
    [void][BitterAppControlV6]::GetWindowRect($hwnd, [ref]$r)
    $w = [Math]::Max(1, $r.Right - $r.Left)
    $h = [Math]::Max(1, $r.Bottom - $r.Top)
    return @{ ok = $true; absolute = $false; left = $r.Left; top = $r.Top; width = $w; height = $h; label = "$($proc.ProcessName) ($($proc.MainWindowTitle))"; app = $proc.ProcessName; title = $proc.MainWindowTitle }
  }
  $vr = [BitterAppControlV6]::GetVirtualScreenRect()
  $vw = [Math]::Max(1, $vr.Right - $vr.Left)
  $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
  return @{ ok = $true; absolute = $true; left = $vr.Left; top = $vr.Top; width = $vw; height = $vh; label = "Desktop screen ($vw x $vh)"; app = "Desktop"; title = "Virtual Screen" }
}

function Handle-Control($req) {
  # 0a. CURSOR POSITION & SCREEN TELEMETRY
  if ($req.action -eq 'mouse_position') {
    $curPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$curPt)
    $vr = [BitterAppControlV6]::GetVirtualScreenRect()
    $pw = [BitterAppControlV6]::GetPrimaryScreenSize()
    $vw = [Math]::Max(1, $vr.Right - $vr.Left)
    $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
    $fgRectObj = Get-ActiveWindowMeta
    $fgApp = if ($fgRectObj) { $fgRectObj.app } else { "" }
    return @{
      ok = $true
      method = 'win32_mouse_position'
      cursor = @{ x = $curPt.X; y = $curPt.Y }
      screenBounds = @{ left = $vr.Left; top = $vr.Top; width = $vw; height = $vh; primaryWidth = $pw.X; primaryHeight = $pw.Y }
      activeWindow = $fgRectObj
      detail = "Cursor at ($($curPt.X), $($curPt.Y)); primary $($pw.X)x$($pw.Y); virtual $($vw)x$($vh); active=$fgApp"
    }
  }

  # 0b. SMOOTH MOUSE MOVE / HOVER
  if ($req.action -eq 'mouse_move') {
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_smooth_mouse_move'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $targetPt = Resolve-CoordBounds $req.x $req.y $req.xPct $req.yPct $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    $dur = if ($req.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$req.durationMs)) } else { 180 }
    $ksRes = [BitterAppControlV6]::SmoothMoveMouse($targetPt.x, $targetPt.y, $dur)
    $endPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
    if ($ksRes -ne 'ok') {
      return @{
        ok = $false
        method = 'win32_smooth_mouse_move'
        app = $bounds.app
        abortedByKillSwitch = $true
        killSwitchReason = $ksRes
        cursor = @{ x = $endPt.X; y = $endPt.Y }
        error = "Kill-Switch triggered ($ksRes): AI mouse control halted immediately."
      }
    }
    return @{
      ok = $true
      method = 'win32_smooth_mouse_move'
      app = $bounds.app
      title = $bounds.title
      cursor = @{ x = $endPt.X; y = $endPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Smoothly moved cursor to ($($endPt.X), $($endPt.Y)) in $($bounds.label)"
    }
  }

  # 0c. SMOOTH MOUSE CLICK (left / right / double / triple / middle)
  if ($req.action -eq 'mouse_click') {
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_smooth_mouse_click'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    if ($null -eq $req.x -and $null -eq $req.y -and $null -eq $req.xPct -and $null -eq $req.yPct) {
      $curNow = New-Object BitterAppControlV6+POINT
      [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
      $targetPt = @{ x = $curNow.X; y = $curNow.Y }
    } else {
      $targetPt = Resolve-CoordBounds $req.x $req.y $req.xPct $req.yPct $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    }
    $btn = if ($req.button) { ($req.button + "").ToLower() } else { 'left' }
    $dur = if ($req.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$req.durationMs)) } else { 160 }
    $ksRes = [BitterAppControlV6]::SendMouseClickSmooth($targetPt.x, $targetPt.y, $btn, $dur)
    $endPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
    if ($ksRes -ne 'ok') {
      return @{
        ok = $false
        method = 'win32_smooth_mouse_click'
        app = $bounds.app
        abortedByKillSwitch = $true
        killSwitchReason = $ksRes
        cursor = @{ x = $endPt.X; y = $endPt.Y }
        error = "Kill-Switch triggered ($ksRes): AI mouse click halted before execution."
      }
    }
    return @{
      ok = $true
      method = 'win32_smooth_mouse_click'
      app = $bounds.app
      title = $bounds.title
      cursor = @{ x = $endPt.X; y = $endPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Performed $btn click at ($($endPt.X), $($endPt.Y)) in $($bounds.label)"
    }
  }

  # 0d. SMOOTH DRAG-AND-DROP
  if ($req.action -eq 'mouse_drag') {
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_smooth_mouse_drag'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $fromPt = Resolve-CoordBounds $req.fromX $req.fromY $req.fromXPct $req.fromYPct $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    $toXVal = if ($null -ne $req.toX) { $req.toX } else { $req.x }
    $toYVal = if ($null -ne $req.toY) { $req.toY } else { $req.y }
    $toXPctVal = if ($null -ne $req.toXPct) { $req.toXPct } else { $req.xPct }
    $toYPctVal = if ($null -ne $req.toYPct) { $req.toYPct } else { $req.yPct }
    $toPt = Resolve-CoordBounds $toXVal $toYVal $toXPctVal $toYPctVal $bounds.left $bounds.top $bounds.width $bounds.height ([bool]$bounds.absolute)
    $btn = if ($req.button) { ($req.button + "").ToLower() } else { 'left' }
    $dur = if ($req.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$req.durationMs)) } else { 320 }
    $ksRes = [BitterAppControlV6]::SmoothDragMouse($fromPt.x, $fromPt.y, $toPt.x, $toPt.y, $btn, $dur)
    $endPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
    if ($ksRes -ne 'ok') {
      return @{
        ok = $false
        method = 'win32_smooth_mouse_drag'
        app = $bounds.app
        abortedByKillSwitch = $true
        killSwitchReason = $ksRes
        cursor = @{ x = $endPt.X; y = $endPt.Y }
        error = "Kill-Switch triggered ($ksRes): mouse button safely released and drag aborted."
      }
    }
    return @{
      ok = $true
      method = 'win32_smooth_mouse_drag'
      app = $bounds.app
      title = $bounds.title
      cursor = @{ x = $endPt.X; y = $endPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Dragged ($btn) smoothly from ($($fromPt.x), $($fromPt.y)) to ($($toPt.x), $($toPt.y)) in $($bounds.label)"
    }
  }

  # 0e. FULL-SCREEN SCROLL WHEN TARGET APP IS NOT SPECIFIED (OR screen=true)
  if ($req.action -eq 'scroll' -and ($req.screen -or -not ($req.app + "").Trim())) {
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'win32_desktop_scroll'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $dirStr = if ($req.direction) { ($req.direction + "").ToLower() } else { 'down' }
    $horiz = ($dirStr -eq 'left' -or $dirStr -eq 'right')
    $sign = if ($horiz) { if ($dirStr -eq 'right') { 1 } else { -1 } } else { if ($dirStr -eq 'up') { 1 } else { -1 } }
    $amt = if ($req.amount) { [Math]::Min(12, [Math]::Max(1, [int]$req.amount)) } else { 3 }
    $delta = $sign * $amt * 120
    if ($null -ne $req.x -or $null -ne $req.y -or $null -ne $req.xPct -or $null -ne $req.yPct) {
      $vr = [BitterAppControlV6]::GetVirtualScreenRect()
      $vw = [Math]::Max(1, $vr.Right - $vr.Left)
      $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
      $targetPt = Resolve-CoordBounds $req.x $req.y $req.xPct $req.yPct $vr.Left $vr.Top $vw $vh $true
      $sx = $targetPt.x; $sy = $targetPt.y
    } else {
      $curNow = New-Object BitterAppControlV6+POINT
      [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
      $sx = $curNow.X; $sy = $curNow.Y
    }
    $ksRes = [BitterAppControlV6]::SendMouseWheelSmooth($sx, $sy, $delta, $horiz, 160)
    if ($ksRes -ne 'ok') {
      return @{ ok = $false; method = 'win32_desktop_scroll'; abortedByKillSwitch = $true; killSwitchReason = $ksRes; error = "Kill-Switch triggered ($ksRes): scroll halted." }
    }
    return @{ ok = $true; method = 'win32_desktop_scroll'; cursor = @{ x = $sx; y = $sy }; activeWindow = (Get-ActiveWindowMeta); detail = "Scrolled $dirStr ($amt ticks) at ($sx, $sy)" }
  }

  # 0f. ATOMIC MOUSE SEQUENCE (Bitter Device multi-step mouse workflow)
  if ($req.action -eq 'mouse_sequence') {
    $stepsRaw = @($req.mouseSteps)
    if ($stepsRaw.Count -eq 0) {
      return @{ ok = $false; method = 'win32_mouse_sequence'; error = 'mouseSteps array is required and cannot be empty.' }
    }
    $maxSteps = [Math]::Min(12, $stepsRaw.Count)
    $bounds = Get-MouseBounds $req
    if (-not $bounds.ok) { return $bounds }
    $done = 0
    for ($i = 0; $i -lt $maxSteps; $i++) {
      $fgCheck = Test-FatalForegroundWindow
      if ($fgCheck.blocked) {
        return @{
          ok = $false
          method = 'win32_mouse_sequence'
          blockedFatalWindow = $true
          completedSteps = $done
          totalSteps = $maxSteps
          activeWindow = (Get-ActiveWindowMeta)
          error = $fgCheck.reason
        }
      }
      $step = $stepsRaw[$i]
      $sa = if ($step.action) { ($step.action + "").ToLower() } else { '' }
      $stepBounds = $bounds
      if ($step.screen) {
        $vr = [BitterAppControlV6]::GetVirtualScreenRect()
        $vw = [Math]::Max(1, $vr.Right - $vr.Left)
        $vh = [Math]::Max(1, $vr.Bottom - $vr.Top)
        $stepBounds = @{ ok = $true; absolute = $true; left = $vr.Left; top = $vr.Top; width = $vw; height = $vh; label = $bounds.label; app = $bounds.app; title = $bounds.title }
      }
      $ksRes = 'ok'
      if ($sa -eq 'move') {
        $pt = Resolve-CoordBounds $step.x $step.y $step.xPct $step.yPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        $dur = if ($step.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$step.durationMs)) } else { 200 }
        $ksRes = [BitterAppControlV6]::SmoothMoveMouse($pt.x, $pt.y, $dur)
      } elseif ($sa -eq 'click') {
        if ($null -eq $step.x -and $null -eq $step.y -and $null -eq $step.xPct -and $null -eq $step.yPct) {
          $curNow = New-Object BitterAppControlV6+POINT
          [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
          $pt = @{ x = $curNow.X; y = $curNow.Y }
        } else {
          $pt = Resolve-CoordBounds $step.x $step.y $step.xPct $step.yPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        }
        $btn = if ($step.button) { ($step.button + "").ToLower() } else { 'left' }
        $dur = if ($step.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$step.durationMs)) } else { 180 }
        $ksRes = [BitterAppControlV6]::SendMouseClickSmooth($pt.x, $pt.y, $btn, $dur)
      } elseif ($sa -eq 'drag') {
        $fromPt = Resolve-CoordBounds $step.fromX $step.fromY $step.fromXPct $step.fromYPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        $toXVal = if ($null -ne $step.toX) { $step.toX } else { $step.x }
        $toYVal = if ($null -ne $step.toY) { $step.toY } else { $step.y }
        $toXPctVal = if ($null -ne $step.toXPct) { $step.toXPct } else { $step.xPct }
        $toYPctVal = if ($null -ne $step.toYPct) { $step.toYPct } else { $step.yPct }
        $toPt = Resolve-CoordBounds $toXVal $toYVal $toXPctVal $toYPctVal $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
        $btn = if ($step.button) { ($step.button + "").ToLower() } else { 'left' }
        $dur = if ($step.durationMs) { [Math]::Max(80, [Math]::Min(1500, [int]$step.durationMs)) } else { 280 }
        $ksRes = [BitterAppControlV6]::SmoothDragMouse($fromPt.x, $fromPt.y, $toPt.x, $toPt.y, $btn, $dur)
      } elseif ($sa -eq 'scroll') {
        $dirStr = if ($step.direction) { ($step.direction + "").ToLower() } else { 'down' }
        $horiz = ($dirStr -eq 'left' -or $dirStr -eq 'right')
        $sign = if ($horiz) { if ($dirStr -eq 'right') { 1 } else { -1 } } else { if ($dirStr -eq 'up') { 1 } else { -1 } }
        $amt = if ($step.scrollAmount) { [Math]::Min(12, [Math]::Max(1, [int]$step.scrollAmount)) } else { 3 }
        $delta = $sign * $amt * 120
        if ($null -ne $step.x -or $null -ne $step.y -or $null -ne $step.xPct -or $null -ne $step.yPct) {
          $pt = Resolve-CoordBounds $step.x $step.y $step.xPct $step.yPct $stepBounds.left $stepBounds.top $stepBounds.width $stepBounds.height ([bool]$stepBounds.absolute)
          $sx = $pt.x; $sy = $pt.y
        } else {
          $curNow = New-Object BitterAppControlV6+POINT
          [void][BitterAppControlV6]::GetCursorPos([ref]$curNow)
          $sx = $curNow.X; $sy = $curNow.Y
        }
        $ksRes = [BitterAppControlV6]::SendMouseWheelSmooth($sx, $sy, $delta, $horiz, 150)
      } elseif ($sa -eq 'wait') {
        $waitTotal = if ($step.waitMs) { [Math]::Max(30, [Math]::Min(2000, [int]$step.waitMs)) } else { 150 }
        $curW = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$curW)
        $elapsedW = 0
        while ($elapsedW -lt $waitTotal) {
          Start-Sleep -Milliseconds 40
          $elapsedW += 40
          $ksCheck = [BitterAppControlV6]::CheckKillSwitch($curW.X, $curW.Y, $true)
          if ($ksCheck -ne 'ok') {
            $ksRes = $ksCheck
            break
          }
        }
      } elseif ($sa -eq 'type') {
        $stepTxt = ($step.text + "")
        if ([bool]$step.clearFirst) {
          [void](Send-KeyCombo 'ctrl+a')
          Start-Sleep -Milliseconds 30
          [BitterAppControlV6]::SendVkTap(0x08)
          Start-Sleep -Milliseconds 30
        }
        [BitterAppControlV6]::SendUnicodeText($stepTxt)
        if ([bool]$step.pressEnter) {
          Start-Sleep -Milliseconds 40
          [BitterAppControlV6]::SendVkTap(0x0D)
        }
        $curT = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$curT)
        $ksRes = [BitterAppControlV6]::CheckKillSwitch($curT.X, $curT.Y, $false)
      } elseif ($sa -eq 'press_key') {
        $stepKeys = ($step.keys + "").Trim()
        if ($stepKeys.Length -gt 0) {
          [void](Send-KeyCombo $stepKeys)
        }
        $curK = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$curK)
        $ksRes = [BitterAppControlV6]::CheckKillSwitch($curK.X, $curK.Y, $false)
      } else {
        return @{
          ok = $false
          method = 'win32_mouse_sequence'
          completedSteps = $done
          totalSteps = $maxSteps
          error = "Unsupported mouse_sequence step action '$sa' at step $($i + 1)."
        }
      }
      if ($ksRes -ne 'ok') {
        $endPt = New-Object BitterAppControlV6+POINT
        [void][BitterAppControlV6]::GetCursorPos([ref]$endPt)
        return @{
          ok = $false
          method = 'win32_mouse_sequence'
          app = $bounds.app
          abortedByKillSwitch = $true
          killSwitchReason = $ksRes
          completedSteps = $done
          totalSteps = $maxSteps
          cursor = @{ x = $endPt.X; y = $endPt.Y }
          activeWindow = (Get-ActiveWindowMeta)
          error = "Kill-Switch triggered ($ksRes) at step $($done + 1)/$($maxSteps): sequence halted safely."
        }
      }
      $done++
    }
    $finalPt = New-Object BitterAppControlV6+POINT
    [void][BitterAppControlV6]::GetCursorPos([ref]$finalPt)
    return @{
      ok = $true
      method = 'win32_mouse_sequence'
      app = $bounds.app
      title = $bounds.title
      completedSteps = $done
      totalSteps = $maxSteps
      cursor = @{ x = $finalPt.X; y = $finalPt.Y }
      activeWindow = (Get-ActiveWindowMeta)
      detail = "Executed $done/$maxSteps atomic mouse sequence steps in $($bounds.label)"
    }
  }

  # 0. LIST RUNNING & INSTALLED APPS
  if ($req.action -eq 'list_apps') {
    $q = (($req.search + "") + ($req.app + "")).Trim().ToLower()
    $running = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 } | ForEach-Object {
      @{ app = $_.ProcessName; title = $_.MainWindowTitle }
    })
    if ($q.Length -gt 0) {
      $running = @($running | Where-Object { $_.app.ToLower().Contains($q) -or $_.title.ToLower().Contains($q) })
    }
    $installed = @()
    try {
      $startApps = @(Get-StartApps | Where-Object { $_.Name -and $_.AppID })
      if ($q.Length -gt 0) {
        $startApps = @($startApps | Where-Object { $_.Name.ToLower().Contains($q) -or $_.AppID.ToLower().Contains($q) })
      }
      $installed = @($startApps | Sort-Object Name | Select-Object -First 60 | ForEach-Object {
        @{ name = $_.Name; appId = $_.AppID }
      })
    } catch {}
    return @{
      ok = $true
      method = 'windows_start_apps'
      detail = "Found $($running.Count) running windows and $($installed.Count) installed apps"
      runningApps = @($running | Select-Object -First 25)
      installedApps = $installed
    }
  }

  # 1. LAUNCH ANY APP / URL / FILE
  if ($req.action -eq 'launch') {
    $tgt = ($req.target + "").Trim()
    if (-not $tgt) { $tgt = ($req.app + "").Trim() }
    if (-not $tgt) {
      return @{ ok = $false; error = "target is required for launch action." }
    }

    if ($tgt -match '^[a-zA-Z][a-zA-Z0-9+.-]*://' -or (Test-Path -LiteralPath $tgt)) {
      try {
        Start-Process $tgt | Out-Null
        return @{ ok = $true; method = 'shell_launch'; detail = "Launched $tgt" }
      } catch {
        return @{ ok = $false; error = "Failed to launch '$tgt': $($_.Exception.Message)" }
      }
    }

    $ql = $tgt.ToLower()
    $qlNoExe = $ql -replace '\\.exe$', ''
    $qlClean = ($qlNoExe -replace '(playerbeta|player|beta|desktop|client)$', '').Trim()

    # Fast check: if target app window is ALREADY open, focus it immediately instead of scanning StartApps!
    $runningMatch = Find-TargetWindow $qlNoExe
    if (-not $runningMatch -and $qlClean.Length -ge 3 -and $qlClean -ne $qlNoExe) {
      $runningMatch = Find-TargetWindow $qlClean
    }
    if ($runningMatch) {
      [void][BitterAppControlV6]::ForceFocus($runningMatch.MainWindowHandle)
      Start-Sleep -Milliseconds 80
      return @{
        ok = $true
        method = 'already_running_focus'
        alreadyRunning = $true
        app = $runningMatch.ProcessName
        title = $runningMatch.MainWindowTitle
        activeWindow = (Get-ActiveWindowMeta)
        detail = "App '$($runningMatch.ProcessName)' is already open and focused — ready for capture_screenshot or mouse_click."
      }
    }

    try {
      $allStart = @(Get-StartApps | Where-Object { $_.Name -and $_.AppID })
      $exactStart = $allStart | Where-Object { $_.Name.ToLower() -eq $qlNoExe } | Select-Object -First 1
      if (-not $exactStart) {
        $exactStart = $allStart | Where-Object { $_.Name.ToLower().StartsWith($qlNoExe) } | Select-Object -First 1
      }
      if (-not $exactStart) {
        $exactStart = $allStart | Where-Object { $_.Name.ToLower().Contains($qlNoExe) -or $_.AppID.ToLower().Contains($qlNoExe) } | Select-Object -First 1
      }
      if (-not $exactStart -and $qlClean.Length -ge 3 -and $qlClean -ne $qlNoExe) {
        $exactStart = $allStart | Where-Object { $_.Name.ToLower().Contains($qlClean) -or $_.AppID.ToLower().Contains($qlClean) } | Select-Object -First 1
      }
      if ($exactStart) {
        Start-Process "explorer.exe" -ArgumentList "shell:AppsFolder\\$($exactStart.AppID)" | Out-Null
        return @{ ok = $true; method = 'start_apps_folder'; app = $exactStart.Name; detail = "Launched installed app '$($exactStart.Name)' via Windows AppsFolder" }
      }
    } catch {}

    try {
      $exeName = if ($ql.EndsWith('.exe')) { $tgt } else { "$tgt.exe" }
      foreach ($regBase in @(
        "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$exeName",
        "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$exeName"
      )) {
        if (Test-Path $regBase) {
          $regExe = (Get-ItemProperty -Path $regBase -ErrorAction SilentlyContinue).'(default)'
          if ($regExe -and (Test-Path -LiteralPath $regExe)) {
            Start-Process -FilePath $regExe | Out-Null
            return @{ ok = $true; method = 'registry_app_path'; app = $exeName; detail = "Launched $exeName from Windows App Paths" }
          }
        }
      }
    } catch {}

    try {
      $menuDirs = @(
        "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
        "$env:AppData\\Microsoft\\Windows\\Start Menu\\Programs"
      )
      foreach ($dir in $menuDirs) {
        if (-not (Test-Path $dir)) { continue }
        $lnk = Get-ChildItem -Path $dir -Filter "*.lnk" -Recurse -ErrorAction SilentlyContinue | Where-Object {
          $_.BaseName.ToLower().Contains($qlNoExe)
        } | Select-Object -First 1
        if ($lnk) {
          Start-Process -FilePath $lnk.FullName | Out-Null
          return @{ ok = $true; method = 'start_menu_shortcut'; app = $lnk.BaseName; detail = "Launched shortcut '$($lnk.BaseName)'" }
        }
      }
    } catch {}

    try {
      Start-Process $tgt | Out-Null
      return @{ ok = $true; method = 'shell_launch'; detail = "Launched $tgt" }
    } catch {
      return @{ ok = $false; error = "Could not find or launch '$tgt'. Call control_app(action='list_apps') to see installed apps on this PC." }
    }
  }

  # 2. MEDIA CONTROL
  if ($req.action -eq 'media') {
    $mAct = ($req.mediaAction + "").ToLower()
    if (-not $mAct) { $mAct = 'play_pause' }
    $appQ = ($req.app + "").Trim()

    if ($mAct -eq 'mute' -or $mAct -eq 'volume_up' -or $mAct -eq 'volume_down') {
      $vk = if ($mAct -eq 'mute') { 0xAD } elseif ($mAct -eq 'volume_up') { 0xAF } else { 0xAE }
      [BitterAppControlV6]::SendVkTap([uint16]$vk)
      return @{ ok = $true; method = 'background_media_vk'; detail = "Sent global media key: $mAct"; restoredPreviousWindow = $false }
    }

    if ($appQ.Length -gt 0) {
      $proc = Find-TargetWindow $appQ
      if ($proc) {
        $thwnd = $proc.MainWindowHandle
        $isYouTube = $proc.MainWindowTitle.ToLower().Contains('youtube')
        $btnKeywords = if ($mAct -eq 'next') { @('next (shift+n)', 'next') } elseif ($mAct -eq 'previous') { @('previous') } else { @('play (k)', 'pause (k)', 'play', 'pause') }
        foreach ($kw in $btnKeywords) {
          $el = Invoke-UiaElement $thwnd $kw
          if ($el) {
            $invPat = $null
            if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invPat)) {
              $invPat.Invoke()
              return @{ ok = $true; method = 'background_uia_invoke'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Background-invoked '$($el.Current.Name)' via UI Automation"; restoredPreviousWindow = $false }
            }
          }
        }
        if ($isYouTube) {
          $ytKey = if ($mAct -eq 'next') { 'shift+n' } elseif ($mAct -eq 'previous') { 'shift+p' } else { 'k' }
          $resFocus = With-HybridRestore $thwnd { [void](Send-KeyCombo $ytKey) }
          if (-not $resFocus.focused) {
            return @{ ok = $false; method = 'hybrid_background_shortcut'; app = $proc.ProcessName; error = "Windows blocked focus transfer to $($proc.ProcessName). Enable Brave Background Control (CDP) in Settings -> Monitor for 100% true-background video control." }
          }
          return @{ ok = $true; method = 'hybrid_background_shortcut'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Triggered YouTube $mAct ('$ytKey') in $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
        }
      }
    }

    $vkCode = if ($mAct -eq 'next') { 0xB0 } elseif ($mAct -eq 'previous') { 0xB1 } else { 0xB3 }
    [BitterAppControlV6]::SendVkTap([uint16]$vkCode)
    return @{ ok = $true; method = 'background_media_vk'; app = $appQ; detail = "Sent background Windows media control ($mAct)"; restoredPreviousWindow = $false }
  }

  # 2b. VERIFIED CLOSE HANDLER (works for tray / frameless / multi-process apps like Real, Discord, Spotify)
  if ($req.action -eq 'window' -and ($req.windowAction + "").ToLower() -eq 'close') {
    $qClose = ($req.app + "").Trim().ToLower()
    if (-not $qClose) {
      return @{ ok = $false; error = "app name is required to close an application." }
    }
    $allProcs = @(Get-Process -ErrorAction SilentlyContinue)
    $matched = @($allProcs | Where-Object { $_.ProcessName.ToLower() -eq $qClose })
    if ($matched.Count -eq 0) {
      $matched = @($allProcs | Where-Object {
        $_.ProcessName.ToLower().Contains($qClose) -or ($_.MainWindowTitle -and $_.MainWindowTitle.ToLower().Contains($qClose))
      })
    }
    if ($matched.Count -eq 0) {
      return @{ ok = $false; method = 'win32_verified_close'; error = "No running process found matching '$($req.app)'." }
    }
    $targetIds = @($matched | Select-Object -ExpandProperty Id)
    $primaryName = $matched[0].ProcessName
    foreach ($p in $matched) {
      if ($p.MainWindowHandle -ne 0) {
        try { [void]$p.CloseMainWindow() } catch {}
        try { [void][BitterAppControlV6]::PostMessage($p.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) } catch {}
      }
    }
    for ($i = 0; $i -lt 6; $i++) {
      Start-Sleep -Milliseconds 150
      $still = @(Get-Process -Id $targetIds -ErrorAction SilentlyContinue)
      if ($still.Count -eq 0) { break }
    }
    $remaining = @(Get-Process -Id $targetIds -ErrorAction SilentlyContinue)
    if ($remaining.Count -gt 0) {
      foreach ($rp in $remaining) {
        try { Stop-Process -Id $rp.Id -Force -ErrorAction SilentlyContinue } catch {}
      }
      Start-Sleep -Milliseconds 300
    }
    $afterCheck = @(Get-Process -Id $targetIds -ErrorAction SilentlyContinue)
    $closedOk = ($afterCheck.Count -eq 0)
    return @{
      ok = $closedOk
      method = 'win32_verified_close'
      app = $primaryName
      verifiedChanged = $closedOk
      detail = if ($closedOk) {
        "Verified closed $primaryName ($($targetIds.Count) process(es) terminated)"
      } else {
        "Attempted to close $primaryName, but $($afterCheck.Count) process(es) are still running (may require Administrator elevation)."
      }
      error = if ($closedOk) { $null } else { "$primaryName is still running after close attempt (likely elevated/protected)." }
    }
  }

  # All remaining actions target a visible window
  $proc = Find-TargetWindow ($req.app + "")
  if (-not $proc) {
    return @{ ok = $false; error = "No open window found matching '$($req.app)'." }
  }
  $hwnd = $proc.MainWindowHandle
  $rect = New-Object BitterAppControlV6+RECT
  [void][BitterAppControlV6]::GetWindowRect($hwnd, [ref]$rect)
  $rw = [Math]::Max(1, $rect.Right - $rect.Left)
  $rh = [Math]::Max(1, $rect.Bottom - $rect.Top)
  $isChromium = @('brave', 'chrome', 'msedge', 'opera', 'vivaldi', 'electron', 'discord', 'code', 'spotify') -contains $proc.ProcessName.ToLower()

  # 3a. ATOMIC NAVIGATE URL (Native Fallback when CDP is OFF)
  if ($req.action -eq 'navigate_url') {
    $rawUrl = ($req.url + "").Trim()
    if (-not $rawUrl) { $rawUrl = ($req.target + "").Trim() }
    if (-not $rawUrl) {
      return @{ ok = $false; error = "url is required for navigate_url." }
    }
    if ($rawUrl -notmatch '^https?://') {
      $rawUrl = "https://$rawUrl"
    }
    $titleBefore = $proc.MainWindowTitle
    $oldClip = ""
    $hadClip = $false
    try {
      if ([System.Windows.Forms.Clipboard]::ContainsText()) {
        $oldClip = [System.Windows.Forms.Clipboard]::GetText()
        $hadClip = $true
      }
    } catch {}

    $resFocus = With-HybridRestore $hwnd {
      try { [System.Windows.Forms.Clipboard]::SetText($rawUrl) } catch {}
      Start-Sleep -Milliseconds 35
      if ($req.openNewTab) {
        [void](Send-KeyCombo 'ctrl+t')
        Start-Sleep -Milliseconds 130
      } else {
        [void](Send-KeyCombo 'ctrl+l')
        Start-Sleep -Milliseconds 100
      }
      [void](Send-KeyCombo 'ctrl+v')
      Start-Sleep -Milliseconds 70
      [BitterAppControlV6]::SendVkTap(0x0D)
      Start-Sleep -Milliseconds 100
    }

    try {
      if ($hadClip) { [System.Windows.Forms.Clipboard]::SetText($oldClip) }
    } catch {}

    if (-not $resFocus.focused) {
      return @{
        ok = $false
        method = 'native_atomic_navigate'
        app = $proc.ProcessName
        titleBefore = $titleBefore
        verifiedChanged = $false
        error = "Windows blocked foreground focus transfer to $($proc.ProcessName). Enable Brave Background Control (CDP port 9222) in Settings -> Monitor for 100% true-background browser control."
      }
    }

    $titleAfter = $titleBefore
    for ($w = 0; $w -lt 8; $w++) {
      Start-Sleep -Milliseconds 200
      try {
        $fresh = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
        if ($fresh -and $fresh.MainWindowTitle -and $fresh.MainWindowTitle -ne $titleBefore) {
          $titleAfter = $fresh.MainWindowTitle
          break
        }
      } catch {}
    }
    $changed = ($titleAfter -ne $titleBefore)
    return @{
      ok = $changed
      method = 'native_atomic_navigate'
      app = $proc.ProcessName
      url = $rawUrl
      titleBefore = $titleBefore
      titleAfter = $titleAfter
      verifiedChanged = $changed
      restoredPreviousWindow = $resFocus.restored
      detail = if ($changed) {
        "Navigated $($proc.ProcessName) to $rawUrl (title changed: '$titleAfter') and restored your active window"
      } else {
        "Sent navigation to $rawUrl, but $($proc.ProcessName) window title did NOT change (still '$titleAfter'). Enable Brave Background Control (CDP) in Settings -> Monitor for 100% reliable background navigation."
      }
      error = if ($changed) { $null } else { "Window title did not change after navigation (still '$titleAfter')." }
    }
  }

  # 3. WINDOW MANAGEMENT
  if ($req.action -eq 'window') {
    $wAct = ($req.windowAction + "").ToLower()
    if ($wAct -eq 'minimize') { [void][BitterAppControlV6]::ShowWindow($hwnd, 6) }
    elseif ($wAct -eq 'maximize') { [void][BitterAppControlV6]::ShowWindow($hwnd, 3) }
    elseif ($wAct -eq 'restore') { [void][BitterAppControlV6]::ShowWindow($hwnd, 9) }
    else { [void][BitterAppControlV6]::ForceFocus($hwnd) }
    return @{ ok = $true; method = 'win32_window'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Window action '$wAct' executed" }
  }

  # 4. CLICK UI ELEMENT BY NAME
  if ($req.action -eq 'click_element') {
    $targetElName = ($req.elementName + "").Trim()
    if (-not $targetElName) {
      return @{ ok = $false; error = "elementName is required for click_element." }
    }
    $el = Invoke-UiaElement $hwnd $targetElName
    if (-not $el) {
      return @{ ok = $false; app = $proc.ProcessName; title = $proc.MainWindowTitle; error = "UI element '$targetElName' not found in $($proc.ProcessName). Call inspect_app_ui first to see available element names or use click_xy." }
    }
    $foundName = ($el.Current.Name + "").Trim()
    $invPat = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invPat)) {
      $invPat.Invoke()
      return @{ ok = $true; method = 'background_uia_invoke'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Clicked '$foundName' purely in background via UI Automation"; restoredPreviousWindow = $false }
    }
    $togPat = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$togPat)) {
      $togPat.Toggle()
      return @{ ok = $true; method = 'background_uia_toggle'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Toggled '$foundName' purely in background via UI Automation"; restoredPreviousWindow = $false }
    }
    $selPat = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selPat)) {
      $selPat.Select()
      return @{ ok = $true; method = 'background_uia_select'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Selected '$foundName' purely in background via UI Automation"; restoredPreviousWindow = $false }
    }
    $br = $el.Current.BoundingRectangle
    if ([double]::IsInfinity($br.Left) -or [double]::IsNaN($br.Left)) {
      return @{ ok = $false; app = $proc.ProcessName; error = "Found '$foundName' but it has no clickable screen bounds." }
    }
    $sx = [int]($br.Left + ($br.Width / 2))
    $sy = [int]($br.Top + ($br.Height / 2))
    $btn = if ($req.button) { $req.button } else { 'left' }
    $resFocus = With-HybridRestore $hwnd { [BitterAppControlV6]::SendMouseClick($sx, $sy, $btn) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_uia_bounds_click'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_uia_bounds_click'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Clicked '$foundName' at ($sx, $sy) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 5. CLICK BY COORDINATES
  if ($req.action -eq 'click_xy') {
    $relX = if ($null -ne $req.xPct) { [int](($rw * [double]$req.xPct) / 100.0) } elseif ($null -ne $req.x) { [int]$req.x } else { [int]($rw / 2) }
    $relY = if ($null -ne $req.yPct) { [int](($rh * [double]$req.yPct) / 100.0) } elseif ($null -ne $req.y) { [int]$req.y } else { [int]($rh / 2) }
    $sx = $rect.Left + $relX
    $sy = $rect.Top + $relY
    $btn = if ($req.button) { $req.button } else { 'left' }

    if (-not $isChromium -and $btn -ne 'double') {
      $posted = [BitterAppControlV6]::PostBackgroundClick($hwnd, $sx, $sy, $btn)
      if ($posted) {
        return @{ ok = $true; method = 'background_postmessage_click'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Background-clicked ($relX, $relY) in $($proc.ProcessName) without moving cursor"; restoredPreviousWindow = $false }
      }
    }

    $resFocus = With-HybridRestore $hwnd { [BitterAppControlV6]::SendMouseClick($sx, $sy, $btn) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_background_click'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_background_click'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Clicked ($relX, $relY) in $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 6. TYPE TEXT
  if ($req.action -eq 'type_text') {
    $txt = ($req.text + "")
    $targetElName = ($req.elementName + "").Trim()
    $el = if ($targetElName.Length -gt 0) { Invoke-UiaElement $hwnd $targetElName } else { $null }

    if ($el -and -not $req.pressEnter) {
      $valPat = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valPat)) {
        if (-not $valPat.Current.IsReadOnly) {
          $valPat.SetValue($txt)
          return @{ ok = $true; method = 'background_uia_value'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Set text in '$($el.Current.Name)' purely in background"; restoredPreviousWindow = $false }
        }
      }
    }

    if ([bool]$req.keepFocus) {
      $fgFocused = [BitterAppControlV6]::ForceFocus($hwnd)
      if (-not $fgFocused) {
        return @{ ok = $false; method = 'foreground_type_text'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
      }
      Start-Sleep -Milliseconds 50
      if ($el) {
        $br = $el.Current.BoundingRectangle
        if (-not [double]::IsInfinity($br.Left) -and -not [double]::IsNaN($br.Left)) {
          [BitterAppControlV6]::SendMouseClick([int]($br.Left + $br.Width / 2), [int]($br.Top + $br.Height / 2), 'left')
          Start-Sleep -Milliseconds 35
        }
      }
      if ($req.clearFirst) {
        [void](Send-KeyCombo 'ctrl+a')
        Start-Sleep -Milliseconds 25
        [BitterAppControlV6]::SendVkTap(0x08)
        Start-Sleep -Milliseconds 25
      }
      [BitterAppControlV6]::SendUnicodeText($txt)
      if ($req.pressEnter) {
        Start-Sleep -Milliseconds 40
        [BitterAppControlV6]::SendVkTap(0x0D)
      }
      return @{ ok = $true; method = 'foreground_type_text'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Typed text into focused $($proc.ProcessName)"; restoredPreviousWindow = $false }
    }

    $resFocus = With-HybridRestore $hwnd {
      if ($el) {
        $br = $el.Current.BoundingRectangle
        if (-not [double]::IsInfinity($br.Left) -and -not [double]::IsNaN($br.Left)) {
          [BitterAppControlV6]::SendMouseClick([int]($br.Left + $br.Width / 2), [int]($br.Top + $br.Height / 2), 'left')
          Start-Sleep -Milliseconds 35
        }
      }
      if ($req.clearFirst) {
        [void](Send-KeyCombo 'ctrl+a')
        Start-Sleep -Milliseconds 25
        [BitterAppControlV6]::SendVkTap(0x08)
        Start-Sleep -Milliseconds 25
      }
      [BitterAppControlV6]::SendUnicodeText($txt)
      if ($req.pressEnter) {
        Start-Sleep -Milliseconds 25
        [BitterAppControlV6]::SendVkTap(0x0D)
      }
    }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_type_text'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_type_text'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Typed text into $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 7. PRESS KEY
  if ($req.action -eq 'press_key') {
    $kStr = ($req.keys + "").Trim()
    if (-not $kStr) {
      return @{ ok = $false; error = "keys parameter is required for press_key." }
    }
    if ([bool]$req.keepFocus) {
      $fgFocused = [BitterAppControlV6]::ForceFocus($hwnd)
      if (-not $fgFocused) {
        return @{ ok = $false; method = 'foreground_press_key'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
      }
      Start-Sleep -Milliseconds 50
      [void](Send-KeyCombo $kStr)
      return @{ ok = $true; method = 'foreground_press_key'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Sent key '$kStr' to focused $($proc.ProcessName)"; restoredPreviousWindow = $false }
    }
    $resFocus = With-HybridRestore $hwnd { [void](Send-KeyCombo $kStr) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_press_key'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_press_key'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Sent key '$kStr' to $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  # 8. SCROLL WINDOW (4-WAY)
  if ($req.action -eq 'scroll') {
    $fgCheck = Test-FatalForegroundWindow
    if ($fgCheck.blocked) {
      return @{ ok = $false; method = 'hybrid_scroll'; blockedFatalWindow = $true; error = $fgCheck.reason }
    }
    $dirStr = if ($req.direction) { ($req.direction + "").ToLower() } else { 'down' }
    $horiz = ($dirStr -eq 'left' -or $dirStr -eq 'right')
    $dir = if ($horiz) { if ($dirStr -eq 'right') { 1 } else { -1 } } else { if ($dirStr -eq 'up') { 1 } else { -1 } }
    $amt = if ($req.amount) { [Math]::Min(12, [Math]::Max(1, [int]$req.amount)) } else { 3 }
    $delta = $dir * $amt * 120
    $sx = $rect.Left + [int]($rw / 2)
    $sy = $rect.Top + [int]($rh / 2)
    $resFocus = With-HybridRestore $hwnd { [void][BitterAppControlV6]::SendMouseWheelSmooth($sx, $sy, $delta, $horiz, 140) }
    if (-not $resFocus.focused) {
      return @{ ok = $false; method = 'hybrid_scroll'; app = $proc.ProcessName; error = "Windows blocked foreground focus transfer to $($proc.ProcessName)." }
    }
    return @{ ok = $true; method = 'hybrid_scroll'; app = $proc.ProcessName; title = $proc.MainWindowTitle; detail = "Scrolled $dirStr in $($proc.ProcessName) and restored your active window"; restoredPreviousWindow = $resFocus.restored }
  }

  return @{ ok = $false; error = "Unknown control_app action: $($req.action)" }
}

function Handle-Capture($req) {
  $visibleProcs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
  $openApps = @($visibleProcs | Select-Object -First 14 | ForEach-Object { @{ app = $_.ProcessName; title = $_.MainWindowTitle } })
  $targetQuery = (($req.targetApp + "").Trim()).ToLower()
  $annotateGrid = [bool]$req.annotateGrid

  $fgMeta = Get-ActiveWindowMeta
  $matchedAppName = if ($fgMeta) { $fgMeta.app } else { "" }
  $matchedTitle = if ($fgMeta) { $fgMeta.title } else { "" }
  $capturedTarget = "desktop"
  $b64 = ""
  $annB64 = ""
  $w = 0; $h = 0; $origW = 0; $origH = 0; $winLeft = 0; $winTop = 0
  $capErr = ""

  try {
    $bmp = $null
    if ($targetQuery.Length -gt 0) {
      $targetProc = Find-TargetWindow $targetQuery
      if ($targetProc) {
        $thwnd = $targetProc.MainWindowHandle
        $matchedAppName = $targetProc.ProcessName
        $matchedTitle = $targetProc.MainWindowTitle
        if ([BitterAppControlV6]::IsIconic($thwnd)) {
          [void][BitterAppControlV6]::ShowWindow($thwnd, 9)
          Start-Sleep -Milliseconds 140
        }
        $rect = New-Object BitterAppControlV6+RECT
        if ([BitterAppControlV6]::GetWindowRect($thwnd, [ref]$rect)) {
          $rw = $rect.Right - $rect.Left
          $rh = $rect.Bottom - $rect.Top
          if ($rw -gt 40 -and $rh -gt 40) {
            $winLeft = $rect.Left
            $winTop = $rect.Top
            $wbmp = New-Object System.Drawing.Bitmap($rw, $rh)
            $wg = [System.Drawing.Graphics]::FromImage($wbmp)
            $hdc = $wg.GetHdc()
            $pwOk = [BitterAppControlV6]::PrintWindow($thwnd, $hdc, 2)
            $wg.ReleaseHdc($hdc)
            $wg.Dispose()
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
    $maxW = 1280
    if ($bmp.Width -gt $maxW) {
      $newH = [int]([double]$bmp.Height * $maxW / $bmp.Width)
      $resized = New-Object System.Drawing.Bitmap($maxW, $newH)
      $rg = [System.Drawing.Graphics]::FromImage($resized)
      $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $rg.DrawImage($bmp, 0, 0, $maxW, $newH)
      $rg.Dispose()
      $bmp.Dispose()
      $bmp = $resized
    }

    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]78)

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

  return @{
    ok = ($b64.Length -gt 0)
    activeApp = $matchedAppName
    activeTitle = $matchedTitle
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
  }
}

[Console]::Out.WriteLine("__BITTER_WORKER_READY__")
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if ($trimmed.Length -eq 0) { continue }
  $reqId = "unknown"
  try {
    $jsonStr = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($trimmed))
    $msg = $jsonStr | ConvertFrom-Json
    $reqId = [string]$msg.id
    $resObj = if ($msg.kind -eq 'inspect') {
      Handle-Inspect $msg.payload
    } elseif ($msg.kind -eq 'capture') {
      Handle-Capture $msg.payload
    } else {
      Handle-Control $msg.payload
    }
    $outJson = $resObj | ConvertTo-Json -Depth 6 -Compress
  } catch {
    $errObj = @{ ok = $false; error = "Worker exception: $($_.Exception.Message)" }
    $outJson = $errObj | ConvertTo-Json -Depth 4 -Compress
  }
  $outB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($outJson))
  [Console]::Out.WriteLine("__BITTER_RES__$($reqId)__$($outB64)")
  [Console]::Out.Flush()
}
`;
}

/**
 * Persistent warm Windows PowerShell STA worker over STDIN/STDOUT JSON-lines.
 * Eliminates the 800-1800ms per-call cold PowerShell/.NET startup overhead, cutting
 * native desktop automation latency down to ~30-120ms per action!
 */
class PersistentPowerShellWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private lineBuffer = "";
  private pending = new Map<
    string,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private queue: Promise<void> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.shutdown();
    }, 5 * 60_000);
    this.idleTimer.unref?.();
  }

  private ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      return this.readyPromise;
    }

    const scriptPath = getWorkerScriptPath();
    fs.writeFileSync(scriptPath, "\uFEFF" + buildPersistentWorkerScript(), "utf8");

    const proc = spawn(
      "powershell.exe",
      [
        "-STA",
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
      ],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      }
    );

    this.proc = proc;
    this.lineBuffer = "";

    let resolveReady: (() => void) | null = null;
    let rejectReady: ((err: Error) => void) | null = null;

    const readyTimer = setTimeout(() => {
      if (rejectReady) {
        const err = new Error("Persistent desktop worker timed out during startup");
        rejectReady(err);
        resolveReady = null;
        rejectReady = null;
        this.shutdown();
      }
    }, 12_000);

    this.readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    proc.stdout.on("data", (chunk: Buffer) => {
      this.lineBuffer += chunk.toString("utf8");
      let nl = this.lineBuffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.lineBuffer.slice(0, nl).replace(/\r$/, "").trim();
        this.lineBuffer = this.lineBuffer.slice(nl + 1);
        nl = this.lineBuffer.indexOf("\n");

        if (!line) continue;
        if (line === "__BITTER_WORKER_READY__") {
          clearTimeout(readyTimer);
          if (resolveReady) {
            resolveReady();
            resolveReady = null;
            rejectReady = null;
          }
          continue;
        }
        if (line.startsWith("__BITTER_RES__")) {
          const rest = line.slice("__BITTER_RES__".length);
          const sep = rest.indexOf("__");
          if (sep > 0) {
            const id = rest.slice(0, sep);
            const b64 = rest.slice(sep + 2);
            const waiter = this.pending.get(id);
            if (waiter) {
              this.pending.delete(id);
              clearTimeout(waiter.timer);
              try {
                const decoded = Buffer.from(b64, "base64").toString("utf8");
                waiter.resolve(JSON.parse(decoded));
              } catch (err) {
                waiter.reject(
                  err instanceof Error ? err : new Error("Failed to parse desktop worker response")
                );
              }
            }
          }
        }
      }
    });

    const handleExit = (reason: string) => {
      clearTimeout(readyTimer);
      if (rejectReady) {
        rejectReady(new Error(reason));
        resolveReady = null;
        rejectReady = null;
      }
      for (const [, waiter] of this.pending) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(reason));
      }
      this.pending.clear();
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
      }
    };

    proc.stdin.on("error", (err) => handleExit(`Desktop worker stdin error: ${err.message}`));
    proc.stderr?.on("error", () => {});
    proc.on("error", (err) => handleExit(`Desktop worker error: ${err.message}`));
    proc.on("exit", (code) => handleExit(`Desktop worker exited (code ${code ?? "null"})`));

    return this.readyPromise;
  }

  public warmup(): void {
    void this.ensureStarted().catch(() => {});
  }

  public call<T>(kind: "inspect" | "control" | "capture", payload: unknown, timeoutMs = 15_000): Promise<T> {
    const run = async (): Promise<T> => {
      await this.ensureStarted();
      this.resetIdleTimer();

      const proc = this.proc;
      if (!proc || proc.killed || !proc.stdin.writable) {
        throw new Error("Desktop worker stdin is not writable");
      }

      const id = randomUUID().slice(0, 12);
      const wireLine =
        Buffer.from(JSON.stringify({ id, kind, payload }), "utf8").toString("base64") + "\n";

      return await new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          // Recycle worker on hang so next request starts clean
          this.shutdown();
          reject(new Error(`Desktop automation action timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        this.pending.set(id, {
          resolve: (val) => resolve(val as T),
          reject,
          timer,
        });

        try {
          proc.stdin.write(wireLine, "utf8");
        } catch (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          this.shutdown();
          reject(err instanceof Error ? err : new Error("Failed to write to desktop worker"));
        }
      });
    };

    // Serialize worker calls so focus/clipboard never collide
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  public shutdown() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const p = this.proc;
    this.proc = null;
    this.readyPromise = null;
    if (p && !p.killed) {
      try {
        p.stdin.end();
      } catch {
        // Ignore
      }
      try {
        p.kill();
      } catch {
        // Ignore
      }
    }
  }
}

const globalForWorker = globalThis as unknown as {
  __bitterAppPsWorker?: PersistentPowerShellWorker;
};

function getPersistentWorker(): PersistentPowerShellWorker {
  if (!globalForWorker.__bitterAppPsWorker) {
    globalForWorker.__bitterAppPsWorker = new PersistentPowerShellWorker();
    process.once("exit", () => {
      globalForWorker.__bitterAppPsWorker?.shutdown();
    });
  }
  return globalForWorker.__bitterAppPsWorker;
}

export function shutdownAppAutomationWorker(): void {
  globalForWorker.__bitterAppPsWorker?.shutdown();
}

export function warmAppAutomationWorker(): void {
  if (process.platform !== "win32") return;
  getPersistentWorker().warmup();
}

interface WorkerCaptureResponse {
  ok?: boolean;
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

/**
 * Fast warm-worker screenshot capture (~80-250ms vs ~5000ms cold PowerShell spawn),
 * with transparent fallback to `captureDesktopSnapshot` if unavailable.
 */
export async function captureWindowViaWorker(options?: {
  targetApp?: string;
  annotateGrid?: boolean;
}): Promise<ScreenActivityEntry> {
  if (process.platform === "win32") {
    try {
      const res = await getPersistentWorker().call<WorkerCaptureResponse>(
        "capture",
        {
          targetApp: options?.targetApp || "",
          annotateGrid: Boolean(options?.annotateGrid),
        },
        12_000
      );
      if (res?.ok && res.imageBase64) {
        const normalizedWindows: OpenWindowInfo[] = Array.isArray(res.openWindows)
          ? res.openWindows
          : res.openWindows && typeof res.openWindows === "object"
            ? [res.openWindows]
            : [];
        return {
          id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          capturedAt: new Date().toISOString(),
          activeApp: res.activeApp || "Desktop",
          activeTitle: res.activeTitle || "",
          openWindows: normalizedWindows,
          capturedTarget: res.capturedTarget === "window" ? "window" : "desktop",
          ...(res.matchedApp ? { matchedApp: res.matchedApp } : {}),
          ...(res.width ? { width: res.width } : {}),
          ...(res.height ? { height: res.height } : {}),
          ...(res.originalWidth ? { originalWidth: res.originalWidth } : {}),
          ...(res.originalHeight ? { originalHeight: res.originalHeight } : {}),
          ...(typeof res.windowLeft === "number" ? { windowLeft: res.windowLeft } : {}),
          ...(typeof res.windowTop === "number" ? { windowTop: res.windowTop } : {}),
          screenshotDataUrl: `data:image/jpeg;base64,${res.imageBase64}`,
          ...(res.annotatedBase64
            ? { annotatedDataUrl: `data:image/jpeg;base64,${res.annotatedBase64}` }
            : {}),
        };
      }
    } catch {
      // Fall back to one-shot snapshot helper below
    }
  }
  return captureDesktopSnapshot({
    includeScreenshot: true,
    recordInHistory: true,
    targetApp: options?.targetApp,
    annotateGrid: options?.annotateGrid,
  });
}

function isBrowserTarget(app?: string): boolean {
  const low = (app || "").trim().toLowerCase();
  if (!low) return false;
  return (
    low.includes("brave") ||
    low.includes("chrome") ||
    low.includes("edge") ||
    low.includes("youtube") ||
    low.includes("google form") ||
    low.includes("docs.google") ||
    low.includes("browser")
  );
}

/**
 * Inspects interactive UI elements of any open Windows app:
 * - For Brave/Chrome/Edge with CDP enabled: reads the live DOM in <50ms purely in background!
 * - For native apps (or browsers without CDP): uses our warm Persistent PowerShell UIA Worker.
 */
export async function inspectAppUi(
  app: string,
  search?: string,
  maxElements = 45,
  tabMatch?: string
): Promise<InspectAppUiResult> {
  if (process.platform !== "win32") {
    return { ok: false, elements: [], error: "Desktop app inspection is supported on Windows." };
  }

  if (isBrowserTarget(app) || tabMatch) {
    const cdp = await getCdpStatus();
    if (cdp.connected) {
      const domRes = await cdpInspectDom(search, tabMatch || app, Math.max(maxElements, 55));
      if (domRes.ok) {
        return {
          ok: true,
          method: domRes.method,
          app: cdp.browser || app,
          url: domRes.url,
          title: domRes.title,
          windowRect: domRes.windowRect,
          summary: domRes.summary,
          totalMatched: domRes.totalMatched,
          elements: domRes.elements,
        };
      }
    }
  }

  try {
    return await getPersistentWorker().call<InspectAppUiResult>(
      "inspect",
      { app: app || "", search: search || "", maxElements },
      14_000
    );
  } catch (err) {
    return {
      ok: false,
      elements: [],
      error: err instanceof Error ? err.message : "Failed to inspect app UI",
    };
  }
}

/**
 * Controls any desktop application using Bitter AI's Ultra-Responsive 2-Tier Architecture:
 * 1. Full Chrome DevTools Protocol (CDP port 9222) for Brave/Chrome/Edge — 100% True Background,
 *    zero mouse/focus interference, covering navigate, YouTube, media, click, type, key, scroll,
 *    multi-step batch, and JS DOM eval in ~20-150ms!
 * 2. Warm Persistent Windows PowerShell Worker (UI Automation + Atomic Clipboard + Verified Close)
 *    with zero cold-start penalty (~30-150ms instead of ~2000ms).
 */
export async function controlDesktopApp(
  params: ControlAppParams
): Promise<ControlAppResult> {
  if (process.platform !== "win32") {
    return { ok: false, error: "Desktop app control is only supported on Windows." };
  }

  // Direct CDP actions
  if (params.action === "enable_browser_cdp") {
    const rawBrowser = (params.app || params.target || "brave").toLowerCase();
    const browser: "brave" | "chrome" | "edge" = rawBrowser.includes("chrome")
      ? "chrome"
      : rawBrowser.includes("edge")
        ? "edge"
        : "brave";
    const cdpRes = await enableBrowserBackgroundControl(browser);
    return {
      ok: cdpRes.ok,
      method: "cdp_enable",
      app: cdpRes.browser || browser,
      detail: cdpRes.detail,
      tabs: cdpRes.tabs,
      error: cdpRes.error,
    };
  }

  if (params.action === "list_tabs") {
    const st = await getCdpStatus();
    if (st.connected) {
      return {
        ok: true,
        method: "cdp_list_tabs",
        app: st.browser,
        detail: `Connected to ${st.browser} via Background CDP (${st.tabCount} open tabs)`,
        tabs: st.tabs,
      };
    }

    // Tier 2 Fallback: Native Windows UIAutomation tab scan (no browser restart or CDP port needed!)
    if (process.platform === "win32") {
      try {
        const preferred = (params.app || "").trim().toLowerCase();
        const candidates = preferred.includes("edge")
          ? ["msedge", "brave", "chrome"]
          : preferred.includes("chrome")
            ? ["chrome", "brave", "msedge"]
            : ["brave", "chrome", "msedge"];
        const procListLiteral = candidates.map((c) => `'${c}'`).join(",");
        const uiaScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$names = @(${procListLiteral})
$targetProc = $null
$browserName = ''
foreach ($n in $names) {
  $p = Get-Process -Name $n -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) { $targetProc = $p; $browserName = $n; break }
}
if (-not $targetProc) { Write-Output '{"ok":false,"error":"No open Chromium browser window found."}'; exit 0 }
$win = [System.Windows.Automation.AutomationElement]::FromHandle($targetProc.MainWindowHandle)
$winRect = $win.Current.BoundingRectangle
$tabCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)
$tabStripCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Tab)
$tabStrips = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabStripCond)
$tabEls = $null
foreach ($ts in $tabStrips) {
  try {
    $tr = $ts.Current.BoundingRectangle
    # Browser top tab bar sits in the upper chrome strip (within ~140px of window top)
    if ($tr.Width -gt 0 -and ($tr.Top - $winRect.Top) -lt 140) {
      $cand = $ts.FindAll([System.Windows.Automation.TreeScope]::Children, $tabCond)
      if ($cand -and $cand.Count -gt 0) { $tabEls = $cand; break }
    }
  } catch {}
}
if (-not $tabEls -or $tabEls.Count -eq 0) {
  # Fallback: filter TabItem descendants to the top 140px browser chrome band (excludes PDF/web page TabItems!)
  $allTabEls = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCond)
  $tabEls = @()
  foreach ($el in $allTabEls) {
    try {
      $er = $el.Current.BoundingRectangle
      if ($er.Width -gt 0 -and ($er.Top - $winRect.Top) -lt 140) { $tabEls += $el }
    } catch {}
  }
}
$activeUrl = ''
try {
  $editCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $edits = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  foreach ($e in $edits) {
    $en = ($e.Current.Name + '')
    if ($en -match 'Address|Alamat|Search bar|URL') {
      $vp = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $activeUrl = ($vp.Current.Value + '').Trim()
        if ($activeUrl -and $activeUrl -notmatch '^https?://') { $activeUrl = 'https://' + $activeUrl }
        break
      }
    }
  }
} catch {}
$tabs = @()
$idx = 1
foreach ($t in $tabEls) {
  $title = ($t.Current.Name + '').Trim()
  if (-not $title) { continue }
  $isSel = $false
  try {
    $sp = $null
    if ($t.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) {
      $isSel = [bool]$sp.Current.IsSelected
    }
  } catch {}
  $tabs += [PSCustomObject]@{
    id = "uia_tab_$idx"
    title = $title
    url = $(if ($isSel -and $activeUrl) { $activeUrl } else { '' })
    active = $isSel
  }
  $idx++
}
[PSCustomObject]@{ ok = $true; browser = $browserName; windowTitle = $targetProc.MainWindowTitle; activeUrl = $activeUrl; tabs = $tabs } | ConvertTo-Json -Depth 5 -Compress
`;
        const encoded = Buffer.from(uiaScript, "utf16le").toString("base64");
        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
          { timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }
        );
        const raw = (stdout || "").trim();
        const jStart = raw.indexOf("{");
        if (jStart >= 0) {
          const parsed = JSON.parse(raw.slice(jStart)) as {
            ok?: boolean;
            browser?: string;
            windowTitle?: string;
            activeUrl?: string;
            tabs?: Array<{ id: string; title: string; url: string; active?: boolean }>;
          };
          if (parsed.ok && Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
            return {
              ok: true,
              method: "uia_list_tabs",
              app: parsed.browser || "brave",
              detail: `Read ${parsed.tabs.length} open tab(s) from ${parsed.browser || "browser"} via native Windows UIAutomation (CDP port 9222 not required; active tab URL included).`,
              tabs: parsed.tabs.slice(0, 30).map((t) => ({
                id: t.id,
                title: t.title,
                url: t.url || "",
              })),
            };
          }
        }
      } catch {
        // Fall through to helpful CDP message below
      }
    }

    return {
      ok: false,
      method: "cdp_list_tabs",
      error:
        "Browser Background Control (CDP port 9222) is not enabled and no Chromium browser window tabs could be read via UIAutomation. Open Brave/Chrome/Edge or call control_app(action='enable_browser_cdp', app='brave').",
    };
  }

  const isExplicitNativeMouseAction =
    params.action === "mouse_position" ||
    params.action === "mouse_move" ||
    params.action === "mouse_click" ||
    params.action === "mouse_drag" ||
    params.action === "mouse_sequence";

  const safety = evaluateAppControlSafety(params);
  if (safety.hardBlocked) {
    return {
      ok: false,
      blockedFatalWindow: true,
      error: safety.reason || "Blocked: cannot automate elevated OS security dialogs.",
    };
  }

  const isNativeNonBrowserApp =
    Boolean(params.app) &&
    /^(?:roblox(?:playerbeta)?|notepad|vlc|calc(?:ulator)?|paint|steam|explorer)$/i.test(
      (params.app || "").trim()
    );
  if (
    isNativeNonBrowserApp &&
    (params.action === "batch" ||
      params.action === "eval_js" ||
      params.action === "extract_page" ||
      params.action === "navigate_url")
  ) {
    return {
      ok: false,
      method: `native_guard_${params.action}`,
      error: `${params.app} is a native Windows/Direct3D desktop app (not a Chromium browser). Do NOT call DOM/CDP actions or detour to Brave — use capture_screenshot(app='${params.app}') and control_app(action='mouse_sequence' | 'mouse_click' | 'type_text') directly inside ${params.app}.`,
    };
  }

  // Tier 1: Automatically route ALL non-mouse browser actions through Full True-Background CDP when port 9222 is live!
  const browserContext =
    !isExplicitNativeMouseAction &&
    (params.action === "navigate_url" ||
      params.action === "search_youtube" ||
      params.action === "batch" ||
      params.action === "eval_js" ||
      params.action === "whatsapp_send" ||
      params.action === "google_forms_build" ||
      params.action === "check_page_health" ||
      params.action === "extract_page" ||
      Boolean(params.tabMatch) ||
      isBrowserTarget(params.app));

  if (browserContext) {
    const cdp = await getCdpStatus();
    if (cdp.connected) {
      const tabMatch = params.tabMatch || params.app || undefined;

      if (params.action === "extract_page") {
        const res = await cdpExtractPageContent({
          tabMatch,
          selector: params.selector,
          mode: params.extractMode,
        });
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }

      if (params.action === "check_page_health") {
        const res = await cdpCheckPageHealth(tabMatch);
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }

      if (params.action === "whatsapp_send") {
        const payload =
          params.messages && params.messages.length > 0
            ? params.messages
            : params.text || "";
        const res = await cdpWhatsAppSend(params.contact || "", payload);
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }

      if (params.action === "google_forms_build") {
        const res = await cdpGoogleFormsBuild(
          {
            title: params.formTitle,
            description: params.formDescription,
            questions: params.questions,
          },
          tabMatch || "docs.google.com/forms"
        );
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }

      if (params.action === "search_youtube") {
        const q = (params.query || params.text || "").trim();
        if (!q) return { ok: false, error: "query is required for search_youtube." };
        const res = await cdpSearchYouTube(q, Boolean(params.autoplay), tabMatch || "youtube");
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }

      if (params.action === "navigate_url") {
        const rawUrl = (params.url || params.target || params.text || "").trim();
        if (!rawUrl) return { ok: false, error: "url is required for navigate_url." };
        const res = await cdpNavigate(rawUrl, tabMatch, Boolean(params.openNewTab));
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }

      if (params.action === "media") {
        const mAct = params.mediaAction || "play_pause";
        if (mAct !== "volume_up" && mAct !== "volume_down") {
          const res = await cdpControlVideo(mAct, tabMatch || "youtube");
          if (res.ok) {
            return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
          }
        }
      }

      if (params.action === "click_element" && (params.elementName || params.selector)) {
        const cdpBtn: "left" | "right" | "double" =
          params.button === "right" || params.button === "double" ? params.button : "left";
        const res = await cdpClickText(
          params.elementName || "",
          tabMatch,
          params.selector,
          cdpBtn
        );
        if (res.ok) {
          return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
        }
      }

      if (params.action === "type_text") {
        const res = await cdpTypeText(params.text ?? "", {
          elementName: params.elementName,
          selector: params.selector,
          clearFirst: params.clearFirst,
          pressEnter: params.pressEnter,
          tabMatch,
        });
        if (res.ok) {
          return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
        }
      }

      if (params.action === "press_key" && params.keys) {
        const res = await cdpPressKey(params.keys, tabMatch);
        if (res.ok) {
          return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
        }
      }

      if (params.action === "scroll" && params.direction !== "left" && params.direction !== "right") {
        const cdpDir: "up" | "down" = params.direction === "up" ? "up" : "down";
        const res = await cdpScroll(cdpDir, params.amount ?? 5, tabMatch);
        if (res.ok) {
          return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
        }
      }

      if (params.action === "batch") {
        const res = await cdpBatchActions(params.steps ?? [], tabMatch);
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }

      if (params.action === "eval_js") {
        const res = await cdpEvalJs(params.script ?? "", tabMatch);
        return { ...res, app: cdp.browser || "brave", restoredPreviousWindow: false };
      }
    } else if (
      params.action === "batch" ||
      params.action === "eval_js" ||
      params.action === "whatsapp_send" ||
      params.action === "google_forms_build" ||
      params.action === "check_page_health"
    ) {
      return {
        ok: false,
        method: `cdp_${params.action}`,
        error:
          "Browser Background Control (CDP port 9222) is not active yet. Call control_app(action='enable_browser_cdp', app='brave') or ask the user to enable CDP via QuestionDock first!",
      };
    }
  }

  // Tier 2: Normalize `search_youtube` and clamp timing/scroll parameters cleanly
  const requestedAutoplayWithoutCdp =
    params.action === "search_youtube" && Boolean(params.autoplay);
  const effectiveParams: ControlAppParams =
    params.action === "search_youtube"
      ? {
          ...params,
          app: params.app || "brave",
          action: "navigate_url",
          url: `https://www.youtube.com/results?search_query=${encodeURIComponent(
            (params.query || params.text || "").trim()
          )}`,
        }
      : {
          ...params,
          ...(params.durationMs !== undefined
            ? { durationMs: clampDurationMs(params.durationMs) }
            : {}),
          ...(params.amount !== undefined
            ? { amount: clampScrollAmount(params.amount) }
            : {}),
        };

  const nativeStartedAt = Date.now();
  try {
    const nativeRes = await getPersistentWorker().call<ControlAppResult>(
      "control",
      effectiveParams,
      20_000
    );
    const elapsedMs = Date.now() - nativeStartedAt;
    if (requestedAutoplayWithoutCdp && nativeRes.ok) {
      return {
        ...nativeRes,
        elapsedMs,
        detail: `${nativeRes.detail || "Opened YouTube search results."} NOTE: Video is NOT playing yet because Brave Background Control (CDP) is off. Next, call inspect_app_ui(app='${effectiveParams.app || "brave"}') and click_element on the first video title to actually play it!`,
      };
    }
    return {
      ...nativeRes,
      elapsedMs,
    };
  } catch (err) {
    return {
      ok: false,
      elapsedMs: Date.now() - nativeStartedAt,
      error: err instanceof Error ? err.message : "Failed to control desktop application",
    };
  }
}

const CODING_OR_ANALYSIS_INTENT_RE =
  /\b(code|kode|coding|debug|refactor|bug|error|typescript|javascript|python|rust|java|gradle|fabric|forge|neoforge|mixin|react|next\.?js|tailwind|css|html|sql|postgres|supabase|git|commit|branch|pr|pull request|compile|build|lint|unit test|run test|npm test|vitest|jest|pytest|cargo test|analisa|analisis|analyze|explain|jelaskan|review|audit|architect|arsitektur|algoritma|algorithm|pdf|docx|excel|csv|kuesioner|kuisioner|buatkan website|landing page|scrape|search web|riset|research|file|folder|src\/|app\/|lib\/|component|komponen|ui|ux|gui|hud|mockup|wireframe|desain|design|layout|referensi|tampilan|tema|theme|animasi|loading\s+screen|dashboard|sidebar|modal|navbar|plugin|extension|mod|mods|minecraft|keybind|config|auto\s*farm|mcp|rspy|remote[-_ ]?spy|inbound[-_ ]?spy|spy[-_ ]?namecall|spy[-_ ]?closure|fire[-_ ]?remote|luau|lua|script|decompile|inject|hook|anticheat|anti[-_ ]?cheat|execute_file|live_reload|write_file|edit_file)\b|mcp__[a-z0-9_]+|```|\.(?:ts|tsx|js|jsx|py|rs|go|java|lua|luau|html|css|scss|json|sql|md|ps1|sh)\b/i;

/**
 * Informational / people-lookup / Q&A intents that must NEVER be hijacked into
 * Windows Desktop & Computer Use mode (even if they mention a platform name like
 * "whatsapp", "instagram", "youtube", or "kontak").
 */
export const NON_DESKTOP_RESEARCH_OR_INFO_RE =
  /\b(?:deep\s*research|cari\s+(?:data|nama|orang|info|informasi|profil|biodata|identitas|akun|jejak)|menemukan\s+data|no\.?\s*(?:telp|telepon|hp|wa|whatsapp)|nomor\s*(?:telp|telepon|hp|wa|whatsapp)|alamat\s*email|media\s*sosial|sosmed|pddikti|nim\b|nisn\b|kelulusan|berkuliah|kuliah\s+di\s*mana|menebak\s+nama|nama\s+asli|nama\s+lengkap|biodata|identitas|data\s+seseorang|skip\s+(?:nama|orang|pencarian|ini|dulu|aja))\b|^\s*(?:apakah\s+(?:kamu|kmau|anda|kau|lo|lu)|apa\s+(?:kamu|kmau|anda))\s+(?:menemukan|dapat|mendapatkan|tau|tahu|sudah\s+(?:nge\s*)?cek|ketemu|punya\s+data)\b/i;

/**
 * Unambiguous UI / OS / browser / media control actions that stand on their own.
 */
const EXPLICIT_DESKTOP_ACTION_RE =
  /\b(?:(?:buka|membuka|open|jalankan|launch|tutup|menutup|close|matikan|kill|quit|exit|fokus|focus|minimize|maximize|pindah(?:\s+ke)?|switch(?:\s+to)?)\s+(?:discord|chrome|brave|edge|spotify|whatsapp|wa(?:\s+web)?|telegram|notepad|vlc|steam|obs|zoom|slack|teams|calculator|calc|explorer|youtube|google\s+forms?|tab|aplikasi|app|window|jendela)|klik|click|double\s*click|right\s*click|hover|drag|seret|geser|scroll|gulir|tekan\s+tombol|press\s+key|ketik(?:kan)?\s+\S|type\s+\S|kirim\s+(?:chat|pesan|wa|whatsapp)|cari\s+kontak|cari\s+kotan|isi\s+(?:google\s+)?form|aktifkan\s+cdp|buka\s+tab|tab\s+baru|tutup\s+tab|buka\s+app|buka\s+aplikasi|tutup\s+app|tutup\s+aplikasi|matikan\s+aplikasi|gerakkan\s+mouse|gerakan\s+mouse|pindahkan\s+kursor|layar\s+penuh|unmute|mute\s+(?:audio|volume|mic|tab|video|lagu|suara)|(?:pause|jeda)\s+(?:lagu|musik|video|youtube|spotify|playlist|track|audio|film|media)|(?:naikkan|turunkan|kecilkan|besarkan|atur|set)\s+volume|(?:putar|mainkan|play)\s+(?:lagu|musik|video|youtube|spotify|playlist|track)|\bdi\s*(?:play|pause|klik|tutup|buka|kirim)\b)\b|^\s*(?:pause|jeda)\s*$/i;

const DESKTOP_APP_TARGET_RE =
  /\b(?:brave|chrome|edge|youtube|spotify|discord|whatsapp|wa\s+web|telegram|notepad|vlc|google\s+forms?|steam|obs|zoom|slack|teams)\b/i;

const DESKTOP_CONTROL_VERB_RE =
  /\b(?:buka|open|jalankan|launch|tutup|close|matikan|kill|quit|exit|klik|click|play|pause|jeda|putar|mainkan|next\s+(?:lagu|track|video)|skip\s+(?:lagu|track|video|iklan|ad)|mute|unmute|volume|scroll|kirim|send|chat|balas|reply|ketik|type|isi|fill|tab|fokus|focus|pindah|switch|cdp|cari\s+(?:lagu|video|kontak|kotan|channel)|tonton|watch)\b/i;

function hasDirectDesktopControlIntent(text: string): boolean {
  if (!text) return false;
  if (EXPLICIT_DESKTOP_ACTION_RE.test(text)) return true;
  // Require BOTH an app target AND an actual control verb so bare mentions like
  // "whatsapp, no telp, email" or "cek youtube/tiktok dia" never hijack into desktop mode.
  return DESKTOP_APP_TARGET_RE.test(text) && DESKTOP_CONTROL_VERB_RE.test(text);
}

/**
 * Determines whether a user turn is a pure desktop/browser control instruction
 * (safe to fast-route to the Fast model + low reasoning + pruned desktop toolset for 3-5x faster response),
 * while strictly preserving the user's primary model for coding, analysis, research, file editing, and attachments.
 */
export function isPureDesktopControlTurn(
  userMessage: string,
  recentContextText = "",
  hasAttachments = false,
  options?: { previousTurnUsedDesktopTools?: boolean }
): boolean {
  if (hasAttachments) return false;
  const trimmed = userMessage.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.length > 260) return false;
  if (CODING_OR_ANALYSIS_INTENT_RE.test(trimmed)) return false;
  if (NON_DESKTOP_RESEARCH_OR_INFO_RE.test(trimmed)) return false;

  if (hasDirectDesktopControlIntent(trimmed)) return true;

  // Short follow-ups inside an active desktop control thread (e.g., "cuman 1", "belum terkirim", "sampai 5", "Genta Patra Nugraha").
  // NEVER hijack a coding/UI/MCP/research conversation just because a long planning prompt or assistant reply mentioned UI verbs.
  if (trimmed.length <= 80) {
    if (options?.previousTurnUsedDesktopTools === true) {
      return true;
    }
    const ctxTrimmed = recentContextText.trim();
    const isLongOrStructuredPlanningCtx =
      ctxTrimmed.length > 220 || /^\s*1\.\s+/m.test(ctxTrimmed);
    if (
      ctxTrimmed &&
      !isLongOrStructuredPlanningCtx &&
      hasDirectDesktopControlIntent(ctxTrimmed) &&
      !CODING_OR_ANALYSIS_INTENT_RE.test(ctxTrimmed) &&
      !NON_DESKTOP_RESEARCH_OR_INFO_RE.test(ctxTrimmed)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Expands sequential message ranges like "Test_1 sampai Test_5" or "Halo 1 to 3" into an array of messages.
 */
export function expandSequentialMessages(rawText: string): string[] | null {
  const clean = rawText.trim().replace(/^["']|["']$/g, "");
  const m =
    /^([A-Za-z0-9 _-]{0,30}?)(\d{1,3})\s*(?:sampai|hingga|to|-|–)\s*(?:\1)?(\d{1,3})$/i.exec(
      clean
    );
  if (m) {
    const prefix = m[1] || "";
    const start = Number.parseInt(m[2], 10);
    const end = Number.parseInt(m[3], 10);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && end - start <= 14) {
      const out: string[] = [];
      for (let i = start; i <= end; i++) {
        out.push(`${prefix}${i}`);
      }
      return out;
    }
  }

  const repeatMatch = /^(.+?)\s+(\d{1,2})\s*(?:x|kali)$/i.exec(clean);
  if (repeatMatch) {
    const phrase = repeatMatch[1].trim().replace(/^["']|["']$/g, "");
    const count = Number.parseInt(repeatMatch[2], 10);
    if (phrase.length >= 1 && Number.isFinite(count) && count >= 2 && count <= 15) {
      return Array.from({ length: count }, () => phrase);
    }
  }

  return null;
}

export interface DirectFastPathMatch {
  label: string;
  params: ControlAppParams;
  formatReply: (res: ControlAppResult) => string;
}

/**
 * Recognizes crystal-clear, unambiguous instant desktop/browser commands so Bitter AI
 * can execute them in <1-2 seconds with ZERO LLM wait!
 * Any complex, ambiguous, or failed command automatically falls through to the LLM agent.
 */
export function matchDirectDesktopFastPath(userMessage: string): DirectFastPathMatch | null {
  const raw = userMessage.trim();
  if (!raw || raw.startsWith("/") || raw.length > 180) return null;
  if (CODING_OR_ANALYSIS_INTENT_RE.test(raw)) return null;

  const low = raw.toLowerCase();
  const browserApp = low.includes("chrome")
    ? "chrome"
    : low.includes("edge")
      ? "edge"
      : "brave";

  // 1. Pure media controls (play, pause, next, previous, mute, volume)
  if (raw.length <= 75 && !/\b(cari|search|ganti lagu|ganti nama|playlist|kirim|chat|pesan|http|www\.)\b/i.test(low)) {
    const mediaApp = low.includes("spotify")
      ? "spotify"
      : low.includes("vlc")
        ? "vlc"
        : low.includes("chrome")
          ? "chrome"
          : low.includes("brave") || low.includes("youtube")
            ? "brave"
            : "brave";

    if (/^(?:tolong\s+|coba\s+|langsung\s+|tinggal\s+(?:di\s+)?)?(?:play|putar|mainkan)(?:\s+(?:lagu(?:nya)?|vidio(?:nya)?|video(?:nya)?|musik(?:nya)?))?(?:\s+di\s+(?:brave|chrome|youtube|spotify|vlc))?[!.]?$/i.test(raw)) {
      return {
        label: `Play media on ${mediaApp}`,
        params: { app: mediaApp, action: "media", mediaAction: "play", tabMatch: "youtube" },
        formatReply: (r) =>
          r.title ? `Selesai. **${r.title}** sedang diputar.` : "Selesai. Media sedang diputar.",
      };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:pause|jeda|stop|berhenti(?:kan)?)(?:\s+(?:lagu(?:nya)?|vidio(?:nya)?|video(?:nya)?|musik(?:nya)?))?(?:\s+di\s+(?:brave|chrome|youtube|spotify|vlc))?[!.]?$/i.test(raw)) {
      return {
        label: `Pause media on ${mediaApp}`,
        params: { app: mediaApp, action: "media", mediaAction: "pause", tabMatch: "youtube" },
        formatReply: (r) =>
          r.title ? `Selesai. **${r.title}** di-pause.` : "Selesai. Media di-pause.",
      };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:next|skip|lagu selanjutnya|video selanjutnya|next lagu|skip lagu)[!.]?$/i.test(raw)) {
      return {
        label: `Next track on ${mediaApp}`,
        params: { app: mediaApp, action: "media", mediaAction: "next", tabMatch: "youtube" },
        formatReply: () => "Selesai. Pindah ke lagu/video berikutnya.",
      };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:previous|prev|lagu sebelumnya|video sebelumnya)[!.]?$/i.test(raw)) {
      return {
        label: `Previous track on ${mediaApp}`,
        params: { app: mediaApp, action: "media", mediaAction: "previous", tabMatch: "youtube" },
        formatReply: () => "Selesai. Kembali ke lagu/video sebelumnya.",
      };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:mute|unmute|bisukan)(?:\s+(?:suara|audio|video|lagu))?[!.]?$/i.test(raw)) {
      return {
        label: `Toggle mute on ${mediaApp}`,
        params: { app: mediaApp, action: "media", mediaAction: "mute", tabMatch: "youtube" },
        formatReply: () => "Selesai. Status mute diubah.",
      };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:volume up|besarkan volume|naikkan volume|kerasin suara)[!.]?$/i.test(raw)) {
      return {
        label: "Volume up",
        params: { action: "media", mediaAction: "volume_up" },
        formatReply: () => "Selesai. Volume dinaikkan.",
      };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:volume down|kecilkan volume|turunkan volume|pelanin suara)[!.]?$/i.test(raw)) {
      return {
        label: "Volume down",
        params: { action: "media", mediaAction: "volume_down" },
        formatReply: () => "Selesai. Volume diturunkan.",
      };
    }
  }

  // 2. Direct simple app launch (single app, no multi-step "dan/terus/kemudian")
  const launchMatch = /^(?:tolong\s+|coba\s+)?(?:buka|open|jalankan|launch)\s+(?:app|aplikasi\s+)?(spotify|discord|whatsapp|telegram|notepad|calculator|kalkulator|brave|chrome|edge|vlc|vscode|vs code|capcut|obs|steam|explorer|paint)(?:\s+saya)?[!.]?$/i.exec(raw);
  if (launchMatch) {
    const appTarget = launchMatch[1].trim();
    const mappedTarget = /^kalkulator$/i.test(appTarget)
      ? "calc"
      : /^vs ?code$/i.test(appTarget)
        ? "Visual Studio Code"
        : appTarget;
    return {
      label: `Launch ${appTarget}`,
      params: { action: "launch", target: mappedTarget },
      formatReply: () => `Selesai. **${appTarget}** sudah dibuka.`,
    };
  }

  // 3. Direct YouTube search (+ optional autoplay) — skip if query includes playlist/ranking/selection clauses
  const hasComplexYoutubeIntent =
    /\b(?:playlist|paling\s+rame|paling\s+ramai|terpopuler|terbanyak|paling\s+banyak|top\s+\d+|pilih\s+yang)\b/i.test(
      raw
    );
  const ytPatterns = [
    /(?:cari|search|putar|play|mainkan)\s+(?:(?:di\s+)?youtube\s+)?(?:nama\s+)?(?:lagu|vidio|video|musik)?\s*(.+?)\s+(?:di\s+youtube)(?:\s+(?:dan|lalu|,)\s*(play|putar|mainkan|klik|click).*)?$/i,
    /youtube[\s\S]{0,60}?(?:langsung\s+)?(?:cari|search|putar|play|mainkan)\s+(?:nama\s+)?(?:lagu|vidio|video|musik|penelurusan\s+nama\s+lagu)?\s*(.+)$/i,
  ];
  if (!hasComplexYoutubeIntent) for (const rx of ytPatterns) {
    const m = rx.exec(raw);
    if (m && m[1]) {
      const wantsPlay = /\b(play|putar|mainkan|klik|click)\b/i.test(raw);
      const cleanedQuery = m[1]
        .replace(/\b(?:dan|lalu|kemudian|,)\s*(?:langsung\s+)?(?:play|putar|mainkan|klik|click).*$/i, "")
        .replace(/\b(?:yang paling teratas|paling atas|teratas)\b/gi, "")
        .trim()
        .replace(/^["'“”]+|["'“”]+$/g, "")
        .trim();
      if (cleanedQuery.length >= 2 && cleanedQuery.length <= 90) {
        return {
          label: `Search YouTube "${cleanedQuery}"`,
          params: {
            app: browserApp,
            action: "search_youtube",
            query: cleanedQuery,
            autoplay: wantsPlay,
            tabMatch: "youtube",
          },
          formatReply: (r) => {
            const topTitle = r.results?.[0]?.title || r.title || cleanedQuery;
            if (wantsPlay) {
              const paused = r.videoState?.paused === true;
              return paused
                ? `YouTube membuka **${topTitle}**, namun video masih dalam kondisi pause.`
                : `Selesai. Memutar **${topTitle}** di YouTube (${browserApp}).`;
            }
            return `Selesai. Hasil pencarian YouTube untuk **"${cleanedQuery}"** sudah dibuka di ${browserApp}.`;
          },
        };
      }
    }
  }

  // 4. Direct WhatsApp Web 1-call send (handles explicit WA mention, "cari kontak/kotan X dan kirim Y", "kirim chat ke X : Y", or QuestionDock disambiguation clicks!)
  const hasWaOrContactSignal =
    /\b(whatsapp|wa web|kontak|kotan|contact)\b/i.test(low) ||
    /\bkirim\s+(?:chat|pesan|wa)\b/i.test(low) ||
    /^kirim\s+"[^"]+"\s+ke\s+/i.test(raw) ||
    (/^(?:tolong\s+|coba\s+)?(?:kirim|send)\s+.+?\s+(?:ke|to)\s+[A-Za-z0-9 ._'-]{2,45}[.!]*$/i.test(
      raw
    ) &&
      !/\b(email|gmail|outlook|telegram|discord|slack|file|folder|github|repo)\b/i.test(low));
  if (hasWaOrContactSignal && /\b(kirim|send)\b/i.test(low)) {
    const waPatternA =
      /(?:kirim|send)\s+(?:chat|pesan|wa)?\s*["']?([^"']+?)["']?\s+(?:ke|to)\s+(?:kontak\s+|kotan\s+)?([A-Za-z0-9 ._'-]{2,55})(?:\s*\(recommended\))?(?:\s+(?:di|on)\s+whatsapp(?:\s+web)?)?[!.]?$/i.exec(raw);
    const waPatternB =
      /(?:cari\s+(?:nama\s+)?(?:kontak|kotan|contact)\s+)([A-Za-z0-9 ._'-]{2,45}?)(?:[\s,]+(?:dan|lalu|terus|kemudian)\s+(?:kamu\s+|tolong\s+|coba\s+)?|\s*,\s*|\s+)(?:(?:kamu|coba|tolong)\s+)?(?:kirim|send)\s+(?:chat|pesan|wa)?\s*["']?([^"']+?)["']?(?:\s+ke\s+dia)?[!.]?$/i.exec(raw);
    const waPatternC =
      /(?:kirim|send)\s+(?:chat|pesan|wa)?\s*(?:ke|to)\s+(?:kontak\s+|kotan\s+)?([A-Za-z0-9 ._'-]{2,45}?)(?:\s*(?::|dan\s+bilang|bilang|isi(?:nya)?)\s+)["']?(.+?)["']?(?:\s+(?:di|on)\s+whatsapp(?:\s+web)?)?[!.]?$/i.exec(raw);

    const contact = (
      waPatternC ? waPatternC[1] : waPatternB ? waPatternB[1] : waPatternA ? waPatternA[2] : ""
    )
      .replace(/\s*\(recommended\)\s*$/i, "")
      .replace(/\s+(?:dan|lalu|terus|kemudian)(?:\s+kamu)?$/i, "")
      .trim();
    const rawMsgText = (
      waPatternC ? waPatternC[2] : waPatternB ? waPatternB[2] : waPatternA ? waPatternA[1] : ""
    ).trim();

    if (
      contact.length >= 2 &&
      rawMsgText.length >= 1 &&
      !/\b(dia|itu|sini|sana)\b/i.test(contact)
    ) {
      const expanded = expandSequentialMessages(rawMsgText);
      return {
        label: `WhatsApp Web -> ${contact}`,
        params: {
          app: browserApp,
          action: "whatsapp_send",
          contact,
          text: expanded ? expanded[0] : rawMsgText,
          ...(expanded ? { messages: expanded } : {}),
        },
        formatReply: (r) =>
          r.detail
            ? `Selesai. ${r.detail}.`
            : expanded
              ? `Selesai. **${expanded.length} pesan** (${expanded[0]} .. ${expanded[expanded.length - 1]}) terkirim ke **${contact}** di WhatsApp Web.`
              : `Selesai. Pesan **"${rawMsgText}"** terkirim ke **${contact}** di WhatsApp Web.`,
      };
    }
  }

  // 5. Direct open explicit URL in browser
  const urlMatch = /^(?:tolong\s+|coba\s+)?buka\s+(tab\s+baru\s+)?(https?:\/\/[^\s]+)(?:\s+di\s+(brave|chrome|edge))?[!.]?$/i.exec(raw);
  if (urlMatch) {
    const openNewTab = Boolean(urlMatch[1]);
    const url = urlMatch[2].trim();
    const targetBrowser = (urlMatch[3] || browserApp).toLowerCase();
    return {
      label: `Open ${url}`,
      params: {
        app: targetBrowser,
        action: "navigate_url",
        url,
        openNewTab,
      },
      formatReply: (r) =>
        `Selesai. Membuka **${r.title || url}** di ${targetBrowser}${openNewTab ? " (tab baru)" : ""}.`,
    };
  }

  return null;
}

export async function tryDirectDesktopFastPath(userMessage: string): Promise<{
  matched: boolean;
  label?: string;
  reply?: string;
  result?: ControlAppResult;
  ambiguousContacts?: string[];
  pendingMessageText?: string;
  pendingContactQuery?: string;
}> {
  const spec = matchDirectDesktopFastPath(userMessage);
  if (!spec) return { matched: false };

  // Never bypass safety guardrails on sensitive actions
  if (evaluateAppControlSafety(spec.params).sensitive) {
    return { matched: false };
  }

  const res = await controlDesktopApp(spec.params);

  // If 2+ contacts closely match on WhatsApp Web -> return immediately so QuestionDock asks the user!
  if (res.ambiguousContacts && res.ambiguousContacts.length >= 2) {
    return {
      matched: true,
      label: spec.label,
      reply: `Ditemukan **${res.ambiguousContacts.length} kontak** yang mendekati **"${spec.params.contact}"** di WhatsApp Web. Pilih kontak tujuan di bawah:`,
      result: res,
      ambiguousContacts: res.ambiguousContacts,
      pendingMessageText: spec.params.text,
      pendingContactQuery: spec.params.contact,
    };
  }

  // If fast-path didn't verify cleanly (e.g. CDP off for WA Web, or video still paused),
  // seamlessly fall through to the Fast-Model LLM agent so it can recover intelligently!
  if (!res.ok || res.verifiedChanged === false) {
    return { matched: false };
  }
  if (spec.params.action === "search_youtube" && spec.params.autoplay && res.videoState?.paused) {
    return { matched: false };
  }

  return {
    matched: true,
    label: spec.label,
    reply: spec.formatReply(res),
    result: res,
  };
}
