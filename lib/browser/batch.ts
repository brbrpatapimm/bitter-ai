import "server-only";

import { findAndScrollTargetInSession } from "./dom-actions";
import { listCdpPageTabs, normalizeHttpUrl, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import {
  DEFAULT_CDP_PORT,
  type CdpActionResult,
  type CdpBatchStep,
  type CdpTabInfo,
} from "./types";

interface BatchStepContext {
  session: CdpSession;
  step: CdpBatchStep;
  index: number;
  completed: number;
  total: number;
  tab: CdpTabInfo;
  logs: string[];
}

async function executeClickBatchStep(
  ctx: BatchStepContext,
  waitAfter: number
): Promise<CdpActionResult | null> {
  const { session, step, index, completed, total, tab, logs } = ctx;
  const found = await findAndScrollTargetInSession(session, {
    elementName: step.elementName,
    selector: step.selector,
  });
  if (!found?.found || found.x === undefined || found.y === undefined) {
    return {
      ok: false,
      method: "cdp_batch",
      completedSteps: completed,
      totalSteps: total,
      url: found?.href || tab.url,
      title: found?.title || tab.title,
      data: logs,
      error: `Batch stopped at step #${index + 1} (click): element "${step.selector || step.elementName || ""}" not found.`,
    };
  }
  await sleep(30);
  await session.dispatchMouseClick(found.x, found.y, "left");
  await sleep(waitAfter);
  logs.push(`#${index + 1} click "${found.matchedText}"`);
  return null;
}

async function executeTypeBatchStep(
  ctx: BatchStepContext,
  waitAfter: number
): Promise<CdpActionResult | null> {
  const { session, step, index, completed, total, tab, logs } = ctx;
  if (step.elementName || step.selector) {
    const found = await findAndScrollTargetInSession(session, {
      elementName: step.elementName,
      selector: step.selector,
      preferEditable: true,
    });
    if (!found?.found || found.x === undefined || found.y === undefined) {
      return {
        ok: false,
        method: "cdp_batch",
        completedSteps: completed,
        totalSteps: total,
        url: found?.href || tab.url,
        title: found?.title || tab.title,
        data: logs,
        error: `Batch stopped at step #${index + 1} (type): input "${step.selector || step.elementName || ""}" not found.`,
      };
    }
    await sleep(25);
    await session.dispatchMouseClick(found.x, found.y, "left");
    await sleep(60);
  }
  const shouldClear = step.clearFirst ?? Boolean(step.elementName || step.selector);
  if (shouldClear) {
    await session.dispatchKeyCombo("ctrl+a");
    await sleep(20);
    await session.dispatchKeyCombo("Backspace");
    await sleep(20);
  }
  if (step.text) await session.send("Input.insertText", { text: step.text });
  if (step.pressEnter) {
    await sleep(25);
    await session.dispatchKeyCombo("Enter");
  }
  await sleep(waitAfter);
  logs.push(`#${index + 1} type "${(step.text || "").slice(0, 40)}"`);
  return null;
}

async function executeSingleBatchStep(ctx: BatchStepContext): Promise<{
  abort?: CdpActionResult;
  counted: boolean;
}> {
  const { session, step, index, completed, total, logs } = ctx;
  const waitAfter = Math.min(3000, Math.max(40, step.waitMs ?? 140));

  if (step.action === "wait") {
    await sleep(Math.min(5000, Math.max(50, step.waitMs ?? 400)));
    return { counted: true };
  }
  if (step.action === "navigate" && step.url) {
    await session.send("Page.navigate", { url: normalizeHttpUrl(step.url) });
    await sleep(Math.max(400, waitAfter));
    logs.push(`#${index + 1} navigate ${step.url}`);
    return { counted: true };
  }
  if (step.action === "click") {
    const abort = await executeClickBatchStep(ctx, waitAfter);
    return abort ? { abort, counted: false } : { counted: true };
  }
  if (step.action === "type") {
    const abort = await executeTypeBatchStep(ctx, waitAfter);
    return abort ? { abort, counted: false } : { counted: true };
  }
  if (step.action === "press_key" && step.keys) {
    await session.dispatchKeyCombo(step.keys);
    await sleep(waitAfter);
    logs.push(`#${index + 1} key "${step.keys}"`);
    return { counted: true };
  }
  if (step.action === "scroll") {
    const px =
      Math.min(12, Math.max(1, step.amount ?? 4)) * 140 * (step.direction === "up" ? -1 : 1);
    await session.evalJson(`(() => { window.scrollBy({ top: ${px}, behavior: 'instant' }); return true; })()`);
    await sleep(waitAfter);
    logs.push(`#${index + 1} scroll ${step.direction || "down"}`);
    return { counted: true };
  }
  if (step.action === "eval_js" && step.script) {
    const res = await session.evalDetailed(`(async () => { ${step.script} })()`, 10_000);
    if (!res.ok) {
      return {
        counted: false,
        abort: {
          ok: false,
          method: "cdp_batch",
          completedSteps: completed,
          totalSteps: total,
          data: logs,
          error: `Batch stopped at step #${index + 1} (eval_js): ${res.error}`,
        },
      };
    }
    await sleep(waitAfter);
    logs.push(`#${index + 1} eval_js ok`);
    return { counted: true };
  }
  return { counted: false };
}

export async function cdpBatchActions(
  steps: CdpBatchStep[],
  tabMatch?: string,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  if (!Array.isArray(steps) || steps.length === 0) {
    return { ok: false, method: "cdp_batch", error: "steps array is required for batch action." };
  }
  const capped = steps.slice(0, 30);
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_batch", error: "No active browser tab found on CDP port 9222." };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  const logs: string[] = [];
  let completed = 0;

  try {
    for (let i = 0; i < capped.length; i++) {
      const outcome = await executeSingleBatchStep({
        session,
        step: capped[i],
        index: i,
        completed,
        total: capped.length,
        tab,
        logs,
      });
      if (outcome.abort) return outcome.abort;
      if (outcome.counted) completed++;
    }

    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );

    return {
      ok: true,
      method: "cdp_batch",
      verifiedChanged: true,
      completedSteps: completed,
      totalSteps: capped.length,
      url: after?.href || tab.url,
      title: after?.title || tab.title,
      data: logs,
      detail: `Completed ${completed}/${capped.length} browser steps in 1 CDP batch on "${after?.title || tab.title}"`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_batch",
      completedSteps: completed,
      totalSteps: capped.length,
      data: logs,
      error: err instanceof Error ? err.message : "CDP batch failed",
    };
  } finally {
    session.close();
  }
}
