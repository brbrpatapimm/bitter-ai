import "server-only";
import { getSearchApiKey } from "@/lib/search-keys";
import type { VaneSearchSource, WebSearchResult } from "./types";
import { isAllowedPublicHttpUrl, stripHtmlTags } from "./net";
import { unwrapSearchRedirectUrl } from "./redirects";

/**
 * Official Tavily Search API (`POST https://api.tavily.com/search`).
 * Active automatically when TAVILY_API_KEY is configured in Settings or env.
 */
export async function searchTavilyApi(
  query: string,
  limit = 8,
  source: VaneSearchSource = "all"
): Promise<WebSearchResult[]> {
  const apiKey = getSearchApiKey("tavily");
  if (!apiKey) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9_000);
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      signal: controller.signal,
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: Math.min(Math.max(limit, 1), 12),
        topic: source === "news" ? "news" : "general",
        search_depth: "basic",
        include_answer: false,
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    const out: WebSearchResult[] = [];
    for (const item of data.results ?? []) {
      const targetUrl = unwrapSearchRedirectUrl(String(item.url ?? "").trim());
      const title = String(item.title ?? "").trim();
      const snippet = String(item.content ?? "").replace(/\s+/g, " ").trim().slice(0, 420);
      if (!title || !isAllowedPublicHttpUrl(targetUrl)) continue;
      out.push({ title, url: targetUrl, snippet, source: "tavily" });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Official Brave Search API (`GET https://api.search.brave.com/res/v1/...`).
 * Active automatically when BRAVE_SEARCH_API_KEY is configured in Settings or env.
 */
export async function searchBraveApi(
  query: string,
  limit = 8,
  source: VaneSearchSource = "all"
): Promise<WebSearchResult[]> {
  const apiKey = getSearchApiKey("brave");
  if (!apiKey) return [];

  const endpoint =
    source === "news"
      ? `https://api.search.brave.com/res/v1/news/search?q=${encodeURIComponent(query)}&count=${Math.min(limit, 12)}`
      : `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.min(limit, 12)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9_000);
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
      headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
      results?: Array<{ title?: string; url?: string; description?: string }>;
    };
    const rawItems = source === "news" ? (data.results ?? []) : (data.web?.results ?? []);
    const out: WebSearchResult[] = [];
    for (const item of rawItems) {
      const targetUrl = unwrapSearchRedirectUrl(String(item.url ?? "").trim());
      const title = stripHtmlTags(String(item.title ?? ""));
      const snippet = stripHtmlTags(String(item.description ?? "")).slice(0, 420);
      if (!title || !isAllowedPublicHttpUrl(targetUrl)) continue;
      out.push({ title, url: targetUrl, snippet, source: "brave-api" });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
