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

const BARE_DOMAIN_MULTI_TLDS =
  "co\\.id|or\\.id|ac\\.id|go\\.id|web\\.id|my\\.id|biz\\.id|sch\\.id|co\\.uk|org\\.uk|gov\\.uk|ac\\.uk|com\\.au|co\\.jp|co\\.kr|com\\.sg|com\\.my|com\\.br|com\\.cn|co\\.nz|co\\.in";

const BARE_DOMAIN_SINGLE_TLDS =
  "com|org|net|edu|gov|id|news|info|tv|biz|co|uk|jp|de|fr|au|sg|my|xyz|site|online|store|tech|media|press|world|today|live|wiki|fm|gg|me";

const BARE_DOMAIN_RE = new RegExp(
  `(^|[^\\w@/.\\\\-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${BARE_DOMAIN_MULTI_TLDS}|${BARE_DOMAIN_SINGLE_TLDS}))(?=$|[^\\w/.-]|\\.(?![a-z0-9]))`,
  "gi"
);

export type BareDomainSegment =
  | { type: "text"; value: string }
  | { type: "domain"; domain: string; href: string; label: string };

/**
 * Splits plain prose into text segments and safe bare-domain pill tokens
 * (e.g. `patronnews.co.id`, `kompas.com`) while ignoring emails, file paths,
 * version numbers, and source-code extensions like `.ts`, `.js`, `.rs`, `.json`.
 */
export function splitTextWithBareDomains(text: string): BareDomainSegment[] {
  if (!text || !text.includes(".")) {
    return [{ type: "text", value: text }];
  }

  BARE_DOMAIN_RE.lastIndex = 0;
  const segments: BareDomainSegment[] = [];
  let lastIndex = 0;
  let matchedAny = false;
  let match: RegExpExecArray | null;

  while ((match = BARE_DOMAIN_RE.exec(text)) !== null) {
    const prefix = match[1] ?? "";
    const rawDomain = match[2] ?? "";
    const domainStart = match.index + prefix.length;
    const domainEnd = domainStart + rawDomain.length;

    // Require at least one letter before the TLD and a real hostname length
    const firstLabel = rawDomain.split(".")[0] || "";
    const hasLetter = /[a-z]/i.test(firstLabel);
    const validBrand = firstLabel.length >= 2 || rawDomain.toLowerCase() === "x.com";
    if (!hasLetter || !validBrand) continue;

    matchedAny = true;
    if (domainStart > lastIndex) {
      segments.push({ type: "text", value: text.slice(lastIndex, domainStart) });
    }
    const cleanDomain = rawDomain.toLowerCase();
    const href = `https://${cleanDomain}`;
    segments.push({
      type: "domain",
      domain: cleanDomain,
      href,
      label: extractShortDomainLabel(href),
    });
    lastIndex = domainEnd;
  }

  if (!matchedAny) {
    return [{ type: "text", value: text }];
  }
  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) });
  }
  return segments;
}
