import "server-only";
import { BROWSER_UA } from "./types";

export function decodeHtmlEntities(input: string): string {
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

export function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function extractXmlTag(block: string, tag: string): string {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
  if (!match) return "";
  const inner = match[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, "$1");
  return stripHtmlTags(inner);
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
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

const BLOCKED_EXACT_HOSTS = new Set([
  "localhost",
  "0.0.0.0",
  "::1",
  "::",
  "metadata.google.internal",
]);

function isBlockedSpecialHost(host: string): boolean {
  return (
    BLOCKED_EXACT_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}

function isBlockedIpv6Host(host: string): boolean {
  const mapped = extractIpv4FromMappedIpv6(host);
  if (mapped && isPrivateIpv4Octets(mapped[0], mapped[1])) {
    return true;
  }
  return (
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    /^fe[89ab][0-9a-f](?::|$)/.test(host)
  );
}

/**
 * Blocks SSRF attempts against loopback, private LAN, link-local, or cloud metadata hosts.
 */
export function isBlockedPrivateHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || isBlockedSpecialHost(host)) return true;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4 && isPrivateIpv4Octets(Number(ipv4[1]), Number(ipv4[2]))) {
    return true;
  }

  if (host.includes(":") && isBlockedIpv6Host(host)) {
    return true;
  }

  return false;
}

export function isAllowedPublicHttpUrl(rawUrl: string): boolean {
  if (!rawUrl.startsWith("http")) return false;
  try {
    return !isBlockedPrivateHost(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
}

export async function fetchWithTimeout(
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

function validateRedirectTarget(
  loc: string,
  currentUrl: string
): { nextUrl?: string; blockedRedirect?: string } {
  let nextParsed: URL;
  try {
    nextParsed = new URL(loc, currentUrl);
  } catch {
    return { blockedRedirect: "Invalid redirect URL." };
  }
  if (nextParsed.protocol !== "http:" && nextParsed.protocol !== "https:") {
    return { blockedRedirect: "Redirect target uses a non-HTTP(S) scheme." };
  }
  if (isBlockedPrivateHost(nextParsed.hostname)) {
    return { blockedRedirect: "Redirect target points to a blocked private/internal host." };
  }
  return { nextUrl: nextParsed.toString() };
}

export async function fetchPublicWithSafeRedirects(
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
      if (!loc) return { res, finalUrl: currentUrl };
      const check = validateRedirectTarget(loc, currentUrl);
      if (check.blockedRedirect || !check.nextUrl) {
        return { res, finalUrl: currentUrl, blockedRedirect: check.blockedRedirect };
      }
      currentUrl = check.nextUrl;
      continue;
    }

    return { res, finalUrl: res.url || currentUrl };
  }

  throw new Error("Too many redirects");
}
