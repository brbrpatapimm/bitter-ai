import "server-only";
import type { WebSearchResult } from "./types";
import { decodeHtmlEntities, extractXmlTag, fetchWithTimeout, stripHtmlTags } from "./net";
import { fuseVaneSearchResults, isResultSetRelevant } from "./relevance";
import { searchPrimaryWebEngines } from "./engines-primary";
import { searchDuckDuckGoHtml } from "./engines-fallback";

function reconstructOpenAlexAbstract(index: Record<string, number[]> | undefined): string {
  if (!index || typeof index !== "object") return "";
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (pos < 60) pairs.push([pos, word]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map((p) => p[1]).join(" ");
}

function parseOpenAlexWorks(rawWorks: unknown): WebSearchResult[] {
  if (!Array.isArray(rawWorks)) return [];
  const out: WebSearchResult[] = [];
  for (const work of rawWorks as Array<{
    title?: string;
    doi?: string;
    publication_year?: number;
    cited_by_count?: number;
    primary_location?: { landing_page_url?: string };
    abstract_inverted_index?: Record<string, number[]>;
  }>) {
    const target = work.primary_location?.landing_page_url || work.doi || "";
    if (!work.title || !target.startsWith("http")) continue;
    const abstractText = reconstructOpenAlexAbstract(work.abstract_inverted_index);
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
  return out;
}

function parseArxivFeed(xml: string, maxItems: number): WebSearchResult[] {
  if (!xml) return [];
  const out: WebSearchResult[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
    if (out.length >= maxItems) break;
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
  return out;
}

/**
 * Vane Academic Source: parallel official OpenAlex (250M+ scholarly works) + arXiv Atom API.
 * 100% free, zero API key, zero HTML scraping fragility.
 */
export async function searchAcademicPapers(query: string, limit: number): Promise<WebSearchResult[]> {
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
  if (openAlexRes.status === "fulfilled") {
    out.push(...parseOpenAlexWorks(openAlexRes.value?.results));
  }
  if (arxivRes.status === "fulfilled" && typeof arxivRes.value === "string") {
    out.push(...parseArxivFeed(arxivRes.value, limit * 2 - out.length));
  }
  return fuseVaneSearchResults([out], limit);
}

function parseStackOverflowItems(rawItems: unknown): WebSearchResult[] {
  if (!Array.isArray(rawItems)) return [];
  const seItems: WebSearchResult[] = [];
  for (const item of rawItems as Array<{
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
  return seItems;
}

function parseHackerNewsHits(rawHits: unknown): WebSearchResult[] {
  if (!Array.isArray(rawHits)) return [];
  const hnItems: WebSearchResult[] = [];
  for (const hit of rawHits as Array<{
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
  return hnItems;
}

/**
 * Vane Discussions Source: parallel StackExchange (StackOverflow) + HackerNews Algolia API.
 */
export async function searchDiscussions(query: string, limit: number): Promise<WebSearchResult[]> {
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
  if (seRes.status === "fulfilled") {
    const seItems = parseStackOverflowItems(seRes.value?.items);
    if (seItems.length > 0) batches.push(seItems);
  }
  if (hnRes.status === "fulfilled") {
    const hnItems = parseHackerNewsHits(hnRes.value?.hits);
    if (hnItems.length > 0) batches.push(hnItems);
  }
  return fuseVaneSearchResults(batches, limit);
}

/**
 * Official Public Reddit Search API (JSON, zero API key): returns real threads,
 * subreddit names, upvotes, comment counts, and direct reddit.com URLs.
 */
export async function searchRedditPublic(query: string, limit: number): Promise<WebSearchResult[]> {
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
      const body = (d.selftext || "").replace(/\s+/g, " ").trim().slice(0, 220);
      const meta = `${d.subreddit_name_prefixed || "r/reddit"} · u/${d.author || "user"} · ${d.score ?? 0} upvotes · ${d.num_comments ?? 0} comments`;
      out.push({
        title: decodeHtmlEntities(d.title),
        url: `https://www.reddit.com${d.permalink}`,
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
export async function searchBlueskyPublic(query: string, limit: number): Promise<WebSearchResult[]> {
  try {
    const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(query)}&limit=${Math.min(limit, 8)}`;
    const res = await fetchWithTimeout(url, 6_500, { Accept: "application/json" });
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
export async function searchSocialPlatforms(query: string, limit: number): Promise<WebSearchResult[]> {
  const perSource = Math.min(limit, 6);
  const videoVisualQuery = `${query} (site:youtube.com OR site:tiktok.com OR site:instagram.com)`;
  const microblogProfileQuery = `${query} (site:x.com OR site:facebook.com OR site:threads.net OR site:linkedin.com)`;

  const settled = await Promise.allSettled([
    searchRedditPublic(query, perSource),
    searchBlueskyPublic(query, perSource),
    searchPrimaryWebEngines(videoVisualQuery, perSource),
    searchPrimaryWebEngines(microblogProfileQuery, perSource),
    searchDuckDuckGoHtml(videoVisualQuery, Math.min(perSource, 5)),
    searchDuckDuckGoHtml(microblogProfileQuery, Math.min(perSource, 5)),
  ]);

  const batches: WebSearchResult[][] = [];
  for (const res of settled) {
    if (res.status === "fulfilled" && isResultSetRelevant(query, res.value)) {
      batches.push(res.value);
    }
  }
  return fuseVaneSearchResults(batches, limit);
}
