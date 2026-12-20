import "server-only";
import { fetchWithTimeout, isBlockedPrivateHost, stripHtmlTags } from "./net";

export interface LiveTabScrapeResult {
  url: string;
  title?: string;
  content?: string;
  metadata?: Record<string, string>;
  structuredData?: Array<Record<string, unknown>>;
  headings?: string[];
  tables?: string[];
  links?: Array<{ text: string; href: string }>;
}

export interface SocialPublicContentResult {
  url: string;
  title?: string;
  content: string;
  platform: string;
}

export async function tryScrapeFromOpenBrowserTab(targetUrl: string): Promise<LiveTabScrapeResult | null> {
  try {
    const parsedTarget = new URL(targetUrl);
    if (isBlockedPrivateHost(parsedTarget.hostname)) return null;
    const { getCdpStatus, cdpExtractPageContent } = await import("@/lib/browser-cdp");
    const cdp = await getCdpStatus();
    if (!cdp.connected) return null;
    const matchingTab = cdp.tabs.find((t) => {
      try {
        const tu = new URL(t.url);
        return (
          tu.hostname.toLowerCase() === parsedTarget.hostname.toLowerCase() &&
          (tu.pathname === parsedTarget.pathname ||
            tu.pathname.startsWith(parsedTarget.pathname) ||
            parsedTarget.pathname === "/")
        );
      } catch {
        return false;
      }
    });
    if (!matchingTab) return null;

    const ext = await cdpExtractPageContent({ tabMatch: matchingTab.url, mode: "auto" });
    if (!ext.ok || !ext.data || typeof ext.data !== "object") return null;

    const d = ext.data as {
      url?: string;
      title?: string;
      metadata?: Record<string, string>;
      jsonLd?: Array<Record<string, unknown>>;
      headings?: string[];
      tables?: string[];
      items?: Array<{ title: string; meta?: string; price?: string; href?: string }>;
      mainText?: string;
      links?: Array<{ text: string; href: string }>;
    };

    const itemsMd =
      Array.isArray(d.items) && d.items.length > 0
        ? "\n\n## Extracted Items\n" +
          d.items
            .slice(0, 20)
            .map((it) => `- **${it.title}**${it.price ? ` (${it.price})` : ""}${it.meta ? ` — ${it.meta}` : ""}`)
            .join("\n")
        : "";
    const tablesMd =
      Array.isArray(d.tables) && d.tables.length > 0
        ? "\n\n## Extracted Tables\n" + d.tables.slice(0, 4).join("\n\n")
        : "";

    const combinedText = `${d.mainText || ""}${itemsMd}${tablesMd}`.trim();
    if (!combinedText) return null;

    return {
      url: d.url || matchingTab.url,
      title: d.title || matchingTab.title,
      content: combinedText.slice(0, 18_000),
      metadata: d.metadata,
      structuredData: d.jsonLd,
      headings: d.headings,
      tables: d.tables,
      links: d.links,
    };
  } catch {
    return null;
  }
}

interface RedditChildData {
  title?: string;
  author?: string;
  subreddit_name_prefixed?: string;
  score?: number;
  num_comments?: number;
  selftext?: string;
  body?: string;
}

function formatRedditThread(
  post: RedditChildData,
  rawComments: Array<{ data?: RedditChildData }>,
  fullUrl: string
): SocialPublicContentResult {
  const comments = rawComments
    .map((c) => c?.data)
    .filter((c): c is RedditChildData => Boolean(c?.body && c.body !== "[deleted]"))
    .slice(0, 6)
    .map(
      (c) =>
        `- **u/${c.author || "user"}** (${c.score ?? 0} pts): ${String(c.body).replace(/\s+/g, " ").slice(0, 420)}`
    );
  const lines = [
    `# ${post.title}`,
    `**Reddit** · ${post.subreddit_name_prefixed || "r/reddit"} · u/${post.author || "user"} · ${post.score ?? 0} upvotes · ${post.num_comments ?? 0} comments`,
    ...(post.selftext?.trim() ? ["", post.selftext.trim().slice(0, 5000)] : []),
    ...(comments.length > 0 ? ["", "## Top Comments", ...comments] : []),
  ];
  return { url: fullUrl, title: post.title, content: lines.join("\n"), platform: "reddit" };
}

async function tryExtractRedditThread(parsed: URL, fullUrl: string): Promise<SocialPublicContentResult | null> {
  try {
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const res = await fetchWithTimeout(
      `https://www.reddit.com${cleanPath}.json?limit=8&raw_json=1`,
      7_500,
      { "User-Agent": "BitterAI/0.1 (Desktop Research Assistant)", Accept: "application/json" }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ data?: { children?: Array<{ data?: RedditChildData }> } }>;
    const post = data?.[0]?.data?.children?.[0]?.data;
    if (!post?.title) return null;
    return formatRedditThread(post, data?.[1]?.data?.children ?? [], fullUrl);
  } catch {
    return null;
  }
}

interface BlueskyThreadPayload {
  thread?: {
    post?: {
      author?: { handle?: string; displayName?: string };
      record?: { text?: string; createdAt?: string };
      likeCount?: number;
      repostCount?: number;
      replyCount?: number;
    };
    replies?: Array<{ post?: { author?: { handle?: string }; record?: { text?: string } } }>;
  };
}

