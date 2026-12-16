import "server-only";
import fs from "fs";
import path from "path";
import { getFreeLlmApiKey, getFreeLlmBaseUrl } from "@/lib/llm";
import { getSearchApiKey } from "@/lib/search-keys";
import { extractDocumentFromBuffer } from "@/lib/doc-extract";

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Blocks SSRF attempts against loopback, private LAN, link-local, or cloud metadata hosts.
 */
function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // AWS/GCP/Azure metadata & link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function extractIpv4FromMappedIpv6(host: string): [number, number, number, number] | null {
  if (!host.startsWith("::ffff:")) return null;
  const tail = host.slice("::ffff:".length);
  const dotted = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail);
  if (dotted) {
    return [Number(dotted[1]), Number(dotted[2]), Number(dotted[3]), Number(dotted[4])];
  }
  const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (hexPair) {
    const hi = Number.parseInt(hexPair[1], 16);
    const lo = Number.parseInt(hexPair[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  return null;
}

export function isBlockedPrivateHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return true;
  }

  // IPv4 private/loopback/link-local ranges
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4 && isPrivateIpv4Octets(Number(ipv4[1]), Number(ipv4[2]))) {
    return true;
  }

  // IPv6 unique local (fc00::/7), link-local (fe80::/10), & IPv4-mapped (both decimal & WHATWG hex)
  if (host.includes(":")) {
    const mapped = extractIpv4FromMappedIpv6(host);
    if (mapped && isPrivateIpv4Octets(mapped[0], mapped[1])) {
      return true;
    }
    if (
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      /^fe[89ab][0-9a-f](?::|$)/.test(host)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Verifies that returned results actually relate to the query tokens, preventing
 * bot-poisoned decoy results (e.g., Bing honeypot feeds) from leaking to the LLM.
 */
function extractMeaningfulTokens(query: string): string[] {
  const stopWords = new Set([
    "the", "and", "for", "with", "from", "that", "this", "what", "how", "why",
    "when", "where", "who", "are", "was", "were", "can", "will", "about", "into",
    "dan", "yang", "untuk", "dari", "dengan", "adalah", "cara", "apa", "itu", "ini",
    // High-frequency generic web/tech words that cause unrelated Wikipedia/blog false positives
    "app", "apps", "server", "code", "best", "practice", "practices", "guide",
    "tutorial", "new", "latest", "2024", "2025", "2026", "use", "using", "system",
    "web", "file", "files", "data", "tool", "tools", "vs", "comparison",
  ]);
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((tok) => tok.length >= 2 && !stopWords.has(tok));
}

export function isResultSetRelevant(query: string, results: WebSearchResult[]): boolean {
  if (results.length === 0) return false;
  const tokens = Array.from(new Set(extractMeaningfulTokens(query)));
  if (tokens.length === 0) return true;

  // Strict exact-entity gate: when the query quotes an entity (e.g. "Salman Chan"),
  // reject autocorrected lookalikes like "Salman Khan" that drop one of the quoted tokens.
  const quotedPhrases = [...query.matchAll(/["“”]([^"“”]{2,60})["“”]/g)]
    .map((m) => extractMeaningfulTokens(m[1] || ""))
    .filter((toks) => toks.length >= 2);

  const phrase = tokens.join(" ");
  let relevantCount = 0;

  for (const r of results) {
    const titleUrl = `${r.title} ${r.url}`.toLowerCase();
    const haystack = `${r.title} ${r.url} ${r.snippet}`.toLowerCase();

    if (quotedPhrases.length > 0) {
      const matchesAnyQuoted = quotedPhrases.some((qToks) =>
        qToks.every((tok) => haystack.includes(tok))
      );
      if (matchesAnyQuoted) {
        relevantCount++;
      }
      continue;
    }

    const matchedTokens = tokens.filter((tok) => haystack.includes(tok));
    const titleMatchedTokens = tokens.filter((tok) => titleUrl.includes(tok));

    if (tokens.length === 1) {
      if (matchedTokens.length === 1) relevantCount++;
    } else {
      // Multi-token query: require >= 2 distinct meaningful tokens OR exact phrase match OR a long (>=5 char) token directly in title/URL
      const strongSingleInTitle = titleMatchedTokens.some((t) => t.length >= 5);
      if (matchedTokens.length >= 2 || (phrase && haystack.includes(phrase)) || strongSingleInTitle) {
        relevantCount++;
      }
    }
  }

  // At least 1 strong result and >= 35% of the batch must match meaningful query tokens
  return relevantCount >= Math.max(1, Math.ceil(results.length * 0.35));
}

async function fetchWithTimeout(
  url: string,
  timeoutMs = 12_000,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
        ...extraHeaders,
      },
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPublicWithSafeRedirects(
  initialUrl: string,
  timeoutMs = 12_000,
  extraHeaders?: Record<string, string>,
  maxRedirects = 6
): Promise<{ res: Response; finalUrl: string; blockedRedirect?: string }> {
  let currentUrl = initialUrl;
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = Math.max(1500, deadline - Date.now());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    let res: Response;
    try {
      res = await fetch(currentUrl, {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": BROWSER_UA,
          "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
          ...extraHeaders,
        },
        cache: "no-store",
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) {
        return { res, finalUrl: currentUrl };
      }
      let nextParsed: URL;
      try {
        nextParsed = new URL(loc, currentUrl);
      } catch {
        return { res, finalUrl: currentUrl, blockedRedirect: "Invalid redirect URL." };
      }
      if (nextParsed.protocol !== "http:" && nextParsed.protocol !== "https:") {
        return { res, finalUrl: currentUrl, blockedRedirect: "Redirect target uses a non-HTTP(S) scheme." };
      }
      if (isBlockedPrivateHost(nextParsed.hostname)) {
        return {
          res,
          finalUrl: currentUrl,
          blockedRedirect: "Redirect target points to a blocked private/internal host.",
        };
      }
      currentUrl = nextParsed.toString();
      continue;
    }

    return { res, finalUrl: res.url || currentUrl };
  }

  throw new Error("Too many redirects");
}

function extractXmlTag(block: string, tag: string): string {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
  if (!match) return "";
  const inner = match[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, "$1");
  return stripHtmlTags(inner);
}

/**
 * Primary search engine: FreeLLMAPI's built-in Parallel Search MCP tool (`http://localhost:3001/mcp`).
 * Returns high-precision, unpoisoned web results with rich excerpts.
 */
async function searchViaFreeLlmMcp(query: string, limit: number): Promise<WebSearchResult[]> {
  let mcpUrl: string;
  try {
    const parsed = new URL(getFreeLlmBaseUrl());
    mcpUrl = `${parsed.origin}/mcp`;
  } catch {
    return [];
  }

  const apiKey = getFreeLlmApiKey();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 11_000);
  try {
    const res = await fetch(mcpUrl, {
      method: "POST",
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search",
          arguments: { query, max_results: limit },
        },
      }),
    });
    if (!res.ok) return [];
    const rpc = (await res.json()) as {
      result?: {
        isError?: boolean;
        content?: Array<{ type?: string; text?: string }>;
      };
    };
    if (rpc.result?.isError) return [];
    const textPart = rpc.result?.content?.find((c) => typeof c.text === "string")?.text;
    if (!textPart) return [];

    const payload = JSON.parse(textPart) as {
      results?: Array<{
        title?: string;
        url?: string;
        snippet?: string;
        content?: string;
      }>;
      engine?: string;
    };
    if (!Array.isArray(payload.results)) return [];

    const out: WebSearchResult[] = [];
    for (const item of payload.results) {
      if (out.length >= limit) break;
      const url = unwrapSearchRedirectUrl((item.url || "").trim());
      const title = (item.title || url).trim();
      const rawSnippet = (item.snippet || item.content || "").replace(/\s+/g, " ").trim();
      if (!url.startsWith("http")) continue;
      if (!out.some((r) => r.url === url)) {
        out.push({
          title,
          url,
          snippet: rawSnippet.slice(0, 600),
          source: payload.engine || "freellmapi-search",
        });
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Direct keyless Parallel Search MCP (`https://search.parallel.ai/mcp`):
 * high-precision general web search with rich excerpts, zero API key required,
 * resilient even when local FreeLLMAPI's `/mcp` toggle is disabled.
 */
async function searchParallelMcpDirect(query: string, limit: number): Promise<WebSearchResult[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 11_000);
  try {
    const res = await fetch("https://search.parallel.ai/mcp", {
      method: "POST",
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search",
          arguments: {
            objective: query,
            search_queries: [query],
          },
        },
      }),
    });
    if (!res.ok) return [];
    const rawBody = await res.text();
    let rpcText = rawBody.trim();
    if (!rpcText.startsWith("{")) {
      // Handle text/event-stream responses (`data: {...}`)
      const dataLines = rawBody
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .filter((line) => line.startsWith("{"));
      rpcText = dataLines[dataLines.length - 1] || "";
    }
    if (!rpcText) return [];

    const rpc = JSON.parse(rpcText) as {
      result?: {
        isError?: boolean;
        content?: Array<{ type?: string; text?: string }>;
      };
    };
    if (rpc.result?.isError) return [];
    const textPart = rpc.result?.content?.find((c) => typeof c.text === "string")?.text;
    if (!textPart) return [];

    const payload = JSON.parse(textPart) as {
      results?: Array<{
        title?: string;
        url?: string;
        excerpts?: string[];
        snippet?: string;
        content?: string;
      }>;
    };
    if (!Array.isArray(payload.results)) return [];

    const out: WebSearchResult[] = [];
    for (const item of payload.results) {
      if (out.length >= limit) break;
      const url = unwrapSearchRedirectUrl((item.url || "").trim());
      if (!url.startsWith("http")) continue;
      try {
        if (isBlockedPrivateHost(new URL(url).hostname)) continue;
      } catch {
        continue;
      }
      const title = (item.title || url).trim();
      const rawSnippet = (
        Array.isArray(item.excerpts) && item.excerpts.length > 0
          ? item.excerpts.filter((e) => typeof e === "string").join(" … ")
          : item.snippet || item.content || ""
      )
        .replace(/\s+/g, " ")
        .trim();
      if (!out.some((r) => r.url === url)) {
        out.push({
          title,
          url,
          snippet: rawSnippet.slice(0, 600),
          source: "parallel-search",
        });
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Direct keyless Keenable Public Search API (`https://api.keenable.ai/v1/search/public`):
 * fast general web search (10 req/s, 1,000 req/hr per IP, zero API key required).
 */
async function searchKeenablePublic(query: string, limit: number): Promise<WebSearchResult[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_500);
  try {
    const res = await fetch("https://api.keenable.ai/v1/search/public", {
      method: "POST",
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Keenable-Title": "bitter-ai",
      },
      body: JSON.stringify({ query, max_results: limit }),
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        snippet?: string;
        description?: string;
      }>;
    };
    if (!Array.isArray(payload.results)) return [];

    const out: WebSearchResult[] = [];
    for (const item of payload.results) {
      if (out.length >= limit) break;
      const url = unwrapSearchRedirectUrl((item.url || "").trim());
      if (!url.startsWith("http")) continue;
      try {
        if (isBlockedPrivateHost(new URL(url).hostname)) continue;
      } catch {
        continue;
      }
      const title = (item.title || url).trim();
      const rawSnippet = (item.snippet || item.description || "").replace(/\s+/g, " ").trim();
      if (!out.some((r) => r.url === url)) {
        out.push({
          title,
          url,
          snippet: rawSnippet.slice(0, 500),
          source: "keenable",
        });
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Unified primary keyless web search: prefers FreeLLMAPI's local `/mcp` search pool
 * when enabled, and seamlessly falls back to parallel direct keyless engines
 * (Parallel Search MCP + Keenable Public API) when `/mcp` is disabled or unavailable.
 */
async function searchPrimaryWebEngines(query: string, limit: number): Promise<WebSearchResult[]> {
  const fromLocalMcp = await searchViaFreeLlmMcp(query, limit);
  if (fromLocalMcp.length >= Math.min(limit, 3)) {
    return fromLocalMcp;
  }
  const [parallelRes, keenableRes] = await Promise.allSettled([
    searchParallelMcpDirect(query, limit),
    searchKeenablePublic(query, limit),
  ]);
  const batches: WebSearchResult[][] = [];
  if (fromLocalMcp.length > 0) batches.push(fromLocalMcp);
  if (parallelRes.status === "fulfilled" && parallelRes.value.length > 0) {
    batches.push(parallelRes.value);
  }
  if (keenableRes.status === "fulfilled" && keenableRes.value.length > 0) {
    batches.push(keenableRes.value);
  }
  return fuseVaneSearchResults(batches, limit);
}

const INDONESIAN_QUERY_HINT_RE =
  /\b(yang|dan|tentang|dari|untuk|cari|nama|orang|berita|kasus|indonesia|terbaru|siapa|dimana|bagaimana|profil|biodata)\b/i;

async function searchGoogleNewsRss(query: string, limit: number): Promise<WebSearchResult[]> {
  const isId = INDONESIAN_QUERY_HINT_RE.test(query);
  const localeParams = isId
    ? "hl=id&gl=ID&ceid=ID:id"
    : "hl=en-US&gl=US&ceid=US:en";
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
    const rawLink = extractXmlTag(block, "link");
    const link = unwrapSearchRedirectUrl(rawLink);
    const snippet = extractXmlTag(block, "description");
    if (!title || !link.startsWith("http")) continue;
    if (!results.some((r) => r.url === link)) {
      results.push({ title, url: link, snippet, source: "google-news" });
    }
  }
  return results;
}

async function searchWikipedia(query: string, limit: number): Promise<WebSearchResult[]> {
  const langs = INDONESIAN_QUERY_HINT_RE.test(query) ? ["id", "en"] : ["en"];
  const settled = await Promise.allSettled(
    langs.map(async (lang) => {
      const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${limit}`;
      const res = await fetchWithTimeout(url, 7_000, { "User-Agent": "BitterAI/0.1" });
      if (!res.ok) return [] as WebSearchResult[];
      const json = (await res.json()) as {
        query?: { search?: Array<{ title: string; snippet?: string }> };
      };
      const items = json.query?.search ?? [];
      return items.map((item) => ({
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

async function searchHackerNewsAndGitHub(query: string, limit: number): Promise<WebSearchResult[]> {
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
      if (!hit.title || !target) continue;
      if (!out.some((r) => r.url === target)) {
        out.push({
          title: hit.title,
          url: target,
          snippet: stripHtmlTags(hit.story_text || "").slice(0, 300),
          source: "hackernews",
        });
      }
    }
  }
  return out.slice(0, limit);
}

function decodeBase64UrlToUtf8(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    return Buffer.from(normalized + pad, "base64").toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Unwraps search engine tracking/redirect URLs (DuckDuckGo `uddg`, Bing `ck/a?u=a1...`,
 * Google `/url?q=...`, Yahoo `/RU=.../`, and legacy Google News `CBMi...` base64 payloads)
 * back into clean, direct article URLs.
 */
export function unwrapSearchRedirectUrl(rawHref: string): string {
  const clean = decodeHtmlEntities(rawHref).trim();
  const normalized = clean.startsWith("//") ? `https:${clean}` : clean;
  try {
    const u = new URL(normalized);
    const host = u.hostname.toLowerCase();

    // 1. DuckDuckGo redirect: https://duckduckgo.com/l/?uddg=<encoded>
    if (host.includes("duckduckgo.com") && u.searchParams.has("uddg")) {
      const target = decodeURIComponent(u.searchParams.get("uddg") || "");
      if (target.startsWith("http")) return target;
    }

    // 2. Bing tracking redirect: https://www.bing.com/ck/a?...&u=a1<base64url>
    if (host.includes("bing.com") && u.pathname.startsWith("/ck/a")) {
      const uParam = u.searchParams.get("u") || "";
      const b64 = uParam.startsWith("a1") ? uParam.slice(2) : uParam;
      if (b64) {
        const decoded = decodeBase64UrlToUtf8(b64);
        if (decoded && /^https?:\/\//i.test(decoded.trim())) {
          return decoded.trim();
        }
      }
    }

    // 3. Google redirect: https://www.google.com/url?q=<target> or ?url=<target>
    if (host.includes("google.") && u.pathname === "/url") {
      const target = u.searchParams.get("q") || u.searchParams.get("url") || "";
      if (/^https?:\/\//i.test(target)) return target;
    }

    // 4. Yahoo redirect: https://r.search.yahoo.com/.../RU=<encoded>/RK=...
    if (host.includes("search.yahoo.com")) {
      const ruMatch = /\/RU=([^/]+)\//i.exec(u.pathname);
      if (ruMatch?.[1]) {
        const target = decodeURIComponent(ruMatch[1]);
        if (/^https?:\/\//i.test(target)) return target;
      }
    }

    // 5. Legacy Google News protobuf base64url article link: /rss/articles/CBMi...
    if (host === "news.google.com" && u.pathname.includes("/articles/")) {
      const token = u.pathname.split("/articles/")[1]?.split("?")[0] || "";
      if (token.startsWith("CBMi") || token.startsWith("CAIi")) {
        const decoded = decodeBase64UrlToUtf8(token);
        const embedded = decoded?.match(/https?:\/\/[^\s\x00-\x1f\x7f-\xff"'<>]+/i)?.[0];
        if (embedded && !embedded.includes("news.google.com")) {
          return embedded;
        }
      }
    }
  } catch {
    // Keep as-is
  }
  return normalized;
}

const HTTP_GROUNDING_REDIRECT_RE =
  /https?:\/\/(?:vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[^\s)"'<>]+|www\.bing\.com\/ck\/a\?[^\s)"'<>]+|duckduckgo\.com\/l\/\?[^\s)"'<>]+|www\.google\.com\/url\?[^\s)"'<>]+)/gi;

async function resolveSingleRedirectHttp(rawUrl: string, timeoutMs = 2500): Promise<string> {
  const unwrapped = unwrapSearchRedirectUrl(rawUrl);
  if (unwrapped !== rawUrl) return unwrapped;

  try {
    const parsed = new URL(rawUrl);
    if (isBlockedPrivateHost(parsed.hostname)) return rawUrl;
  } catch {
    return rawUrl;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rawUrl, {
      method: "HEAD",
      redirect: "manual",
      signal: controller.signal,
      headers: { "User-Agent": BROWSER_UA },
      cache: "no-store",
    });
    const loc = res.headers.get("location")?.trim();
    if (loc && /^https?:\/\//i.test(loc)) {
      try {
        if (!isBlockedPrivateHost(new URL(loc).hostname)) {
          return unwrapSearchRedirectUrl(loc);
        }
      } catch {
        // Ignore invalid redirect URL
      }
    }
  } catch {
    // Keep original URL on timeout/network failure
  } finally {
    clearTimeout(timer);
  }
  return rawUrl;
}

/**
 * Resolves search-engine & Google Vertex grounding redirect URLs inside an assistant's
 * Markdown response into clean direct article URLs in parallel (<= 2.5s budget) so U9
 * inline citation pills show the real publisher domain and open the direct article.
 */
export async function resolveRedirectUrlsInMarkdown(markdown: string): Promise<string> {
  if (!markdown || !HTTP_GROUNDING_REDIRECT_RE.test(markdown)) return markdown;
  HTTP_GROUNDING_REDIRECT_RE.lastIndex = 0;

  const uniqueUrls = Array.from(new Set(markdown.match(HTTP_GROUNDING_REDIRECT_RE) ?? [])).slice(
    0,
    10
  );
  if (uniqueUrls.length === 0) return markdown;

  const resolvedPairs = await Promise.all(
    uniqueUrls.map(async (u) => [u, await resolveSingleRedirectHttp(u)] as const)
  );

  let updated = markdown;
  for (const [orig, resolved] of resolvedPairs) {
    if (resolved && resolved !== orig) {
      updated = updated.split(orig).join(resolved);
    }
  }
  return updated;
}

async function searchDuckDuckGoHtml(query: string, limit: number): Promise<WebSearchResult[]> {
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
    if (!title || !targetUrl.startsWith("http")) continue;
    if (isBlockedPrivateHost(new URL(targetUrl).hostname)) continue;
    if (!results.some((r) => r.url === targetUrl)) {
      results.push({ title, url: targetUrl, snippet, source: "duckduckgo" });
    }
  }
  return results;
}

export type VaneSearchSource =
  | "all"
  | "web"
  | "academic"
  | "discussions"
  | "code"
  | "news"
  | "social";

const SEARXNG_CATEGORY_MAP: Record<VaneSearchSource, string> = {
  all: "general",
  web: "general",
  academic: "science",
  discussions: "social media",
  code: "it",
  news: "news",
  social: "social media",
};

export function canonicalizeSearchUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    const dropParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "ref",
      "fbclid",
      "gclid",
    ];
    for (const p of dropParams) {
      u.searchParams.delete(p);
    }
    const pathClean = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.protocol}//${u.hostname.toLowerCase().replace(/^www\./, "")}${pathClean}${u.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

/**
 * Vane/SearXNG-style Reciprocal Rank Fusion (RRF):
 * merges multi-engine search lists, boosts URLs confirmed by 2+ independent engines,
 * and deduplicates canonical URLs cleanly.
 */
export function fuseVaneSearchResults(
  batches: WebSearchResult[][],
  limit: number
): WebSearchResult[] {
  const byCanon = new Map<
    string,
    { item: WebSearchResult; rrfScore: number; engineCount: number }
  >();
  const RRF_K = 40;

  for (const batch of batches) {
    if (!Array.isArray(batch) || batch.length === 0) continue;
    const seenInBatch = new Set<string>();
    for (let rank = 0; rank < batch.length; rank++) {
      const item = batch[rank];
      if (!item?.url || !item.title) continue;
      const canon = canonicalizeSearchUrl(item.url);
      if (seenInBatch.has(canon)) continue;
      seenInBatch.add(canon);

      const rankContribution = 1 / (RRF_K + rank + 1);
      const existing = byCanon.get(canon);
      if (existing) {
        existing.rrfScore += rankContribution + 0.012; // Cross-engine consensus boost
        existing.engineCount += 1;
        if ((item.snippet?.length || 0) > (existing.item.snippet?.length || 0)) {
          existing.item = {
            ...existing.item,
            snippet: item.snippet,
          };
        }
      } else {
        byCanon.set(canon, {
          item,
          rrfScore: rankContribution,
          engineCount: 1,
        });
      }
    }
  }

  return Array.from(byCanon.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, limit)
    .map((entry) => entry.item);
}

/**
 * Vane native SearXNG JSON metasearch connector (opt-in via SEARXNG_URL / BITTER_SEARXNG_URL).
 * Zero latency overhead when unconfigured (returns [] immediately).
 */
async function searchSearxng(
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
    const res = await fetchWithTimeout(url, 6_000, {
      Accept: "application/json",
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        engine?: string;
      }>;
    };
    const out: WebSearchResult[] = [];
    for (const item of json.results ?? []) {
      if (out.length >= limit) break;
      const target = String(item.url || "").trim();
      const title = stripHtmlTags(String(item.title || "")).trim();
      if (!title || !target.startsWith("http")) continue;
      try {
        if (isBlockedPrivateHost(new URL(target).hostname)) continue;
      } catch {
        continue;
      }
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

/**
 * Vane Academic Source: parallel official OpenAlex (250M+ scholarly works) + arXiv Atom API.
 * 100% free, zero API key, zero HTML scraping fragility.
 */
async function searchAcademicPapers(
  query: string,
  limit: number
): Promise<WebSearchResult[]> {
  const perSource = Math.min(limit, 5);
  const [openAlexRes, arxivRes] = await Promise.allSettled([
    fetchWithTimeout(
      `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${perSource}&select=title,doi,publication_year,cited_by_count,primary_location,abstract_inverted_index`,
      7_000,
      { "User-Agent": "BitterAI/0.1 (mailto:research@bitter.local)" }
    ).then((r) => (r.ok ? r.json() : null)),
    fetchWithTimeout(
      `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${perSource}`,
      7_000,
      { Accept: "application/atom+xml, application/xml, text/xml" }
    ).then((r) => (r.ok ? r.text() : "")),
  ]);

  const out: WebSearchResult[] = [];

  if (openAlexRes.status === "fulfilled" && Array.isArray(openAlexRes.value?.results)) {
    for (const work of openAlexRes.value.results as Array<{
      title?: string;
      doi?: string;
      publication_year?: number;
      cited_by_count?: number;
      primary_location?: { landing_page_url?: string };
      abstract_inverted_index?: Record<string, number[]>;
    }>) {
      const target =
        work.primary_location?.landing_page_url ||
        (work.doi ? work.doi : "");
      if (!work.title || !target.startsWith("http")) continue;
      // Reconstruct compact abstract preview from OpenAlex inverted index
      let abstractText = "";
      if (work.abstract_inverted_index && typeof work.abstract_inverted_index === "object") {
        const pairs: Array<[number, string]> = [];
        for (const [word, positions] of Object.entries(work.abstract_inverted_index)) {
          if (!Array.isArray(positions)) continue;
          for (const pos of positions) {
            if (pos < 60) pairs.push([pos, word]);
          }
        }
        pairs.sort((a, b) => a[0] - b[0]);
        abstractText = pairs.map((p) => p[1]).join(" ");
      }
      const meta = [
        work.publication_year ? `${work.publication_year}` : "",
        typeof work.cited_by_count === "number" && work.cited_by_count > 0
          ? `${work.cited_by_count} citations`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      out.push({
        title: meta ? `${work.title} (${meta})` : work.title,
        url: target,
        snippet: (abstractText || `Scholarly publication (${meta || "OpenAlex"})`).slice(0, 320),
        source: "openalex",
      });
    }
  }

  if (arxivRes.status === "fulfilled" && typeof arxivRes.value === "string" && arxivRes.value) {
    for (const m of arxivRes.value.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
      if (out.length >= limit * 2) break;
      const block = m[1];
      const title = extractXmlTag(block, "title").replace(/\s+/g, " ").trim();
      const idUrl = extractXmlTag(block, "id").trim();
      const summary = extractXmlTag(block, "summary").replace(/\s+/g, " ").trim();
      const published = extractXmlTag(block, "published").slice(0, 10);
      if (!title || !idUrl.startsWith("http")) continue;
      out.push({
        title: published ? `${title} [arXiv ${published}]` : `${title} [arXiv]`,
        url: idUrl.replace(/^http:\/\//i, "https://"),
        snippet: summary.slice(0, 320),
        source: "arxiv",
      });
    }
  }

  return fuseVaneSearchResults([out], limit);
}

/**
 * Vane Discussions Source: parallel StackExchange (StackOverflow) + HackerNews Algolia API.
 */
async function searchDiscussions(
  query: string,
  limit: number
): Promise<WebSearchResult[]> {
  const perSource = Math.min(limit, 5);
  const [seRes, hnRes] = await Promise.allSettled([
    fetchWithTimeout(
      `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(query)}&site=stackoverflow&pagesize=${perSource}`,
      6_000,
      { Accept: "application/json" }
    ).then((r) => (r.ok ? r.json() : null)),
    fetchWithTimeout(
      `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&hitsPerPage=${perSource}`,
      6_000
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  const batches: WebSearchResult[][] = [];
  if (seRes.status === "fulfilled" && Array.isArray(seRes.value?.items)) {
    const seItems: WebSearchResult[] = [];
    for (const item of seRes.value.items as Array<{
      title?: string;
      link?: string;
      score?: number;
      answer_count?: number;
      is_answered?: boolean;
      tags?: string[];
    }>) {
      if (!item.title || !item.link) continue;
      const tags = Array.isArray(item.tags) ? item.tags.slice(0, 4).join(", ") : "";
      seItems.push({
        title: decodeHtmlEntities(item.title),
        url: item.link,
        snippet: `StackOverflow · score ${item.score ?? 0} · ${item.answer_count ?? 0} answers${item.is_answered ? " (accepted)" : ""}${tags ? ` · tags: ${tags}` : ""}`,
        source: "stackoverflow",
      });
    }
    batches.push(seItems);
  }

  if (hnRes.status === "fulfilled" && Array.isArray(hnRes.value?.hits)) {
    const hnItems: WebSearchResult[] = [];
    for (const hit of hnRes.value.hits as Array<{
      title?: string;
      url?: string;
      objectID?: string;
      story_text?: string;
      points?: number;
      num_comments?: number;
    }>) {
      const target =
        hit.url || (hit.objectID ? `https://news.ycombinator.com/item?id=${hit.objectID}` : "");
      if (!hit.title || !target) continue;
      hnItems.push({
        title: hit.title,
        url: target,
        snippet:
          stripHtmlTags(hit.story_text || "").slice(0, 260) ||
          `HackerNews discussion · ${hit.points ?? 0} pts · ${hit.num_comments ?? 0} comments`,
        source: "hackernews",
      });
    }
    batches.push(hnItems);
  }

  return fuseVaneSearchResults(batches, limit);
}

/**
 * Official Public Reddit Search API (JSON, zero API key): returns real threads,
 * subreddit names, upvotes, comment counts, and direct reddit.com URLs.
 */
async function searchRedditPublic(query: string, limit: number): Promise<WebSearchResult[]> {
  try {
    const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=relevance&t=all&limit=${Math.min(limit, 8)}`;
    const res = await fetchWithTimeout(url, 6_500, {
      "User-Agent": "BitterAI/0.1 (Desktop Research Assistant)",
      Accept: "application/json",
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: {
        children?: Array<{
          data?: {
            title?: string;
            permalink?: string;
            subreddit_name_prefixed?: string;
            score?: number;
            num_comments?: number;
            selftext?: string;
            author?: string;
          };
        }>;
      };
    };
    const out: WebSearchResult[] = [];
    for (const child of json.data?.children ?? []) {
      const d = child?.data;
      if (!d?.title || !d?.permalink) continue;
      const targetUrl = `https://www.reddit.com${d.permalink}`;
      const body = (d.selftext || "").replace(/\s+/g, " ").trim().slice(0, 220);
      const meta = `${d.subreddit_name_prefixed || "r/reddit"} · u/${d.author || "user"} · ${d.score ?? 0} upvotes · ${d.num_comments ?? 0} comments`;
      out.push({
        title: decodeHtmlEntities(d.title),
        url: targetUrl,
        snippet: body ? `${meta} — ${body}` : meta,
        source: "reddit",
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Official Public Bluesky AppView Search API (free, zero API key, real-time public posts).
 */
async function searchBlueskyPublic(query: string, limit: number): Promise<WebSearchResult[]> {
  try {
    const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(query)}&limit=${Math.min(limit, 8)}`;
    const res = await fetchWithTimeout(url, 6_500, {
      Accept: "application/json",
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      posts?: Array<{
        uri?: string;
        author?: { handle?: string; displayName?: string };
        record?: { text?: string; createdAt?: string };
        likeCount?: number;
        repostCount?: number;
        replyCount?: number;
      }>;
    };
    const out: WebSearchResult[] = [];
    for (const post of json.posts ?? []) {
      const handle = post.author?.handle;
      const text = (post.record?.text || "").replace(/\s+/g, " ").trim();
      const rkey = post.uri?.split("/").pop();
      if (!handle || !rkey || !text) continue;
      const displayName = post.author?.displayName || `@${handle}`;
      out.push({
        title: `${displayName} (@${handle}) on Bluesky`,
        url: `https://bsky.app/profile/${handle}/post/${rkey}`,
        snippet: `${text.slice(0, 260)} · ${post.likeCount ?? 0} likes · ${post.repostCount ?? 0} reposts`,
        source: "bluesky",
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Vane Social Focus Source: parallel multi-platform public social search across
 * Reddit JSON API, Bluesky AppView API, plus targeted public indexed metasearch across
 * YouTube, TikTok, Instagram, X/Twitter, Facebook, Threads, and LinkedIn.
 */
export async function searchSocialPlatforms(
  query: string,
  limit: number
): Promise<WebSearchResult[]> {
  const perSource = Math.min(limit, 6);
  const videoVisualQuery = `${query} (site:youtube.com OR site:tiktok.com OR site:instagram.com)`;
  const microblogProfileQuery = `${query} (site:x.com OR site:facebook.com OR site:threads.net OR site:linkedin.com)`;

  const [redditRes, bskyRes, mcpVidRes, mcpMicroRes, ddgVidRes, ddgMicroRes] =
    await Promise.allSettled([
      searchRedditPublic(query, perSource),
      searchBlueskyPublic(query, perSource),
      searchPrimaryWebEngines(videoVisualQuery, perSource),
      searchPrimaryWebEngines(microblogProfileQuery, perSource),
      searchDuckDuckGoHtml(videoVisualQuery, Math.min(perSource, 5)),
      searchDuckDuckGoHtml(microblogProfileQuery, Math.min(perSource, 5)),
    ]);

  const batches: WebSearchResult[][] = [];
  if (redditRes.status === "fulfilled" && isResultSetRelevant(query, redditRes.value)) {
    batches.push(redditRes.value);
  }
  if (bskyRes.status === "fulfilled" && isResultSetRelevant(query, bskyRes.value)) {
    batches.push(bskyRes.value);
  }
  if (mcpVidRes.status === "fulfilled" && isResultSetRelevant(query, mcpVidRes.value)) {
    batches.push(mcpVidRes.value);
  }
  if (mcpMicroRes.status === "fulfilled" && isResultSetRelevant(query, mcpMicroRes.value)) {
    batches.push(mcpMicroRes.value);
  }
  if (ddgVidRes.status === "fulfilled" && isResultSetRelevant(query, ddgVidRes.value)) {
    batches.push(ddgVidRes.value);
  }
  if (ddgMicroRes.status === "fulfilled" && isResultSetRelevant(query, ddgMicroRes.value)) {
    batches.push(ddgMicroRes.value);
  }

  return fuseVaneSearchResults(batches, limit);
}

export async function runWebSearch(
  query: string,
  maxResults = 8,
  source: VaneSearchSource = "all"
): Promise<{ query: string; results: WebSearchResult[]; error?: string }> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { query: "", results: [], error: "Empty search query" };
  }
  const limit = Math.min(Math.max(maxResults || 8, 1), 12);
  const batches: WebSearchResult[][] = [];

  // 0. Configured Official Search APIs (Tavily, Brave Search) + optional SearXNG in parallel
  const [searxRes, tavilyRes, braveRes] = await Promise.allSettled([
    searchSearxng(cleanQuery, limit, source),
    searchTavilyApi(cleanQuery, limit, source),
    searchBraveApi(cleanQuery, limit, source),
  ]);
  if (tavilyRes.status === "fulfilled" && tavilyRes.value.length > 0 && isResultSetRelevant(cleanQuery, tavilyRes.value)) {
    batches.push(tavilyRes.value);
  }
  if (braveRes.status === "fulfilled" && braveRes.value.length > 0 && isResultSetRelevant(cleanQuery, braveRes.value)) {
    batches.push(braveRes.value);
  }
  if (searxRes.status === "fulfilled" && searxRes.value.length > 0 && isResultSetRelevant(cleanQuery, searxRes.value)) {
    batches.push(searxRes.value);
  }

  // 1. Source-targeted Vane focus dispatch
  if (source === "academic") {
    const [acadRes, ddgRes] = await Promise.allSettled([
      searchAcademicPapers(cleanQuery, limit),
      searchDuckDuckGoHtml(`${cleanQuery} paper research`, Math.min(limit, 5)),
    ]);
    if (acadRes.status === "fulfilled" && acadRes.value.length > 0) {
      batches.push(acadRes.value);
    }
    if (ddgRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, ddgRes.value)) {
      batches.push(ddgRes.value);
    }
    const fused = fuseVaneSearchResults(batches, limit);
    if (fused.length > 0) return { query: cleanQuery, results: fused };
  } else if (source === "discussions") {
    const [discRes, redditRes, ddgRes] = await Promise.allSettled([
      searchDiscussions(cleanQuery, limit),
      searchRedditPublic(cleanQuery, Math.min(limit, 5)),
      searchDuckDuckGoHtml(`${cleanQuery} discussion review forum`, Math.min(limit, 5)),
    ]);
    if (discRes.status === "fulfilled" && discRes.value.length > 0) {
      batches.push(discRes.value);
    }
    if (redditRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, redditRes.value)) {
      batches.push(redditRes.value);
    }
    if (ddgRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, ddgRes.value)) {
      batches.push(ddgRes.value);
    }
    const fused = fuseVaneSearchResults(batches, limit);
    if (fused.length > 0) return { query: cleanQuery, results: fused };
  } else if (source === "social") {
    const [socialRes, primaryRes] = await Promise.allSettled([
      searchSocialPlatforms(cleanQuery, limit),
      searchPrimaryWebEngines(cleanQuery, Math.min(limit, 6)),
    ]);
    if (socialRes.status === "fulfilled" && socialRes.value.length > 0) {
      batches.push(socialRes.value);
    }
    if (primaryRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, primaryRes.value)) {
      batches.push(primaryRes.value);
    }
    const fused = fuseVaneSearchResults(batches, limit);
    if (fused.length > 0) return { query: cleanQuery, results: fused };
  } else if (source === "code") {
    const [devRes, discRes, primaryRes] = await Promise.allSettled([
      searchHackerNewsAndGitHub(cleanQuery, limit),
      searchDiscussions(cleanQuery, Math.min(limit, 5)),
      searchPrimaryWebEngines(cleanQuery, Math.min(limit, 6)),
    ]);
    if (devRes.status === "fulfilled" && devRes.value.length > 0) batches.push(devRes.value);
    if (discRes.status === "fulfilled" && discRes.value.length > 0) batches.push(discRes.value);
    if (primaryRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, primaryRes.value)) {
      batches.push(primaryRes.value);
    }
    const fused = fuseVaneSearchResults(batches, limit);
    if (fused.length > 0) return { query: cleanQuery, results: fused };
  } else if (source === "news") {
    const [gnewsRes, ddgRes, primaryRes] = await Promise.allSettled([
      searchGoogleNewsRss(cleanQuery, limit),
      searchDuckDuckGoHtml(`${cleanQuery} news`, Math.min(limit, 6)),
      searchPrimaryWebEngines(cleanQuery, Math.min(limit, 6)),
    ]);
    if (gnewsRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, gnewsRes.value)) {
      batches.push(gnewsRes.value);
    }
    if (primaryRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, primaryRes.value)) {
      batches.push(primaryRes.value);
    }
    if (ddgRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, ddgRes.value)) {
      batches.push(ddgRes.value);
    }
    const fused = fuseVaneSearchResults(batches, limit);
    if (fused.length > 0) return { query: cleanQuery, results: fused };
  }

  // 2. Primary Web / All: FreeLLMAPI MCP Search + direct keyless Parallel & Keenable web search
  try {
    const primary = await searchPrimaryWebEngines(cleanQuery, limit);
    if (primary.length > 0 && isResultSetRelevant(cleanQuery, primary)) {
      batches.push(primary);
      if (source === "web" || batches.length >= 2) {
        return { query: cleanQuery, results: fuseVaneSearchResults(batches, limit) };
      }
      // For "all", still fast-return primary when already rich & no SearXNG merge needed
      if (primary.length >= Math.min(limit, 5)) {
        return { query: cleanQuery, results: fuseVaneSearchResults(batches, limit) };
      }
    }
  } catch {
    // Fall through
  }

  // 3. Fallback Vane Metasearch: DuckDuckGo HTML + Google News RSS + Wikipedia + GitHub/HN + Academic/Discussions
  const isAcademicQuery = /\b(paper|arxiv|journal|study|research paper|citation|ieee|acm|scientific|algorithm|neural|theorem)\b/i.test(
    cleanQuery
  );
  const [ddgRes, gnewsRes, wikiRes, devRes, extraRes] = await Promise.allSettled([
    searchDuckDuckGoHtml(cleanQuery, limit),
    searchGoogleNewsRss(cleanQuery, Math.min(limit, 5)),
    searchWikipedia(cleanQuery, Math.min(limit, 4)),
    searchHackerNewsAndGitHub(cleanQuery, Math.min(limit, 4)),
    isAcademicQuery
      ? searchAcademicPapers(cleanQuery, Math.min(limit, 4))
      : Promise.resolve([] as WebSearchResult[]),
  ]);

  if (ddgRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, ddgRes.value)) {
    batches.push(ddgRes.value);
  }
  if (devRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, devRes.value)) {
    batches.push(devRes.value);
  }
  if (extraRes.status === "fulfilled" && extraRes.value.length > 0) {
    batches.push(extraRes.value);
  }
  if (gnewsRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, gnewsRes.value)) {
    batches.push(gnewsRes.value);
  }
  if (wikiRes.status === "fulfilled" && isResultSetRelevant(cleanQuery, wikiRes.value)) {
    batches.push(wikiRes.value);
  }

  const fused = fuseVaneSearchResults(batches, limit);
  if (fused.length > 0) {
    return { query: cleanQuery, results: fused };
  }

  return {
    query: cleanQuery,
    results: [],
    error: "No relevant search results returned. Try refining the query or scrape a specific URL directly.",
  };
}

