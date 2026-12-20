import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import {
  DEFAULT_VIEWPORTS,
  type InteractionAuditResult,
  type PreviewInteractionStep,
  type PreviewViewportSpec,
  type PreviewWebPageResult,
  type ViewportAuditResult,
} from "./types";
import {
  findInstalledChromiumBinary,
  getPreviewOutputDir,
  normalizePreviewTargetUrl,
  pruneBitterTempArtifacts,
  startEphemeralPreviewHttpServer,
} from "./utils";
import {
  acquireWarmChromiumBrowser,
  closeWarmPreviewTab,
  openWarmPreviewTab,
  scheduleWarmBrowserIdleShutdown,
  type WarmPreviewBrowserState,
} from "./warm-browser";
import { EphemeralCdpClient } from "./cdp-client";
import {
  DOM_AUDIT_EXPRESSION,
  LAZY_IMAGE_SWEEP_EXPRESSION,
  runPreviewInteractions,
} from "./interactions";

async function captureViewportAudit(
  cdp: EphemeralCdpClient,
  vp: PreviewViewportSpec,
  ctx: { effectiveNavUrl: string; waitMs: number; fullPage: boolean; outDir: string; stamp: number; isFirst: boolean }
): Promise<ViewportAuditResult> {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.mobile ? 1.25 : 1,
    mobile: vp.mobile,
  });

  if (ctx.isFirst) {
    await cdp.send("Page.navigate", { url: ctx.effectiveNavUrl });
    await new Promise((r) => setTimeout(r, ctx.waitMs));
    try {
      await cdp.send("Runtime.evaluate", {
        expression: "document.fonts ? document.fonts.ready.then(() => true) : true",
        awaitPromise: true,
        returnByValue: true,
      }, 2200);
    } catch {
      // Proceed if font wait times out offline
    }
    try {
      await cdp.send("Runtime.evaluate", {
        expression: LAZY_IMAGE_SWEEP_EXPRESSION,
        awaitPromise: true,
        returnByValue: true,
      }, 2500);
    } catch {
      // Proceed even if lazy-image sweep times out
    }
  } else {
    await cdp.send("Runtime.evaluate", {
      expression: "window.dispatchEvent(new Event('resize')); window.scrollTo(0, 0); true;",
      returnByValue: true,
    });
    await new Promise((r) => setTimeout(r, 260));
  }

  const evalRes = await cdp.send("Runtime.evaluate", {
    expression: DOM_AUDIT_EXPRESSION,
    returnByValue: true,
  });
  let parsedAudit: Partial<ViewportAuditResult> = {};
  const rawVal = (evalRes.result as { value?: unknown } | undefined)?.value;
  if (typeof rawVal === "string") {
    try {
      parsedAudit = JSON.parse(rawVal) as Partial<ViewportAuditResult>;
    } catch {
      // ignore parse failure
    }
  }

  const shotRes = await cdp.send("Page.captureScreenshot", {
    format: "jpeg",
    quality: 74,
    captureBeyondViewport: ctx.fullPage,
  });
  const base64Data = typeof shotRes.data === "string" ? shotRes.data : "";
  const safeName = vp.name.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  const shotPath = path.join(ctx.outDir, `preview_${ctx.stamp}_${safeName}.jpg`);
  const buf = Buffer.from(base64Data, "base64");
  fs.writeFileSync(shotPath, buf);

  return {
    name: vp.name,
    width: vp.width,
    height: vp.height,
    mobile: vp.mobile,
    screenshotPath: shotPath,
    dataUrl: `data:image/jpeg;base64,${base64Data}`,
    bytes: buf.length,
    title: parsedAudit.title ?? "",
    scrollWidth: parsedAudit.scrollWidth ?? vp.width,
    clientWidth: parsedAudit.clientWidth ?? vp.width,
    scrollHeight: parsedAudit.scrollHeight ?? vp.height,
    horizontalOverflowPx: parsedAudit.horizontalOverflowPx ?? 0,
    overflowingElements: Array.isArray(parsedAudit.overflowingElements) ? parsedAudit.overflowingElements : [],
    imgCount: parsedAudit.imgCount ?? 0,
    brokenImgCount: parsedAudit.brokenImgCount ?? 0,
    svgCount: parsedAudit.svgCount ?? 0,
    fontsLoaded: Array.isArray(parsedAudit.fontsLoaded) ? parsedAudit.fontsLoaded : [],
    h1Text: parsedAudit.h1Text ?? "",
  };
}

