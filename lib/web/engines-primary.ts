import "server-only";
import { getFreeLlmApiKey, getFreeLlmBaseUrl } from "@/lib/llm";
import type { WebSearchResult } from "./types";
import { isAllowedPublicHttpUrl } from "./net";
import { unwrapSearchRedirectUrl } from "./redirects";
import { fuseVaneSearchResults } from "./relevance";

interface McpRpcEnvelope {
  result?: {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };
}

function extractMcpTextPayload(rawBody: string): string | null {
  let rpcText = rawBody.trim();
  if (!rpcText.startsWith("{")) {
    const dataLines = rawBody
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.startsWith("{"));
    rpcText = dataLines[dataLines.length - 1] || "";
  }
  if (!rpcText) return null;
  const rpc = JSON.parse(rpcText) as McpRpcEnvelope;
  if (rpc.result?.isError) return null;
  return rpc.result?.content?.find((c) => typeof c.text === "string")?.text ?? null;
}

function parseFreeLlmMcpResults(textPart: string, limit: number): WebSearchResult[] {
  const payload = JSON.parse(textPart) as {
    results?: Array<{ title?: string; url?: string; snippet?: string; content?: string }>;
    engine?: string;
  };
  if (!Array.isArray(payload.results)) return [];

  const out: WebSearchResult[] = [];
  for (const item of payload.results) {
    if (out.length >= limit) break;
    const url = unwrapSearchRedirectUrl((item.url || "").trim());
    if (!url.startsWith("http") || out.some((r) => r.url === url)) continue;
    const title = (item.title || url).trim();
    const rawSnippet = (item.snippet || item.content || "").replace(/\s+/g, " ").trim();
    out.push({
      title,
      url,
      snippet: rawSnippet.slice(0, 600),
      source: payload.engine || "freellmapi-search",
    });
  }
  return out;
}

/**
 * Primary search engine: FreeLLMAPI's built-in Parallel Search MCP tool (`http://localhost:3001/mcp`).
 * Returns high-precision, unpoisoned web results with rich excerpts.
 */
export async function searchViaFreeLlmMcp(query: string, limit: number): Promise<WebSearchResult[]> {
  let mcpUrl: string;
  try {
    mcpUrl = `${new URL(getFreeLlmBaseUrl()).origin}/mcp`;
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
        params: { name: "web_search", arguments: { query, max_results: limit } },
      }),
    });
    if (!res.ok) return [];
    const rpc = (await res.json()) as McpRpcEnvelope;
    if (rpc.result?.isError) return [];
    const textPart = rpc.result?.content?.find((c) => typeof c.text === "string")?.text;
    return textPart ? parseFreeLlmMcpResults(textPart, limit) : [];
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
export async function searchParallelMcpDirect(query: string, limit: number): Promise<WebSearchResult[]> {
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
          arguments: { objective: query, search_queries: [query] },
        },
      }),
    });
    if (!res.ok) return [];
    const textPart = extractMcpTextPayload(await res.text());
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
      if (!isAllowedPublicHttpUrl(url) || out.some((r) => r.url === url)) continue;
      const rawSnippet = (
        Array.isArray(item.excerpts) && item.excerpts.length > 0
          ? item.excerpts.filter((e) => typeof e === "string").join(" … ")
          : item.snippet || item.content || ""
      )
        .replace(/\s+/g, " ")
        .trim();
      out.push({
        title: (item.title || url).trim(),
        url,
        snippet: rawSnippet.slice(0, 600),
        source: "parallel-search",
      });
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
export async function searchKeenablePublic(query: string, limit: number): Promise<WebSearchResult[]> {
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
      results?: Array<{ title?: string; url?: string; snippet?: string; description?: string }>;
    };
    if (!Array.isArray(payload.results)) return [];

    const out: WebSearchResult[] = [];
    for (const item of payload.results) {
      if (out.length >= limit) break;
      const url = unwrapSearchRedirectUrl((item.url || "").trim());
      if (!isAllowedPublicHttpUrl(url) || out.some((r) => r.url === url)) continue;
      const rawSnippet = (item.snippet || item.description || "").replace(/\s+/g, " ").trim();
      out.push({
        title: (item.title || url).trim(),
        url,
        snippet: rawSnippet.slice(0, 500),
        source: "keenable",
      });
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
export async function searchPrimaryWebEngines(query: string, limit: number): Promise<WebSearchResult[]> {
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