export interface ExtractedHtmlStructuredData {
  metadata: Record<string, string>;
  structuredData: Array<Record<string, unknown>>;
  headings: string[];
  tables: string[];
}

function summarizeJsonLdNode(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  const rec = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keepScalar = (k: string, val: unknown) => {
    if (typeof val === "string" && val.trim()) out[k] = val.trim().slice(0, 300);
    else if (typeof val === "number" || typeof val === "boolean") out[k] = val;
  };
  keepScalar("@type", Array.isArray(rec["@type"]) ? rec["@type"].join(", ") : rec["@type"]);
  keepScalar("name", rec.name);
  keepScalar("headline", rec.headline);
  keepScalar("description", rec.description);
  keepScalar("datePublished", rec.datePublished);
  keepScalar("jobLocation", typeof rec.jobLocation === "object" ? JSON.stringify(rec.jobLocation) : rec.jobLocation);
  keepScalar("baseSalary", typeof rec.baseSalary === "object" ? JSON.stringify(rec.baseSalary) : rec.baseSalary);

  if (typeof rec.author === "string") keepScalar("author", rec.author);
  else if (rec.author && typeof rec.author === "object" && !Array.isArray(rec.author)) {
    keepScalar("author", (rec.author as Record<string, unknown>).name);
  } else if (Array.isArray(rec.author) && rec.author[0] && typeof rec.author[0] === "object") {
    keepScalar("author", (rec.author[0] as Record<string, unknown>).name);
  }

  if (typeof rec.brand === "string") keepScalar("brand", rec.brand);
  else if (rec.brand && typeof rec.brand === "object") {
    keepScalar("brand", (rec.brand as Record<string, unknown>).name);
  }

  const offers = Array.isArray(rec.offers) ? rec.offers[0] : rec.offers;
  if (offers && typeof offers === "object" && !Array.isArray(offers)) {
    const o = offers as Record<string, unknown>;
    if (o.price !== undefined || o.lowPrice !== undefined) {
      out.offers = {
        price: o.price ?? o.lowPrice,
        ...(o.highPrice !== undefined ? { highPrice: o.highPrice } : {}),
        ...(typeof o.priceCurrency === "string" ? { priceCurrency: o.priceCurrency } : {}),
        ...(typeof o.availability === "string" ? { availability: o.availability.split("/").pop() } : {}),
      };
    }
  }

  if (rec.aggregateRating && typeof rec.aggregateRating === "object") {
    const ar = rec.aggregateRating as Record<string, unknown>;
    if (ar.ratingValue !== undefined) {
      out.aggregateRating = {
        ratingValue: ar.ratingValue,
        ...(ar.reviewCount !== undefined ? { reviewCount: ar.reviewCount } : {}),
        ...(ar.ratingCount !== undefined ? { ratingCount: ar.ratingCount } : {}),
      };
    }
  }

  if (Array.isArray(rec.mainEntity) && rec.mainEntity.length > 0) {
    out.faqs = rec.mainEntity
      .slice(0, 6)
      .map((q) => {
        const qr = q as Record<string, unknown>;
        const ans = qr.acceptedAnswer as Record<string, unknown> | undefined;
        return {
          q: typeof qr.name === "string" ? qr.name.slice(0, 140) : undefined,
          a: typeof ans?.text === "string" ? stripHtmlTags(ans.text).slice(0, 220) : undefined,
        };
      })
      .filter((item) => item.q);
  }

  return Object.keys(out).length > 0 ? out : null;
}

