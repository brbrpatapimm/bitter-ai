import "server-only";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export const DEFAULT_CDP_PORT = 9222;

export interface CdpTabInfo {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpStatusResult {
  connected: boolean;
  port: number;
  browser?: string;
  tabCount: number;
  tabs: Array<{ id: string; title: string; url: string }>;
  error?: string;
}

export interface CdpActionResult {
  ok: boolean;
  method: string;
  verifiedChanged?: boolean;
  url?: string;
  title?: string;
  detail?: string;
  results?: Array<{ index: number; title: string; url: string }>;
  videoState?: { paused: boolean; currentTime: number; duration: number; muted: boolean };
  elements?: Array<{ text: string; tag: string; role?: string }>;
  data?: unknown;
  completedSteps?: number;
  totalSteps?: number;
  ambiguousContacts?: string[];
  error?: string;
}

export interface CdpBatchStep {
  action: "click" | "type" | "press_key" | "scroll" | "wait" | "eval_js" | "navigate";
  elementName?: string;
  selector?: string;
  text?: string;
  clearFirst?: boolean;
  pressEnter?: boolean;
  keys?: string;
  direction?: "up" | "down";
  amount?: number;
  waitMs?: number;
  script?: string;
  url?: string;
}

export interface CdpDomElement {
  name: string;
  controlType: string;
  tag: string;
  region?: string;
  href?: string;
  checked?: boolean;
  disabled?: boolean;
  value?: string;
  x: number;
  y: number;
  xPct: number;
  yPct: number;
  canInvoke: boolean;
  canToggle: boolean;
  canSetValue: boolean;
}

export interface CdpInspectResult {
  ok: boolean;
  method: string;
  app?: string;
  url?: string;
  title?: string;
  windowRect?: { left: number; top: number; width: number; height: number };
  elements: CdpDomElement[];
  summary?: string;
  totalMatched?: number;
  error?: string;
}

function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 1800): Promise<T | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const globalForCdp = globalThis as unknown as {
  __bitterCdpPool?: Map<string, { session: CdpSession; idleTimer: ReturnType<typeof setTimeout> }>;
  __bitterCdpTabsCache?: Map<number, { fetchedAt: number; tabs: CdpTabInfo[]; browser?: string }>;
};

function getCdpPool() {
  if (!globalForCdp.__bitterCdpPool) {
    globalForCdp.__bitterCdpPool = new Map();
  }
  return globalForCdp.__bitterCdpPool;
}

function getCdpTabsCache() {
  if (!globalForCdp.__bitterCdpTabsCache) {
    globalForCdp.__bitterCdpTabsCache = new Map();
  }
  return globalForCdp.__bitterCdpTabsCache;
}

export function invalidateCdpTabsCache(port = DEFAULT_CDP_PORT): void {
  getCdpTabsCache().delete(port);
}

export async function getCdpStatus(
  port = DEFAULT_CDP_PORT,
  forceRefresh = false
): Promise<CdpStatusResult> {
  const cached = getCdpTabsCache().get(port);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 1200) {
    return {
      connected: true,
      port,
      browser: cached.browser || "Chromium",
      tabCount: cached.tabs.length,
      tabs: cached.tabs.slice(0, 25).map((t) => ({
        id: t.id,
        title: t.title || "(untitled)",
        url: t.url,
      })),
    };
  }

  const version = await fetchJsonWithTimeout<{ Browser?: string }>(
    `http://127.0.0.1:${port}/json/version`,
    900
  );
  if (!version) {
    getCdpTabsCache().delete(port);
    return { connected: false, port, tabCount: 0, tabs: [] };
  }

  const rawTabs =
    (await fetchJsonWithTimeout<CdpTabInfo[]>(`http://127.0.0.1:${port}/json/list`, 1200)) ?? [];
  const pageTabs = rawTabs.filter(
    (t) =>
      t.type === "page" &&
      Boolean(t.webSocketDebuggerUrl) &&
      t.url &&
      !t.url.startsWith("devtools://") &&
      !t.url.startsWith("chrome-extension://")
  );

  getCdpTabsCache().set(port, {
    fetchedAt: Date.now(),
    tabs: pageTabs,
    browser: version.Browser || "Chromium",
  });

  return {
    connected: true,
    port,
    browser: version.Browser || "Chromium",
    tabCount: pageTabs.length,
    tabs: pageTabs.slice(0, 25).map((t) => ({
      id: t.id,
      title: t.title || "(untitled)",
      url: t.url,
    })),
  };
}

async function listCdpPageTabs(
  port = DEFAULT_CDP_PORT,
  forceRefresh = false
): Promise<CdpTabInfo[]> {
  const cached = getCdpTabsCache().get(port);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 1200) {
    return cached.tabs;
  }
  const rawTabs =
    (await fetchJsonWithTimeout<CdpTabInfo[]>(`http://127.0.0.1:${port}/json/list`, 1500)) ?? [];
  const pageTabs = rawTabs.filter(
    (t) =>
      t.type === "page" &&
      Boolean(t.webSocketDebuggerUrl) &&
      !t.url.startsWith("devtools://") &&
      !t.url.startsWith("chrome-extension://")
  );
  if (pageTabs.length > 0) {
    getCdpTabsCache().set(port, {
      fetchedAt: Date.now(),
      tabs: pageTabs,
      browser: cached?.browser || "Chromium",
    });
  }
  return pageTabs;
}

function pickBestTab(tabs: CdpTabInfo[], tabMatch?: string): CdpTabInfo | null {
  if (tabs.length === 0) return null;
  const q = (tabMatch || "").trim().toLowerCase();
  if (q && q !== "brave" && q !== "chrome" && q !== "edge" && q !== "msedge" && q !== "browser") {
    const matched = tabs.find(
      (t) => t.url.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)
    );
    if (matched) return matched;
  }
  return tabs[0];
}

class CdpSession {
  private ws: WebSocket;
  private wsUrl: string;
  private closed = false;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private constructor(ws: WebSocket, wsUrl: string) {
    this.ws = ws;
    this.wsUrl = wsUrl;
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) {
            p.reject(new Error(msg.error.message || "CDP error"));
          } else {
            p.resolve(msg.result ?? {});
          }
        }
      } catch {
        // Ignore malformed event frames
      }
    });
    ws.addEventListener("close", () => {
      this.closed = true;
      const pool = getCdpPool();
      const entry = pool.get(this.wsUrl);
      if (entry?.session === this) {
        clearTimeout(entry.idleTimer);
        pool.delete(this.wsUrl);
      }
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("CDP WebSocket closed"));
      }
      this.pending.clear();
    });
  }

  public isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  /**
   * Acquires a warm pooled CDP WebSocket session for `wsUrl` (<1ms when already open!),
   * auto-closing after 90s of inactivity.
   */
  static async acquire(wsUrl: string, timeoutMs = 4000): Promise<CdpSession> {
    const pool = getCdpPool();
    const existing = pool.get(wsUrl);
    if (existing && existing.session.isOpen()) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = setTimeout(() => existing.session.forceClose(), 90_000);
      existing.idleTimer.unref?.();
      return existing.session;
    }
    if (existing) {
      clearTimeout(existing.idleTimer);
      pool.delete(wsUrl);
    }

    const session = await CdpSession.connect(wsUrl, timeoutMs);
    const idleTimer = setTimeout(() => session.forceClose(), 90_000);
    idleTimer.unref?.();
    pool.set(wsUrl, { session, idleTimer });
    return session;
  }

  static connect(wsUrl: string, timeoutMs = 4000): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // Ignore
        }
        reject(new Error("Timed out connecting to browser CDP WebSocket"));
      }, timeoutMs);

      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve(new CdpSession(ws, wsUrl));
        },
        { once: true }
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("Failed to open browser CDP WebSocket"));
        },
        { once: true }
      );
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 6000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP method ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error("CDP send failed"));
      }
    });
  }

  async evalJson<T>(expression: string, timeoutMs = 6000): Promise<T | null> {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs
    );
    const resultObj = res.result as { value?: T } | undefined;
    return resultObj?.value ?? null;
  }

  async evalDetailed(
    expression: string,
    timeoutMs = 10_000
  ): Promise<{ ok: boolean; value?: unknown; error?: string }> {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs
    );
    const exc = res.exceptionDetails as
      | { text?: string; exception?: { description?: string; value?: unknown } }
      | undefined;
    if (exc) {
      const msg =
        exc.exception?.description ||
        (exc.exception?.value !== undefined ? String(exc.exception.value) : "") ||
        exc.text ||
        "JavaScript evaluation threw an exception";
      return { ok: false, error: msg.slice(0, 1200) };
    }
    const resultObj = res.result as { value?: unknown; description?: string } | undefined;
    return { ok: true, value: resultObj?.value ?? resultObj?.description ?? null };
  }

  async dispatchMouseClick(x: number, y: number, button: "left" | "right" | "double" = "left") {
    const cdpBtn = button === "right" ? "right" : "left";
    const clickCount = button === "double" ? 2 : 1;
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
    });
    for (let i = 1; i <= clickCount; i++) {
      await this.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: cdpBtn,
        clickCount: i,
      });
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: cdpBtn,
        clickCount: i,
      });
    }
  }

  async dispatchKeyCombo(combo: string): Promise<void> {
    const parts = combo
      .split("+")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    let modifiers = 0;
    const mainKeyRaw = parts[parts.length - 1];
    for (let i = 0; i < parts.length - 1; i++) {
      const mod = parts[i].toLowerCase();
      if (mod === "alt") modifiers |= 1;
      else if (mod === "ctrl" || mod === "control") modifiers |= 2;
      else if (mod === "meta" || mod === "cmd" || mod === "win") modifiers |= 4;
      else if (mod === "shift") modifiers |= 8;
    }

    const low = mainKeyRaw.toLowerCase();
    const specialMap: Record<string, { key: string; code: string; vk: number; text?: string }> = {
      enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
      return: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
      tab: { key: "Tab", code: "Tab", vk: 9 },
      escape: { key: "Escape", code: "Escape", vk: 27 },
      esc: { key: "Escape", code: "Escape", vk: 27 },
      backspace: { key: "Backspace", code: "Backspace", vk: 8 },
      delete: { key: "Delete", code: "Delete", vk: 46 },
      del: { key: "Delete", code: "Delete", vk: 46 },
      space: { key: " ", code: "Space", vk: 32, text: " " },
      arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
      up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
      arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
      down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
      arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
      left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
      arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
      right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
      home: { key: "Home", code: "Home", vk: 36 },
      end: { key: "End", code: "End", vk: 35 },
      pageup: { key: "PageUp", code: "PageUp", vk: 33 },
      pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
    };

    const spec = specialMap[low];
    const key = spec?.key ?? mainKeyRaw;
    const code = spec?.code ?? (mainKeyRaw.length === 1 && /[a-z]/i.test(mainKeyRaw) ? `Key${mainKeyRaw.toUpperCase()}` : mainKeyRaw);
    const vk = spec?.vk ?? (mainKeyRaw.length === 1 ? mainKeyRaw.toUpperCase().charCodeAt(0) : 0);
    const text = spec?.text ?? (modifiers === 0 && mainKeyRaw.length === 1 ? mainKeyRaw : undefined);

    if (modifiers === 2 && low === "a") {
      // Ensure select-all works reliably in Google Forms / contenteditable even in unfocused tab
      await this.evalJson(`(() => {
        const el = document.activeElement;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.select === 'function') {
          el.select();
          return true;
        }
        try { document.execCommand('selectAll', false, null); return true; } catch { return false; }
      })()`);
    }

    await this.send("Input.dispatchKeyEvent", {
      type: text ? "keyDown" : "rawKeyDown",
      modifiers,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      key,
      code,
      ...(text ? { text, unmodifiedText: text } : {}),
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      modifiers,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      key,
      code,
    });
  }

  close() {
    // Pooled WebSockets stay open for rapid reuse (auto-closed after 90s idle)
  }

  forceClose() {
    this.closed = true;
    const pool = getCdpPool();
    const entry = pool.get(this.wsUrl);
    if (entry?.session === this) {
      clearTimeout(entry.idleTimer);
      pool.delete(this.wsUrl);
    }
    try {
      this.ws.close();
    } catch {
      // Ignore
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Navigates an open Brave/Chrome tab to `url` 100% silently in the background via CDP
 * and verifies that `location.href` and `document.title` actually updated.
 */
export async function cdpNavigate(
  rawUrl: string,
  tabMatch?: string,
  openNewTab = false,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const url = normalizeHttpUrl(rawUrl);

  if (openNewTab) {
    try {
      const created = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
        method: "PUT",
        cache: "no-store",
      });
      if (created.ok) {
        invalidateCdpTabsCache(port);
        const info = (await created.json()) as { title?: string; url?: string };
        return {
          ok: true,
          method: "cdp_background_new_tab",
          verifiedChanged: true,
          url: info.url || url,
          title: info.title || url,
          detail: `Opened new background tab at ${info.url || url}`,
        };
      }
    } catch {
      // Fallback below to Target.createTarget via existing tab WebSocket
    }
  }

  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_navigate",
      error: "No active browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    if (openNewTab) {
      await session.send("Target.createTarget", { url });
      return {
        ok: true,
        method: "cdp_background_new_tab",
        verifiedChanged: true,
        url,
        title: url,
        detail: `Opened new background tab at ${url}`,
      };
    }

    const beforeUrl = tab.url;
    await session.send("Page.enable");
    await session.send("Page.navigate", { url });

    // Wait up to 4.5s for DOM navigation to commit and title to settle
    let finalState: { href: string; title: string } = { href: beforeUrl, title: tab.title };
    for (let i = 0; i < 15; i++) {
      await sleep(300);
      const state = await session.evalJson<{ href: string; title: string; readyState: string }>(
        `({ href: location.href, title: document.title, readyState: document.readyState })`
      );
      if (state?.href) {
        finalState = { href: state.href, title: state.title };
        if (state.href !== beforeUrl && state.readyState !== "loading") {
          break;
        }
      }
    }

    const verifiedChanged =
      finalState.href.toLowerCase() !== beforeUrl.toLowerCase() ||
      finalState.href.toLowerCase().includes(url.toLowerCase().replace(/^https?:\/\/(www\.)?/, ""));

    return {
      ok: verifiedChanged,
      method: "cdp_background_navigate",
      verifiedChanged,
      url: finalState.href,
      title: finalState.title,
      detail: verifiedChanged
        ? `Navigated tab in background to ${finalState.href} ("${finalState.title}")`
        : `Navigation command sent, but tab remained at ${finalState.href}`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_navigate",
      error: err instanceof Error ? err.message : "CDP navigation failed",
    };
  } finally {
    session.close();
  }
}

