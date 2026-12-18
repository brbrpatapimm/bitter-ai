import "server-only";

import {
  cdpInspectDom,
  enableBrowserBackgroundControl,
  getCdpStatus,
} from "@/lib/browser-cdp";
import { clampDurationMs, clampScrollAmount } from "@/lib/mouse-control";
import {
  dispatchCdpControlAction,
  isBrowserContext,
  isBrowserTarget,
} from "./cdp-dispatch";
import { getPersistentWorker } from "./ps-worker";
import { evaluateAppControlSafety } from "./safety";
import type { ControlAppParams, ControlAppResult, InspectAppUiResult } from "./types";
import { listBrowserTabsViaUia } from "./uia-tabs";

const NATIVE_MOUSE_ACTIONS = new Set<ControlAppParams["action"]>([
  "mouse_position",
  "mouse_move",
  "mouse_click",
  "mouse_drag",
  "mouse_sequence",
]);

const NATIVE_NON_BROWSER_APP_RE =
  /^(?:roblox(?:playerbeta)?|notepad|vlc|calc(?:ulator)?|paint|steam|explorer)$/i;

const DOM_ONLY_ACTIONS = new Set<ControlAppParams["action"]>([
  "batch",
  "eval_js",
  "extract_page",
  "navigate_url",
]);

/**
 * Inspects interactive UI elements of any open Windows app:
 * - For Brave/Chrome/Edge with CDP enabled: reads the live DOM in <50ms purely in background.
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

async function handleEnableCdp(params: ControlAppParams): Promise<ControlAppResult> {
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

async function handleListTabs(params: ControlAppParams): Promise<ControlAppResult> {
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

  const uiaRes = await listBrowserTabsViaUia(params.app);
  if (uiaRes) return uiaRes;

  return {
    ok: false,
    method: "cdp_list_tabs",
    error:
      "Browser Background Control (CDP port 9222) is not enabled and no Chromium browser window tabs could be read via UIAutomation. Open Brave/Chrome/Edge or call control_app(action='enable_browser_cdp', app='brave').",
  };
}

function normalizeNativeParams(params: ControlAppParams): ControlAppParams {
  if (params.action === "search_youtube") {
    return {
      ...params,
      app: params.app || "brave",
      action: "navigate_url",
      url: `https://www.youtube.com/results?search_query=${encodeURIComponent(
        (params.query || params.text || "").trim()
      )}`,
    };
  }
  return {
    ...params,
    ...(params.durationMs !== undefined ? { durationMs: clampDurationMs(params.durationMs) } : {}),
    ...(params.amount !== undefined ? { amount: clampScrollAmount(params.amount) } : {}),
  };
}

/**
 * Controls any desktop application using Bitter AI's Ultra-Responsive 2-Tier Architecture:
 * 1. Full Chrome DevTools Protocol (CDP port 9222) for Brave/Chrome/Edge.
 * 2. Warm Persistent Windows PowerShell Worker (UI Automation + Atomic Clipboard + Verified Close).
 */
export async function controlDesktopApp(params: ControlAppParams): Promise<ControlAppResult> {
  if (process.platform !== "win32") {
    return { ok: false, error: "Desktop app control is only supported on Windows." };
  }

  if (params.action === "enable_browser_cdp") return handleEnableCdp(params);
  if (params.action === "list_tabs") return handleListTabs(params);

  const safety = evaluateAppControlSafety(params);
  if (safety.hardBlocked) {
    return {
      ok: false,
      blockedFatalWindow: true,
      error: safety.reason || "Blocked: cannot automate elevated OS security dialogs.",
    };
  }

  const isNativeNonBrowserApp =
    Boolean(params.app) && NATIVE_NON_BROWSER_APP_RE.test((params.app || "").trim());
  if (isNativeNonBrowserApp && DOM_ONLY_ACTIONS.has(params.action)) {
    return {
      ok: false,
      method: `native_guard_${params.action}`,
      error: `${params.app} is a native Windows/Direct3D desktop app (not a Chromium browser). Do NOT call DOM/CDP actions or detour to Brave — use capture_screenshot(app='${params.app}') and control_app(action='mouse_sequence' | 'mouse_click' | 'type_text') directly inside ${params.app}.`,
    };
  }

  if (isBrowserContext(params, NATIVE_MOUSE_ACTIONS.has(params.action))) {
    const cdpRes = await dispatchCdpControlAction(params);
    if (cdpRes) return cdpRes;
  }

  const requestedAutoplayWithoutCdp =
    params.action === "search_youtube" && Boolean(params.autoplay);
  const effectiveParams = normalizeNativeParams(params);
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
    return { ...nativeRes, elapsedMs };
  } catch (err) {
    return {
      ok: false,
      elapsedMs: Date.now() - nativeStartedAt,
      error: err instanceof Error ? err.message : "Failed to control desktop application",
    };
  }
}