export function extractHtmlStructuredData(html: string): ExtractedHtmlStructuredData {
  const metadata: Record<string, string> = {};
  const structuredData: Array<Record<string, unknown>> = [];

  // 1. Canonical URL & meta tags (OpenGraph, article, product price, description)
  const canMatch =
    /<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html) ||
    /<link[^>]*href=["']([^"']+)["'][^>]*rel=["']canonical["']/i.exec(html);
  if (canMatch) metadata.canonical = decodeHtmlEntities(canMatch[1]).trim();

  for (const m of html.matchAll(/<meta\s+([^>]+)>/gi)) {
    const attrs = m[1];
    const keyM = /(?:property|name)=["']([^"']+)["']/i.exec(attrs);
    const valM = /content=["']([^"']*)["']/i.exec(attrs);
    if (!keyM || !valM) continue;
    const key = keyM[1].trim();
    const val = decodeHtmlEntities(valM[1]).replace(/\s+/g, " ").trim();
    if (!val) continue;
    if (
      /^(description|og:title|og:description|og:type|og:site_name|article:published_time|article:author|product:price:amount|product:price:currency)$/i.test(
        key
      )
    ) {
      metadata[key] = val.slice(0, 320);
    }
  }

  // 2. JSON-LD <script type="application/ld+json">
  for (const m of html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    if (structuredData.length >= 6) break;
    const rawJson = (m[1] || "").trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      const items: unknown[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>)["@graph"])
          ? ((parsed as Record<string, unknown>)["@graph"] as unknown[])
          : [parsed];
      for (const item of items) {
        if (structuredData.length >= 6) break;
        const summary = summarizeJsonLdNode(item);
        if (summary) structuredData.push(summary);
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // 3. Headings (h1..h4) from boilerplate-free view
  const headings: string[] = [];
  const cleanHtml = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  for (const m of cleanHtml.matchAll(/<(h[1-4])[^>]*>([\s\S]*?)<\/\1>/gi)) {
    if (headings.length >= 30) break;
    const txt = stripHtmlTags(m[2]);
    if (txt && txt.length <= 180) {
      headings.push(`${m[1].toLowerCase()}: ${txt}`);
    }
  }

  // 4. Convert <table> blocks into clean GFM Markdown pipe tables
  const tables: string[] = [];
  for (const tblMatch of cleanHtml.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    if (tables.length >= 10) break;
    const tblInner = tblMatch[1];
    const rows: string[][] = [];
    for (const trMatch of tblInner.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      if (rows.length >= 31) break;
      const cells: string[] = [];
      for (const cellMatch of trMatch[1].matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
        cells.push(stripHtmlTags(cellMatch[1]).replace(/\|/g, "/").slice(0, 90));
      }
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (rows.length < 2) continue;
    const colCount = Math.min(12, Math.max(...rows.map((r) => r.length)));
    if (colCount < 2) continue;
    const padRow = (r: string[]) =>
      Array.from({ length: colCount }, (_, i) => r[i] || "");
    const header = padRow(rows[0]);
    const mdTable = [
      `| ${header.join(" | ")} |`,
      `| ${header.map(() => "---").join(" | ")} |`,
      ...rows.slice(1).map((r) => `| ${padRow(r).join(" | ")} |`),
    ].join("\n");
    tables.push(mdTable);
  }

  return { metadata, structuredData, headings, tables };
}

export function htmlToCleanText(html: string): {
  title: string;
  description: string;
  text: string;
  links: Array<{ text: string; href: string }>;
  metadata: Record<string, string>;
  structuredData: Array<Record<string, unknown>>;
  headings: string[];
  tables: string[];
} {
  const { metadata, structuredData, headings, tables } = extractHtmlStructuredData(html);

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = (titleMatch ? stripHtmlTags(titleMatch[1]) : "") || metadata["og:title"] || "";
  const description = metadata.description || metadata["og:description"] || "";

  const links: Array<{ text: string; href: string }> = [];
  const seenLinks = new Set<string>();
  for (const m of html.matchAll(/<a[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (links.length >= 60) break;
    const href = decodeHtmlEntities(m[1]).trim();
    const label = stripHtmlTags(m[2]);
    if (href && !href.startsWith("javascript:") && !seenLinks.has(href)) {
      seenLinks.add(href);
      links.push({ text: label || href, href });
    }
  }

  // Strip scripts/styles/boilerplate BEFORE main content extraction
  const strippedScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "\n")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<template[\s\S]*?<\/template>/gi, " ")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  const convertBody = (fragment: string, stripNavHeaderFooter: boolean): string => {
    let work = fragment;
    if (stripNavHeaderFooter) {
      work = work
        .replace(/<nav[\s\S]*?<\/nav>/gi, "\n")
        .replace(/<footer[\s\S]*?<\/footer>/gi, "\n")
        .replace(/<aside[\s\S]*?<\/aside>/gi, "\n")
        .replace(/<header[\s\S]*?<\/header>/gi, "\n");
    }

    // Preserve <pre><code> blocks with intact indentation & newlines via placeholders
    const codePlaceholders: string[] = [];
    work = work.replace(
      /<pre[^>]*>(?:\s*<code(?:[^>]*class=["'][^"']*language-([a-z0-9_+-]+)[^"']*["'])?[^>]*>)?([\s\S]*?)(?:<\/code>\s*)?<\/pre>/gi,
      (_, lang: string | undefined, inner: string) => {
        const cleanCode = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
          .replace(/^\n+|\n+$/g, "");
        const idx = codePlaceholders.length;
        codePlaceholders.push(`\n\`\`\`${lang || ""}\n${cleanCode}\n\`\`\`\n`);
        return `\n__BITTER_CODE_${idx}__\n`;
      }
    );

    // Replace <table> with clean GFM Markdown tables inline
    work = work.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tblInner: string) => {
      const rows: string[][] = [];
      for (const trMatch of tblInner.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        if (rows.length >= 31) break;
        const cells: string[] = [];
        for (const cellMatch of trMatch[1].matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
          cells.push(stripHtmlTags(cellMatch[1]).replace(/\|/g, "/").slice(0, 90));
        }
        if (cells.some(Boolean)) rows.push(cells);
      }
      if (rows.length < 2) return "\n";
      const colCount = Math.min(12, Math.max(...rows.map((r) => r.length)));
      if (colCount < 2) return "\n";
      const padRow = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] || "");
      const header = padRow(rows[0]);
      return `\n| ${header.join(" | ")} |\n| ${header.map(() => "---").join(" | ")} |\n${rows
        .slice(1)
        .map((r) => `| ${padRow(r).join(" | ")} |`)
        .join("\n")}\n`;
    });

    work = work
      .replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, inner: string) => {
        const level = Number(tag[1]) || 2;
        return `\n${"#".repeat(level)} ${stripHtmlTags(inner)}\n`;
      })
      .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => `\n- ${stripHtmlTags(inner)}`)
      .replace(/<(?:p|div|section|article|tr|br|hr)[^>]*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|section|article|tr|table|ul|ol)>/gi, "\n")
      .replace(/<[^>]+>/g, " ");

    let cleaned = decodeHtmlEntities(work)
      .replace(/[ \t]+/g, " ")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    for (let i = 0; i < codePlaceholders.length; i++) {
      cleaned = cleaned.replace(`__BITTER_CODE_${i}__`, codePlaceholders[i]);
    }
    return cleaned.trim();
  };

  // Prioritize <article> or <main> if it yields substantial readable text
  let text = "";
  const articleMatch = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(strippedScripts);
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(strippedScripts);
  if (articleMatch) {
    const artText = convertBody(articleMatch[1], false);
    if (artText.length >= 260) text = artText;
  }
  if (!text && mainMatch) {
    const mainText = convertBody(mainMatch[1], true);
    if (mainText.length >= 260) text = mainText;
  }
  if (!text) {
    text = convertBody(strippedScripts, true);
  }

  return { title, description, text, links, metadata, structuredData, headings, tables };
}

