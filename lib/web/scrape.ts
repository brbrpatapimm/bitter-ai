import "server-only";
import path from "path";
import { extractDocumentFromBuffer } from "@/lib/doc-extract";
import { fetchPublicWithSafeRedirects, fetchWithTimeout, isBlockedPrivateHost } from "./net";
import { formatScrapeMetadataHeader, htmlToCleanText } from "./html-extract";
import { tryExtractSocialPublicContent, tryScrapeFromOpenBrowserTab } from "./scrape-social";

export interface ScrapeWebUrlResult {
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
}

const MAX_SCRAPE_CHARS = 18_000;

function parseAndValidateScrapeUrl(rawUrl: string): { parsed?: URL; error?: string } {
  let targetUrl = rawUrl.trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `https://${targetUrl}`;
  }
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { error: "Only http:// and https:// URLs are allowed." };
    }
    if (isBlockedPrivateHost(parsed.hostname)) {
      return { error: "Blocked private, loopback, or internal network URL for security." };
    }
    return { parsed };
  } catch {
    return { error: "Invalid URL." };
  }
}

async function tryExtractRemotePdf(
  res: Response,
  finalUrl: string,
  contentType: string
): Promise<ScrapeWebUrlResult | null> {
  const contentLen = Number(res.headers.get("content-length") || "0");
  if (contentLen > 12_000_000) {
    return {
      url: finalUrl,
      error: `Remote PDF is too large (${Math.round(contentLen / 1_048_576)} MB; max 12 MB).`,
    };
  }
  const pdfBuf = Buffer.from(await res.arrayBuffer());
  if (pdfBuf.length > 12_000_000) {
    return { url: finalUrl, error: "Remote PDF exceeds 12 MB extraction limit." };
  }
  const isPdfMagic = pdfBuf.subarray(0, 5).toString("ascii").startsWith("%PDF");
  if (!contentType.includes("application/pdf") && !isPdfMagic) {
    return null;
  }

  const pdfFileName =
    decodeURIComponent(path.basename(new URL(finalUrl).pathname || "document.pdf")) ||
    "document.pdf";
  const extractedPdf = extractDocumentFromBuffer(
    pdfFileName.toLowerCase().endsWith(".pdf") ? pdfFileName : `${pdfFileName}.pdf`,
    pdfBuf
  );
  const pdfText = (extractedPdf || "").trim();
  if (!pdfText) {
    return { url: finalUrl, title: pdfFileName, error: "Remote PDF contained no extractable text." };
  }
  return {
    url: finalUrl,
    title: pdfFileName,
    content: pdfText.length > MAX_SCRAPE_CHARS ? `${pdfText.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : pdfText,
    renderedVia: "pdf-extract",
  };
}

function formatDirectHtmlResponse(
  rawBody: string,
  baseUrl: string,
  mode: "markdown" | "links" | "raw" | "structured"
): ScrapeWebUrlResult | null {
  const extracted = htmlToCleanText(rawBody);
  if (mode === "links") {
    const resolvedLinks = extracted.links.map((l) => {
      try {
        return { text: l.text, href: new URL(l.href, baseUrl).toString() };
      } catch {
        return l;
      }
    });
    return { url: baseUrl, title: extracted.title, links: resolvedLinks, renderedVia: "direct" };
  }

  if (
    mode === "structured" &&
    (extracted.text.length >= 160 || extracted.structuredData.length > 0 || extracted.tables.length > 0)
  ) {
    return {
      url: baseUrl,
      title: extracted.title,
      metadata: extracted.metadata,
      structuredData: extracted.structuredData,
      headings: extracted.headings,
      tables: extracted.tables,
      content: extracted.text.slice(0, MAX_SCRAPE_CHARS),
      links: extracted.links.slice(0, 25),
      renderedVia: "direct",
    };
  }

  const isJsShell = /enable javascript|please enable cookies|__next_error__|loading\.\.\./i.test(
    extracted.text.slice(0, 300)
  );
  const hasGoodContent =
    extracted.text.length >= 280 ||
    extracted.structuredData.length > 0 ||
    (Boolean(extracted.title) && extracted.text.length >= 90 && !isJsShell) ||
    (Boolean(extracted.title) && Boolean(extracted.description) && extracted.description.length >= 40);
  if (!hasGoodContent) return null;

  const header = formatScrapeMetadataHeader(
    extracted.title,
    extracted.description,
    extracted.metadata,
    extracted.structuredData
  );
  const full = header ? `${header}\n\n${extracted.text}` : extracted.text;
  return {
    url: baseUrl,
    title: extracted.title,
    content: full.length > MAX_SCRAPE_CHARS ? `${full.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : full,
    renderedVia: "direct",
  };
}

async function tryDirectHttpScrape(
  parsed: URL,
  rawUrl: string,
  mode: "markdown" | "links" | "raw" | "structured"
): Promise<ScrapeWebUrlResult | null> {
  try {
    const { res, finalUrl: resolvedFinalUrl, blockedRedirect } = await fetchPublicWithSafeRedirects(
      parsed.toString(),
      12_000,
      { Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8" }
    );
    if (blockedRedirect) return { url: rawUrl, error: blockedRedirect };
    if (!res.ok) return null;

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const finalUrl = resolvedFinalUrl || parsed.toString();
    const looksLikePdf =
      contentType.includes("application/pdf") || /\.pdf(?:$|\?|#)/i.test(finalUrl);
    if (looksLikePdf) {
      const pdfResult = await tryExtractRemotePdf(res, finalUrl, contentType);
      if (pdfResult) return pdfResult;
    }

    const rawBody = await res.text();
    const baseUrl = res.url || parsed.toString();
    if (mode === "raw" || contentType.includes("application/json") || contentType.startsWith("text/plain")) {
      const clipped =
        rawBody.length > MAX_SCRAPE_CHARS ? `${rawBody.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : rawBody;
      return { url: baseUrl, content: clipped, renderedVia: "direct" };
    }

    return formatDirectHtmlResponse(rawBody, baseUrl, mode);
  } catch {
    return null;
  }
}

export async function scrapeWebUrl(
  rawUrl: string,
  mode: "markdown" | "links" | "raw" | "structured" = "markdown"
): Promise<ScrapeWebUrlResult> {
  const { parsed, error } = parseAndValidateScrapeUrl(rawUrl);
  if (!parsed) {
    return { url: rawUrl, error: error || "Invalid URL." };
  }

  // 0. Official Public Social Media API / oEmbed extraction
  if (mode === "markdown" || mode === "structured") {
    const socialRes = await tryExtractSocialPublicContent(parsed);
    if (socialRes && socialRes.content.length >= 40) {
      return {
        url: socialRes.url,
        title: socialRes.title,
        content: socialRes.content.slice(0, MAX_SCRAPE_CHARS),
        renderedVia: "social-api",
      };
    }
  }

  // 1. Direct HTTP fetch with pre-redirect SSRF validation
  const directRes = await tryDirectHttpScrape(parsed, rawUrl, mode);
  if (directRes) return directRes;

  // 2. Fallback: Check if URL is already open in Brave/Chrome CDP
  const liveTabRes = await tryScrapeFromOpenBrowserTab(parsed.toString());
  if (liveTabRes) {
    return { ...liveTabRes, renderedVia: "live-browser-cdp" };
  }

  // 3. Fallback: Jina Reader (renders JS SPAs into clean Markdown)
  try {
    const res = await fetchWithTimeout(`https://r.jina.ai/${parsed.toString()}`, 16_000, {
      Accept: "text/plain, text/markdown",
    });
    if (res.ok) {
      const md = (await res.text()).trim();
      if (md.length > 0) {
        return {
          url: parsed.toString(),
          content: md.length > MAX_SCRAPE_CHARS ? `${md.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : md,
          renderedVia: "jina-reader",
        };
      }
    }
    return { url: parsed.toString(), error: `Failed to fetch URL (HTTP ${res.status}).` };
  } catch (err) {
    return {
      url: parsed.toString(),
      error: err instanceof Error ? err.message : "Failed to scrape webpage.",
    };
  }
}
