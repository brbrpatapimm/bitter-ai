import "server-only";

import { sleep } from "./pool";
import type { CdpSession } from "./session";
import type { WaCandidate } from "./types";
import { isMatchingChatHeader } from "./whatsapp-matching";

export const WA_READ_ACTIVE_HEADER_SCRIPT = `(() => {
  const header = document.querySelector('#main header');
  if (!header) return '';
  const explicit = header.querySelector('[data-testid="conversation-info-header-chat-title"]');
  if (explicit) return (explicit.textContent || '').replace(/\\s+/g, ' ').trim();
  const hdrRect = header.getBoundingClientRect();
  const isStatus = (s) => /^(online|offline|terakhir dilihat|last seen|klik di sini|click here|ketik|typing|anda|you)/i.test(s);
  const spans = Array.from(header.querySelectorAll('span[title], span[dir="auto"]'));
  for (const sp of spans) {
    const r = sp.getBoundingClientRect();
    if (r.width <= 4 || r.height <= 4) continue;
    if (hdrRect.height > 0 && (r.top - hdrRect.top) >= hdrRect.height * 0.6) continue;
    const txt = (sp.getAttribute('title') || sp.textContent || '').replace(/\\s+/g, ' ').trim();
    if (txt && txt.length >= 2 && !isStatus(txt)) return txt;
  }
  return '';
})()`;

const WA_READ_SIDEBAR_SCRIPT = `(() => {
  const root = document.querySelector('#pane-side') || document.querySelector('#side') || document;
  const rows = Array.from(root.querySelectorAll('[role="listitem"], [role="row"]'));
  const rowSet = new Set(rows);

  const elements = [];
  for (const r of rows) {
    const rect = r.getBoundingClientRect();
    if (rect.width >= 80 && rect.height >= 40 && rect.top >= 75) {
      elements.push({ kind: 'row', el: r, top: rect.top, rect });
    }
  }
  for (const sp of root.querySelectorAll('span, div')) {
    if (rowSet.has(sp) || sp.closest('[role="listitem"], [role="row"]')) continue;
    if (sp.children.length > 1) continue;
    const txt = (sp.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!txt || txt.length > 35) continue;
    const low = txt.toLowerCase();
    if (
      /^(chat|chats|kontak|contacts)$/i.test(low) ||
      /^(grup yang sama|groups in common|grup|groups)$/i.test(low) ||
      /^(pesan|messages)$/i.test(low)
    ) {
      const rect = sp.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 8 && rect.top >= 75) {
        elements.push({ kind: 'divider', text: low, top: rect.top });
      }
    }
  }

  elements.sort((a, b) => a.top - b.top);

  const subtitleNoise = /(juga ada di grup ini|is also in this group|sedang mengetik|typing\\b|merekam audio|recording audio|pesan ini dihapus|this message was deleted|menghapus pesan|bergabung menggunakan|created group|menambahkan|ditambahkan|klik di sini untuk info|click here for contact info)/i;
  const isGenericNoise = (s) =>
    !s || s.length < 2 || s.length > 85 ||
    subtitleNoise.test(s) ||
    /^\\d{1,2}[:.]\\d{2}(\\s?(AM|PM))?$/i.test(s) ||
    /^(chats|chat|kontak|contacts|messages|pesan|yesterday|kemarin|today|hari ini|unread|belum dibaca|archived|diarsipkan|groups|grup|grup yang sama|groups in common)$/i.test(s);

  let currentSection = 'unknown';
  const seen = new Set();
  const out = [];

  for (const item of elements) {
    if (item.kind === 'divider') {
      if (/^(chat|chats|kontak|contacts)$/i.test(item.text)) currentSection = 'chat';
      else if (/^(grup yang sama|groups in common|grup|groups)$/i.test(item.text)) currentSection = 'group';
      else if (/^(pesan|messages)$/i.test(item.text)) currentSection = 'message';
      continue;
    }

    if (currentSection === 'message') continue;

    const row = item.el;
    const rowRect = item.rect;
    const maxTitleBottom = rowRect.top + rowRect.height * 0.58;

    let titleText = '';
    for (const sp of row.querySelectorAll('span[title]')) {
      const sr = sp.getBoundingClientRect();
      if (sr.width <= 1 || sr.height <= 1 || sr.top > maxTitleBottom) continue;
      const cand = (sp.getAttribute('title') || sp.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!isGenericNoise(cand)) { titleText = cand; break; }
    }

    if (!titleText) {
      for (const sp of row.querySelectorAll('[role="gridcell"] span[dir="auto"], span[dir="auto"]')) {
        const sr = sp.getBoundingClientRect();
        if (sr.width <= 1 || sr.height <= 1 || sr.top > maxTitleBottom) continue;
        const cand = (sp.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!isGenericNoise(cand)) { titleText = cand; break; }
      }
    }

    if (!titleText || isGenericNoise(titleText)) continue;
    const key = titleText.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      x: Math.round(rowRect.left + Math.min(rowRect.width * 0.45, 160)),
      y: Math.round(rowRect.top + rowRect.height / 2),
      name: titleText,
      section: currentSection,
    });
  }

  return out.slice(0, 35);
})()`;