function formatScrapeMetadataHeader(
  title: string,
  description: string,
  metadata: Record<string, string>,
  structuredData: Array<Record<string, unknown>>
): string {
  const parts: string[] = [];
  if (title) parts.push(`# ${title}`);
  if (description) parts.push(`> ${description}`);

  const metaFacts: string[] = [];
  const priceAmount = metadata["product:price:amount"];
  const priceCurrency = metadata["product:price:currency"] || "";
  if (priceAmount) metaFacts.push(`Price: ${priceCurrency} ${priceAmount}`.trim());
  if (metadata["article:author"]) metaFacts.push(`Author: ${metadata["article:author"]}`);
  if (metadata["article:published_time"]) metaFacts.push(`Published: ${metadata["article:published_time"]}`);

  const primaryLd = structuredData[0];
  if (primaryLd) {
    if (primaryLd.offers && typeof primaryLd.offers === "object") {
      const o = primaryLd.offers as Record<string, unknown>;
      if (o.price !== undefined && !priceAmount) {
        metaFacts.push(`Price: ${o.priceCurrency || ""} ${o.price}`.trim());
      }
    }
    if (primaryLd.aggregateRating && typeof primaryLd.aggregateRating === "object") {
      const ar = primaryLd.aggregateRating as Record<string, unknown>;
      metaFacts.push(
        `Rating: ${ar.ratingValue}${ar.reviewCount ? ` (${ar.reviewCount} reviews)` : ""}`
      );
    }
    if (typeof primaryLd.author === "string" && !metadata["article:author"]) {
      metaFacts.push(`Author: ${primaryLd.author}`);
    }
  }

  if (metaFacts.length > 0) {
    parts.push(`**Extracted Metadata:** ${metaFacts.slice(0, 4).join(" | ")}`);
  }
  return parts.join("\n\n");
}

