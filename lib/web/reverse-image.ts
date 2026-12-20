import "server-only";
import fs from "fs";
import path from "path";
import { getSearchApiKey } from "@/lib/search-keys";
import type {
  ReverseImageMatch,
  ReverseImageSearchInput,
  ReverseImageSearchResult,
} from "./types";
import { isBlockedPrivateHost } from "./net";
import { canonicalizeSearchUrl, unwrapSearchRedirectUrl } from "./redirects";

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
      visual_matches?: Array<{ title?: string; link?: string; source?: string; thumbnail?: string }>;
      exact_matches?: Array<{ title?: string; link?: string; source?: string; thumbnail?: string }>;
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

function parseTinEyeMatches(rawMatches: unknown, limit: number): ReverseImageMatch[] {
  if (!Array.isArray(rawMatches)) return [];
  const matches: ReverseImageMatch[] = [];
  const seen = new Set<string>();
  for (const m of rawMatches as Array<{
    domain?: string;
    image_url?: string;
    backlinks?: Array<{ backlink?: string; url?: string; image_name?: string; crawl_date?: string }>;
  }>) {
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
      const blob = new Blob([new Uint8Array(input.imageBuffer)], { type: input.mime || "image/jpeg" });
      form.append("image_upload", blob, input.fileName || "query.jpg");
      form.append("limit", String(limit));
      res = await fetch("https://api.tineye.com/rest/search/", {
        method: "POST",
        signal: controller.signal,
        cache: "no-store",
        headers: { "x-api-key": apiKey, Accept: "application/json" },
        body: form,
      });
    } else if (input.imageUrl) {
      const url = `https://api.tineye.com/rest/search/?image_url=${encodeURIComponent(input.imageUrl)}&limit=${limit}`;
      res = await fetch(url, {
        method: "GET",
        signal: controller.signal,
        cache: "no-store",
        headers: { "x-api-key": apiKey, Accept: "application/json" },
      });
    } else {
      return [];
    }

    if (!res.ok) return [];
    const data = (await res.json()) as { results?: { matches?: unknown } };
    return parseTinEyeMatches(data.results?.matches, limit);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function resolveReverseImageSource(input: ReverseImageSearchInput): {
  cleanUrl: string;
  imageBuffer?: Buffer;
  mime: string;
  fileName: string;
  error?: string;
} {
  let cleanUrl = (input.imageUrl ?? "").trim();
  if (cleanUrl) {
    try {
      const parsed = new URL(cleanUrl);
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        isBlockedPrivateHost(parsed.hostname)
      ) {
        return { cleanUrl: "", mime: "image/jpeg", fileName: "query.jpg", error: "Invalid or blocked imageUrl. Provide a public http(s):// image URL." };
      }
      cleanUrl = parsed.toString();
    } catch {
      return { cleanUrl: "", mime: "image/jpeg", fileName: "query.jpg", error: "Invalid imageUrl format." };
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

  return { cleanUrl, imageBuffer, mime, fileName };
}

function mergeReverseImageResults(
  settled: Array<PromiseSettledResult<{ matches: ReverseImageMatch[]; knowledgeSummary?: string }>>,
  limit: number
): { matches: ReverseImageMatch[]; knowledgeSummary?: string } {
  const merged: ReverseImageMatch[] = [];
  const seen = new Set<string>();
  let knowledgeSummary: string | undefined;

  for (const res of settled) {
    if (res.status !== "fulfilled") continue;
    if (!knowledgeSummary && res.value.knowledgeSummary) knowledgeSummary = res.value.knowledgeSummary;
    for (const m of res.value.matches) {
      const canon = canonicalizeSearchUrl(m.url);
      if (seen.has(canon)) continue;
      seen.add(canon);
      merged.push(m);
      if (merged.length >= limit) break;
    }
  }
  return { matches: merged.slice(0, limit), knowledgeSummary };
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

  const src = resolveReverseImageSource(input);
  if (src.error) return { ok: false, enginesUsed: [], matches: [], error: src.error };
  if (!src.cleanUrl && !src.imageBuffer) {
    return {
      ok: false,
      enginesUsed: [],
      matches: [],
      error: "Provide a public `image_url`, an uploaded chat image, or an existing `local_path`.",
    };
  }

  const enginesUsed: Array<"google_lens" | "tineye"> = [];
  const tasks: Array<Promise<{ matches: ReverseImageMatch[]; knowledgeSummary?: string }>> = [];

  if (serpKey && src.cleanUrl) {
    enginesUsed.push("google_lens");
    tasks.push(searchGoogleLensViaSerpApi(src.cleanUrl, serpKey, limit));
  }
  if (tinEyeKey && (src.imageBuffer || src.cleanUrl)) {
    enginesUsed.push("tineye");
    tasks.push(
      searchTinEyeApi(
        { imageUrl: src.cleanUrl || undefined, imageBuffer: src.imageBuffer, fileName: src.fileName, mime: src.mime },
        tinEyeKey,
        limit
      ).then((matches) => ({ matches }))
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

  const { matches, knowledgeSummary } = mergeReverseImageResults(await Promise.allSettled(tasks), limit);
  return {
    ok: true,
    enginesUsed,
    matches,
    ...(knowledgeSummary ? { knowledgeSummary } : {}),
    ...(matches.length === 0 ? { message: "No public web matches found for this image." } : {}),
  };
}