/**
 * Searches YouTube directly in the user's open Brave/Chrome YouTube tab 100% in the background,
 * reads the top real video results from the DOM, and optionally starts playing the #1 result.
 */
export async function cdpSearchYouTube(
  query: string,
  autoplayFirst = false,
  tabMatch = "youtube",
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const wantsPlaylist = /\b(playlist|mix|album|full album|kompilasi)\b/i.test(query);
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`;
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_youtube_search",
      error: "No open browser tab available on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    await session.send("Page.enable");
    await session.send("Page.navigate", { url: searchUrl });

    // Wait up to 7s for active visible YouTube search page (`ytd-search`) to hydrate
    // with organic results matching THIS exact query (never stale hidden watch-page sidebar DOM or ads!)
    let results: Array<{ index: number; title: string; url: string }> = [];
    let currentUrl = searchUrl;
    let currentTitle = "";
    const normalizedExpectedQuery = query.trim().toLowerCase().replace(/\s+/g, " ");
    const queryKeywords = normalizedExpectedQuery
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !/^(the|and|for|with|dan|yang|dari)$/i.test(w));

    for (let i = 0; i < 20; i++) {
      await sleep(350);
      const snap = await session.evalJson<{
        href: string;
        title: string;
        pageQuery: string;
        searchVisible: boolean;
        items: Array<{ title: string; url: string; isPlaylist: boolean }>;
      }>(`(() => {
        const seen = new Set();
        const items = [];
        let pageQuery = '';
        try {
          pageQuery = (new URL(location.href).searchParams.get('search_query') || '').trim().toLowerCase().replace(/\\s+/g, ' ');
        } catch {}

        const searchRoot = document.querySelector('ytd-page-manager ytd-search') || document.querySelector('ytd-search');
        const searchVisible = Boolean(
          searchRoot &&
          !searchRoot.hasAttribute('hidden') &&
          searchRoot.offsetParent !== null
        );
        if (!searchVisible) {
          return { href: location.href, title: document.title, pageQuery, searchVisible: false, items: [] };
        }

        const isExcluded = (el) => {
          if (!el || el.offsetParent === null) return true;
          if (el.closest('[hidden], ytd-watch-flexy, ytd-ad-slot-renderer, ytd-promoted-video-renderer, ytd-promoted-sparkles-web-renderer, ytd-in-feed-ad-layout-renderer, ytd-reel-shelf-renderer, ytd-shelf-renderer, #secondary')) {
            return true;
          }
          return false;
        };

        const addItem = (title, href, isPlaylist) => {
          const t = (title || '').replace(/\\s+/g, ' ').trim();
          const u = (href || '').trim();
          if (!t || !u || seen.has(u)) return;
          if (!u.includes('/watch?v=') && !u.includes('/playlist?list=')) return;
          if (u.includes('/shorts/')) return;
          seen.add(u);
          items.push({ title: t.slice(0, 120), url: u, isPlaylist: Boolean(isPlaylist) });
        };

        const primaryContainer =
          searchRoot.querySelector('#primary ytd-section-list-renderer #contents') ||
          searchRoot.querySelector('ytd-section-list-renderer') ||
          searchRoot;

        // 1. Standard organic video results inside active ytd-search primary column FIRST
        for (const renderer of primaryContainer.querySelectorAll('ytd-video-renderer')) {
          if (isExcluded(renderer)) continue;
          const a = renderer.querySelector('a#video-title[href*="/watch?v="]');
          if (!a || isExcluded(a)) continue;
          addItem(a.getAttribute('title') || a.textContent, a.href, false);
        }

        // 2. Organic playlist/mix cards inside active ytd-search primary column
        for (const card of primaryContainer.querySelectorAll('ytd-playlist-renderer, ytd-radio-renderer, yt-lockup-view-model')) {
          if (isExcluded(card)) continue;
          const link = card.querySelector('a[href*="/watch?v="], a[href*="/playlist?list="]');
          if (!link) continue;
          const titleEl = card.querySelector('#video-title, h3, .yt-lockup-metadata-view-model__title, a[title]');
          const href = link.href || '';
          const isPl =
            card.matches('ytd-playlist-renderer, ytd-radio-renderer') ||
            href.includes('/playlist?list=') ||
            href.includes('list=');
          addItem(titleEl?.textContent || link.getAttribute('title') || link.textContent, href, isPl);
        }

        return { href: location.href, title: document.title, pageQuery, searchVisible: true, items: items.slice(0, 14) };
      })()`);

      if (snap) {
        currentUrl = snap.href;
        currentTitle = snap.title;
        const queryMatches =
          !normalizedExpectedQuery ||
          snap.pageQuery === normalizedExpectedQuery ||
          snap.href.includes("search_query=");

        if (snap.searchVisible && queryMatches && snap.items.length > 0) {
          const scoreRelevance = (title: string): number => {
            if (queryKeywords.length === 0) return 0;
            const lower = title.toLowerCase();
            let hits = 0;
            for (const kw of queryKeywords) {
              if (lower.includes(kw)) hits += 1;
            }
            return hits;
          };

          // Wait one extra tick on very first poll if top organic results don't yet match query keywords
          // (protects against YouTube SPA briefly showing previous search results while hydrating new query)
          const hasRelevant = snap.items.some((x) => scoreRelevance(x.title) > 0);
          if (!hasRelevant && i < 6) {
            continue;
          }

          const baseOrdered = wantsPlaylist
            ? [
                ...snap.items.filter((x) => x.isPlaylist),
                ...snap.items.filter((x) => !x.isPlaylist),
              ]
            : [
                ...snap.items.filter((x) => !x.isPlaylist),
                ...snap.items.filter((x) => x.isPlaylist),
              ];

          // Gently prefer organic results that actually match the user's query keywords
          const ordered = hasRelevant
            ? [
                ...baseOrdered.filter((x) => scoreRelevance(x.title) > 0),
                ...baseOrdered.filter((x) => scoreRelevance(x.title) === 0),
              ]
            : baseOrdered;

          results = ordered.slice(0, 8).map((v, idx) => ({
            index: idx + 1,
            title: v.title,
            url: v.url,
          }));
          break;
        }
      }
    }

    if (autoplayFirst && results.length > 0) {
      let targetUrl = results[0].url;
      await session.send("Page.navigate", { url: targetUrl });

      // If top result is a `/playlist?list=...` page, open its first video so playback starts immediately
      if (targetUrl.includes("/playlist?list=")) {
        for (let w = 0; w < 10; w++) {
          await sleep(350);
          const firstVidUrl = await session.evalJson<string | null>(`(() => {
            const a = document.querySelector('ytd-playlist-video-renderer a#video-title[href*="watch?v="], a[href*="watch?v="][href*="list="]');
            return a ? a.href : null;
          })()`);
          if (firstVidUrl) {
            targetUrl = firstVidUrl;
            await session.send("Page.navigate", { url: targetUrl });
            break;
          }
        }
      }

      let videoState: CdpActionResult["videoState"] | undefined;
      for (let i = 0; i < 16; i++) {
        await sleep(350);
        const playRes = await session.evalJson<{
          href: string;
          title: string;
          paused: boolean;
          currentTime: number;
          duration: number;
          muted: boolean;
          playBtnX?: number;
          playBtnY?: number;
        } | null>(`(async () => {
          const v = document.querySelector('video');
          if (!v) return null;
          if (v.paused) {
            try { await v.play(); } catch {}
          }
          let playBtnX, playBtnY;
          if (v.paused) {
            const btn = document.querySelector('.ytp-large-play-button, .ytp-play-button') || v;
            const r = btn.getBoundingClientRect();
            if (r.width > 1 && r.height > 1) {
              playBtnX = Math.round(r.left + r.width / 2);
              playBtnY = Math.round(r.top + r.height / 2);
            }
          }
          return {
            href: location.href,
            title: document.title,
            paused: v.paused,
            currentTime: Math.round(v.currentTime || 0),
            duration: Math.round(v.duration || 0),
            muted: Boolean(v.muted),
            playBtnX,
            playBtnY
          };
        })()`);

        if (playRes && playRes.href.includes("watch?v=")) {
          currentUrl = playRes.href;
          currentTitle = playRes.title;

          // If Chromium background autoplay policy kept the video paused, send a trusted CDP mouse click on the play button!
          if (playRes.paused && playRes.playBtnX !== undefined && playRes.playBtnY !== undefined) {
            await session.dispatchMouseClick(playRes.playBtnX, playRes.playBtnY, "left");
            await sleep(450);
            const recheck = await session.evalJson<{
              paused: boolean;
              currentTime: number;
              duration: number;
              muted: boolean;
            } | null>(`(() => {
              const v = document.querySelector('video');
              if (!v) return null;
              return { paused: v.paused, currentTime: Math.round(v.currentTime || 0), duration: Math.round(v.duration || 0), muted: Boolean(v.muted) };
            })()`);
            if (recheck) {
              videoState = recheck;
              if (!recheck.paused) break;
              continue;
            }
          }

          videoState = {
            paused: playRes.paused,
            currentTime: playRes.currentTime,
            duration: playRes.duration,
            muted: playRes.muted,
          };
          if (!playRes.paused) break;
        }
      }

      const isPlaying = Boolean(videoState && !videoState.paused);
      return {
        ok: true,
        method: "cdp_youtube_search_and_play",
        verifiedChanged: true,
        url: currentUrl,
        title: currentTitle,
        results,
        videoState,
        detail: isPlaying
          ? `Searched YouTube for "${query}" and verified PLAYING "${results[0].title}" in background`
          : `Searched YouTube for "${query}" and opened "${results[0].title}", but video is still PAUSED (call control_app media play if needed)`,
      };
    }

    const verifiedChanged = currentUrl.includes("search_query=");
    return {
      ok: verifiedChanged,
      method: "cdp_youtube_search",
      verifiedChanged,
      url: currentUrl,
      title: currentTitle,
      results,
      detail: verifiedChanged
        ? `Searched YouTube for "${query}" in background (${results.length} results loaded)`
        : `YouTube tab did not navigate to search results (current: ${currentUrl})`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_youtube_search",
      error: err instanceof Error ? err.message : "CDP YouTube search failed",
    };
  } finally {
    session.close();
  }
}

/**
 * Directly plays, pauses, toggles, mutes, or skips the active HTML5 `<video>` element
 * inside Brave/Chrome 100% silently in the background with real verified state!
 */
export async function cdpControlVideo(
  mediaAction: "play" | "pause" | "play_pause" | "mute" | "next" | "previous",
  tabMatch = "youtube",
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_video_control",
      error: "No matching browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const res = await session.evalJson<{
      found: boolean;
      paused: boolean;
      currentTime: number;
      duration: number;
      muted: boolean;
      title: string;
      href: string;
      actionNote: string;
    }>(`(async () => {
      const act = ${JSON.stringify(mediaAction)};
      if (act === 'next') {
        const nextBtn = document.querySelector('.ytp-next-button');
        if (nextBtn) { nextBtn.click(); }
      } else if (act === 'previous') {
        history.back();
      }
      const v = document.querySelector('video');
      if (!v) {
        return { found: false, paused: true, currentTime: 0, duration: 0, muted: false, title: document.title, href: location.href, actionNote: 'No <video> element found on page' };
      }
      if (act === 'play') {
        try { await v.play(); } catch {}
      } else if (act === 'pause') {
        v.pause();
      } else if (act === 'play_pause') {
        if (v.paused) { try { await v.play(); } catch {} }
        else { v.pause(); }
      } else if (act === 'mute') {
        v.muted = !v.muted;
      }
      return {
        found: true,
        paused: v.paused,
        currentTime: Math.round(v.currentTime || 0),
        duration: Math.round(v.duration || 0),
        muted: Boolean(v.muted),
        title: document.title,
        href: location.href,
        actionNote: v.paused ? 'Video is now PAUSED' : 'Video is now PLAYING'
      };
    })()`);

    if (!res?.found) {
      return {
        ok: false,
        method: "cdp_video_control",
        url: res?.href,
        title: res?.title,
        error: res?.actionNote || "No <video> element found on the active tab.",
      };
    }

    return {
      ok: true,
      method: "cdp_background_video",
      verifiedChanged: true,
      url: res.href,
      title: res.title,
      videoState: {
        paused: res.paused,
        currentTime: res.currentTime,
        duration: res.duration,
        muted: res.muted,
      },
      detail: `${res.actionNote} (${res.currentTime}s / ${res.duration}s) on "${res.title}" purely in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_video_control",
      error: err instanceof Error ? err.message : "CDP video control failed",
    };
  } finally {
    session.close();
  }
}

