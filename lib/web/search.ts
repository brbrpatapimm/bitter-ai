import "server-only";
import type { VaneSearchSource, WebSearchResult } from "./types";
import { fuseVaneSearchResults, isResultSetRelevant } from "./relevance";
import { searchPrimaryWebEngines } from "./engines-primary";
import {
  searchDuckDuckGoHtml,
  searchGoogleNewsRss,
  searchHackerNewsAndGitHub,
  searchSearxng,
  searchWikipedia,
} from "./engines-fallback";
import {
  searchAcademicPapers,
  searchDiscussions,
  searchRedditPublic,
  searchSocialPlatforms,
} from "./engines-social";
import { searchBraveApi, searchTavilyApi } from "./engines-api";

function pushFulfilled(
  batches: WebSearchResult[][],
  res: PromiseSettledResult<WebSearchResult[]>,
  relevantQuery?: string
): void {
  if (res.status !== "fulfilled" || res.value.length === 0) return;
  if (!relevantQuery || isResultSetRelevant(relevantQuery, res.value)) {
    batches.push(res.value);
  }
}

async function runConfiguredApiSearches(
  cleanQuery: string,
  limit: number,
  source: VaneSearchSource,
  batches: WebSearchResult[][]
): Promise<void> {
  const [searxRes, tavilyRes, braveRes] = await Promise.allSettled([
    searchSearxng(cleanQuery, limit, source),
    searchTavilyApi(cleanQuery, limit, source),
    searchBraveApi(cleanQuery, limit, source),
  ]);
  pushFulfilled(batches, tavilyRes, cleanQuery);
  pushFulfilled(batches, braveRes, cleanQuery);
  pushFulfilled(batches, searxRes, cleanQuery);
}

async function runSourceTargetedSearch(
  cleanQuery: string,
  limit: number,
  source: VaneSearchSource,
  batches: WebSearchResult[][]
): Promise<WebSearchResult[] | null> {
  if (source === "academic") {
    const [acadRes, ddgRes] = await Promise.allSettled([
      searchAcademicPapers(cleanQuery, limit),
      searchDuckDuckGoHtml(`${cleanQuery} paper research`, Math.min(limit, 5)),
    ]);
    pushFulfilled(batches, acadRes);
    pushFulfilled(batches, ddgRes, cleanQuery);
  } else if (source === "discussions") {
    const [discRes, redditRes, ddgRes] = await Promise.allSettled([
      searchDiscussions(cleanQuery, limit),
      searchRedditPublic(cleanQuery, Math.min(limit, 5)),
      searchDuckDuckGoHtml(`${cleanQuery} discussion review forum`, Math.min(limit, 5)),
    ]);
    pushFulfilled(batches, discRes);
    pushFulfilled(batches, redditRes, cleanQuery);
    pushFulfilled(batches, ddgRes, cleanQuery);
  } else if (source === "social") {
    const [socialRes, primaryRes] = await Promise.allSettled([
      searchSocialPlatforms(cleanQuery, limit),
      searchPrimaryWebEngines(cleanQuery, Math.min(limit, 6)),
    ]);
    pushFulfilled(batches, socialRes);
    pushFulfilled(batches, primaryRes, cleanQuery);
  } else if (source === "code") {
    const [devRes, discRes, primaryRes] = await Promise.allSettled([
      searchHackerNewsAndGitHub(cleanQuery, limit),
      searchDiscussions(cleanQuery, Math.min(limit, 5)),
      searchPrimaryWebEngines(cleanQuery, Math.min(limit, 6)),
    ]);
    pushFulfilled(batches, devRes);
    pushFulfilled(batches, discRes);
    pushFulfilled(batches, primaryRes, cleanQuery);
  } else if (source === "news") {
    const [gnewsRes, ddgRes, primaryRes] = await Promise.allSettled([
      searchGoogleNewsRss(cleanQuery, limit),
      searchDuckDuckGoHtml(`${cleanQuery} news`, Math.min(limit, 6)),
      searchPrimaryWebEngines(cleanQuery, Math.min(limit, 6)),
    ]);
    pushFulfilled(batches, gnewsRes, cleanQuery);
    pushFulfilled(batches, primaryRes, cleanQuery);
    pushFulfilled(batches, ddgRes, cleanQuery);
  } else {
    return null;
  }

  const fused = fuseVaneSearchResults(batches, limit);
  return fused.length > 0 ? fused : null;
}

const ACADEMIC_QUERY_RE =
  /\b(paper|arxiv|journal|study|research paper|citation|ieee|acm|scientific|algorithm|neural|theorem)\b/i;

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

  await runConfiguredApiSearches(cleanQuery, limit, source, batches);

  const targeted = await runSourceTargetedSearch(cleanQuery, limit, source, batches);
  if (targeted) {
    return { query: cleanQuery, results: targeted };
  }

  // Primary Web / All: FreeLLMAPI MCP Search + direct keyless Parallel & Keenable web search
  try {
    const primary = await searchPrimaryWebEngines(cleanQuery, limit);
    if (primary.length > 0 && isResultSetRelevant(cleanQuery, primary)) {
      batches.push(primary);
      if (source === "web" || batches.length >= 2 || primary.length >= Math.min(limit, 5)) {
        return { query: cleanQuery, results: fuseVaneSearchResults(batches, limit) };
      }
    }
  } catch {
    // Fall through
  }

  // Fallback Vane Metasearch
  const [ddgRes, gnewsRes, wikiRes, devRes, extraRes] = await Promise.allSettled([
    searchDuckDuckGoHtml(cleanQuery, limit),
    searchGoogleNewsRss(cleanQuery, Math.min(limit, 5)),
    searchWikipedia(cleanQuery, Math.min(limit, 4)),
    searchHackerNewsAndGitHub(cleanQuery, Math.min(limit, 4)),
    ACADEMIC_QUERY_RE.test(cleanQuery)
      ? searchAcademicPapers(cleanQuery, Math.min(limit, 4))
      : Promise.resolve([] as WebSearchResult[]),
  ]);

  pushFulfilled(batches, ddgRes, cleanQuery);
  pushFulfilled(batches, devRes, cleanQuery);
  pushFulfilled(batches, extraRes);
  pushFulfilled(batches, gnewsRes, cleanQuery);
  pushFulfilled(batches, wikiRes, cleanQuery);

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
