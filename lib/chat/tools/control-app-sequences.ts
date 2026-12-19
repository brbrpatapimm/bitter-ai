import { isOneOf, readTrimmedString, readOptionalString, readOptionalNumber } from "@/lib/chat/tools/arguments";
import { type ControlAppParams } from "@/lib/app-automation";
import { type MouseSequenceStep } from "@/lib/mouse-control";

function readCoordinate(primary: unknown, fallback: unknown) {
  return readOptionalNumber(primary) ?? readOptionalNumber(fallback);
}

export function normalizeBatchSteps(args: Record<string, unknown>) {
  const rawSteps = Array.isArray(args.steps) ? args.steps : undefined;
  const normalizedBatchSteps: ControlAppParams["steps"] = rawSteps
    ? rawSteps
        .slice(0, 30)
        .map((item) => {
          const rec = (item && typeof item === "object" ? item : {}) as Record<
            string,
            unknown
          >;
          const rawStepAct = String(rec.action ?? "click");
          const stepAct: NonNullable<ControlAppParams["steps"]>[number]["action"] =
            isOneOf(rawStepAct, ["click", "type", "press_key", "scroll", "wait", "eval_js", "navigate"])
              ? rawStepAct
              : "click";
          return {
            action: stepAct,
            elementName:
              typeof rec.element_name === "string"
                ? rec.element_name.trim()
                : readTrimmedString(rec.elementName),
            selector:
              readTrimmedString(rec.selector),
            text: readOptionalString(rec.text),
            clearFirst:
              typeof rec.clear_first === "boolean"
                ? rec.clear_first
                : typeof rec.clearFirst === "boolean"
                  ? rec.clearFirst
                  : undefined,
            pressEnter: Boolean(rec.press_enter ?? rec.pressEnter),
            keys: readTrimmedString(rec.keys),
            direction:
              rec.direction === "up" ? ("up" as const) : ("down" as const),
            amount: readOptionalNumber(rec.amount),
            waitMs:
              readCoordinate(rec.wait_ms, rec.waitMs),
            script: readOptionalString(rec.script),
            url: readTrimmedString(rec.url),
          };
        })
    : undefined;
  return normalizedBatchSteps;
}

export function normalizeMouseSteps(args: Record<string, unknown>) {
  const rawMouseSteps = Array.isArray(args.mouse_steps)
    ? args.mouse_steps
    : Array.isArray(args.mouseSteps)
      ? args.mouseSteps
      : undefined;
  const normalizedMouseSteps: ControlAppParams["mouseSteps"] = rawMouseSteps
    ? rawMouseSteps.slice(0, 12).map((item) => {
        const rec = (item && typeof item === "object" ? item : {}) as Record<
          string,
          unknown
        >;
        const rawStepAct = String(rec.action ?? "move");
        const stepAct: MouseSequenceStep["action"] =
          isOneOf(rawStepAct, ["move", "click", "drag", "scroll", "wait", "type", "press_key"])
            ? rawStepAct
            : "move";
        const rawBtn = String(rec.button ?? "");
        const stepBtn: MouseSequenceStep["button"] =
          isOneOf(rawBtn, ["right", "double", "triple", "middle", "left"])
            ? rawBtn
            : undefined;
        const rawDir = String(rec.direction ?? "");
        const stepDir: MouseSequenceStep["direction"] =
          isOneOf(rawDir, ["up", "down", "left", "right"])
            ? rawDir
            : undefined;
        return {
          action: stepAct,
          x: readOptionalNumber(rec.x),
          y: readOptionalNumber(rec.y),
          xPct:
            readCoordinate(rec.x_pct, rec.xPct),
          yPct:
            readCoordinate(rec.y_pct, rec.yPct),
          fromX:
            readCoordinate(rec.from_x, rec.fromX),
          fromY:
            readCoordinate(rec.from_y, rec.fromY),
          fromXPct:
            readCoordinate(rec.from_x_pct, rec.fromXPct),
          fromYPct:
            readCoordinate(rec.from_y_pct, rec.fromYPct),
          toX:
            readCoordinate(rec.to_x, rec.toX),
          toY:
            readCoordinate(rec.to_y, rec.toY),
          toXPct:
            readCoordinate(rec.to_x_pct, rec.toXPct),
          toYPct:
            readCoordinate(rec.to_y_pct, rec.toYPct),
          button: stepBtn,
          direction: stepDir,
          scrollAmount:
            readCoordinate(rec.scroll_amount, rec.scrollAmount),
          durationMs:
            readCoordinate(rec.duration_ms, rec.durationMs),
          waitMs:
            readCoordinate(rec.wait_ms, rec.waitMs),
          screen: typeof rec.screen === "boolean" ? rec.screen : undefined,
          label: readTrimmedString(rec.label),
          text: readOptionalString(rec.text),
          clearFirst:
            typeof rec.clear_first === "boolean"
              ? rec.clear_first
              : typeof rec.clearFirst === "boolean"
                ? rec.clearFirst
                : undefined,
          pressEnter:
            typeof rec.press_enter === "boolean"
              ? rec.press_enter
              : typeof rec.pressEnter === "boolean"
                ? rec.pressEnter
                : undefined,
          keys: readTrimmedString(rec.keys),
        };
      })
    : undefined;
  return normalizedMouseSteps;
}