function buildPreviewSummary(
  results: ViewportAuditResult[],
  cdp: EphemeralCdpClient,
  interactionAudit?: InteractionAuditResult
): string {
  const issues: string[] = [];
  for (const r of results) {
    if (r.horizontalOverflowPx > 0) {
      const sels = r.overflowingElements.map((e) => `${e.selector} (+${e.overflowPx}px)`).join(", ");
      issues.push(`${r.name} horizontal overflow +${r.horizontalOverflowPx}px${sels ? ` [${sels}]` : ""}`);
    }
    if (r.brokenImgCount > 0) issues.push(`${r.name} has ${r.brokenImgCount} broken <img> element(s)`);
  }
  if (cdp.consoleErrors.length > 0) issues.push(`${cdp.consoleErrors.length} console error(s)`);
  if (cdp.pageErrors.length > 0) issues.push(`${cdp.pageErrors.length} uncaught page error(s)`);
  if (cdp.failedRequests.length > 0) {
    const sample = cdp.failedRequests
      .slice(0, 3)
      .map((r) => `${r.reason} (${path.basename(r.url) || r.url})`)
      .join(", ");
    issues.push(`${cdp.failedRequests.length} failed network request(s): ${sample}`);
  }
  if (interactionAudit) {
    if (interactionAudit.errors.length > 0) {
      issues.push(`interaction error(s): ${interactionAudit.errors.join(", ")}`);
    }
    if (interactionAudit.stepsExecuted > 0 && !interactionAudit.anyStateChanged) {
      issues.push(
        `INTERACTION WARNING: Executed ${interactionAudit.stepsExecuted} interaction(s) (${interactionAudit.details.join(" -> ")}) but NEITHER DOM NOR <canvas> changed — controls/game loop may not be wired or started!`
      );
    }
  }
  if (issues.length > 0) {
    return `Rendered ${results.length} viewport(s). Issues detected: ${issues.join("; ")}.`;
  }
  const interMsg = interactionAudit
    ? ` Interactive check PASSED (${interactionAudit.stepsExecuted} step(s), domChanged=${interactionAudit.domChanged}, canvasChanged=${interactionAudit.canvasChanged}).`
    : "";
  return `Rendered cleanly across ${results.length} viewport(s) with 0 horizontal overflow, 0 broken images, and 0 JS errors.${interMsg}`;
}

function buildPreviewFailure(
  targetUrl: string,
  elapsedMs: number,
  msg: string,
  browserUsed?: string,
  cdp?: EphemeralCdpClient | null
): PreviewWebPageResult {
  return {
    ok: false,
    targetUrl,
    ...(browserUsed ? { browserUsed } : {}),
    elapsedMs,
    consoleErrors: cdp?.consoleErrors ?? [],
    pageErrors: cdp?.pageErrors ?? [],
    failedRequests: cdp?.failedRequests ?? [],
    viewports: [],
    summary: msg,
    error: msg,
  };
}

