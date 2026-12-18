import { isBlockedFatalWindow, isFatalTargetLabel } from "@/lib/mouse-control";
import type { ControlAppParams } from "./types";

const SENSITIVE_ELEMENT_RE =
  /\b(buy|pay|checkout|purchase|place order|transfer|send money|confirm payment|delete|remove permanently|uninstall|format|erase|wipe|shut ?down|restart|sign out|log ?out|bayar|beli sekarang|hapus permanen|kirim formulir|submit form|kirim jawaban|send email|kirim email|publish)\b/i;

const SENSITIVE_SCRIPT_RE =
  /\b(checkout|purchase|placeOrder|transferMoney|confirmPayment|deleteAccount|removeAccount|signOut|logOut|bayar|hapusPermanen)\b|\.(submit)\s*\(/i;

const SENSITIVE_KEY_RE = /\b(alt\+f4|ctrl\+alt\+del|win\+l)\b/i;
const SENSITIVE_LAUNCH_RE = /\b(format|diskpart|regedit|shutdown|bcdedit|cipher)\b/i;

const MOUSE_WINDOW_CHECK_ACTIONS = new Set<ControlAppParams["action"]>([
  "mouse_move",
  "mouse_click",
  "mouse_drag",
  "mouse_sequence",
  "click_xy",
]);

const ELEMENT_CHECK_ACTIONS = new Set<ControlAppParams["action"]>([
  "click_element",
  "type_text",
  "mouse_click",
]);

export interface AppControlSafetyVerdict {
  sensitive: boolean;
  hardBlocked?: boolean;
  reason?: string;
}

function evaluateMouseSequenceSafety(params: ControlAppParams): AppControlSafetyVerdict | null {
  if (params.action !== "mouse_sequence" || !Array.isArray(params.mouseSteps)) return null;
  for (const s of params.mouseSteps) {
    if (s.label && (isFatalTargetLabel(s.label) || SENSITIVE_ELEMENT_RE.test(s.label))) {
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
  return null;
}

function evaluateBatchSafety(params: ControlAppParams): AppControlSafetyVerdict | null {
  if (params.action !== "batch" || !Array.isArray(params.steps)) return null;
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
        reason:
          "Batch contains a browser script that may submit, pay, or delete data and requires confirmation.",
      };
    }
  }
  return null;
}

function evaluateWindowAndKeySafety(params: ControlAppParams): AppControlSafetyVerdict | null {
  if (MOUSE_WINDOW_CHECK_ACTIONS.has(params.action)) {
    const winBlock = isBlockedFatalWindow(params.app, params.target || params.elementName);
    if (winBlock.blocked) {
      return { sensitive: true, hardBlocked: true, reason: winBlock.reason };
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
  return null;
}

function evaluateElementAndScriptSafety(params: ControlAppParams): AppControlSafetyVerdict | null {
  if (
    ELEMENT_CHECK_ACTIONS.has(params.action) &&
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
  if (params.action === "launch" && params.target && SENSITIVE_LAUNCH_RE.test(params.target)) {
    return {
      sensitive: true,
      reason: `Launching system utility "${params.target}" requires your confirmation.`,
    };
  }
  return null;
}

export function evaluateAppControlSafety(params: ControlAppParams): AppControlSafetyVerdict {
  return (
    evaluateWindowAndKeySafety(params) ||
    evaluateElementAndScriptSafety(params) ||
    evaluateMouseSequenceSafety(params) ||
    evaluateBatchSafety(params) || { sensitive: false }
  );
}