const CDP_INTERACTIVE_SELECTOR = [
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

async function findAndScrollTargetInSession(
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

/**
 * Inspects visible interactive DOM elements of the active Brave/Chrome tab in <50ms via CDP
 * without spawning PowerShell or stealing focus.
 */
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
    }>(`(() => {
      const q = ${JSON.stringify((search || "").trim().toLowerCase())};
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
        try {
          matched = Array.from(rootNode.querySelectorAll(sel));
        } catch {}
        for (const el of matched) {
          list.push({ el, offsetX, offsetY, win });
        }

        // Pierce open Shadow DOM trees
        let allHosts = [];
        try {
          allHosts = Array.from(rootNode.querySelectorAll('*'));
        } catch {}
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
        try {
          style = win.getComputedStyle(el);
        } catch {
          style = window.getComputedStyle(el);
        }
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        const rawR = el.getBoundingClientRect();
        if (rawR.width <= 1 || rawR.height <= 1) continue;
        const left = rawR.left + offsetX;
        const top = rawR.top + offsetY;
        const bottom = rawR.bottom + offsetY;
        // Skip elements far outside viewport unless search is specified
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

      return {
        url: location.href,
        title: document.title,
        vw,
        vh,
        totalMatched,
        elements: out,
      };
    })()`);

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

/**
 * Clicks any interactive element (button, link, textbox, option, tooltip, radio, etc.)
 * inside Brave/Chrome DOM purely in background using trusted CDP mouse events.
 */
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
    return {
      ok: false,
      method: "cdp_click_text",
      error: "No active browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const found = await findAndScrollTargetInSession(session, {
      elementName: targetText,
      selector,
    });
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