async function runDesktopInteractionAudit(
  cdp: EphemeralCdpClient,
  viewports: PreviewViewportSpec[],
  interactions?: PreviewInteractionStep[]
): Promise<InteractionAuditResult | undefined> {
  if (!Array.isArray(interactions) || interactions.length === 0) return undefined;
  const desktopVp = viewports[0] || DEFAULT_VIEWPORTS[0];
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: desktopVp.width,
    height: desktopVp.height,
    deviceScaleFactor: 1,
    mobile: desktopVp.mobile,
  });
  await cdp.send("Runtime.evaluate", {
    expression: "window.dispatchEvent(new Event('resize')); true;",
    returnByValue: true,
  });
  await new Promise((r) => setTimeout(r, 420));
  return runPreviewInteractions(cdp, interactions);
}

export async function previewWebPage(options: {
  target: string;
  cwd: string;
  viewports?: PreviewViewportSpec[];
  fullPage?: boolean;
  waitMs?: number;
  interactions?: PreviewInteractionStep[];
}): Promise<PreviewWebPageResult> {
  const t0 = Date.now();
  const normalized = normalizePreviewTargetUrl(options.target, options.cwd);
  if (!normalized.ok) {
    return buildPreviewFailure(options.target, Date.now() - t0, normalized.error);
  }

  const exe = findInstalledChromiumBinary();
  if (!exe) {
    return buildPreviewFailure(
      normalized.url,
      Date.now() - t0,
      "No Chromium browser (Brave, Microsoft Edge, or Google Chrome) found on this machine."
    );
  }

  const viewports =
    options.viewports && options.viewports.length > 0 ? options.viewports.slice(0, 3) : DEFAULT_VIEWPORTS;
  const fullPage = Boolean(options.fullPage);
  const waitMs = Math.max(200, Math.min(4000, Number(options.waitMs) || 650));

  let browser: WarmPreviewBrowserState | null = null;
  let tabId: string | null = null;
  let cdp: EphemeralCdpClient | null = null;
  let ephemeralServer: http.Server | null = null;
  let effectiveNavUrl = normalized.url;
  try {
    if (normalized.resolvedPath && /\.(?:html|htm)$/i.test(normalized.resolvedPath)) {
      try {
        const srv = await startEphemeralPreviewHttpServer(options.cwd, normalized.resolvedPath);
        ephemeralServer = srv.server;
        effectiveNavUrl = srv.url;
      } catch {
        // Fallback cleanly to file:// URL
      }
    }

    browser = await acquireWarmChromiumBrowser(exe);
    const tab = await openWarmPreviewTab(browser.port);
    tabId = tab.id;
    cdp = await EphemeralCdpClient.connect(tab.wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");

    const outDir = getPreviewOutputDir();
    const stamp = Date.now();
    const results: ViewportAuditResult[] = [];
    for (let i = 0; i < viewports.length; i++) {
      results.push(
        await captureViewportAudit(cdp, viewports[i], {
          effectiveNavUrl,
          waitMs,
          fullPage,
          outDir,
          stamp,
          isFirst: i === 0,
        })
      );
    }

    const interactionAudit = await runDesktopInteractionAudit(cdp, viewports, options.interactions);
    const summary = buildPreviewSummary(results, cdp, interactionAudit);
    pruneBitterTempArtifacts();

    return {
      ok: true,
      targetUrl: normalized.url,
      browserUsed: path.basename(exe),
      elapsedMs: Date.now() - t0,
      consoleErrors: cdp.consoleErrors,
      pageErrors: cdp.pageErrors,
      failedRequests: cdp.failedRequests,
      viewports: results,
      ...(interactionAudit ? { interactionAudit } : {}),
      summary,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to render web preview";
    return buildPreviewFailure(normalized.url, Date.now() - t0, msg, path.basename(exe), cdp);
  } finally {
    cdp?.close();
    try {
      ephemeralServer?.close();
    } catch {
      // ignore close errors
    }
    if (browser && tabId) await closeWarmPreviewTab(browser.port, tabId);
    if (browser) {
      browser.activeTabs = Math.max(0, browser.activeTabs - 1);
      if (browser.activeTabs === 0) scheduleWarmBrowserIdleShutdown(browser);
    }
  }
}
