export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MousePoint {
  x: number;
  y: number;
}

export type KillSwitchReason =
  | "esc_pressed"
  | "corner_failsafe"
  | "manual_mouse_override";

export const KILL_SWITCH_CORNER_PX = 4;
export const MANUAL_OVERRIDE_THRESHOLD_PX = 38;
export const MIN_MOVE_DURATION_MS = 80;
export const MAX_MOVE_DURATION_MS = 1_500;
export const DEFAULT_MOVE_DURATION_MS = 240;

function clamp(val: number, min: number, max: number): number {
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

export function clampDurationMs(
  ms?: number,
  fallback = DEFAULT_MOVE_DURATION_MS
): number {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return fallback;
  return Math.round(clamp(ms, MIN_MOVE_DURATION_MS, MAX_MOVE_DURATION_MS));
}

export function clampScrollAmount(amount?: number, fallback = 3): number {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return fallback;
  return Math.round(clamp(amount, 1, 12));
}

export function resolveScreenCoordinate(opts: {
  x?: number;
  y?: number;
  xPct?: number;
  yPct?: number;
  bounds: ScreenRect;
  absolute?: boolean;
}): MousePoint {
  const { bounds, absolute = false } = opts;
  const maxW = Math.max(1, Math.round(bounds.width));
  const maxH = Math.max(1, Math.round(bounds.height));
  const minX = Math.round(bounds.left);
  const maxX = minX + maxW - 1;
  const minY = Math.round(bounds.top);
  const maxY = minY + maxH - 1;

  let rawX: number;
  if (typeof opts.xPct === "number" && Number.isFinite(opts.xPct)) {
    const pctX = clamp(opts.xPct, 0, 100);
    rawX = minX + (maxW * pctX) / 100;
  } else if (typeof opts.x === "number" && Number.isFinite(opts.x)) {
    rawX = absolute ? opts.x : minX + opts.x;
  } else {
    rawX = minX + maxW / 2;
  }

  let rawY: number;
  if (typeof opts.yPct === "number" && Number.isFinite(opts.yPct)) {
    const pctY = clamp(opts.yPct, 0, 100);
    rawY = minY + (maxH * pctY) / 100;
  } else if (typeof opts.y === "number" && Number.isFinite(opts.y)) {
    rawY = absolute ? opts.y : minY + opts.y;
  } else {
    rawY = minY + maxH / 2;
  }

  return {
    x: Math.round(clamp(rawX, minX, maxX)),
    y: Math.round(clamp(rawY, minY, maxY)),
  };
}

export function generateSmoothMousePath(
  from: MousePoint,
  to: MousePoint,
  steps?: number
): MousePoint[] {
  const startX = Math.round(from.x);
  const startY = Math.round(from.y);
  const endX = Math.round(to.x);
  const endY = Math.round(to.y);
  const dx = endX - startX;
  const dy = endY - startY;
  const dist = Math.hypot(dx, dy);

  const count =
    typeof steps === "number" && Number.isFinite(steps)
      ? Math.round(clamp(steps, 1, 64))
      : Math.max(8, Math.min(32, Math.round(dist / 28)));

  const path: MousePoint[] = [];
  for (let i = 1; i <= count; i++) {
    if (i === count) {
      path.push({ x: endX, y: endY });
      break;
    }
    const t = i / count;
    const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    path.push({
      x: Math.round(startX + dx * ease),
      y: Math.round(startY + dy * ease),
    });
  }
  return path;
}

export function isInKillSwitchCorner(
  pt: MousePoint,
  primaryOrigin: MousePoint = { x: 0, y: 0 }
): boolean {
  return (
    pt.x >= primaryOrigin.x &&
    pt.x <= primaryOrigin.x + KILL_SWITCH_CORNER_PX &&
    pt.y >= primaryOrigin.y &&
    pt.y <= primaryOrigin.y + KILL_SWITCH_CORNER_PX
  );
}

export function isManualMouseTakeover(
  actual: MousePoint,
  expected: MousePoint,
  thresholdPx = MANUAL_OVERRIDE_THRESHOLD_PX
): boolean {
  return (
    Math.abs(actual.x - expected.x) > thresholdPx ||
    Math.abs(actual.y - expected.y) > thresholdPx
  );
}

const FATAL_PROCESS_RE =
  /^(?:consent|credentialuibroker|secinit|smartscreen|diskpart|regedit|bcdedit)(?:\.exe)?$/i;

const FATAL_TITLE_RE =
  /\b(?:user account control|windows security|keamanan windows|bitlocker|format disk|registry editor)\b/i;

export function isBlockedFatalWindow(
  processName?: string,
  windowTitle?: string
): { blocked: boolean; reason?: string } {
  const cleanProc = (processName || "").trim();
  const cleanTitle = (windowTitle || "").trim();

  if (cleanProc && FATAL_PROCESS_RE.test(cleanProc)) {
    return {
      blocked: true,
      reason: `Blocked: cannot automate elevated or protected OS process "${cleanProc}".`,
    };
  }
  if (cleanTitle && FATAL_TITLE_RE.test(cleanTitle)) {
    return {
      blocked: true,
      reason: `Blocked: cannot automate elevated OS security dialog "${cleanTitle}".`,
    };
  }
  return { blocked: false };
}

const FATAL_TARGET_LABEL_RE =
  /\b(?:buy|pay|checkout|purchase|place order|transfer|send money|confirm payment|delete|remove permanently|empty recycle bin|uninstall|format|erase|wipe|shut ?down|restart|bayar|beli sekarang|hapus permanen|kirim uang|transfer dana|factory reset)\b/i;

export function isFatalTargetLabel(label?: string): boolean {
  if (!label) return false;
  return FATAL_TARGET_LABEL_RE.test(label);
}

const CONTROL_DEVICE_SLASH_RE = /^\s*\/control-device(?:\s+([\s\S]*))?$/i;

export interface ParsedControlDeviceCommand {
  invoked: boolean;
  instruction: string;
}

/**
 * Parses `/control-device [instruction]` from a raw user message.
 */
export function parseControlDeviceCommand(input: string): ParsedControlDeviceCommand {
  const match = (input || "").match(CONTROL_DEVICE_SLASH_RE);
  if (!match) {
    return {
      invoked: false,
      instruction: (input || "").trim(),
    };
  }
  return {
    invoked: true,
    instruction: (match[1] || "").trim(),
  };
}

export interface ControlDeviceAuthContext {
  message: string;
  directSlashCommand?: string | null;
  history?: ReadonlyArray<{ role: string; content: string }>;
}

const STOP_CONTROL_DEVICE_RE =
  /^(?:stop|berhenti|hentikan|matikan|exit|keluar|selesai)(?:\s+(?:sampai\s+sini|control|kendali|device|semua|disini|di\s+sini))?[.!\s]*$/i;

/**
 * Session-scoped fail-closed authorization gate: Computer Use tools and fast-paths
 * are active when `/control-device` is invoked OR inside a conversation that already
 * invoked `/control-device` (until the user explicitly sends a stop command).
 */
export function isControlDeviceAuthorized(ctx: ControlDeviceAuthContext): boolean {
  if (ctx.directSlashCommand === "control-device") {
    return true;
  }
  if (parseControlDeviceCommand(ctx.message).invoked) {
    return true;
  }

  const trimmed = (ctx.message || "").trim();
  if (STOP_CONTROL_DEVICE_RE.test(trimmed)) {
    return false;
  }

  const history = ctx.history || [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry || entry.role !== "user") continue;
    const prevText = (entry.content || "").trim();
    if (STOP_CONTROL_DEVICE_RE.test(prevText)) {
      return false;
    }
    if (parseControlDeviceCommand(prevText).invoked) {
      return true;
    }
  }
  return false;
}

