import "server-only";

import { listCdpPageTabs, pickBestTab } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpActionResult } from "./types";

const PAGE_HEALTH_SCRIPT = `(() => {
  const docEl = document.documentElement;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const overflowPx = Math.max(0, Math.round((docEl.scrollWidth || 0) - vw));
  const brokenImages = Array.from(document.querySelectorAll('img'))
    .filter((img) => img.complete && img.naturalWidth === 0)
    .map((img) => img.getAttribute('src') || img.alt || '(unnamed img)')
    .slice(0, 8);
  const errorOverlays = [];
  const nextPortal = document.querySelector('nextjs-portal');
  if (nextPortal?.shadowRoot?.textContent?.trim()) {
    errorOverlays.push('Next.js Overlay: ' + nextPortal.shadowRoot.textContent.trim().slice(0, 260));
  }
  const viteOverlay = document.querySelector('vite-error-overlay');
  if (viteOverlay?.shadowRoot?.textContent?.trim()) {
    errorOverlays.push('Vite Overlay: ' + viteOverlay.shadowRoot.textContent.trim().slice(0, 260));
  }
  const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
  if (/application error|unhandled runtime error|hydration failed|server error/i.test(bodyText.slice(0, 1000))) {
    errorOverlays.push('Runtime error text detected on page: ' + bodyText.slice(0, 260));
  }
  const interactiveCount = document.querySelectorAll('a, button, input, textarea, select, [role="button"]').length;
  return {
    url: location.href,
    title: document.title,
    viewport: { width: vw, height: vh },
    hasHorizontalOverflow: overflowPx > 2,
    overflowPx,
    brokenImages,
    errorOverlays,
    textSample: bodyText.slice(0, 320),
    interactiveCount,
  };
})()`;

export async function cdpCheckPageHealth(
  tabMatch?: string,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port, true);
  const tab =
    (tabMatch ? pickBestTab(tabs, tabMatch) : null) ??
    tabs.find((t) => /localhost|127\.0\.0\.1|file:\/\//i.test(t.url)) ??
    tabs[0];

  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_check_page_health",
      error: "No open browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const report = await session.evalJson<{
      url: string;
      title: string;
      viewport: { width: number; height: number };
      hasHorizontalOverflow: boolean;
      overflowPx: number;
      brokenImages: string[];
      errorOverlays: string[];
      textSample: string;
      interactiveCount: number;
    }>(PAGE_HEALTH_SCRIPT);

    if (!report) {
      return {
        ok: false,
        method: "cdp_check_page_health",
        error: "Could not inspect page health via CDP.",
      };
    }

    const healthy =
      report.errorOverlays.length === 0 &&
      report.brokenImages.length === 0 &&
      !report.hasHorizontalOverflow;

    const issues = [
      report.errorOverlays.length ? `${report.errorOverlays.length} error overlay(s)` : "",
      report.brokenImages.length ? `${report.brokenImages.length} broken image(s)` : "",
      report.hasHorizontalOverflow ? `${report.overflowPx}px horizontal overflow` : "",
    ]
      .filter(Boolean)
      .join(", ");

    return {
      ok: true,
      method: "cdp_check_page_health",
      verifiedChanged: healthy,
      url: report.url,
      title: report.title,
      data: report,
      detail: healthy
        ? `Page "${report.title}" looks healthy (${report.viewport.width}x${report.viewport.height}, 0 error overlays, 0 broken images, 0 horizontal overflow, ${report.interactiveCount} interactive elements)`
        : `Page "${report.title}" has UI/runtime issues: ${issues}`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_check_page_health",
      error: err instanceof Error ? err.message : "CDP page health check failed",
    };
  }
}