async function tryScrapeFromOpenBrowserTab(targetUrl: string): Promise<{
  url: string;
  title?: string;
  content?: string;
  metadata?: Record<string, string>;
  structuredData?: Array<Record<string, unknown>>;
  headings?: string[];
  tables?: string[];
  links?: Array<{ text: string; href: string }>;
} | null> {
  try {
    const parsedTarget = new URL(targetUrl);
    if (isBlockedPrivateHost(parsedTarget.hostname)) return null;
    const { getCdpStatus, cdpExtractPageContent } = await import("@/lib/browser-cdp");
    const cdp = await getCdpStatus();
    if (!cdp.connected) return null;
    const matchingTab = cdp.tabs.find((t) => {
      try {
        const tu = new URL(t.url);
        return (
          tu.hostname.toLowerCase() === parsedTarget.hostname.toLowerCase() &&
          (tu.pathname === parsedTarget.pathname ||
            tu.pathname.startsWith(parsedTarget.pathname) ||
            parsedTarget.pathname === "/")
        );
      } catch {
        return false;
      }
    });
    if (!matchingTab) return null;

    const ext = await cdpExtractPageContent({
      tabMatch: matchingTab.url,
      mode: "auto",
    });
    if (!ext.ok || !ext.data || typeof ext.data !== "object") return null;

    const d = ext.data as {
      url?: string;
      title?: string;
      metadata?: Record<string, string>;
      jsonLd?: Array<Record<string, unknown>>;
      headings?: string[];
      tables?: string[];
      items?: Array<{ title: string; meta?: string; price?: string; href?: string }>;
      mainText?: string;
      links?: Array<{ text: string; href: string }>;
    };

    const itemsMd =
      Array.isArray(d.items) && d.items.length > 0
        ? "\n\n## Extracted Items\n" +
          d.items
            .slice(0, 20)
            .map(
              (it) =>
                `- **${it.title}**${it.price ? ` (${it.price})` : ""}${it.meta ? ` — ${it.meta}` : ""}`
            )
            .join("\n")
        : "";
    const tablesMd =
      Array.isArray(d.tables) && d.tables.length > 0
        ? "\n\n## Extracted Tables\n" + d.tables.slice(0, 4).join("\n\n")
        : "";

    const combinedText = `${d.mainText || ""}${itemsMd}${tablesMd}`.trim();
    if (!combinedText) return null;

    return {
      url: d.url || matchingTab.url,
      title: d.title || matchingTab.title,
      content: combinedText.slice(0, 18_000),
      metadata: d.metadata,
      structuredData: d.jsonLd,
      headings: d.headings,
      tables: d.tables,
      links: d.links,
    };
  } catch {
    return null;
  }
}

