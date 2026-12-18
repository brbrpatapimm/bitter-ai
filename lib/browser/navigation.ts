import "server-only";

import {
  invalidateCdpTabsCache,
  listCdpPageTabs,
  normalizeHttpUrl,
  pickBestTab,
  sleep,
} from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpActionResult } from "./types";

async function tryCreateNewTabHttp(url: string, port: number): Promise<CdpActionResult | null> {
  try {
    const created = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
      method: "PUT",
      cache: "no-store",
    });
    if (!created.ok) return null;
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
  } catch {
    return null;
  }
}

async function waitForNavigationSettle(
  session: CdpSession,
  beforeUrl: string,
  beforeTitle: string
): Promise<{ href: string; title: string }> {
  let finalState = { href: beforeUrl, title: beforeTitle };
  for (let i = 0; i < 15; i++) {
    await sleep(300);
    const state = await session.evalJson<{ href: string; title: string; readyState: string }>(
      `({ href: location.href, title: document.title, readyState: document.readyState })`
    );
    if (state?.href) {
      finalState = { href: state.href, title: state.title };
      if (state.href !== beforeUrl && state.readyState !== "loading") break;
    }
  }
  return finalState;
}

export async function cdpNavigate(
  rawUrl: string,
  tabMatch?: string,
  openNewTab = false,
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const url = normalizeHttpUrl(rawUrl);

  if (openNewTab) {
    const created = await tryCreateNewTabHttp(url, port);
    if (created) return created;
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
    const finalState = await waitForNavigationSettle(session, beforeUrl, tab.title);

    const verifiedChanged =
      finalState.href.toLowerCase() !== beforeUrl.toLowerCase() ||
      finalState.href
        .toLowerCase()
        .includes(url.toLowerCase().replace(/^https?:\/\/(www\.)?/, ""));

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
