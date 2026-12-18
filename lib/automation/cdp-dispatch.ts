import "server-only";

import {
  cdpBatchActions,
  cdpCheckPageHealth,
  cdpClickText,
  cdpControlVideo,
  cdpEvalJs,
  cdpExtractPageContent,
  cdpGoogleFormsBuild,
  cdpNavigate,
  cdpPressKey,
  cdpScroll,
  cdpSearchYouTube,
  cdpTypeText,
  cdpWhatsAppSend,
  getCdpStatus,
} from "@/lib/browser-cdp";
import type { ControlAppParams, ControlAppResult } from "./types";

const CDP_REQUIRED_ACTIONS = new Set<ControlAppParams["action"]>([
  "batch",
  "eval_js",
  "whatsapp_send",
  "google_forms_build",
  "check_page_health",
]);

const BROWSER_ONLY_ACTIONS = new Set<ControlAppParams["action"]>([
  "navigate_url",
  "search_youtube",
  "batch",
  "eval_js",
  "whatsapp_send",
  "google_forms_build",
  "check_page_health",
  "extract_page",
]);

export function isBrowserTarget(app?: string): boolean {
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

export function isBrowserContext(
  params: ControlAppParams,
  isExplicitNativeMouseAction: boolean
): boolean {
  return (
    !isExplicitNativeMouseAction &&
    (BROWSER_ONLY_ACTIONS.has(params.action) ||
      Boolean(params.tabMatch) ||
      isBrowserTarget(params.app))
  );
}

function wrapCdpResult(res: ControlAppResult, browser?: string): ControlAppResult {
  return { ...res, app: browser || "brave", restoredPreviousWindow: false };
}

async function runCdpMedia(
  params: ControlAppParams,
  tabMatch: string | undefined,
  browser: string | undefined
): Promise<ControlAppResult | null> {
  const mAct = params.mediaAction || "play_pause";
  if (mAct === "volume_up" || mAct === "volume_down") return null;
  const res = await cdpControlVideo(mAct, tabMatch || "youtube");
  return res.ok ? wrapCdpResult(res, browser) : null;
}

async function runCdpClick(
  params: ControlAppParams,
  tabMatch: string | undefined,
  browser: string | undefined
): Promise<ControlAppResult | null> {
  if (!params.elementName && !params.selector) return null;
  const cdpBtn: "left" | "right" | "double" =
    params.button === "right" || params.button === "double" ? params.button : "left";
  const res = await cdpClickText(params.elementName || "", tabMatch, params.selector, cdpBtn);
  return res.ok ? wrapCdpResult(res, browser) : null;
}

async function runCdpScroll(
  params: ControlAppParams,
  tabMatch: string | undefined,
  browser: string | undefined
): Promise<ControlAppResult | null> {
  if (params.direction === "left" || params.direction === "right") return null;
  const cdpDir: "up" | "down" = params.direction === "up" ? "up" : "down";
  const res = await cdpScroll(cdpDir, params.amount ?? 5, tabMatch);
  return res.ok ? wrapCdpResult(res, browser) : null;
}

async function dispatchCdpInteraction(
  params: ControlAppParams,
  tabMatch: string | undefined,
  browser: string | undefined
): Promise<ControlAppResult | null> {
  switch (params.action) {
    case "media":
      return runCdpMedia(params, tabMatch, browser);
    case "click_element":
      return runCdpClick(params, tabMatch, browser);
    case "type_text": {
      const res = await cdpTypeText(params.text ?? "", {
        elementName: params.elementName,
        selector: params.selector,
        clearFirst: params.clearFirst,
        pressEnter: params.pressEnter,
        tabMatch,
      });
      return res.ok ? wrapCdpResult(res, browser) : null;
    }
    case "press_key": {
      if (!params.keys) return null;
      const res = await cdpPressKey(params.keys, tabMatch);
      return res.ok ? wrapCdpResult(res, browser) : null;
    }
    case "scroll":
      return runCdpScroll(params, tabMatch, browser);
    default:
      return null;
  }
}

async function runCdpSearchYoutube(
  params: ControlAppParams,
  tabMatch: string | undefined,
  browser: string | undefined
): Promise<ControlAppResult> {
  const q = (params.query || params.text || "").trim();
  if (!q) return { ok: false, error: "query is required for search_youtube." };
  return wrapCdpResult(
    await cdpSearchYouTube(q, Boolean(params.autoplay), tabMatch || "youtube"),
    browser
  );
}

async function runCdpNavigate(
  params: ControlAppParams,
  tabMatch: string | undefined,
  browser: string | undefined
): Promise<ControlAppResult> {
  const rawUrl = (params.url || params.target || params.text || "").trim();
  if (!rawUrl) return { ok: false, error: "url is required for navigate_url." };
  return wrapCdpResult(await cdpNavigate(rawUrl, tabMatch, Boolean(params.openNewTab)), browser);
}

async function dispatchCdpDirectAction(
  params: ControlAppParams,
  tabMatch: string | undefined,
  browser: string | undefined
): Promise<ControlAppResult | null> {
  switch (params.action) {
    case "extract_page":
      return wrapCdpResult(
        await cdpExtractPageContent({
          tabMatch,
          selector: params.selector,
          mode: params.extractMode,
        }),
        browser
      );
    case "check_page_health":
      return wrapCdpResult(await cdpCheckPageHealth(tabMatch), browser);
    case "whatsapp_send": {
      const payload =
        params.messages && params.messages.length > 0 ? params.messages : params.text || "";
      return wrapCdpResult(await cdpWhatsAppSend(params.contact || "", payload), browser);
    }
    case "google_forms_build":
      return wrapCdpResult(
        await cdpGoogleFormsBuild(
          {
            title: params.formTitle,
            description: params.formDescription,
            questions: params.questions,
          },
          tabMatch || "docs.google.com/forms"
        ),
        browser
      );
    case "search_youtube":
      return runCdpSearchYoutube(params, tabMatch, browser);
    case "navigate_url":
      return runCdpNavigate(params, tabMatch, browser);
    case "batch":
      return wrapCdpResult(await cdpBatchActions(params.steps ?? [], tabMatch), browser);
    case "eval_js":
      return wrapCdpResult(await cdpEvalJs(params.script ?? "", tabMatch), browser);
    default:
      return null;
  }
}

export async function dispatchCdpControlAction(
  params: ControlAppParams
): Promise<ControlAppResult | null> {
  const cdp = await getCdpStatus();
  if (!cdp.connected) {
    if (CDP_REQUIRED_ACTIONS.has(params.action)) {
      return {
        ok: false,
        method: `cdp_${params.action}`,
        error:
          "Browser Background Control (CDP port 9222) is not active yet. Call control_app(action='enable_browser_cdp', app='brave') or ask the user to enable CDP via QuestionDock first!",
      };
    }
    return null;
  }

  const tabMatch = params.tabMatch || params.app || undefined;
  const direct = await dispatchCdpDirectAction(params, tabMatch, cdp.browser);
  if (direct) return direct;
  return dispatchCdpInteraction(params, tabMatch, cdp.browser);
}
