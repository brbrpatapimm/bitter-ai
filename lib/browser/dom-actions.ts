import "server-only";

import { listCdpPageTabs, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpActionResult } from "./types";

export const CDP_INTERACTIVE_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="textbox"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="switch"]',
  '[role="listitem"]',
  '[role="row"]',
  '[role="gridcell"]',
  '[role="listitem"] span[title]',
  '[role="row"] span[title]',
  '[tabindex="0"]',
  "[data-tooltip]",
  "ytd-video-renderer a#video-title",
].join(", ");

export async function findAndScrollTargetInSession(
  session: CdpSession,
  opts: { elementName?: string; selector?: string; preferEditable?: boolean }
): Promise<{
  found: boolean;
  x?: number;
  y?: number;
  matchedText?: string;
  tag?: string;
  isEditable?: boolean;
  href: string;
  title: string;
} | null> {
  return session.evalJson(`(() => {
    const sel = ${JSON.stringify((opts.selector || "").trim())};
    const q = ${JSON.stringify((opts.elementName || "").trim().toLowerCase())};
    const preferEditable = ${Boolean(opts.preferEditable)};

    const isEditableEl = (el) => {
      if (!el) return false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'textarea') return true;
      if (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'hidden'].includes((el.type || '').toLowerCase())) return true;
      if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') return true;
      if ((el.getAttribute('role') || '').toLowerCase() === 'textbox') return true;
      return false;
    };

    const getLabel = (el) => {
      const aria = (el.getAttribute('aria-label') || '').trim();
      const tip = (el.getAttribute('data-tooltip') || '').trim();
      const ph = (el.getAttribute('placeholder') || '').trim();
      const ttl = (el.getAttribute('title') || '').trim();
      const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      return [aria, tip, ph, ttl, txt].filter(Boolean).join(' | ');
    };

    let target = null;
    let targetLabel = '';

    if (sel) {
      try {
        const list = Array.from(document.querySelectorAll(sel));
        for (const el of list) {
          const r = el.getBoundingClientRect();
          if (r.width > 1 && r.height > 1) {
            target = el;
            targetLabel = getLabel(el) || sel;
            break;
          }
        }
      } catch {}
    }

    if (!target && q) {
      const nodes = Array.from(document.querySelectorAll(${JSON.stringify(CDP_INTERACTIVE_SELECTOR)}));
      let bestScore = -1;
      for (const el of nodes) {
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) continue;
        const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
        const tip = (el.getAttribute('data-tooltip') || '').trim().toLowerCase();
        const ph = (el.getAttribute('placeholder') || '').trim().toLowerCase();
        const ttl = (el.getAttribute('title') || '').trim().toLowerCase();
        const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const fields = [aria, tip, ph, ttl, txt].filter(Boolean);
        if (fields.length === 0) continue;

        let score = -1;
        for (const f of fields) {
          if (f === q) score = Math.max(score, 100);
          else if (f.startsWith(q)) score = Math.max(score, 75);
          else if (f.includes(q)) score = Math.max(score, 50);
        }
        if (score < 0) continue;
        if (preferEditable && isEditableEl(el)) score += 30;
        if (score > bestScore) {
          bestScore = score;
          target = el;
          targetLabel = (el.getAttribute('aria-label') || el.getAttribute('data-tooltip') || el.getAttribute('placeholder') || el.getAttribute('title') || (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()).slice(0, 90);
        }
      }
    }

    if (!target) {
      return { found: false, href: location.href, title: document.title };
    }

    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = target.getBoundingClientRect();
    try { target.focus(); } catch {}
    return {
      found: true,
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      matchedText: targetLabel || target.tagName.toLowerCase(),
      tag: target.tagName.toLowerCase(),
      isEditable: isEditableEl(target),
      href: location.href,
      title: document.title
    };
  })()`);
}

export async function cdpClickText(
  targetText: string,
  tabMatch?: string,
  selector?: string,
  button: "left" | "right" | "double" = "left",
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_click_text", error: "No active browser tab found on CDP port 9222." };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const found = await findAndScrollTargetInSession(session, { elementName: targetText, selector });
    if (!found?.found || found.x === undefined || found.y === undefined) {
      return {
        ok: false,
        method: "cdp_background_click",
        url: found?.href,
        title: found?.title,
        error: `No clickable DOM element matching "${selector || targetText}" found on "${found?.title || tab.title}".`,
      };
    }

    await sleep(40);
    await session.dispatchMouseClick(found.x, found.y, button);
    await sleep(220);

    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );

    return {
      ok: true,
      method: "cdp_background_click",
      verifiedChanged: true,
      url: after?.href || found.href,
      title: after?.title || found.title,
      detail: `Clicked <${found.tag}> "${found.matchedText}" at (${found.x}, ${found.y}) in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_click",
      error: err instanceof Error ? err.message : "CDP DOM click failed",
    };
  } finally {
    session.close();
  }
}

function serializeEvalData(value: unknown): unknown {
  try {
    const str = JSON.stringify(value);
    if (str && str.length > 10_000) return str.slice(0, 10_000) + "...(truncated)";
    return value;
  } catch {
    return String(value).slice(0, 4000);
  }
}

export async function cdpEvalJs(
  script: string,
  tabMatch?: string,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const trimmed = (script || "").trim();
  if (!trimmed) {
    return { ok: false, method: "cdp_eval_js", error: "script is required for eval_js." };
  }
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_eval_js", error: "No active browser tab found on CDP port 9222." };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const evalRes = await session.evalDetailed(`(async () => { ${trimmed} })()`, 12_000);
    const meta = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );
    const url = meta?.href || tab.url;
    const title = meta?.title || tab.title;
    if (!evalRes.ok) {
      return {
        ok: false,
        method: "cdp_eval_js",
        url,
        title,
        error: evalRes.error || "JavaScript execution failed",
      };
    }

    return {
      ok: true,
      method: "cdp_eval_js",
      verifiedChanged: true,
      url,
      title,
      data: serializeEvalData(evalRes.value),
      detail: `Executed JS in "${title}" via CDP`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_eval_js",
      error: err instanceof Error ? err.message : "CDP eval_js failed",
    };
  } finally {
    session.close();
  }
}