function formatBlueskyThread(
  threadJson: BlueskyThreadPayload,
  handle: string,
  fullUrl: string
): SocialPublicContentResult | null {
  const p = threadJson.thread?.post;
  if (!p?.record?.text) return null;
  const title = `${p.author?.displayName || `@${handle}`} (@${p.author?.handle || handle}) on Bluesky`;
  const replies = (threadJson.thread?.replies ?? [])
    .map((r) => r?.post)
    .filter((r): r is NonNullable<typeof r> => Boolean(r?.record?.text))
    .slice(0, 5)
    .map((r) => `- **@${r.author?.handle || "user"}**: ${r.record?.text?.slice(0, 300)}`);
  const lines = [
    `# ${title}`,
    `**Bluesky** · ${p.likeCount ?? 0} likes · ${p.repostCount ?? 0} reposts · ${p.replyCount ?? 0} replies`,
    "",
    p.record.text,
    ...(replies.length > 0 ? ["", "## Replies", ...replies] : []),
  ];
  return { url: fullUrl, title, content: lines.join("\n"), platform: "bluesky" };
}

async function tryExtractBlueskyPost(parsed: URL, fullUrl: string): Promise<SocialPublicContentResult | null> {
  const m = /^\/profile\/([^/]+)\/post\/([^/]+)/i.exec(parsed.pathname);
  if (!m?.[1] || !m?.[2]) return null;
  try {
    const [, handle, rkey] = m;
    const resolveRes = await fetchWithTimeout(
      `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
      5_000,
      { Accept: "application/json" }
    );
    const resolvedDid = resolveRes.ok
      ? ((await resolveRes.json()) as { did?: string }).did
      : handle.startsWith("did:")
        ? handle
        : null;
    if (!resolvedDid) return null;

    const atUri = `at://${resolvedDid}/app.bsky.feed.post/${rkey}`;
    const threadRes = await fetchWithTimeout(
      `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=2`,
      6_000,
      { Accept: "application/json" }
    );
    if (!threadRes.ok) return null;
    return formatBlueskyThread((await threadRes.json()) as BlueskyThreadPayload, handle, fullUrl);
  } catch {
    return null;
  }
}

function resolveOembedTarget(host: string, pathname: string, fullUrl: string) {
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
    return {
      platform: "youtube",
      endpoint: `https://www.youtube.com/oembed?url=${encodeURIComponent(fullUrl)}&format=json`,
    };
  }
  if (host === "tiktok.com" || host === "m.tiktok.com" || host === "vm.tiktok.com") {
    return {
      platform: "tiktok",
      endpoint: `https://www.tiktok.com/oembed?url=${encodeURIComponent(fullUrl)}`,
    };
  }
  if ((host === "x.com" || host === "twitter.com") && /\/status\/\d+/i.test(pathname)) {
    return {
      platform: "x",
      endpoint: `https://publish.twitter.com/oembed?url=${encodeURIComponent(fullUrl)}`,
    };
  }
  return null;
}

async function tryExtractOembed(
  host: string,
  pathname: string,
  fullUrl: string
): Promise<SocialPublicContentResult | null> {
  const oembedTarget = resolveOembedTarget(host, pathname, fullUrl);
  if (!oembedTarget) return null;
  try {
    const res = await fetchWithTimeout(oembedTarget.endpoint, 6_000, { Accept: "application/json" });
    if (!res.ok) return null;
    const oe = (await res.json()) as {
      title?: string;
      author_name?: string;
      author_url?: string;
      provider_name?: string;
      html?: string;
    };
    const htmlText = oe.html ? stripHtmlTags(oe.html) : "";
    const title =
      oe.title ||
      (oe.author_name ? `${oe.author_name} on ${oe.provider_name || oembedTarget.platform}` : undefined);
    const lines = [
      ...(title ? [`# ${title}`] : []),
      `**${oe.provider_name || oembedTarget.platform}**${oe.author_name ? ` · Author: ${oe.author_name}` : ""}${oe.author_url ? ` (${oe.author_url})` : ""}`,
      ...(htmlText ? ["", htmlText] : []),
    ].filter(Boolean);
    if (lines.length < 2) return null;
    return { url: fullUrl, title, content: lines.join("\n"), platform: oembedTarget.platform };
  } catch {
    return null;
  }
}

/**
 * Official Public Social Media Extractor (oEmbed + Reddit JSON + Bluesky AppView).
 * Extracts structured, verified public content from YouTube, TikTok, X/Twitter,
 * Reddit, and Bluesky without bypassing any login walls or CAPTCHAs.
 */
export async function tryExtractSocialPublicContent(
  parsed: URL
): Promise<SocialPublicContentResult | null> {
  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  const fullUrl = parsed.toString();

  if ((host === "reddit.com" || host === "old.reddit.com") && /\/comments\//i.test(parsed.pathname)) {
    const reddit = await tryExtractRedditThread(parsed, fullUrl);
    if (reddit) return reddit;
  }

  if (host === "bsky.app") {
    const bsky = await tryExtractBlueskyPost(parsed, fullUrl);
    if (bsky) return bsky;
  }

  return tryExtractOembed(host, parsed.pathname, fullUrl);
}