/**
 * Official Public Social Media Extractor (oEmbed + Reddit JSON + Bluesky AppView).
 * Extracts structured, verified public content from YouTube, TikTok, X/Twitter,
 * Reddit, and Bluesky without bypassing any login walls or CAPTCHAs.
 */
export async function tryExtractSocialPublicContent(parsed: URL): Promise<{
  url: string;
  title?: string;
  content: string;
  platform: string;
} | null> {
  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  const fullUrl = parsed.toString();

  // 1. Reddit thread JSON API (full post + top public comments)
  if ((host === "reddit.com" || host === "old.reddit.com") && /\/comments\//i.test(parsed.pathname)) {
    try {
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      const jsonUrl = `https://www.reddit.com${cleanPath}.json?limit=8&raw_json=1`;
      const res = await fetchWithTimeout(jsonUrl, 7_500, {
        "User-Agent": "BitterAI/0.1 (Desktop Research Assistant)",
        Accept: "application/json",
      });
      if (res.ok) {
        const data = (await res.json()) as Array<{
          data?: {
            children?: Array<{
              data?: {
                title?: string;
                author?: string;
                subreddit_name_prefixed?: string;
                score?: number;
                num_comments?: number;
                selftext?: string;
                body?: string;
              };
            }>;
          };
        }>;
        const post = data?.[0]?.data?.children?.[0]?.data;
        if (post?.title) {
          const comments = (data?.[1]?.data?.children ?? [])
            .map((c) => c?.data)
            .filter((c): c is NonNullable<typeof c> => Boolean(c?.body && c.body !== "[deleted]"))
            .slice(0, 6)
            .map(
              (c) =>
                `- **u/${c.author || "user"}** (${c.score ?? 0} pts): ${String(c.body).replace(/\s+/g, " ").slice(0, 420)}`
            );
          const lines = [
            `# ${post.title}`,
            `**Reddit** · ${post.subreddit_name_prefixed || "r/reddit"} · u/${post.author || "user"} · ${post.score ?? 0} upvotes · ${post.num_comments ?? 0} comments`,
            ...(post.selftext?.trim() ? ["", post.selftext.trim().slice(0, 5000)] : []),
            ...(comments.length > 0 ? ["", "## Top Comments", ...comments] : []),
          ];
          return { url: fullUrl, title: post.title, content: lines.join("\n"), platform: "reddit" };
        }
      }
    } catch {
      // Fall through to normal scraper
    }
  }

  // 2. Bluesky official public post thread API
  if (host === "bsky.app") {
    const m = /^\/profile\/([^/]+)\/post\/([^/]+)/i.exec(parsed.pathname);
    if (m?.[1] && m?.[2]) {
      try {
        const handle = m[1];
        const rkey = m[2];
        const resolveRes = await fetchWithTimeout(
          `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
          5_000,
          { Accept: "application/json" }
        );
        const resolvedDid = resolveRes.ok
          ? ((await resolveRes.json()) as { did?: string }).did
          : handle.startsWith("did:")
            ? handle
            : null;
        if (resolvedDid) {
          const atUri = `at://${resolvedDid}/app.bsky.feed.post/${rkey}`;
          const threadRes = await fetchWithTimeout(
            `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=2`,
            6_000,
            { Accept: "application/json" }
          );
          if (threadRes.ok) {
            const threadJson = (await threadRes.json()) as {
              thread?: {
                post?: {
                  author?: { handle?: string; displayName?: string };
                  record?: { text?: string; createdAt?: string };
                  likeCount?: number;
                  repostCount?: number;
                  replyCount?: number;
                };
                replies?: Array<{
                  post?: { author?: { handle?: string }; record?: { text?: string } };
                }>;
              };
            };
            const p = threadJson.thread?.post;
            if (p?.record?.text) {
              const title = `${p.author?.displayName || `@${handle}`} (@${p.author?.handle || handle}) on Bluesky`;
              const replies = (threadJson.thread?.replies ?? [])
                .map((r) => r?.post)
                .filter((r): r is NonNullable<typeof r> => Boolean(r?.record?.text))
                .slice(0, 5)
                .map((r) => `- **@${r.author?.handle || "user"}**: ${r.record?.text?.slice(0, 300)}`);
              const lines = [
                `# ${title}`,
                `**Bluesky** · ${p.likeCount ?? 0} likes · ${p.repostCount ?? 0} reposts · ${p.replyCount ?? 0} replies`,
                "",
                p.record.text,
                ...(replies.length > 0 ? ["", "## Replies", ...replies] : []),
              ];
              return { url: fullUrl, title, content: lines.join("\n"), platform: "bluesky" };
            }
          }
        }
      } catch {
        // Fall through
      }
    }
  }

  // 3. Official public oEmbed endpoints (YouTube, TikTok, X / Twitter)
  const oembedTarget =
    host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be"
      ? {
          platform: "youtube",
          endpoint: `https://www.youtube.com/oembed?url=${encodeURIComponent(fullUrl)}&format=json`,
        }
      : host === "tiktok.com" || host === "m.tiktok.com" || host === "vm.tiktok.com"
        ? {
            platform: "tiktok",
            endpoint: `https://www.tiktok.com/oembed?url=${encodeURIComponent(fullUrl)}`,
          }
        : (host === "x.com" || host === "twitter.com") && /\/status\/\d+/i.test(parsed.pathname)
          ? {
              platform: "x",
              endpoint: `https://publish.twitter.com/oembed?url=${encodeURIComponent(fullUrl)}`,
            }
          : null;

  if (oembedTarget) {
    try {
      const res = await fetchWithTimeout(oembedTarget.endpoint, 6_000, {
        Accept: "application/json",
      });
      if (res.ok) {
        const oe = (await res.json()) as {
          title?: string;
          author_name?: string;
          author_url?: string;
          provider_name?: string;
          html?: string;
        };
        const htmlText = oe.html ? stripHtmlTags(oe.html) : "";
        const title = oe.title || (oe.author_name ? `${oe.author_name} on ${oe.provider_name || oembedTarget.platform}` : undefined);
        const lines = [
          ...(title ? [`# ${title}`] : []),
          `**${oe.provider_name || oembedTarget.platform}**${oe.author_name ? ` · Author: ${oe.author_name}` : ""}${oe.author_url ? ` (${oe.author_url})` : ""}`,
          ...(htmlText ? ["", htmlText] : []),
        ].filter(Boolean);
        if (lines.length >= 2) {
          return {
            url: fullUrl,
            title,
            content: lines.join("\n"),
            platform: oembedTarget.platform,
          };
        }
      }
    } catch {
      // Fall through to standard HTML / OpenGraph / CDP scraper
    }
  }

  return null;
}

