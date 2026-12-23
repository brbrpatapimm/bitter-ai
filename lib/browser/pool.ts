import "server-only";

import {
  DEFAULT_CDP_PORT,
  type CdpPoolSession,
  type CdpStatusResult,
  type CdpTabInfo,
} from "./types";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 1800
): Promise<T | null> {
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
  __bitterCdpPool?: Map<string, { session: CdpPoolSession; idleTimer: ReturnType<typeof setTimeout> }>;
  __bitterCdpTabsCache?: Map<number, { fetchedAt: number; tabs: CdpTabInfo[]; browser?: string }>;
};

export function getCdpPool() {
  if (!globalForCdp.__bitterCdpPool) {
    globalForCdp.__bitterCdpPool = new Map();
  }
  return globalForCdp.__bitterCdpPool;
}

export function getCdpTabsCache() {
  if (!globalForCdp.__bitterCdpTabsCache) {
    globalForCdp.__bitterCdpTabsCache = new Map();
  }
  return globalForCdp.__bitterCdpTabsCache;
}

export function invalidateCdpTabsCache(port = DEFAULT_CDP_PORT): void {
  getCdpTabsCache().delete(port);
}

export function disposeCdpPoolSession(key: string): boolean {
  const pool = getCdpPool();
  const entry = pool.get(key);
  if (!entry) return false;
  clearTimeout(entry.idleTimer);
  try {
    entry.session.forceClose();
  } catch {
    // Non-fatal socket close error
  }
  pool.delete(key);
  return true;
}

export function disposeAllCdpPoolSessions(): number {
  const pool = getCdpPool();
  let disposed = 0;
  for (const key of Array.from(pool.keys())) {
    if (disposeCdpPoolSession(key)) disposed += 1;
  }
  getCdpTabsCache().clear();
  return disposed;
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

export async function listCdpPageTabs(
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

export function pickBestTab(tabs: CdpTabInfo[], tabMatch?: string): CdpTabInfo | null {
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
