import "server-only";

import { listCdpPageTabs, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpActionResult } from "./types";

const YOUTUBE_SEARCH_SNAP_SCRIPT = `(() => {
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

  for (const renderer of primaryContainer.querySelectorAll('ytd-video-renderer')) {
    if (isExcluded(renderer)) continue;
    const a = renderer.querySelector('a#video-title[href*="/watch?v="]');
    if (!a || isExcluded(a)) continue;
    addItem(a.getAttribute('title') || a.textContent, a.href, false);
  }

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
})()`;

async function pollYouTubeSearchResults(
  session: CdpSession,
  query: string,
  searchUrl: string,
  wantsPlaylist: boolean
) {
  let results: Array<{ index: number; title: string; url: string }> = [];
  let currentUrl = searchUrl;
  let currentTitle = "";
  const normalizedExpectedQuery = query.trim().toLowerCase().replace(/\s+/g, " ");
  const queryKeywords = normalizedExpectedQuery
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !/^(the|and|for|with|dan|yang|dari)$/i.test(w));

  const scoreRelevance = (title: string): number => {
    if (queryKeywords.length === 0) return 0;
    const lower = title.toLowerCase();
    return queryKeywords.reduce((acc, kw) => (lower.includes(kw) ? acc + 1 : acc), 0);
  };

  for (let i = 0; i < 20; i++) {
    await sleep(350);
    const snap = await session.evalJson<{
      href: string;
      title: string;
      pageQuery: string;
      searchVisible: boolean;
      items: Array<{ title: string; url: string; isPlaylist: boolean }>;
    }>(YOUTUBE_SEARCH_SNAP_SCRIPT);

    if (!snap) continue;
    currentUrl = snap.href;
    currentTitle = snap.title;
    const queryMatches =
      !normalizedExpectedQuery ||
      snap.pageQuery === normalizedExpectedQuery ||
      snap.href.includes("search_query=");

    if (!snap.searchVisible || !queryMatches || snap.items.length === 0) continue;

    const hasRelevant = snap.items.some((x) => scoreRelevance(x.title) > 0);
    if (!hasRelevant && i < 6) continue;

    const baseOrdered = wantsPlaylist
      ? [
          ...snap.items.filter((x) => x.isPlaylist),
          ...snap.items.filter((x) => !x.isPlaylist),
        ]
      : [
          ...snap.items.filter((x) => !x.isPlaylist),
          ...snap.items.filter((x) => x.isPlaylist),
        ];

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

  return { results, currentUrl, currentTitle };
}

async function autoplayYouTubeResult(
  session: CdpSession,
  initialUrl: string,
  initialTitle: string
) {
  let targetUrl = initialUrl;
  let currentUrl = initialUrl;
  let currentTitle = initialTitle;
  await session.send("Page.navigate", { url: targetUrl });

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
      if (v.paused) { try { await v.play(); } catch {} }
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

    if (!playRes || !playRes.href.includes("watch?v=")) continue;
    currentUrl = playRes.href;
    currentTitle = playRes.title;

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

  return { currentUrl, currentTitle, videoState };
}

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

    const { results, currentUrl, currentTitle } = await pollYouTubeSearchResults(
      session,
      query,
      searchUrl,
      wantsPlaylist
    );

    if (autoplayFirst && results.length > 0) {
      const played = await autoplayYouTubeResult(session, results[0].url, currentTitle);
      const isPlaying = Boolean(played.videoState && !played.videoState.paused);
      return {
        ok: true,
        method: "cdp_youtube_search_and_play",
        verifiedChanged: true,
        url: played.currentUrl,
        title: played.currentTitle,
        results,
        videoState: played.videoState,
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