export async function readWaActiveHeaderName(session: CdpSession): Promise<string> {
  const hdr = await session.evalJson<string>(WA_READ_ACTIVE_HEADER_SCRIPT);
  return typeof hdr === "string" ? hdr.trim() : "";
}

export async function readWaSidebarContacts(session: CdpSession): Promise<WaCandidate[]> {
  const list = await session.evalJson<WaCandidate[]>(WA_READ_SIDEBAR_SCRIPT);
  return Array.isArray(list) ? list : [];
}

export async function waitForWaVerifiedComposer(
  session: CdpSession,
  targetName: string,
  maxTicks = 12
): Promise<{ x: number; y: number; headerName: string } | null> {
  for (let i = 0; i < maxTicks; i++) {
    await sleep(150);
    const info = await session.evalJson<{ x: number; y: number; headerName: string } | null>(`(() => {
      const input = document.querySelector('#main footer div[contenteditable="true"][data-tab="10"], #main footer [role="textbox"][contenteditable="true"], footer div[contenteditable="true"]');
      if (!input) return null;
      const r = input.getBoundingClientRect();
      if (r.width <= 10 || r.height <= 10) return null;
      const headerName = ${WA_READ_ACTIVE_HEADER_SCRIPT};
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), headerName };
    })()`);
    if (info && isMatchingChatHeader(info.headerName, targetName)) {
      return info;
    }
  }
  return null;
}

export async function findWaSearchBox(
  session: CdpSession
): Promise<{ x: number; y: number } | null> {
  return session.evalJson<{ x: number; y: number } | null>(`(() => {
    const sels = [
      '#side div[contenteditable="true"][data-tab="3"]',
      'div[contenteditable="true"][data-tab="3"]',
      '#side [role="textbox"][contenteditable="true"]',
      'div[aria-label*="Search" i][contenteditable="true"]',
      'div[aria-label*="Cari" i][contenteditable="true"]',
      '#side input[type="text"]',
    ];
    for (const s of sels) {
      const el = document.querySelector(s);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 10 && r.height > 10) {
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
      }
    }
    return null;
  })()`);
}

export async function retryClickWaContactRow(
  session: CdpSession,
  contactName: string
): Promise<{ x: number; y: number } | null> {
  return session.evalJson<{ x: number; y: number } | null>(`(() => {
    const target = ${JSON.stringify(contactName.toLowerCase())};
    const root = document.querySelector('#pane-side') || document.querySelector('#side') || document;
    const rows = Array.from(root.querySelectorAll('[role="listitem"], [role="row"]'));
    for (const row of rows) {
      const rr = row.getBoundingClientRect();
      if (rr.height < 35 || rr.top < 75) continue;
      const sp = row.querySelector('span[title], [role="gridcell"] span[dir="auto"], span[dir="auto"]');
      const txt = (sp?.getAttribute('title') || sp?.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      if (txt === target) {
        row.scrollIntoView({ block: 'center', behavior: 'instant' });
        row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        const nr = row.getBoundingClientRect();
        return { x: Math.round(nr.left + Math.min(nr.width * 0.45, 160)), y: Math.round(nr.top + nr.height / 2) };
      }
    }
    return null;
  })()`);
}