export async function scrapeWebUrl(
  rawUrl: string,
  mode: "markdown" | "links" | "raw" | "structured" = "markdown"
): Promise<{
  url: string;
  title?: string;
  content?: string;
  links?: Array<{ text: string; href: string }>;
  metadata?: Record<string, string>;
  structuredData?: Array<Record<string, unknown>>;
  headings?: string[];
  tables?: string[];
  renderedVia?: "direct" | "jina-reader" | "live-browser-cdp" | "social-api" | "pdf-extract";
  error?: string;
}> {
  let targetUrl = rawUrl.trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `https://${targetUrl}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { url: rawUrl, error: "Only http:// and https:// URLs are allowed." };
    }
    if (isBlockedPrivateHost(parsed.hostname)) {
      return {
        url: rawUrl,
        error: "Blocked private, loopback, or internal network URL for security.",
      };
    }
  } catch {
    return { url: rawUrl, error: "Invalid URL." };
  }

  const MAX_CHARS = 18_000;

  // 0. Official Public Social Media API / oEmbed extraction (Reddit, Bluesky, YouTube, TikTok, X/Twitter)
  if (mode === "markdown" || mode === "structured") {
    const socialRes = await tryExtractSocialPublicContent(parsed);
    if (socialRes && socialRes.content.length >= 40) {
      return {
        url: socialRes.url,
        title: socialRes.title,
        content: socialRes.content.slice(0, MAX_CHARS),
        renderedVia: "social-api",
      };
    }
  }

  // 1. Direct HTTP fetch first (with pre-redirect SSRF validation, JSON-LD, GFM Markdown tables, & clean code extraction)
  try {
    const { res, finalUrl: resolvedFinalUrl, blockedRedirect } = await fetchPublicWithSafeRedirects(
      parsed.toString(),
      12_000,
      {
        Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8",
      }
    );

    if (blockedRedirect) {
      return {
        url: rawUrl,
        error: blockedRedirect,
      };
    }

    if (res.ok) {
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      const finalUrl = resolvedFinalUrl || parsed.toString();
      const looksLikePdf =
        contentType.includes("application/pdf") || /\.pdf(?:$|\?|#)/i.test(finalUrl);

      if (looksLikePdf) {
        const contentLen = Number(res.headers.get("content-length") || "0");
        if (contentLen > 12_000_000) {
          return {
            url: finalUrl,
            error: `Remote PDF is too large (${Math.round(contentLen / 1_048_576)} MB; max 12 MB).`,
          };
        }
        const pdfBuf = Buffer.from(await res.arrayBuffer());
        if (pdfBuf.length > 12_000_000) {
          return {
            url: finalUrl,
            error: "Remote PDF exceeds 12 MB extraction limit.",
          };
        }
        const isPdfMagic = pdfBuf.subarray(0, 5).toString("ascii").startsWith("%PDF");
        if (contentType.includes("application/pdf") || isPdfMagic) {
          const pdfFileName =
            decodeURIComponent(path.basename(new URL(finalUrl).pathname || "document.pdf")) ||
            "document.pdf";
          const extractedPdf = extractDocumentFromBuffer(
            pdfFileName.toLowerCase().endsWith(".pdf") ? pdfFileName : `${pdfFileName}.pdf`,
            pdfBuf
          );
          const pdfText = (extractedPdf || "").trim();
          if (pdfText) {
            return {
              url: finalUrl,
              title: pdfFileName,
              content:
                pdfText.length > MAX_CHARS
                  ? `${pdfText.slice(0, MAX_CHARS)}\n... (truncated)`
                  : pdfText,
              renderedVia: "pdf-extract",
            };
          }
          return {
            url: finalUrl,
            title: pdfFileName,
            error: "Remote PDF contained no extractable text.",
          };
        }
      }

      const rawBody = await res.text();

      if (mode === "raw" || contentType.includes("application/json") || contentType.startsWith("text/plain")) {
        const clipped =
          rawBody.length > MAX_CHARS ? rawBody.slice(0, MAX_CHARS) + "\n... (truncated)" : rawBody;
        return {
          url: res.url || parsed.toString(),
          content: clipped,
          renderedVia: "direct",
        };
      }

      const extracted = htmlToCleanText(rawBody);
      if (mode === "links") {
        const resolvedLinks = extracted.links.map((l) => {
          try {
            return { text: l.text, href: new URL(l.href, res.url || parsed.toString()).toString() };
          } catch {
            return l;
          }
        });
        return {
          url: res.url || parsed.toString(),
          title: extracted.title,
          links: resolvedLinks,
          renderedVia: "direct",
        };
      }

      if (mode === "structured" && (extracted.text.length >= 160 || extracted.structuredData.length > 0 || extracted.tables.length > 0)) {
        return {
          url: res.url || parsed.toString(),
          title: extracted.title,
          metadata: extracted.metadata,
          structuredData: extracted.structuredData,
          headings: extracted.headings,
          tables: extracted.tables,
          content: extracted.text.slice(0, MAX_CHARS),
          links: extracted.links.slice(0, 25),
          renderedVia: "direct",
        };
      }

      const isJsShell =
        /enable javascript|please enable cookies|__next_error__|loading\.\.\./i.test(
          extracted.text.slice(0, 300)
        );
      if (
        extracted.text.length >= 280 ||
        extracted.structuredData.length > 0 ||
        (Boolean(extracted.title) && extracted.text.length >= 90 && !isJsShell) ||
        (Boolean(extracted.title) && Boolean(extracted.description) && extracted.description.length >= 40)
      ) {
        const header = formatScrapeMetadataHeader(
          extracted.title,
          extracted.description,
          extracted.metadata,
          extracted.structuredData
        );
        const full = header ? `${header}\n\n${extracted.text}` : extracted.text;
        return {
          url: res.url || parsed.toString(),
          title: extracted.title,
          content: full.length > MAX_CHARS ? full.slice(0, MAX_CHARS) + "\n... (truncated)" : full,
          renderedVia: "direct",
        };
      }
    }
  } catch {
    // Fall through to Jina Reader / live-browser-cdp fallback
  }

  // 2. Fallback: Check if URL is already open in Brave/Chrome CDP (works seamlessly for dynamic SPAs & user-open dashboards)
  const liveTabRes = await tryScrapeFromOpenBrowserTab(parsed.toString());
  if (liveTabRes) {
    return {
      ...liveTabRes,
      renderedVia: "live-browser-cdp",
    };
  }

  // 3. Fallback: Jina Reader (renders JS SPAs into clean Markdown)
  try {
    const readerUrl = `https://r.jina.ai/${parsed.toString()}`;
    const res = await fetchWithTimeout(readerUrl, 16_000, {
      Accept: "text/plain, text/markdown",
    });
    if (res.ok) {
      const md = (await res.text()).trim();
      if (md.length > 0) {
        return {
          url: parsed.toString(),
          content: md.length > MAX_CHARS ? md.slice(0, MAX_CHARS) + "\n... (truncated)" : md,
          renderedVia: "jina-reader",
        };
      }
    }
    return {
      url: parsed.toString(),
      error: `Failed to fetch URL (HTTP ${res.status}).`,
    };
  } catch (err) {
    return {
      url: parsed.toString(),
      error: err instanceof Error ? err.message : "Failed to scrape webpage.",
    };
  }
}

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
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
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
      if (!title || !targetUrl.startsWith("http")) continue;
      try {
        if (isBlockedPrivateHost(new URL(targetUrl).hostname)) continue;
      } catch {
        continue;
      }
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
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": apiKey,
      },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
      results?: Array<{ title?: string; url?: string; description?: string }>;
    };
    const rawItems = source === "news" ? data.results ?? [] : data.web?.results ?? [];
    const out: WebSearchResult[] = [];
    for (const item of rawItems) {
      const targetUrl = unwrapSearchRedirectUrl(String(item.url ?? "").trim());
      const title = stripHtmlTags(String(item.title ?? ""));
      const snippet = stripHtmlTags(String(item.description ?? "")).slice(0, 420);
      if (!title || !targetUrl.startsWith("http")) continue;
      try {
        if (isBlockedPrivateHost(new URL(targetUrl).hostname)) continue;
      } catch {
        continue;
      }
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

export interface ReverseImageMatch {
  title: string;
  url: string;
  domain: string;
  sourceEngine: "google_lens" | "tineye";
  snippet?: string;
  thumbnail?: string;
  crawlDate?: string;
}

export interface ReverseImageSearchInput {
  imageUrl?: string;
  localImagePath?: string;
  imageDataUrl?: string;
  maxResults?: number;
}

export interface ReverseImageSearchResult {
  ok: boolean;
  enginesUsed: Array<"google_lens" | "tineye">;
  matches: ReverseImageMatch[];
  knowledgeSummary?: string;
  needsApiKey?: boolean;
  message?: string;
  error?: string;
}

function decodeImageDataUrl(dataUrl: string): { buffer: Buffer; mime: string; ext: string } | null {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl.trim());
  if (!m) return null;
  const mime = m[1].toLowerCase();
  const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
  try {
    const buffer = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
    if (buffer.length === 0 || buffer.length > 20 * 1024 * 1024) return null;
    return { buffer, mime, ext };
  } catch {
    return null;
  }
}

