import "server-only";
import type { WebSearchResult } from "./types";
import { canonicalizeSearchUrl } from "./redirects";

const QUERY_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "what", "how", "why",
  "when", "where", "who", "are", "was", "were", "can", "will", "about", "into",
  "dan", "yang", "untuk", "dari", "dengan", "adalah", "cara", "apa", "itu", "ini",
  // High-frequency generic web/tech words that cause unrelated Wikipedia/blog false positives
  "app", "apps", "server", "code", "best", "practice", "practices", "guide",
  "tutorial", "new", "latest", "2024", "2025", "2026", "use", "using", "system",
  "web", "file", "files", "data", "tool", "tools", "vs", "comparison",
]);

function extractMeaningfulTokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((tok) => tok.length >= 2 && !QUERY_STOP_WORDS.has(tok));
}

function isSingleResultRelevant(
  r: WebSearchResult,
  tokens: string[],
  phrase: string,
  quotedPhrases: string[][]
): boolean {
  const titleUrl = `${r.title} ${r.url}`.toLowerCase();
  const haystack = `${r.title} ${r.url} ${r.snippet}`.toLowerCase();

  if (quotedPhrases.length > 0) {
    return quotedPhrases.some((qToks) => qToks.every((tok) => haystack.includes(tok)));
  }

  const matchedTokens = tokens.filter((tok) => haystack.includes(tok));
  if (tokens.length === 1) {
    return matchedTokens.length === 1;
  }

  const titleMatchedTokens = tokens.filter((tok) => titleUrl.includes(tok));
  const strongSingleInTitle = titleMatchedTokens.some((t) => t.length >= 5);
  return matchedTokens.length >= 2 || (Boolean(phrase) && haystack.includes(phrase)) || strongSingleInTitle;
}

/**
 * Verifies that returned results actually relate to the query tokens, preventing
 * bot-poisoned decoy results (e.g., Bing honeypot feeds) from leaking to the LLM.
 */
export function isResultSetRelevant(query: string, results: WebSearchResult[]): boolean {
  if (results.length === 0) return false;
  const tokens = Array.from(new Set(extractMeaningfulTokens(query)));
  if (tokens.length === 0) return true;

  const quotedPhrases = [...query.matchAll(/["“”]([^"“”]{2,60})["“”]/g)]
    .map((m) => extractMeaningfulTokens(m[1] || ""))
    .filter((toks) => toks.length >= 2);

  const phrase = tokens.join(" ");
  let relevantCount = 0;

  for (const r of results) {
    if (isSingleResultRelevant(r, tokens, phrase, quotedPhrases)) {
      relevantCount++;
    }
  }

  return relevantCount >= Math.max(1, Math.ceil(results.length * 0.35));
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
        existing.rrfScore += rankContribution + 0.012;
        existing.engineCount += 1;
        if ((item.snippet?.length || 0) > (existing.item.snippet?.length || 0)) {
          existing.item = { ...existing.item, snippet: item.snippet };
        }
      } else {
        byCanon.set(canon, { item, rrfScore: rankContribution, engineCount: 1 });
      }
    }
  }

  return Array.from(byCanon.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, limit)
    .map((entry) => entry.item);
}
