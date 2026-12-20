import "server-only";
import { BROWSER_UA } from "./types";
import { decodeHtmlEntities, isBlockedPrivateHost } from "./net";

function decodeBase64UrlToUtf8(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    return Buffer.from(normalized + pad, "base64").toString("utf8");
  } catch {
    return null;
  }
}

function unwrapBingRedirect(u: URL): string | null {
  const uParam = u.searchParams.get("u") || "";
  const b64 = uParam.startsWith("a1") ? uParam.slice(2) : uParam;
  const decoded = b64 ? decodeBase64UrlToUtf8(b64) : null;
  return decoded && /^https?:\/\//i.test(decoded.trim()) ? decoded.trim() : null;
}

function unwrapGoogleNewsArticle(u: URL): string | null {
  const token = u.pathname.split("/articles/")[1]?.split("?")[0] || "";
  if (!token.startsWith("CBMi") && !token.startsWith("CAIi")) return null;
  const decoded = decodeBase64UrlToUtf8(token);
  const embedded = decoded?.match(/https?:\/\/[^\s\x00-\x1f\x7f-\xff"'<>]+/i)?.[0];
  return embedded && !embedded.includes("news.google.com") ? embedded : null;
}

function tryUnwrapKnownHost(u: URL): string | null {
  const host = u.hostname.toLowerCase();

  if (host.includes("duckduckgo.com") && u.searchParams.has("uddg")) {
    const target = decodeURIComponent(u.searchParams.get("uddg") || "");
    return target.startsWith("http") ? target : null;
  }
  if (host.includes("bing.com") && u.pathname.startsWith("/ck/a")) {
    return unwrapBingRedirect(u);
  }
  if (host.includes("google.") && u.pathname === "/url") {
    const target = u.searchParams.get("q") || u.searchParams.get("url") || "";
    return /^https?:\/\//i.test(target) ? target : null;
  }
  if (host.includes("search.yahoo.com")) {
    const ruMatch = /\/RU=([^/]+)\//i.exec(u.pathname);
    const target = ruMatch?.[1] ? decodeURIComponent(ruMatch[1]) : "";
    return /^https?:\/\//i.test(target) ? target : null;
  }
  if (host === "news.google.com" && u.pathname.includes("/articles/")) {
    return unwrapGoogleNewsArticle(u);
  }

  return null;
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
    const unwrapped = tryUnwrapKnownHost(new URL(normalized));
    if (unwrapped) return unwrapped;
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

const DROP_TRACKING_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "ref",
  "fbclid",
  "gclid",
];

export function canonicalizeSearchUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    for (const p of DROP_TRACKING_PARAMS) {
      u.searchParams.delete(p);
    }
    const pathClean = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.protocol}//${u.hostname.toLowerCase().replace(/^www\./, "")}${pathClean}${u.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}
