import { readTrimmedString, readOptionalNumber, isOneOf, readOptionalString } from "@/lib/chat/tools/arguments";
import { type ControlAppParams } from "@/lib/app-automation";

import { normalizeBatchSteps, normalizeMouseSteps } from "./control-app-sequences";

export function parseControlAppParams(args: Record<string, unknown>, controlDeviceAuthorized: boolean) {
  const rawAction = String(args.action ?? "media");
  const allowedActions = new Set<ControlAppParams["action"]>([
    "list_apps",
    "list_tabs",
    "enable_browser_cdp",
    "search_youtube",
    "navigate_url",
    "click_element",
    "click_xy",
    "mouse_position",
    "mouse_move",
    "mouse_click",
    "mouse_drag",
    "mouse_sequence",
    "type_text",
    "press_key",
    "media",
    "scroll",
    "window",
    "launch",
    "batch",
    "eval_js",
    "whatsapp_send",
    "google_forms_build",
    "check_page_health",
    "extract_page",
  ]);
  const action: ControlAppParams["action"] = allowedActions.has(
    rawAction as ControlAppParams["action"]
  )
    ? (rawAction as ControlAppParams["action"])
    : "media";

  const normalizedBatchSteps = normalizeBatchSteps(args);

  const normalizedMouseSteps = normalizeMouseSteps(args);

  const ctrlParams: ControlAppParams = {
    app: readTrimmedString(args.app),
    action,
    search: readTrimmedString(args.search),
    url: readTrimmedString(args.url),
    openNewTab: Boolean(args.open_new_tab),
    query: readTrimmedString(args.query),
    autoplay: Boolean(args.autoplay),
    tabMatch: readTrimmedString(args.tab_match),
    elementName:
      readTrimmedString(args.element_name),
    selector: readTrimmedString(args.selector),
    clearFirst:
      typeof args.clear_first === "boolean" ? args.clear_first : undefined,
    screen: typeof args.screen === "boolean" ? args.screen : undefined,
    x: readOptionalNumber(args.x),
    y: readOptionalNumber(args.y),
    xPct: readOptionalNumber(args.x_pct),
    yPct: readOptionalNumber(args.y_pct),
    fromX: readOptionalNumber(args.from_x),
    fromY: readOptionalNumber(args.from_y),
    fromXPct: readOptionalNumber(args.from_x_pct),
    fromYPct: readOptionalNumber(args.from_y_pct),
    toX: readOptionalNumber(args.to_x),
    toY: readOptionalNumber(args.to_y),
    toXPct: readOptionalNumber(args.to_x_pct),
    toYPct: readOptionalNumber(args.to_y_pct),
    durationMs: readOptionalNumber(args.duration_ms),
    button:
      isOneOf(args.button, ["right", "double", "triple", "middle"])
        ? args.button
        : "left",
    text: readOptionalString(args.text),
    pressEnter: Boolean(args.press_enter),
    keys: readTrimmedString(args.keys),
    mediaAction:
      isOneOf(args.media_action, ["play", "pause", "next", "previous", "mute", "volume_up", "volume_down"])
        ? args.media_action
        : "play_pause",
    direction:
      isOneOf(args.direction, ["up", "left", "right"])
        ? args.direction
        : "down",
    amount: readOptionalNumber(args.amount),
    windowAction:
      isOneOf(args.window_action, ["minimize", "maximize", "restore", "close"])
        ? args.window_action
        : "focus",
    target: readTrimmedString(args.target),
    script: readOptionalString(args.script),
    steps: normalizedBatchSteps,
    mouseSteps: normalizedMouseSteps,
    keepFocus: controlDeviceAuthorized,
    contact: readTrimmedString(args.contact),
    messages: Array.isArray(args.messages)
      ? args.messages
          .map((m) => String(m ?? "").trim())
          .filter(Boolean)
          .slice(0, 15)
      : undefined,
    extractMode:
      isOneOf(args.extract_mode, ["article", "tables", "items", "forms", "links"])
        ? args.extract_mode
        : "auto",
    formTitle:
      readTrimmedString(args.form_title),
    formDescription:
      readTrimmedString(args.form_description),
    questions: Array.isArray(args.questions)
      ? args.questions.slice(0, 15).map((q) => {
          const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
          return {
            question: String(rec.question ?? "").trim(),
            options: Array.isArray(rec.options)
              ? rec.options.map((o) => String(o ?? "").trim()).filter(Boolean)
              : undefined,
          };
        })
      : undefined,
  };
  return ctrlParams;
}
