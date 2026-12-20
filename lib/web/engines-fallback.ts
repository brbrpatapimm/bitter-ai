import "server-only";
import { INDONESIAN_QUERY_HINT_RE, type VaneSearchSource, type WebSearchResult } from "./types";
import { extractXmlTag, fetchWithTimeout, isAllowedPublicHttpUrl, stripHtmlTags } from "./net";
import { unwrapSearchRedirectUrl } from "./redirects";
import { fuseVaneSearchResults } from "./relevance";

const SEARXNG_CATEGORY_MAP: Record<VaneSearchSource, string> = {
  all: "general",
  web: "general",
  academic: "science",
  discussions: "social media",
  code: "it",
  news: "news",
  social: "social media",
};

export async function searchGoogleNewsRss(query: string, limit: number): Promise<WebSearchResult[]> {
  const isId = INDONESIAN_QUERY_HINT_RE.test(query);
  const localeParams = isId ? "hl=id&gl=ID&ceid=ID:id" : "hl=en-US&gl=US&ceid=US:en";
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${localeParams}`;
  const res = await fetchWithTimeout(url, 8_000, {
    Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
  });
  if (!res.ok) return [];
  const xml = await res.text();

  const results: WebSearchResult[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    if (results.length >= limit) break;
    const block = m[1];
    const title = extractXmlTag(block, "title");
    const link = unwrapSearchRedirectUrl(extractXmlTag(block, "link"));
    const snippet = extractXmlTag(block, "description");
    if (!title || !link.startsWith("http") || results.some((r) => r.url === link)) continue;
    results.push({ title, url: link, snippet, source: "google-news" });
  }
  return results;
}

export async function searchWikipedia(query: string, limit: number): Promise<WebSearchResult[]> {
  const langs = INDONESIAN_QUERY_HINT_RE.test(query) ? ["id", "en"] : ["en"];
  const settled = await Promise.allSettled(
    langs.map(async (lang) => {
      const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${limit}`;
      const res = await fetchWithTimeout(url, 7_000, { "User-Agent": "BitterAI/0.1" });
      if (!res.ok) return [] as WebSearchResult[];
      const json = (await res.json()) as {
        query?: { search?: Array<{ title: string; snippet?: string }> };
      };
      return (json.query?.search ?? []).map((item) => ({
        title: item.title,
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`,
        snippet: stripHtmlTags(item.snippet || ""),
        source: lang === "id" ? "wikipedia-id" : "wikipedia",
      }));
    })
  );
  const batches: WebSearchResult[][] = [];
  for (const r of settled) {
    if (r.status === "fulfilled" && r.value.length > 0) batches.push(r.value);
  }
  return fuseVaneSearchResults(batches, limit);
}

export async function searchHackerNewsAndGitHub(query: string, limit: number): Promise<WebSearchResult[]> {
  const [hnRes, ghRes] = await Promise.allSettled([
    fetchWithTimeout(
      `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&hitsPerPage=${Math.min(limit, 5)}`,
      6_000
    ).then((r) => (r.ok ? r.json() : null)),
    fetchWithTimeout(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=${Math.min(limit, 4)}`,
      6_000,
      { "User-Agent": "BitterAI/0.1", Accept: "application/vnd.github+json" }
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  const out: WebSearchResult[] = [];
  if (ghRes.status === "fulfilled" && Array.isArray(ghRes.value?.items)) {
    for (const repo of ghRes.value.items as Array<{
      full_name?: string;
      html_url?: string;
      description?: string;
      stargazers_count?: number;
    }>) {
      if (!repo.html_url || !repo.full_name) continue;
      out.push({
        title: `${repo.full_name} (GitHub${repo.stargazers_count ? ` · ★${repo.stargazers_count}` : ""})`,
        url: repo.html_url,
        snippet: (repo.description || "").slice(0, 300),
        source: "github",
      });
    }
  }
  if (hnRes.status === "fulfilled" && Array.isArray(hnRes.value?.hits)) {
    for (const hit of hnRes.value.hits as Array<{
      title?: string;
      url?: string;
      objectID?: string;
      story_text?: string;
    }>) {
      const target = hit.url || (hit.objectID ? `https://news.ycombinator.com/item?id=${hit.objectID}` : "");
      if (!hit.title || !target || out.some((r) => r.url === target)) continue;
      out.push({
        title: hit.title,
        url: target,
        snippet: stripHtmlTags(hit.story_text || "").slice(0, 300),
        source: "hackernews",
      });
    }
  }
  return out.slice(0, limit);
}

export async function searchDuckDuckGoHtml(query: string, limit: number): Promise<WebSearchResult[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, 8_000, {
    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
  });
  if (!res.ok) return [];
  const html = await res.text();
  if (!html || /anomaly|bot|captcha/i.test(html.slice(0, 1200))) return [];

  const results: WebSearchResult[] = [];
  const anchors = [
    ...html.matchAll(/<a[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi),
  ];
  const snippets = [
    ...html.matchAll(/<(?:a|div)[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div)>/gi),
  ];

  for (let i = 0; i < anchors.length && results.length < limit; i++) {
    const targetUrl = unwrapSearchRedirectUrl(anchors[i][1] || "");
    const title = stripHtmlTags(anchors[i][2] || "");
    const snippet = stripHtmlTags(snippets[i]?.[1] || "");
    if (!title || !isAllowedPublicHttpUrl(targetUrl) || results.some((r) => r.url === targetUrl)) {
      continue;
    }
    results.push({ title, url: targetUrl, snippet, source: "duckduckgo" });
  }
  return results;
}

/**
 * Vane native SearXNG JSON metasearch connector (opt-in via SEARXNG_URL / BITTER_SEARXNG_URL).
 * Zero latency overhead when unconfigured (returns [] immediately).
 */
export async function searchSearxng(
  query: string,
  limit: number,
  source: VaneSearchSource
): Promise<WebSearchResult[]> {
  const rawBase = (process.env.SEARXNG_URL || process.env.BITTER_SEARXNG_URL || "").trim();
  if (!rawBase) return [];
  const base = rawBase.replace(/\/+$/, "");
  const category = SEARXNG_CATEGORY_MAP[source] || "general";
  const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&categories=${encodeURIComponent(category)}`;
  try {
    const res = await fetchWithTimeout(url, 6_000, { Accept: "application/json" });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string; engine?: string }>;
    };
    const out: WebSearchResult[] = [];
    for (const item of json.results ?? []) {
      if (out.length >= limit) break;
      const target = String(item.url || "").trim();
      const title = stripHtmlTags(String(item.title || "")).trim();
      if (!title || !isAllowedPublicHttpUrl(target)) continue;
      out.push({
        title,
        url: target,
        snippet: stripHtmlTags(String(item.content || "")).slice(0, 340),
        source: item.engine ? `searxng:${item.engine}` : "searxng",
      });
    }
    return out;
  } catch {
    return [];
  }
}