export interface MouseSequenceStep {
  action: "move" | "click" | "drag" | "scroll" | "wait" | "type" | "press_key";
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
  button?: "left" | "right" | "middle" | "double" | "triple";
  direction?: "up" | "down" | "left" | "right";
  scrollAmount?: number;
  durationMs?: number;
  waitMs?: number;
  screen?: boolean;
  label?: string;
  text?: string;
  clearFirst?: boolean;
  pressEnter?: boolean;
  keys?: string;
}

export interface ComputerUseGuardResult {
  allowed: boolean;
  reason?: string;
  count: number;
}

/**
 * Bitter Device per-turn circuit breaker & sticky kill-switch latch for Computer Use.
 */
export class ComputerUseActionGuard {
  private readonly maxActionsPerTurn: number;
  private readonly maxConsecutiveDuplicates: number;
  private actionCount = 0;
  private lastSignature: string | null = null;
  private consecutiveDuplicates = 0;
  private killSwitchLatched = false;
  private killSwitchReason: string | null = null;

  constructor(options?: {
    maxActionsPerTurn?: number;
    maxConsecutiveDuplicates?: number;
  }) {
    this.maxActionsPerTurn = Math.max(1, options?.maxActionsPerTurn ?? 24);
    this.maxConsecutiveDuplicates = Math.max(
      1,
      options?.maxConsecutiveDuplicates ?? 3
    );
  }

