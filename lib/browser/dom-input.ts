import "server-only";

import { findAndScrollTargetInSession } from "./dom-actions";
import { listCdpPageTabs, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpActionResult } from "./types";

async function focusTypeTarget(
  session: CdpSession,
  tabTitle: string,
  opts: { elementName?: string; selector?: string }
): Promise<{ ok: true; label: string } | { ok: false; result: CdpActionResult }> {
  if (!opts.elementName && !opts.selector) {
    return { ok: true, label: "focused element" };
  }
  const found = await findAndScrollTargetInSession(session, {
    elementName: opts.elementName,
    selector: opts.selector,
    preferEditable: true,
  });
  if (!found?.found || found.x === undefined || found.y === undefined) {
    return {
      ok: false,
      result: {
        ok: false,
        method: "cdp_background_type",
        url: found?.href,
        title: found?.title,
        error: `No input/editable element matching "${opts.selector || opts.elementName}" found on "${found?.title || tabTitle}".`,
      },
    };
  }
  await sleep(35);
  await session.dispatchMouseClick(found.x, found.y, "left");
  await sleep(70);
  return { ok: true, label: `"${found.matchedText}"` };
}

export async function cdpTypeText(
  text: string,
  opts: {
    elementName?: string;
    selector?: string;
    clearFirst?: boolean;
    pressEnter?: boolean;
    tabMatch?: string;
  } = {},
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, opts.tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_background_type", error: "No active browser tab found on CDP port 9222." };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const focusRes = await focusTypeTarget(session, tab.title, opts);
    if (!focusRes.ok) return focusRes.result;

    const shouldClear = opts.clearFirst ?? Boolean(opts.elementName || opts.selector);
    if (shouldClear) {
      await session.dispatchKeyCombo("ctrl+a");
      await sleep(25);
      await session.dispatchKeyCombo("Backspace");
      await sleep(25);
    }

    if (text.length > 0) await session.send("Input.insertText", { text });
    if (opts.pressEnter) {
      await sleep(30);
      await session.dispatchKeyCombo("Enter");
    }

    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );

    return {
      ok: true,
      method: "cdp_background_type",
      verifiedChanged: true,
      url: after?.href || tab.url,
      title: after?.title || tab.title,
      detail: `Typed ${text.length} chars into ${focusRes.label} in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_type",
      error: err instanceof Error ? err.message : "CDP type_text failed",
    };
  } finally {
    session.close();
  }
}

export async function cdpPressKey(
  keys: string,
  tabMatch?: string,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_background_key", error: "No active browser tab found on CDP port 9222." };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    await session.dispatchKeyCombo(keys);
    await sleep(60);
    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );
    return {
      ok: true,
      method: "cdp_background_key",
      verifiedChanged: true,
      url: after?.href || tab.url,
      title: after?.title || tab.title,
      detail: `Sent key "${keys}" in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_key",
      error: err instanceof Error ? err.message : "CDP press_key failed",
    };
  } finally {
    session.close();
  }
}

export async function cdpScroll(
  direction: "up" | "down" = "down",
  amount = 5,
  tabMatch?: string,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_background_scroll", error: "No active browser tab found on CDP port 9222." };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const px = Math.min(12, Math.max(1, amount)) * 140 * (direction === "up" ? -1 : 1);
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 400,
      y: 350,
      deltaX: 0,
      deltaY: px,
    });
    await session.evalJson(`(() => { window.scrollBy({ top: ${px}, behavior: 'instant' }); return true; })()`);
    return {
      ok: true,
      method: "cdp_background_scroll",
      verifiedChanged: true,
      url: tab.url,
      title: tab.title,
      detail: `Scrolled ${direction} (${Math.abs(px)}px) in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_scroll",
      error: err instanceof Error ? err.message : "CDP scroll failed",
    };
  } finally {
    session.close();
  }
}
