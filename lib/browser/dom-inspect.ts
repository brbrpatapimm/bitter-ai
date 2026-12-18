import "server-only";

import { CDP_INTERACTIVE_SELECTOR } from "./dom-actions";
import { listCdpPageTabs, pickBestTab } from "./pool";
import { CdpSession } from "./session";
import {
  DEFAULT_CDP_PORT,
  type CdpDomElement,
  type CdpInspectResult,
} from "./types";

function buildDomInspectScript(search: string, cap: number): string {
  return `(() => {
    const q = ${JSON.stringify(search)};
    const cap = ${cap};
    const sel = ${JSON.stringify(CDP_INTERACTIVE_SELECTOR)};
    const vw = Math.max(1, window.innerWidth || 1280);
    const vh = Math.max(1, window.innerHeight || 720);
    const seen = new Set();
    const out = [];
    let totalMatched = 0;

    const collectDeepElements = (rootNode, offsetX, offsetY, depth) => {
      const list = [];
      if (!rootNode || depth > 4) return list;
      let win = window;
      try {
        if (rootNode.ownerDocument?.defaultView) win = rootNode.ownerDocument.defaultView;
        else if (rootNode.defaultView) win = rootNode.defaultView;
      } catch {}

      let matched = [];
      try { matched = Array.from(rootNode.querySelectorAll(sel)); } catch {}
      for (const el of matched) list.push({ el, offsetX, offsetY, win });

      let allHosts = [];
      try { allHosts = Array.from(rootNode.querySelectorAll('*')); } catch {}
      for (const host of allHosts) {
        if (host.shadowRoot) {
          list.push(...collectDeepElements(host.shadowRoot, offsetX, offsetY, depth + 1));
        }
        if ((host.tagName || '').toLowerCase() === 'iframe') {
          try {
            const idoc = host.contentDocument;
            if (idoc) {
              const ir = host.getBoundingClientRect();
              if (ir.width > 10 && ir.height > 10) {
                list.push(...collectDeepElements(idoc, offsetX + ir.left, offsetY + ir.top, depth + 1));
              }
            }
          } catch {}
        }
      }
      return list;
    };

    const detectRegion = (el) => {
      try {
        if (el.closest('[role="dialog"], dialog, [aria-modal="true"]')) return 'dialog';
        if (el.closest('nav, [role="navigation"]')) return 'nav';
        if (el.closest('header, [role="banner"]')) return 'header';
        if (el.closest('aside, [role="complementary"]')) return 'aside';
        if (el.closest('footer, [role="contentinfo"]')) return 'footer';
        if (el.closest('main, [role="main"], article')) return 'main';
      } catch {}
      return 'page';
    };

    const nodes = collectDeepElements(document, 0, 0, 0);

    for (const entry of nodes) {
      const { el, offsetX, offsetY, win } = entry;
      let style;
      try { style = win.getComputedStyle(el); } catch { style = window.getComputedStyle(el); }
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      const rawR = el.getBoundingClientRect();
      if (rawR.width <= 1 || rawR.height <= 1) continue;
      const left = rawR.left + offsetX;
      const top = rawR.top + offsetY;
      const bottom = rawR.bottom + offsetY;
      if (!q && (bottom < -400 || top > vh + 1200)) continue;

      const tag = (el.tagName || '').toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').trim();
      const tip = (el.getAttribute('data-tooltip') || '').trim();
      const ph = (el.getAttribute('placeholder') || '').trim();
      const ttl = (el.getAttribute('title') || '').trim();
      const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      const val = (tag === 'input' || tag === 'textarea' || tag === 'select')
        ? String(el.value || '').trim()
        : (el.isContentEditable ? txt : '');

      const rawName = aria || tip || ph || ttl || txt || val;
      if (!rawName) continue;
      const name = rawName.slice(0, 95);
      const controlType = role || (tag === 'a' ? 'link' : tag === 'input' ? (el.type || 'input') : tag);
      const region = detectRegion(el);
      const href = tag === 'a' ? (el.getAttribute('href') || '').trim() : '';
      const checked = el.getAttribute('aria-checked') === 'true' || Boolean(el.checked);
      const disabled = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';

      if (q) {
        const hay = (name + ' ' + controlType + ' ' + region + ' ' + val + ' ' + aria + ' ' + tip + ' ' + ph + ' ' + href).toLowerCase();
        if (!hay.includes(q)) continue;
      }

      const cx = Math.round(left + rawR.width / 2);
      const cy = Math.round(top + rawR.height / 2);
      const dedupKey = name.toLowerCase() + '@' + Math.round(cx / 12) + ',' + Math.round(cy / 12);
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      totalMatched++;
      if (out.length >= cap) continue;

      const editable = tag === 'textarea' ||
        (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'hidden'].includes((el.type || '').toLowerCase())) ||
        el.isContentEditable || role === 'textbox';
      const toggleable = role === 'checkbox' || role === 'radio' || role === 'switch' ||
        (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio'));

      out.push({
        name,
        controlType,
        tag,
        region,
        ...(href ? { href: href.slice(0, 140) } : {}),
        ...(toggleable ? { checked } : {}),
        ...(disabled ? { disabled } : {}),
        ...(val && val !== name ? { value: val.slice(0, 80) } : {}),
        x: cx,
        y: cy,
        xPct: Math.round((cx / vw) * 1000) / 10,
        yPct: Math.round((cy / vh) * 1000) / 10,
        canInvoke: !editable && !disabled,
        canToggle: toggleable,
        canSetValue: editable && !disabled,
      });
    }

    return { url: location.href, title: document.title, vw, vh, totalMatched, elements: out };
  })()`;
}

export async function cdpInspectDom(
  search?: string,
  tabMatch?: string,
  maxElements = 60,
  port = DEFAULT_CDP_PORT
): Promise<CdpInspectResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_inspect_dom",
      elements: [],
      error: "No active browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const cap = Math.min(100, Math.max(15, maxElements));
    const snap = await session.evalJson<{
      url: string;
      title: string;
      vw: number;
      vh: number;
      totalMatched: number;
      elements: CdpDomElement[];
    }>(buildDomInspectScript((search || "").trim().toLowerCase(), cap));

    if (!snap) {
      return {
        ok: false,
        method: "cdp_inspect_dom",
        elements: [],
        error: "Failed to read DOM snapshot from browser tab.",
      };
    }

    const compactLines = snap.elements.slice(0, 45).map((el, i) => {
      const valPart = el.value ? ` val="${el.value.slice(0, 40)}"` : "";
      const statePart = `${el.checked ? " [checked]" : ""}${el.disabled ? " [disabled]" : ""}`;
      const regionPrefix = el.region && el.region !== "page" ? `${el.region}/` : "";
      return `${i + 1}. [${regionPrefix}${el.controlType}] "${el.name}"${valPart}${statePart} @(${el.x},${el.y})`;
    });

    return {
      ok: true,
      method: "cdp_inspect_dom",
      app: "browser-cdp",
      url: snap.url,
      title: snap.title,
      windowRect: { left: 0, top: 0, width: snap.vw, height: snap.vh },
      totalMatched: snap.totalMatched,
      summary: compactLines.join("\n"),
      elements: snap.elements,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_inspect_dom",
      elements: [],
      error: err instanceof Error ? err.message : "CDP DOM inspection failed",
    };
  } finally {
    session.close();
  }
}