  latchKillSwitch(reason: string): void {
    this.killSwitchLatched = true;
    this.killSwitchReason =
      reason || "Emergency kill-switch triggered by user input.";
  }

  isHalted(): { halted: boolean; reason?: string } {
    if (!this.killSwitchLatched) return { halted: false };
    return {
      halted: true,
      reason:
        this.killSwitchReason ||
        "Emergency kill-switch triggered by user input.",
    };
  }

  checkAndRecord(
    actionName: string,
    payload?: unknown,
    options?: { readOnly?: boolean }
  ): ComputerUseGuardResult {
    if (this.killSwitchLatched) {
      return {
        allowed: false,
        reason:
          this.killSwitchReason ||
          "Computer Use halted: emergency kill-switch is latched for this turn.",
        count: this.actionCount,
      };
    }

    const isReadOnly = Boolean(options?.readOnly);
    if (!isReadOnly && this.actionCount >= this.maxActionsPerTurn) {
      return {
        allowed: false,
        reason: `Bitter Device circuit breaker: reached max ${this.maxActionsPerTurn} computer-use actions in a single turn.`,
        count: this.actionCount,
      };
    }

    let serialized = "";
    try {
      serialized = JSON.stringify(payload ?? {});
    } catch {
      serialized = String(payload ?? "");
    }
    const signature = `${actionName}:${serialized}`;
    const nextConsecutive =
      signature === this.lastSignature ? this.consecutiveDuplicates + 1 : 1;

    if (nextConsecutive > this.maxConsecutiveDuplicates) {
      return {
        allowed: false,
        reason: `Bitter Device loop breaker: "${actionName}" repeated consecutively more than ${this.maxConsecutiveDuplicates} times without changing parameters.`,
        count: this.actionCount,
      };
    }

    this.lastSignature = signature;
    this.consecutiveDuplicates = nextConsecutive;
    if (!isReadOnly) {
      this.actionCount += 1;
    }

    return {
      allowed: true,
      count: this.actionCount,
    };
  }

  getStats() {
    return {
      actionCount: this.actionCount,
      consecutiveDuplicates: this.consecutiveDuplicates,
      killSwitchLatched: this.killSwitchLatched,
      killSwitchReason: this.killSwitchReason,
    };
  }
}

const PREMATURE_TUTORIAL_COORD_RE = /(?:x_pct|y_pct|^\s*steps:|^\s*langkah\b)/im;
const PREMATURE_TUTORIAL_INSTR_RE =
  /(?:\b(?:click|klik|tap|press|tekan|ketik|type|pilih|select)\b[^\n.]{0,50}\b(?:search bar|kotak pencarian|tombol play|play button|thumbnail|game card|enter)\b|\b(?:click|klik|ketik|tekan)\b[^\n.]{0,60}(?:→|->|\bthen\b|\blalu\b|\bkemudian\b))/i;

/**
 * Detects when an authorized `/control-device` turn emits manual click/type instructions
 * instead of actually invoking `control_app` to perform them.
 */
export function looksLikePrematureManualTutorial(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean) return false;
  return (
    PREMATURE_TUTORIAL_COORD_RE.test(clean) || PREMATURE_TUTORIAL_INSTR_RE.test(clean)
  );
}
