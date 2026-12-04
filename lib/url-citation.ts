/**
 * Pure URL formatting helpers for U9 Soft Pill + Multi-Source Stack (+2) inline citations.
 */

const MULTI_PART_TLDS = new Set([
  "co.id",
  "or.id",
  "ac.id",
  "go.id",
  "web.id",
  "my.id",
  "biz.id",
  "sch.id",
  "co.uk",
  "org.uk",
  "gov.uk",
  "ac.uk",
  "com.au",
  "co.jp",
  "co.kr",
  "com.sg",
  "com.my",
  "com.br",
  "com.cn",
]);

const STRIP_SUBDOMAINS = new Set([
  "www",
  "m",
  "mobile",
  "amp",
  "en",
  "id",
  "regional",
  "news",
  "blog",
  "app",
  "web",
  "developer",
]);

export function isExternalHttpUrl(href: string): boolean {
  return /^https?:\/\//i.test((href || "").trim());
}

export function extractCleanHostname(href: string): string {
  try {
    const u = new URL(href.trim());
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return href.trim();
  }
}

/**
 * Turns a full URL into a crisp Claude-style short inline pill label:
 * - https://github.com/org/repo -> "github"
 * - https://regional.kompas.com/read/... -> "kompas"
 * - https://patronnews.co.id/artikel/... -> "patronnews"
 * - https://en.wikipedia.org/wiki/... -> "wikipedia"
 * - https://docs.rs/tauri -> "docs.rs"
 */
const SOCIAL_LABEL_MAP: Record<string, string> = {
  "youtu.be": "youtube",
  "youtube.com": "youtube",
  "bsky.app": "bluesky",
  "x.com": "x",
  "twitter.com": "x",
  "threads.net": "threads",
  "fb.com": "facebook",
  "fb.watch": "facebook",
  "t.me": "telegram",
  "redd.it": "reddit",
};

export function extractShortDomainLabel(href: string): string {
  try {
    const u = new URL(href.trim());
    const host = u.hostname.replace(/^(?:www|m|mobile|old)\./i, "").toLowerCase();
    if (SOCIAL_LABEL_MAP[host]) return SOCIAL_LABEL_MAP[host];
    const parts = host.split(".").filter(Boolean);
    if (parts.length <= 1) return host || "link";

    // Preserve well-known short dot-domains like docs.rs or react.dev
    if (parts.length === 2 && (parts[0] === "docs" || parts[1] === "rs")) {
      return host;
    }

    const lastTwo = parts.slice(-2).join(".");
    const hasMultiTld = parts.length >= 3 && MULTI_PART_TLDS.has(lastTwo);
    const rootParts = hasMultiTld ? parts.slice(0, -2) : parts.slice(0, -1);

    // Pick the brand segment (rightmost non-generic part)
    let brand = rootParts[rootParts.length - 1] || parts[0];
    if (STRIP_SUBDOMAINS.has(brand) && rootParts.length >= 2) {
      brand = rootParts[rootParts.length - 2];
    }

    return brand.slice(0, 22);
  } catch {
    return "link";
  }
}