/**
 * Types Unicode text directly into the focused or matched DOM input/textarea/contenteditable
 * inside Brave/Chrome purely in background using trusted CDP Input.insertText.
 */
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
    return {
      ok: false,
      method: "cdp_background_type",
      error: "No active browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    let targetLabel = "focused element";
    if (opts.elementName || opts.selector) {
      const found = await findAndScrollTargetInSession(session, {
        elementName: opts.elementName,
        selector: opts.selector,
        preferEditable: true,
      });
      if (!found?.found || found.x === undefined || found.y === undefined) {
        return {
          ok: false,
          method: "cdp_background_type",
          url: found?.href,
          title: found?.title,
          error: `No input/editable element matching "${opts.selector || opts.elementName}" found on "${found?.title || tab.title}".`,
        };
      }
      targetLabel = `"${found.matchedText}"`;
      await sleep(35);
      await session.dispatchMouseClick(found.x, found.y, "left");
      await sleep(70);
    }

    const shouldClear = opts.clearFirst ?? Boolean(opts.elementName || opts.selector);
    if (shouldClear) {
      await session.dispatchKeyCombo("ctrl+a");
      await sleep(25);
      await session.dispatchKeyCombo("Backspace");
      await sleep(25);
    }

    if (text.length > 0) {
      await session.send("Input.insertText", { text });
    }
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
      detail: `Typed ${text.length} chars into ${targetLabel} in background`,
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

/**
 * Dispatches a keyboard key or combo (e.g. "Enter", "Tab", "ctrl+a", "Escape") purely in background via CDP.
 */
export async function cdpPressKey(
  keys: string,
  tabMatch?: string,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_background_key",
      error: "No active browser tab found on CDP port 9222.",
    };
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

/**
 * Scrolls the active browser tab purely in background via CDP mouseWheel + window.scrollBy.
 */
export async function cdpScroll(
  direction: "up" | "down" = "down",
  amount = 5,
  tabMatch?: string,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_background_scroll",
      error: "No active browser tab found on CDP port 9222.",
    };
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

/**
 * Runs a JavaScript snippet directly in the target browser tab via CDP Runtime.evaluate
 * so complex web UIs (like Google Forms, Notion, tables, dashboards) can be inspected or filled in 1 call!
 */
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
    return {
      ok: false,
      method: "cdp_eval_js",
      error: "No active browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const wrapped = `(async () => { ${trimmed} })()`;
    const evalRes = await session.evalDetailed(wrapped, 12_000);
    const meta = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );
    if (!evalRes.ok) {
      return {
        ok: false,
        method: "cdp_eval_js",
        url: meta?.href || tab.url,
        title: meta?.title || tab.title,
        error: evalRes.error || "JavaScript execution failed",
      };
    }

    let safeData: unknown = evalRes.value;
    try {
      const str = JSON.stringify(safeData);
      if (str && str.length > 10_000) {
        safeData = str.slice(0, 10_000) + "...(truncated)";
      }
    } catch {
      safeData = String(safeData).slice(0, 4000);
    }

    return {
      ok: true,
      method: "cdp_eval_js",
      verifiedChanged: true,
      url: meta?.href || tab.url,
      title: meta?.title || tab.title,
      data: safeData,
      detail: `Executed JS in "${meta?.title || tab.title}" via CDP`,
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

/**
 * Executes a multi-step sequence of browser DOM actions over ONE single persistent CDP WebSocket
 * (e.g. click "Add question" -> type question -> click option -> type "Ya" -> press Enter -> type "Tidak")
 * in ~1-2 seconds using just 1 LLM tool call!
 */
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
    return {
      ok: false,
      method: "cdp_batch",
      error: "No active browser tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  const logs: string[] = [];
  let completed = 0;

  try {
    for (let i = 0; i < capped.length; i++) {
      const s = capped[i];
      const waitAfter = Math.min(3000, Math.max(40, s.waitMs ?? 140));

      if (s.action === "wait") {
        await sleep(Math.min(5000, Math.max(50, s.waitMs ?? 400)));
        completed++;
        continue;
      }

      if (s.action === "navigate" && s.url) {
        await session.send("Page.navigate", { url: normalizeHttpUrl(s.url) });
        await sleep(Math.max(400, waitAfter));
        logs.push(`#${i + 1} navigate ${s.url}`);
        completed++;
        continue;
      }

      if (s.action === "click") {
        const found = await findAndScrollTargetInSession(session, {
          elementName: s.elementName,
          selector: s.selector,
        });
        if (!found?.found || found.x === undefined || found.y === undefined) {
          return {
            ok: false,
            method: "cdp_batch",
            completedSteps: completed,
            totalSteps: capped.length,
            url: found?.href || tab.url,
            title: found?.title || tab.title,
            data: logs,
            error: `Batch stopped at step #${i + 1} (click): element "${s.selector || s.elementName || ""}" not found.`,
          };
        }
        await sleep(30);
        await session.dispatchMouseClick(found.x, found.y, "left");
        await sleep(waitAfter);
        logs.push(`#${i + 1} click "${found.matchedText}"`);
        completed++;
        continue;
      }

      if (s.action === "type") {
        if (s.elementName || s.selector) {
          const found = await findAndScrollTargetInSession(session, {
            elementName: s.elementName,
            selector: s.selector,
            preferEditable: true,
          });
          if (!found?.found || found.x === undefined || found.y === undefined) {
            return {
              ok: false,
              method: "cdp_batch",
              completedSteps: completed,
              totalSteps: capped.length,
              url: found?.href || tab.url,
              title: found?.title || tab.title,
              data: logs,
              error: `Batch stopped at step #${i + 1} (type): input "${s.selector || s.elementName || ""}" not found.`,
            };
          }
          await sleep(25);
          await session.dispatchMouseClick(found.x, found.y, "left");
          await sleep(60);
        }
        const shouldClear = s.clearFirst ?? Boolean(s.elementName || s.selector);
        if (shouldClear) {
          await session.dispatchKeyCombo("ctrl+a");
          await sleep(20);
          await session.dispatchKeyCombo("Backspace");
          await sleep(20);
        }
        if (s.text) {
          await session.send("Input.insertText", { text: s.text });
        }
        if (s.pressEnter) {
          await sleep(25);
          await session.dispatchKeyCombo("Enter");
        }
        await sleep(waitAfter);
        logs.push(`#${i + 1} type "${(s.text || "").slice(0, 40)}"`);
        completed++;
        continue;
      }

      if (s.action === "press_key" && s.keys) {
        await session.dispatchKeyCombo(s.keys);
        await sleep(waitAfter);
        logs.push(`#${i + 1} key "${s.keys}"`);
        completed++;
        continue;
      }

      if (s.action === "scroll") {
        const px = Math.min(12, Math.max(1, s.amount ?? 4)) * 140 * (s.direction === "up" ? -1 : 1);
        await session.evalJson(`(() => { window.scrollBy({ top: ${px}, behavior: 'instant' }); return true; })()`);
        await sleep(waitAfter);
        logs.push(`#${i + 1} scroll ${s.direction || "down"}`);
        completed++;
        continue;
      }

      if (s.action === "eval_js" && s.script) {
        const res = await session.evalDetailed(`(async () => { ${s.script} })()`, 10_000);
        if (!res.ok) {
          return {
            ok: false,
            method: "cdp_batch",
            completedSteps: completed,
            totalSteps: capped.length,
            data: logs,
            error: `Batch stopped at step #${i + 1} (eval_js): ${res.error}`,
          };
        }
        await sleep(waitAfter);
        logs.push(`#${i + 1} eval_js ok`);
        completed++;
        continue;
      }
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

export interface GoogleFormQuestionInput {
  question: string;
  options?: string[];
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

const WA_SUBTITLE_NOISE_RE =
  /(juga ada di grup ini|is also in this group|sedang mengetik|typing\b|merekam audio|recording audio|pesan ini dihapus|this message was deleted|menghapus pesan|bergabung menggunakan|created group|menambahkan|ditambahkan|klik di sini untuk info|click here for contact info)/i;

export function isWhatsAppSubtitleNoise(text: string): boolean {
  return WA_SUBTITLE_NOISE_RE.test(text);
}

/**
 * Verifies that an opened WhatsApp Web `#main header` chat title genuinely matches
 * the intended target contact — prevents mis-sending into group chats like "YANG ADA ADA AJA" or "Nobarrrr".
 */
export function isMatchingChatHeader(headerName: string, targetName: string): boolean {
  const cleanStr = (s: string) =>
    s
      .replace(WA_SUBTITLE_NOISE_RE, "")
      .replace(/[…]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

  const h = cleanStr(headerName);
  const t = cleanStr(targetName);
  if (!h || !t) return false;
  if (h === t) return true;

  const minLen = Math.min(h.length, t.length);
  if (minLen >= 3 && (h.startsWith(t) || t.startsWith(h))) {
    return true;
  }

  const hWords = h.split(/[\s._-]+/).filter(Boolean);
  const tWords = t.split(/[\s._-]+/).filter(Boolean);
  if (hWords.length === 0 || tWords.length === 0) return false;

  const shorter = tWords.length <= hWords.length ? tWords : hWords;
  const longer = tWords.length <= hWords.length ? hWords : tWords;
  if (shorter.every((sw) => longer.some((lw) => lw === sw || (sw.length >= 3 && lw.startsWith(sw))))) {
    return true;
  }

  if (hWords.length === 1 && tWords.length === 1 && minLen >= 4) {
    return levenshteinDistance(h, t) <= 1;
  }

  return false;
}

/**
 * Ranks contact candidates against a user query (exact -> word-prefix -> substring -> typo-tolerant fuzzy):
 * - Rejects WhatsApp status/group-subtitle strings (e.g. "juga ada di grup ini", "sedang mengetik…").
 * - Prefers direct personal chats (`section === "chat"`) over shared groups (`section === "group"`) when available.
 * - If 1 unique exact match OR 1 single close match exists -> returns `{ selected }` to send immediately!
 * - If 2+ real contacts closely match -> returns `{ ambiguous }` so Bitter AI pops up QuestionDock to ask the user!
 */
export function rankFuzzyContactMatches<T extends { name: string; section?: "chat" | "group" | "unknown" }>(
  query: string,
  candidates: T[],
  preferDirectChats = true
): { selected: T | null; ambiguous: T[] } {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q || candidates.length === 0) return { selected: null, ambiguous: [] };
  const qTokens = q.split(/\s+/).filter(Boolean);

  // Deduplicate candidates by lowercase name and filter out WA subtitle/typing noise
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const c of candidates) {
    const norm = c.name.trim().toLowerCase().replace(/\s+/g, " ");
    if (!norm || isWhatsAppSubtitleNoise(norm) || seen.has(norm)) continue;
    seen.add(norm);
    unique.push(c);
  }

  const scored: Array<{ item: T; score: number }> = [];
  for (const item of unique) {
    const low = item.name.trim().toLowerCase().replace(/\s+/g, " ");
    const words = low.split(/[\s._-]+/).filter(Boolean);

    let score = 0;
    if (low === q) {
      score = 100;
    } else if (low.startsWith(q)) {
      score = 88;
    } else if (words.some((w) => w === q)) {
      score = 85;
    } else if (words.some((w) => w.startsWith(q))) {
      score = 80;
    } else if (low.includes(q)) {
      score = 72;
    } else if (qTokens.length > 1 && qTokens.every((qt) => low.includes(qt))) {
      score = 76;
    } else {
      // Fuzzy typo match (e.g. "gntaa" -> "genta", "naufll" -> "naufal")
      let bestFuzzy = 0;
      for (const qt of qTokens) {
        if (qt.length < 3) continue;
        const maxDist = qt.length >= 5 ? 2 : 1;
        for (const w of words) {
          if (Math.abs(w.length - qt.length) > maxDist + 1) continue;
          const dist = levenshteinDistance(qt, w.slice(0, Math.max(qt.length, w.length)));
          if (dist <= maxDist) {
            bestFuzzy = Math.max(bestFuzzy, dist === 1 ? 60 : 52);
          }
        }
      }
      score = bestFuzzy;
    }

    if (score >= 52) {
      scored.push({ item, score });
    }
  }

  if (scored.length === 0) return { selected: null, ambiguous: [] };

  // Prefer direct personal chats over shared groups when both exist
  let candidatePool = scored;
  if (
    preferDirectChats &&
    scored.some((s) => s.item.section === "chat") &&
    scored.some((s) => s.item.section === "group")
  ) {
    candidatePool = scored.filter((s) => s.item.section !== "group");
  }

  candidatePool.sort((a, b) => b.score - a.score);

  // Unique exact match always wins immediately (e.g. user clicked "Genta Patra Nugraha" from QuestionDock)
  const exactMatches = candidatePool.filter((s) => s.score === 100);
  if (exactMatches.length === 1) {
    return { selected: exactMatches[0].item, ambiguous: [] };
  }

  // Group all close matches within the competitive band
  const topScore = candidatePool[0].score;
  const closeGroup = candidatePool.filter((s) => s.score >= Math.max(52, topScore - 18));

  if (closeGroup.length === 1) {
    return { selected: closeGroup[0].item, ambiguous: [] };
  }

  // 2 or more close contacts match -> ask user via QuestionDock instead of guessing!
  return {
    selected: null,
    ambiguous: closeGroup.slice(0, 5).map((s) => s.item),
  };
}

/**
 * 1-Call WhatsApp Web Macro via Pooled CDP with Section-Aware Scraping,
 * Mandatory Header Verification Safety Gate, & Multi-Message Batching:
 * - Parses visual sections ("Chat" vs "Grup yang sama" vs "Pesan") and inspects ONLY top-half row titles.
 * - Skips search if the active WhatsApp header already matches the exact contact.
 * - Verifies `#main header` matches target contact BEFORE typing or hitting Enter — aborts cleanly if mismatched!
 * - Supports sending 1 or up to 15 messages in a single verified call.
 */
export async function cdpWhatsAppSend(
  contact: string,
  messageOrMessages: string | string[],
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const cleanContact = contact.trim();
  const messagesList = (Array.isArray(messageOrMessages) ? messageOrMessages : [messageOrMessages])
    .map((m) => String(m ?? "").trim())
    .filter(Boolean)
    .slice(0, 15);
  if (!cleanContact || messagesList.length === 0) {
    return {
      ok: false,
      method: "cdp_whatsapp_send",
      error: "Both contact and message are required for whatsapp_send.",
    };
  }

  const tabs = await listCdpPageTabs(port, true);
  const waTab = tabs.find(
    (t) =>
      t.url.toLowerCase().includes("web.whatsapp.com") ||
      t.title.toLowerCase().includes("whatsapp")
  );
  if (!waTab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_whatsapp_send",
      error: "No open WhatsApp Web tab found in Brave/Chrome CDP. Open https://web.whatsapp.com first.",
    };
  }

  const session = await CdpSession.acquire(waTab.webSocketDebuggerUrl);
  type WaCandidate = { x: number; y: number; name: string; section: "chat" | "group" | "unknown" };

  try {
    // Helper: Read primary chat title ONLY from the top half of #main header (ignores member list / online subtitle)
    const readActiveHeaderName = async (): Promise<string> => {
      const hdr = await session.evalJson<string>(`(() => {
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
      })()`);
      return typeof hdr === "string" ? hdr.trim() : "";
    };

    // Helper: Section-aware scraper inspecting ONLY primary titles in top half of each sidebar row
    const readSidebarContacts = async (): Promise<WaCandidate[]> => {
      const list = await session.evalJson<WaCandidate[]>(`(() => {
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

          // Skip message search hits completely
          if (currentSection === 'message') continue;

          const row = item.el;
          const rowRect = item.rect;
          const maxTitleBottom = rowRect.top + rowRect.height * 0.58;

          let titleText = '';
          const titledSpans = Array.from(row.querySelectorAll('span[title]'));
          for (const sp of titledSpans) {
            const sr = sp.getBoundingClientRect();
            if (sr.width <= 1 || sr.height <= 1) continue;
            if (sr.top > maxTitleBottom) continue;
            const cand = (sp.getAttribute('title') || sp.textContent || '').replace(/\\s+/g, ' ').trim();
            if (!isGenericNoise(cand)) {
              titleText = cand;
              break;
            }
          }

          if (!titleText) {
            const autoSpans = Array.from(row.querySelectorAll('[role="gridcell"] span[dir="auto"], span[dir="auto"]'));
            for (const sp of autoSpans) {
              const sr = sp.getBoundingClientRect();
              if (sr.width <= 1 || sr.height <= 1) continue;
              if (sr.top > maxTitleBottom) continue;
              const cand = (sp.textContent || '').replace(/\\s+/g, ' ').trim();
              if (!isGenericNoise(cand)) {
                titleText = cand;
                break;
              }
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
      })()`);
      return Array.isArray(list) ? list : [];
    };

    // Helper: Inspect composer + verify header matches target contact
    const waitForVerifiedComposer = async (
      targetName: string,
      maxTicks = 12
    ): Promise<{ x: number; y: number; headerName: string } | null> => {
      for (let i = 0; i < maxTicks; i++) {
        await sleep(150);
        const info = await session.evalJson<{ x: number; y: number; headerName: string } | null>(`(() => {
          const input = document.querySelector('#main footer div[contenteditable="true"][data-tab="10"], #main footer [role="textbox"][contenteditable="true"], footer div[contenteditable="true"]');
          if (!input) return null;
          const r = input.getBoundingClientRect();
          if (r.width <= 10 || r.height <= 10) return null;
          const header = document.querySelector('#main header');
          let headerName = '';
          if (header) {
            const explicit = header.querySelector('[data-testid="conversation-info-header-chat-title"]');
            if (explicit) {
              headerName = (explicit.textContent || '').replace(/\\s+/g, ' ').trim();
            } else {
              const hdrRect = header.getBoundingClientRect();
              const isStatus = (s) => /^(online|offline|terakhir dilihat|last seen|klik di sini|click here|ketik|typing|anda|you)/i.test(s);
              for (const sp of header.querySelectorAll('span[title], span[dir="auto"]')) {
                const sr = sp.getBoundingClientRect();
                if (sr.width <= 4 || sr.height <= 4) continue;
                if (hdrRect.height > 0 && (sr.top - hdrRect.top) >= hdrRect.height * 0.6) continue;
                const txt = (sp.getAttribute('title') || sp.textContent || '').replace(/\\s+/g, ' ').trim();
                if (txt && txt.length >= 2 && !isStatus(txt)) {
                  headerName = txt;
                  break;
                }
              }
            }
          }
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), headerName };
        })()`);
        if (info && isMatchingChatHeader(info.headerName, targetName)) {
          return info;
        }
      }
      return null;
    };

    const preferDirectChats = !/\b(grup|group)\b/i.test(cleanContact);
    let matchedContact: WaCandidate | null = null;
    let composer: { x: number; y: number; headerName: string } | null = null;

    // 0. Skip search if the currently open chat header already matches cleanly
    const currentHeader = await readActiveHeaderName();
    if (currentHeader && isMatchingChatHeader(currentHeader, cleanContact)) {
      const quickComp = await waitForVerifiedComposer(cleanContact, 3);
      if (quickComp) {
        matchedContact = { x: 0, y: 0, name: currentHeader, section: "chat" };
        composer = quickComp;
      }
    }

    if (!composer) {
      // 1. Focus sidebar search box & type contact query
      const searchBox = await session.evalJson<{ x: number; y: number } | null>(`(() => {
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

      if (searchBox) {
        await session.dispatchMouseClick(searchBox.x, searchBox.y, "left");
        await sleep(90);
        await session.dispatchKeyCombo("ctrl+a");
        await sleep(30);
        await session.dispatchKeyCombo("Backspace");
        await sleep(40);
        await session.send("Input.insertText", { text: cleanContact });
      }

      // 2. Poll up to 2.6s for search results to settle, then run section-aware fuzzy ranking + disambiguation
      let finalRank: {
        selected: WaCandidate | null;
        ambiguous: WaCandidate[];
      } = { selected: null, ambiguous: [] };

      for (let i = 0; i < 14; i++) {
        await sleep(i === 0 ? 380 : 180);
        const candidates = await readSidebarContacts();
        const ranked = rankFuzzyContactMatches(cleanContact, candidates, preferDirectChats);
        if (ranked.selected || ranked.ambiguous.length >= 2) {
          finalRank = ranked;
          if (i < 2 && ranked.selected && ranked.selected.name.toLowerCase() !== cleanContact.toLowerCase()) {
            continue;
          }
          break;
        }
      }

      // Typo recovery: if strict WA search returned 0 results, clear search & scan visible recent chats
      if (!finalRank.selected && finalRank.ambiguous.length === 0 && searchBox) {
        await session.dispatchMouseClick(searchBox.x, searchBox.y, "left");
        await sleep(60);
        await session.dispatchKeyCombo("ctrl+a");
        await sleep(25);
        await session.dispatchKeyCombo("Backspace");
        await sleep(450);
        const recentCandidates = await readSidebarContacts();
        finalRank = rankFuzzyContactMatches(cleanContact, recentCandidates, preferDirectChats);
      }

      if (finalRank.ambiguous.length >= 2) {
        const names = finalRank.ambiguous.map((c) => c.name);
        return {
          ok: false,
          method: "cdp_whatsapp_send",
          url: waTab.url,
          title: waTab.title,
          ambiguousContacts: names,
          detail: `Ditemukan ${names.length} kontak yang mendekati "${cleanContact}": ${names.join(", ")}.`,
          error: `Multiple contacts match "${cleanContact}" (${names.join(", ")}). Ask user which contact to message.`,
        };
      }

      matchedContact = finalRank.selected;
      if (!matchedContact) {
        return {
          ok: false,
          method: "cdp_whatsapp_send",
          url: waTab.url,
          title: waTab.title,
          error: `Kontak yang mendekati "${cleanContact}" tidak ditemukan di WhatsApp Web.`,
        };
      }

      await session.dispatchMouseClick(matchedContact.x, matchedContact.y, "left");
      composer = await waitForVerifiedComposer(matchedContact.name, 10);

      // Retry click if WA Web virtual list shifted or needed scrollIntoView + DOM click
      if (!composer) {
        const freshCoord = await session.evalJson<{ x: number; y: number } | null>(`(() => {
          const target = ${JSON.stringify(matchedContact.name.toLowerCase())};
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
        if (freshCoord) {
          await session.dispatchMouseClick(freshCoord.x, freshCoord.y, "left");
        }
        composer = await waitForVerifiedComposer(matchedContact.name, 10);
      }
    }

    // 3. MANDATORY HEADER VERIFICATION SAFETY GATE: Never send if header doesn't match target contact!
    if (!composer || !matchedContact || !isMatchingChatHeader(composer.headerName, matchedContact.name)) {
      const actualHdr = composer?.headerName || (await readActiveHeaderName()) || "unknown";
      return {
        ok: false,
        method: "cdp_whatsapp_send",
        url: waTab.url,
        title: waTab.title,
        error: `Safety abort: WhatsApp Web opened "${actualHdr}" instead of "${matchedContact?.name || cleanContact}". Message was NOT sent.`,
      };
    }

    // 4. Click verified composer and send 1..N messages via trusted CDP Input.insertText
    await session.dispatchMouseClick(composer.x, composer.y, "left");
    await sleep(70);

    for (const msg of messagesList) {
      await session.send("Input.insertText", { text: msg });
      await sleep(65);
      await session.dispatchKeyCombo("Enter");
      await sleep(220);
    }
    await sleep(220);

    const lastNeedle = messagesList[messagesList.length - 1].toLowerCase().slice(0, 60);
    const verifiedSent = await session.evalJson<boolean>(`(() => {
      const needle = ${JSON.stringify(lastNeedle)};
      const msgs = Array.from(document.querySelectorAll('#main .message-out, #main [data-testid="msg-container"]')).slice(-Math.max(5, ${messagesList.length + 2}));
      return msgs.some(m => (m.textContent || '').toLowerCase().includes(needle));
    })()`);

    const targetLabel = composer.headerName || matchedContact.name;
    const summaryMsg =
      messagesList.length === 1
        ? `Sent "${messagesList[0]}"`
        : `Sent ${messagesList.length} messages (${messagesList[0]} .. ${messagesList[messagesList.length - 1]})`;

    return {
      ok: true,
      method: "cdp_whatsapp_send",
      verifiedChanged: Boolean(verifiedSent),
      url: waTab.url,
      title: waTab.title,
      detail: `${summaryMsg} to ${targetLabel} on WhatsApp Web${verifiedSent ? " (verified in chat)" : ""}`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_whatsapp_send",
      error: err instanceof Error ? err.message : "WhatsApp Web CDP send failed",
    };
  }
}

/**
 * 1-Call Google Forms Builder Macro via Pooled CDP:
 * Sets title/description and creates multiple questions with multiple-choice options
 * in a single fast CDP transaction (~4-6s instead of 4 minutes!).
 */
export async function cdpGoogleFormsBuild(
  spec: {
    title?: string;
    description?: string;
    questions?: GoogleFormQuestionInput[];
  },
  tabMatch = "docs.google.com/forms",
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port, true);
  const tab =
    tabs.find((t) => t.url.toLowerCase().includes("docs.google.com/forms")) ??
    pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_google_forms_build",
      error: "No open Google Forms tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  const log: string[] = [];

  try {
    // 1. Form title
    if (spec.title?.trim()) {
      const titleBox = await session.evalJson<{ x: number; y: number } | null>(`(() => {
        const sels = [
          'textarea[aria-label*="Judul formulir" i]',
          'textarea[aria-label*="Form title" i]',
          'input[aria-label*="Judul formulir" i]',
          'input[aria-label*="Form title" i]',
          '[role="textbox"][aria-label*="Judul" i]',
          '[role="textbox"][aria-label*="Form title" i]',
        ];
        for (const s of sels) {
          const el = document.querySelector(s);
          if (el) {
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
            const r = el.getBoundingClientRect();
            if (r.width > 10 && r.height > 10) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          }
        }
        return null;
      })()`);
      if (titleBox) {
        await session.dispatchMouseClick(titleBox.x, titleBox.y, "left");
        await sleep(70);
        await session.dispatchKeyCombo("ctrl+a");
        await sleep(25);
        await session.dispatchKeyCombo("Backspace");
        await sleep(25);
        await session.send("Input.insertText", { text: spec.title.trim() });
        await sleep(120);
        log.push(`Set title: "${spec.title.trim().slice(0, 50)}"`);
      }
    }

    // 2. Form description
    if (spec.description?.trim()) {
      const descBox = await session.evalJson<{ x: number; y: number } | null>(`(() => {
        const sels = [
          'textarea[aria-label*="Deskripsi formulir" i]',
          'textarea[aria-label*="Form description" i]',
          '[role="textbox"][aria-label*="Deskripsi" i]',
          '[role="textbox"][aria-label*="Form description" i]',
        ];
        for (const s of sels) {
          const el = document.querySelector(s);
          if (el) {
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
            const r = el.getBoundingClientRect();
            if (r.width > 10 && r.height > 10) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          }
        }
        return null;
      })()`);
      if (descBox) {
        await session.dispatchMouseClick(descBox.x, descBox.y, "left");
        await sleep(70);
        await session.dispatchKeyCombo("ctrl+a");
        await sleep(25);
        await session.dispatchKeyCombo("Backspace");
        await sleep(25);
        await session.send("Input.insertText", { text: spec.description.trim() });
        await sleep(120);
        log.push("Set description");
      }
    }

    // 3. Add questions + options
    const questions = Array.isArray(spec.questions) ? spec.questions.slice(0, 15) : [];
    let addedCount = 0;

    for (const qItem of questions) {
      const qText = (qItem.question || "").trim();
      if (!qText) continue;

      const addBtn = await session.evalJson<{ x: number; y: number } | null>(`(() => {
        const sels = [
          '[data-tooltip*="Tambahkan pertanyaan" i]',
          '[aria-label*="Tambahkan pertanyaan" i]',
          '[data-tooltip*="Add question" i]',
          '[aria-label*="Add question" i]',
          '[role="button"][aria-label*="Tambahkan pertanyaan" i]',
          '[role="button"][aria-label*="Add question" i]',
        ];
        for (const s of sels) {
          const el = document.querySelector(s);
          if (el) {
            const r = el.getBoundingClientRect();
            if (r.width > 5 && r.height > 5) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          }
        }
        return null;
      })()`);

      if (!addBtn) {
        return {
          ok: addedCount > 0 || log.length > 0,
          method: "cdp_google_forms_build",
          completedSteps: addedCount,
          totalSteps: questions.length,
          data: log,
          error: `Could not locate "Tambahkan pertanyaan / Add question" button after adding ${addedCount} question(s).`,
        };
      }

      await session.dispatchMouseClick(addBtn.x, addBtn.y, "left");
      await sleep(340);

      // Type question into currently focused/active question box
      const qInput = await session.evalJson<{ x: number; y: number } | null>(`(() => {
        const active = document.activeElement;
        if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)) {
          const r = active.getBoundingClientRect();
          if (r.width > 20 && r.height > 10) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        const candidates = Array.from(document.querySelectorAll('textarea[aria-label*="Pertanyaan" i], textarea[aria-label*="Question" i], [role="textbox"][aria-label*="Pertanyaan" i], [role="textbox"][aria-label*="Question" i]'));
        const last = candidates[candidates.length - 1];
        if (last) {
          last.scrollIntoView({ block: 'center', behavior: 'instant' });
          const r = last.getBoundingClientRect();
          if (r.width > 20 && r.height > 10) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        return null;
      })()`);

      if (qInput) {
        await session.dispatchMouseClick(qInput.x, qInput.y, "left");
        await sleep(60);
      }
      await session.dispatchKeyCombo("ctrl+a");
      await sleep(25);
      await session.dispatchKeyCombo("Backspace");
      await sleep(25);
      await session.send("Input.insertText", { text: qText });
      await sleep(160);

      // Fill multiple-choice options if provided
      const opts = Array.isArray(qItem.options)
        ? qItem.options.map((o) => String(o || "").trim()).filter(Boolean).slice(0, 8)
        : [];
      if (opts.length > 0) {
        const firstOpt = await session.evalJson<{ x: number; y: number } | null>(`(() => {
          const inputs = Array.from(document.querySelectorAll('input[aria-label*="Nilai opsi" i], input[aria-label*="Option value" i], input[value^="Opsi " i], input[value^="Option " i]'));
          const visible = inputs.filter(el => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 10; });
          const last = visible[visible.length - 1];
          if (!last) return null;
          last.scrollIntoView({ block: 'center', behavior: 'instant' });
          const r = last.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`);

        if (firstOpt) {
          await session.dispatchMouseClick(firstOpt.x, firstOpt.y, "left");
          await sleep(70);
          for (let oi = 0; oi < opts.length; oi++) {
            await session.dispatchKeyCombo("ctrl+a");
            await sleep(20);
            await session.dispatchKeyCombo("Backspace");
            await sleep(20);
            await session.send("Input.insertText", { text: opts[oi] });
            await sleep(70);
            if (oi < opts.length - 1) {
              await session.dispatchKeyCombo("Enter");
              await sleep(160);
            }
          }
        }
      }

      addedCount++;
      log.push(`Q${addedCount}: "${qText.slice(0, 50)}" (${opts.length} options)`);
    }

    return {
      ok: true,
      method: "cdp_google_forms_build",
      verifiedChanged: true,
      completedSteps: addedCount,
      totalSteps: questions.length,
      url: tab.url,
      title: tab.title,
      data: log,
      detail: `Built Google Form cleanly in 1 CDP call (${addedCount} question(s) added)`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_google_forms_build",
      data: log,
      error: err instanceof Error ? err.message : "Google Forms CDP builder failed",
    };
  }
}

/**
 * Universal Live-Browser Page Content & Structured Data Scraper via CDP:
 * Works across ANY domain (e-commerce, dashboards, articles, documentation, YouTube, Gmail, GitHub, forms, SPAs)
 * extracting metadata, JSON-LD, Markdown tables, repeating product/feed cards, form fields, and clean main text.
 */
export async function cdpExtractPageContent(
  options?: {
    tabMatch?: string;
    selector?: string;
    mode?: "auto" | "article" | "tables" | "items" | "forms" | "links";
  },
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, options?.tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_extract_page",
      error: "No matching open browser tab found on CDP port 9222.",
    };
  }

  const mode = options?.mode || "auto";
  const customSelector = (options?.selector || "").trim();
  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);

  try {
    const extracted = await session.evalJson<{
      url: string;
      title: string;
      pageType: string;
      metadata: Record<string, string>;
      jsonLd: unknown[];
      headings: string[];
      tables: string[];
      items: Array<{ title: string; meta?: string; price?: string; href?: string }>;
      formFields: Array<{ label: string; type: string; value?: string; required?: boolean; options?: string[] }>;
      mainText: string;
      links: Array<{ text: string; href: string }>;
    }>(`(() => {
      const mode = ${JSON.stringify(mode)};
      const customSel = ${JSON.stringify(customSelector)};
      const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      const queryDeepAll = (sel) => {
        const res = [];
        const walk = (root, depth) => {
          if (!root || depth > 3) return;
          try { res.push(...Array.from(root.querySelectorAll(sel))); } catch {}
          try {
            for (const el of root.querySelectorAll('*')) {
              if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
            }
          } catch {}
        };
        walk(document, 0);
        return res;
      };

      // 1. Metadata (OpenGraph, canonical, description)
      const metadata = {};
      const can = document.querySelector('link[rel="canonical"]');
      if (can?.href) metadata.canonical = can.href;
      for (const m of document.querySelectorAll('meta[name], meta[property]')) {
        const key = (m.getAttribute('property') || m.getAttribute('name') || '').trim();
        const val = (m.getAttribute('content') || '').trim();
        if (!key || !val) continue;
        if (/^(description|og:title|og:description|og:type|og:site_name|article:published_time|article:author|product:price:amount|product:price:currency)$/i.test(key)) {
          metadata[key] = val.slice(0, 300);
        }
      }

      // 2. JSON-LD Schema.org blocks
      const jsonLd = [];
      for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
        if (jsonLd.length >= 6) break;
        try {
          const parsed = JSON.parse(s.textContent || '');
          jsonLd.push(parsed);
        } catch {}
      }

      // 3. Headings
      const headings = [];
      for (const h of queryDeepAll('h1, h2, h3, h4')) {
        if (headings.length >= 30) break;
        if (!isVisible(h)) continue;
        const t = norm(h.innerText || h.textContent);
        if (t && t.length <= 160) headings.push(h.tagName.toLowerCase() + ': ' + t);
      }

      // 4. HTML tables & ARIA tables/grids -> GFM Markdown
      const tables = [];
      if (mode === 'auto' || mode === 'tables') {
        const cellTextWithPrimaryLink = (cell) => {
          const text = norm(cell.innerText || cell.textContent);
          if (!text) return '';
          const anchors = Array.from(cell.querySelectorAll('a[href]')).filter((a) => {
            const href = String(a.href || '').trim();
            const aTxt = norm(a.innerText || a.textContent);
            return /^https?:\/\//i.test(href) && aTxt.length >= 4 && !/^(hide|vote|login|discuss|past|comments?)$/i.test(aTxt);
          });
          if (anchors.length > 0) {
            const best = anchors.find((a) => a.closest('.titleline, h1, h2, h3, h4')) || anchors[0];
            const bestText = norm(best.innerText || best.textContent);
            const bestHref = String(best.href || '').trim().slice(0, 260);
            if (bestText && bestHref && !text.includes(bestHref)) {
              const extra = text.replace(bestText, '').trim();
              const combined = extra ? ('[' + bestText + '](' + bestHref + ') ' + extra) : ('[' + bestText + '](' + bestHref + ')');
              return combined.slice(0, 320);
            }
          }
          return text;
        };

        const toMdTable = (rowsData) => {
          const cleanRows = rowsData.filter((r) => r.some(Boolean)).slice(0, 31);
          if (cleanRows.length < 2) return '';
          const colCount = Math.min(12, Math.max(...cleanRows.map((r) => r.length)));
          if (colCount < 2) return '';
          const pad = (r) => Array.from({ length: colCount }, (_, i) => (r[i] || '').replace(/\\|/g, '/').slice(0, 260));
          const header = pad(cleanRows[0]);
          const sep = header.map(() => '---');
          const lines = [
            '| ' + header.join(' | ') + ' |',
            '| ' + sep.join(' | ') + ' |',
            ...cleanRows.slice(1).map((r) => '| ' + pad(r).join(' | ') + ' |'),
          ];
          return lines.join('\\n');
        };

        for (const tbl of queryDeepAll('table')) {
          if (tables.length >= 8) break;
          if (!isVisible(tbl)) continue;
          const rowsData = Array.from(tbl.querySelectorAll('tr')).map((tr) =>
            Array.from(tr.querySelectorAll('th, td')).map((c) => cellTextWithPrimaryLink(c))
          );
          const md = toMdTable(rowsData);
          if (md) tables.push(md);
        }
        for (const grid of queryDeepAll('[role="table"], [role="grid"]')) {
          if (tables.length >= 8) break;
          if (!isVisible(grid) || grid.tagName.toLowerCase() === 'table') continue;
          const rowsData = Array.from(grid.querySelectorAll('[role="row"]')).map((r) =>
            Array.from(r.querySelectorAll('[role="columnheader"], [role="rowheader"], [role="gridcell"], [role="cell"]')).map((c) => norm(c.innerText || c.textContent))
          );
          const md = toMdTable(rowsData);
          if (md) tables.push(md);
        }
      }

      // 5. Repeating items / cards (e-commerce products, videos, repos, listings, feeds)
      const items = [];
      const seenItem = new Set();
      if (mode === 'auto' || mode === 'items') {
        const priceRx = /((?:Rp\\s?|IDR\\s?|US\\$|\\$|€|£|¥)\\s?\\d[\\d.,]*|\\d[\\d.,]*\\s?(?:rb|k|jt|juta|USD|IDR))/i;
        const cardSelectors = customSel
          ? [customSel]
          : [
              'tr.athing',
              'article',
              '[role="listitem"]',
              'ytd-video-renderer, ytd-rich-item-renderer, ytd-playlist-renderer',
              '[data-testid*="product" i], [data-testid*="card" i], [data-testid*="item" i]',
              '.product-card, .item-card, .search-result, .repo-list-item, [class*="productCard" i], [class*="card" i]',
              'li',
            ];
        for (const sel of cardSelectors) {
          if (items.length >= 35) break;
          const els = queryDeepAll(sel);
          for (const el of els) {
            if (items.length >= 35) break;
            if (!isVisible(el)) continue;
            if (el.closest('nav, footer')) continue;
            const r = el.getBoundingClientRect();
            const minHeight = sel === 'tr.athing' ? 16 : 28;
            if (r.height < minHeight || r.width < 100 || r.height > 750) continue;
            const titleEl =
              el.querySelector('.titleline > a[href], h1, h2, h3, h4, [data-testid*="title" i], #video-title, [class*="title" i], [class*="name" i]') ||
              (el.matches('a') ? el : el.querySelector('a[href]'));
            const linkEl =
              (titleEl && titleEl.matches && titleEl.matches('a[href]') ? titleEl : null) ||
              (titleEl && titleEl.closest ? titleEl.closest('a[href]') : null) ||
              (titleEl && titleEl.querySelector ? titleEl.querySelector('a[href]') : null) ||
              (el.matches('a') ? el : el.querySelector('a[href]'));
            const title = norm(titleEl?.getAttribute('title') || titleEl?.innerText || titleEl?.textContent);
            if (!title || title.length < 3 || title.length > 160) continue;
            const siblingMeta =
              sel === 'tr.athing' && el.nextElementSibling
                ? norm(el.nextElementSibling.innerText || el.nextElementSibling.textContent)
                : '';
            const fullTxt = norm((el.innerText || el.textContent || '') + (siblingMeta ? ' ' + siblingMeta : ''));
            if (!fullTxt || fullTxt.length < 6) continue;
            const key = title.toLowerCase();
            if (seenItem.has(key)) continue;
            seenItem.add(key);
            const pm = priceRx.exec(fullTxt);
            const price = pm ? pm[1].trim() : undefined;
            const meta = (siblingMeta || fullTxt.replace(title, '').trim()).slice(0, 180) || undefined;
            const href = linkEl?.href ? String(linkEl.href).slice(0, 320) : undefined;
            items.push({ title, ...(price ? { price } : {}), ...(meta ? { meta } : {}), ...(href ? { href } : {}) });
          }
          if (items.length >= 6) break;
        }
      }

      // 6. Visible form fields
      const formFields = [];
      if (mode === 'auto' || mode === 'forms') {
        const inputs = queryDeepAll('input, textarea, select, [role="textbox"], [role="combobox"], [role="radiogroup"]');
        for (const el of inputs) {
          if (formFields.length >= 30) break;
          if (!isVisible(el)) continue;
          const tag = el.tagName.toLowerCase();
          const type = (el.getAttribute('type') || el.getAttribute('role') || tag).toLowerCase();
          if (type === 'hidden') continue;
          let label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
          if (!label && el.id) {
            const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
            if (lbl) label = lbl.textContent || '';
          }
          if (!label) {
            const wrap = el.closest('label, [role="listitem"]');
            label = wrap?.querySelector('span, div, label')?.textContent || '';
          }
          label = norm(label).slice(0, 120) || '(unlabeled field)';
          const value = tag === 'select'
            ? norm(el.options?.[el.selectedIndex]?.textContent || el.value)
            : norm(el.value !== undefined ? String(el.value) : (el.innerText || el.textContent));
          const options = tag === 'select'
            ? Array.from(el.options || []).map((o) => norm(o.textContent)).filter(Boolean).slice(0, 12)
            : el.getAttribute('role') === 'radiogroup'
              ? Array.from(el.querySelectorAll('[role="radio"]')).map((r) => norm(r.getAttribute('aria-label') || r.textContent)).filter(Boolean).slice(0, 12)
              : undefined;
          formFields.push({
            label,
            type,
            ...(value ? { value: value.slice(0, 120) } : {}),
            ...(el.required || el.getAttribute('aria-required') === 'true' ? { required: true } : {}),
            ...(options && options.length > 0 ? { options } : {}),
          });
        }
      }

      // 7. Links (prioritize meaningful article/content links over tiny nav chrome)
      const links = [];
      if (mode === 'auto' || mode === 'links') {
        const seenLinks = new Set();
        const trivialLinkRe = /^(hide|past|new|newest|front|ask|show|jobs|submit|login|logout|vote|reply|flag|next|more)$/i;
        for (const a of queryDeepAll('a[href]')) {
          if (links.length >= 60) break;
          if (!isVisible(a) || a.closest('nav, footer')) continue;
          const href = String(a.href || '').trim();
          const text = norm(a.innerText || a.textContent || a.getAttribute('aria-label') || '');
          if (!href.startsWith('http') || !text || seenLinks.has(href)) continue;
          if (mode === 'auto' && (trivialLinkRe.test(text) || /\/(?:from\?site=|user\?id=|vote\?)/i.test(href))) continue;
          seenLinks.add(href);
          links.push({ text: text.slice(0, 120), href: href.slice(0, 320) });
        }
      }

      // 8. Main clean text
      let mainText = '';
      if (mode === 'auto' || mode === 'article') {
        const targetRoot =
          (customSel && document.querySelector(customSel)) ||
          document.querySelector('article') ||
          document.querySelector('main, [role="main"]') ||
          document.body;
        if (targetRoot) {
          const clone = targetRoot.cloneNode(true);
          for (const junk of clone.querySelectorAll('script, style, noscript, svg, template, nav, footer, aside')) {
            junk.remove();
          }
          mainText = (clone.innerText || clone.textContent || '')
            .replace(/\\n{3,}/g, '\\n\\n')
            .trim()
            .slice(0, 7500);
        }
      }

      // 9. Classify pageType automatically
      let pageType = 'generic';
      if (items.some((it) => Boolean(it.price)) || /product/i.test(JSON.stringify(jsonLd).slice(0, 400))) {
        pageType = 'ecommerce';
      } else if (tables.length > 0) {
        pageType = 'table_dashboard';
      } else if (formFields.length >= 4 && mainText.length < 2500) {
        pageType = 'form';
      } else if (document.querySelector('video') && /youtube|vimeo|twitch/i.test(location.hostname)) {
        pageType = 'media';
      } else if (document.querySelector('article') && mainText.length > 600) {
        pageType = 'article';
      } else if (items.length >= 5) {
        pageType = 'feed_list';
      }

      return {
        url: location.href,
        title: document.title,
        pageType,
        metadata,
        jsonLd: jsonLd.slice(0, 4),
        headings,
        tables,
        items,
        formFields,
        mainText,
        links,
      };
    })()`);

    if (!extracted) {
      return {
        ok: false,
        method: "cdp_extract_page",
        error: "Failed to extract page content from browser tab.",
      };
    }

    return {
      ok: true,
      method: "cdp_extract_page",
      url: extracted.url,
      title: extracted.title,
      detail: `Extracted ${extracted.pageType} content from "${extracted.title}" (${extracted.tables.length} tables, ${extracted.items.length} items, ${extracted.formFields.length} form fields, ${extracted.mainText.length} chars text).`,
      data: extracted,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_extract_page",
      error: err instanceof Error ? err.message : "Live page extraction failed",
    };
  }
}

/**
 * Live Web Preview & Frontend Health Check via Pooled CDP:
 * Checks DOM error overlays (Next.js/Vite/React), broken images, horizontal overflow,
 * and visible headings/buttons on the active or matching browser tab (e.g. localhost:3000)!
 */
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
    }>(`(() => {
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
    })()`);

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

    return {
      ok: true,
      method: "cdp_check_page_health",
      verifiedChanged: healthy,
      url: report.url,
      title: report.title,
      data: report,
      detail: healthy
        ? `Page "${report.title}" looks healthy (${report.viewport.width}x${report.viewport.height}, 0 error overlays, 0 broken images, 0 horizontal overflow, ${report.interactiveCount} interactive elements)`
        : `Page "${report.title}" has UI/runtime issues: ${[
            report.errorOverlays.length ? `${report.errorOverlays.length} error overlay(s)` : "",
            report.brokenImages.length ? `${report.brokenImages.length} broken image(s)` : "",
            report.hasHorizontalOverflow ? `${report.overflowPx}px horizontal overflow` : "",
          ]
            .filter(Boolean)
            .join(", ")}`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_check_page_health",
      error: err instanceof Error ? err.message : "CDP page health check failed",
    };
  }
}