async function searchGoogleLensViaSerpApi(
  imageUrl: string,
  apiKey: string,
  limit: number
): Promise<{ matches: ReverseImageMatch[]; knowledgeSummary?: string }> {
  const endpoint = `https://serpapi.com/search.json?engine=google_lens&url=${encodeURIComponent(
    imageUrl
  )}&api_key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return { matches: [] };
    const data = (await res.json()) as {
      knowledge_graph?: Array<{ title?: string; subtitle?: string }>;
      visual_matches?: Array<{
        title?: string;
        link?: string;
        source?: string;
        thumbnail?: string;
        price?: { value?: string };
      }>;
      exact_matches?: Array<{
        title?: string;
        link?: string;
        source?: string;
        thumbnail?: string;
      }>;
    };

    const kgParts = (data.knowledge_graph ?? [])
      .map((k) => [k.title, k.subtitle].filter(Boolean).join(" — "))
      .filter(Boolean)
      .slice(0, 3);
    const knowledgeSummary = kgParts.length > 0 ? kgParts.join(" | ") : undefined;

    const combined = [...(data.exact_matches ?? []), ...(data.visual_matches ?? [])];
    const matches: ReverseImageMatch[] = [];
    const seen = new Set<string>();
    for (const item of combined) {
      const link = unwrapSearchRedirectUrl(String(item.link ?? "").trim());
      if (!link.startsWith("http")) continue;
      let domain = "";
      try {
        const u = new URL(link);
        if (isBlockedPrivateHost(u.hostname)) continue;
        domain = u.hostname.replace(/^www\./i, "").toLowerCase();
      } catch {
        continue;
      }
      const canon = canonicalizeSearchUrl(link);
      if (seen.has(canon)) continue;
      seen.add(canon);
      matches.push({
        title: String(item.title ?? domain).trim().slice(0, 180),
        url: link,
        domain,
        sourceEngine: "google_lens",
        snippet: item.source ? `Source: ${item.source}` : undefined,
        thumbnail: typeof item.thumbnail === "string" ? item.thumbnail : undefined,
      });
      if (matches.length >= limit) break;
    }
    return { matches, knowledgeSummary };
  } catch {
    return { matches: [] };
  } finally {
    clearTimeout(timer);
  }
}

async function searchTinEyeApi(
  input: { imageUrl?: string; imageBuffer?: Buffer; fileName?: string; mime?: string },
  apiKey: string,
  limit: number
): Promise<ReverseImageMatch[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  try {
    let res: Response;
    if (input.imageBuffer) {
      const form = new FormData();
      const bytes = new Uint8Array(input.imageBuffer);
      const blob = new Blob([bytes], { type: input.mime || "image/jpeg" });
      form.append("image_upload", blob, input.fileName || "query.jpg");
      form.append("limit", String(limit));
      res = await fetch("https://api.tineye.com/rest/search/", {
        method: "POST",
        signal: controller.signal,
        cache: "no-store",
        headers: {
          "x-api-key": apiKey,
          Accept: "application/json",
        },
        body: form,
      });
    } else if (input.imageUrl) {
      const url = `https://api.tineye.com/rest/search/?image_url=${encodeURIComponent(
        input.imageUrl
      )}&limit=${limit}`;
      res = await fetch(url, {
        method: "GET",
        signal: controller.signal,
        cache: "no-store",
        headers: {
          "x-api-key": apiKey,
          Accept: "application/json",
        },
      });
    } else {
      return [];
    }

    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: {
        matches?: Array<{
          domain?: string;
          image_url?: string;
          backlinks?: Array<{
            backlink?: string;
            url?: string;
            image_name?: string;
            crawl_date?: string;
          }>;
        }>;
      };
    };

    const matches: ReverseImageMatch[] = [];
    const seen = new Set<string>();
    for (const m of data.results?.matches ?? []) {
      const bl = (m.backlinks ?? [])[0];
      const targetUrl = String(bl?.backlink || bl?.url || m.image_url || "").trim();
      if (!targetUrl.startsWith("http")) continue;
      let domain = String(m.domain ?? "").toLowerCase();
      try {
        const u = new URL(targetUrl);
        if (isBlockedPrivateHost(u.hostname)) continue;
        if (!domain) domain = u.hostname.replace(/^www\./i, "").toLowerCase();
      } catch {
        continue;
      }
      const canon = canonicalizeSearchUrl(targetUrl);
      if (seen.has(canon)) continue;
      seen.add(canon);
      matches.push({
        title: bl?.image_name ? `${domain} — ${bl.image_name}` : domain,
        url: targetUrl,
        domain,
        sourceEngine: "tineye",
        crawlDate: bl?.crawl_date,
      });
      if (matches.length >= limit) break;
    }
    return matches;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Official Public Reverse Image Search via SerpAPI Google Lens and/or TinEye API.
 * Finds public web origins, articles, products, landmarks, and exact/cropped copies of an image.
 */
export async function reverseImageSearch(
  input: ReverseImageSearchInput
): Promise<ReverseImageSearchResult> {
  const limit = Math.min(Math.max(input.maxResults ?? 10, 1), 20);
  const serpKey = getSearchApiKey("serpapi");
  const tinEyeKey = getSearchApiKey("tineye");

  if (!serpKey && !tinEyeKey) {
    return {
      ok: false,
      needsApiKey: true,
      enginesUsed: [],
      matches: [],
      message:
        "No official Reverse Image Search API key is configured yet. Add a free-tier SerpAPI key (Google Lens) or TinEye API key in Settings -> Agent -> Search & Visual APIs (or set SERPAPI_API_KEY / TINEYE_API_KEY). Meanwhile, use `inspect_image` + `web_search` on visible text, landmarks, or logos.",
    };
  }

  let cleanUrl = (input.imageUrl ?? "").trim();
  if (cleanUrl) {
    try {
      const parsed = new URL(cleanUrl);
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        isBlockedPrivateHost(parsed.hostname)
      ) {
        return {
          ok: false,
          enginesUsed: [],
          matches: [],
          error: "Invalid or blocked imageUrl. Provide a public http(s):// image URL.",
        };
      }
      cleanUrl = parsed.toString();
    } catch {
      return {
        ok: false,
        enginesUsed: [],
        matches: [],
        error: "Invalid imageUrl format.",
      };
    }
  }

  let imageBuffer: Buffer | undefined;
  let mime = "image/jpeg";
  let fileName = "query.jpg";

  if (input.imageDataUrl) {
    const decoded = decodeImageDataUrl(input.imageDataUrl);
    if (decoded) {
      imageBuffer = decoded.buffer;
      mime = decoded.mime;
      fileName = `attachment.${decoded.ext}`;
    }
  } else if (input.localImagePath && fs.existsSync(input.localImagePath)) {
    const stat = fs.statSync(input.localImagePath);
    if (stat.isFile() && stat.size > 0 && stat.size <= 20 * 1024 * 1024) {
      imageBuffer = fs.readFileSync(input.localImagePath);
      fileName = path.basename(input.localImagePath);
      const ext = path.extname(fileName).toLowerCase();
      mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    }
  }

  if (!cleanUrl && !imageBuffer) {
    return {
      ok: false,
      enginesUsed: [],
      matches: [],
      error: "Provide a public `image_url`, an uploaded chat image, or an existing `local_path`.",
    };
  }

  const enginesUsed: Array<"google_lens" | "tineye"> = [];
  const tasks: Array<Promise<{ matches: ReverseImageMatch[]; knowledgeSummary?: string }>> = [];

  if (serpKey && cleanUrl) {
    enginesUsed.push("google_lens");
    tasks.push(searchGoogleLensViaSerpApi(cleanUrl, serpKey, limit));
  }
  if (tinEyeKey && (imageBuffer || cleanUrl)) {
    enginesUsed.push("tineye");
    tasks.push(
      searchTinEyeApi({ imageUrl: cleanUrl || undefined, imageBuffer, fileName, mime }, tinEyeKey, limit).then(
        (matches) => ({ matches })
      )
    );
  }

  if (tasks.length === 0) {
    return {
      ok: false,
      enginesUsed: [],
      matches: [],
      message:
        "Google Lens via SerpAPI requires a public `http(s)://` image URL (local/uploaded binary images require a TinEye API key). Add `TINEYE_API_KEY` in Settings for direct local image uploads, provide a public image URL, or analyze visible clues with `inspect_image` + `web_search`.",
    };
  }

  const settled = await Promise.allSettled(tasks);
  const merged: ReverseImageMatch[] = [];
  const seen = new Set<string>();
  let knowledgeSummary: string | undefined;

  for (const res of settled) {
    if (res.status !== "fulfilled") continue;
    if (!knowledgeSummary && res.value.knowledgeSummary) {
      knowledgeSummary = res.value.knowledgeSummary;
    }
    for (const m of res.value.matches) {
      const canon = canonicalizeSearchUrl(m.url);
      if (seen.has(canon)) continue;
      seen.add(canon);
      merged.push(m);
      if (merged.length >= limit) break;
    }
  }

  return {
    ok: true,
    enginesUsed,
    matches: merged.slice(0, limit),
    ...(knowledgeSummary ? { knowledgeSummary } : {}),
    ...(merged.length === 0
      ? { message: "No public web matches found for this image." }
      : {}),
  };
}