function findBrowserExecutable(browser: "brave" | "chrome" | "edge"): string | null {
  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
  const programFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";

  const candidates: Record<"brave" | "chrome" | "edge", string[]> = {
    brave: [
      path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      path.join(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    ],
    chrome: [
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
    ],
    edge: [
      path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    ],
  };

  for (const p of candidates[browser]) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * 1-Click activator: gracefully restarts Brave/Chrome/Edge with `--remote-debugging-port=9222`
 * AND `--restore-last-session` so all open tabs & Google/YouTube logins are preserved while
 * enabling 100% True Background DOM Control!
 */
export async function enableBrowserBackgroundControl(
  browser: "brave" | "chrome" | "edge" = "brave",
  port = DEFAULT_CDP_PORT
): Promise<{
  ok: boolean;
  alreadyEnabled?: boolean;
  connected: boolean;
  browser?: string;
  tabCount: number;
  tabs: Array<{ id: string; title: string; url: string }>;
  detail?: string;
  error?: string;
}> {
  const existing = await getCdpStatus(port);
  if (existing.connected) {
    return {
      ok: true,
      alreadyEnabled: true,
      connected: true,
      browser: existing.browser,
      tabCount: existing.tabCount,
      tabs: existing.tabs,
      detail: `Browser Background Control is already active on port ${port} (${existing.tabCount} tabs).`,
    };
  }

  if (process.platform !== "win32") {
    return {
      ok: false,
      connected: false,
      tabCount: 0,
      tabs: [],
      error: "1-click browser background activation is only supported on Windows.",
    };
  }

  const exePath = findBrowserExecutable(browser);
  if (!exePath) {
    return {
      ok: false,
      connected: false,
      tabCount: 0,
      tabs: [],
      error: `Could not find installed ${browser}.exe on this computer.`,
    };
  }

  const procName = browser === "edge" ? "msedge" : browser;
  const safeExe = exePath.replace(/'/g, "''");

  // Gracefully close running instances so browser saves open tabs, then relaunch with --restore-last-session + CDP port
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$procs = @(Get-Process -Name '${procName}' -ErrorAction SilentlyContinue)
if ($procs.Count -gt 0) {
  foreach ($p in $procs) {
    if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() }
  }
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 150
    if (-not (Get-Process -Name '${procName}' -ErrorAction SilentlyContinue)) { break }
  }
  # Clean up lingering background helper processes if main window already closed
  Get-Process -Name '${procName}' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 250
}
Start-Process -FilePath '${safeExe}' -ArgumentList '--remote-debugging-port=${port}', '--remote-allow-origins=*', '--restore-last-session'
`;

  try {
    const encoded = Buffer.from(psScript, "utf16le").toString("base64");
    await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { timeout: 12_000, windowsHide: true }
    );
  } catch (err) {
    return {
      ok: false,
      connected: false,
      tabCount: 0,
      tabs: [],
      error: err instanceof Error ? err.message : "Failed to relaunch browser",
    };
  }

  // Poll CDP endpoint up to 7 seconds to confirm live connection
  invalidateCdpTabsCache(port);
  for (let i = 0; i < 14; i++) {
    await sleep(500);
    const st = await getCdpStatus(port, true);
    if (st.connected) {
      return {
        ok: true,
        connected: true,
        browser: st.browser,
        tabCount: st.tabCount,
        tabs: st.tabs,
        detail: `${browser} relaunched with Background Control active on port ${port} (${st.tabCount} tabs restored).`,
      };
    }
  }

  return {
    ok: false,
    connected: false,
    tabCount: 0,
    tabs: [],
    error: `${browser} was relaunched, but CDP port ${port} did not respond (some newer Chromium builds restrict debugging on the default profile; Bitter AI will automatically use its verified atomic native fallback instead).`,
  };
}

/**
 * Reads a compact snapshot of live browser tabs and the currently active WhatsApp Web header
 * (guarded by a strict 400ms timeout so it never slows down turns when CDP is inactive).
 */
export async function getCompactLiveBrowserContext(port = DEFAULT_CDP_PORT): Promise<string> {
  const timeoutFallback = new Promise<string>((resolve) => {
    setTimeout(() => resolve(""), 400);
  });

  const fetchSnapshot = async (): Promise<string> => {
    try {
      const tabs = await listCdpPageTabs(port, false);
      if (!tabs || tabs.length === 0) return "";
      const lines = tabs
        .slice(0, 8)
        .map((t, idx) => `- [${idx}] ${(t.title || "(untitled)").slice(0, 80)} | ${t.url.slice(0, 140)}`);

      const waTab = tabs.find(
        (t) =>
          t.url.toLowerCase().includes("web.whatsapp.com") ||
          t.title.toLowerCase().includes("whatsapp")
      );
      let waActiveChat = "";
      if (waTab?.webSocketDebuggerUrl) {
        try {
          const session = await CdpSession.acquire(waTab.webSocketDebuggerUrl);
          const hdr = await session.evalJson<string>(`(() => {
            const header = document.querySelector('#main header');
            if (!header) return '';
            const explicit = header.querySelector('[data-testid="conversation-info-header-chat-title"]');
            if (explicit) return (explicit.textContent || '').replace(/\\s+/g, ' ').trim();
            const hdrRect = header.getBoundingClientRect();
            const isStatus = (s) => /^(online|offline|terakhir dilihat|last seen|klik di sini|click here|ketik|typing|anda|you)/i.test(s);
            for (const sp of header.querySelectorAll('span[title], span[dir="auto"]')) {
              const sr = sp.getBoundingClientRect();
              if (sr.width <= 4 || sr.height <= 4) continue;
              if (hdrRect.height > 0 && (sr.top - hdrRect.top) >= hdrRect.height * 0.6) continue;
              const txt = (sp.getAttribute('title') || sp.textContent || '').replace(/\\s+/g, ' ').trim();
              if (txt && txt.length >= 2 && !isStatus(txt)) return txt;
            }
            return '';
          })()`);
          if (typeof hdr === "string" && hdr.trim()) {
            waActiveChat = hdr.trim();
          }
        } catch {
          // Ignore transient CDP tab read error
        }
      }

      return [
        "",
        "<live_browser_context>",
        `Open browser tabs (${tabs.length}):`,
        ...lines,
        ...(waActiveChat ? [`Active WhatsApp Web chat header: "${waActiveChat}"`] : []),
        "</live_browser_context>",
      ].join("\n");
    } catch {
      return "";
    }
  };

  return Promise.race([fetchSnapshot(), timeoutFallback]);
}
