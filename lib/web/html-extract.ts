import "server-only";
import type { ExtractedHtmlStructuredData } from "./types";
import { decodeHtmlEntities, stripHtmlTags } from "./net";

function extractNamedField(val: unknown): unknown {
  if (typeof val === "string") return val;
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return (val as Record<string, unknown>).name;
  }
  if (Array.isArray(val) && val[0] && typeof val[0] === "object") {
    return (val[0] as Record<string, unknown>).name;
  }
  return undefined;
}

function extractOfferSummary(rawOffers: unknown): Record<string, unknown> | undefined {
  const offers = Array.isArray(rawOffers) ? rawOffers[0] : rawOffers;
  if (!offers || typeof offers !== "object" || Array.isArray(offers)) return undefined;
  const o = offers as Record<string, unknown>;
  if (o.price === undefined && o.lowPrice === undefined) return undefined;
  return {
    price: o.price ?? o.lowPrice,
    ...(o.highPrice !== undefined ? { highPrice: o.highPrice } : {}),
    ...(typeof o.priceCurrency === "string" ? { priceCurrency: o.priceCurrency } : {}),
    ...(typeof o.availability === "string" ? { availability: o.availability.split("/").pop() } : {}),
  };
}

function extractRatingSummary(rawRating: unknown): Record<string, unknown> | undefined {
  if (!rawRating || typeof rawRating !== "object") return undefined;
  const ar = rawRating as Record<string, unknown>;
  if (ar.ratingValue === undefined) return undefined;
  return {
    ratingValue: ar.ratingValue,
    ...(ar.reviewCount !== undefined ? { reviewCount: ar.reviewCount } : {}),
    ...(ar.ratingCount !== undefined ? { ratingCount: ar.ratingCount } : {}),
  };
}

function extractFaqSummary(mainEntity: unknown): Array<{ q?: string; a?: string }> | undefined {
  if (!Array.isArray(mainEntity) || mainEntity.length === 0) return undefined;
  return mainEntity
    .slice(0, 6)
    .map((q) => {
      const qr = q as Record<string, unknown>;
      const ans = qr.acceptedAnswer as Record<string, unknown> | undefined;
      return {
        q: typeof qr.name === "string" ? qr.name.slice(0, 140) : undefined,
        a: typeof ans?.text === "string" ? stripHtmlTags(ans.text).slice(0, 220) : undefined,
      };
    })
    .filter((item) => item.q);
}

function summarizeJsonLdNode(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  const rec = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keepScalar = (k: string, val: unknown) => {
    if (typeof val === "string" && val.trim()) out[k] = val.trim().slice(0, 300);
    else if (typeof val === "number" || typeof val === "boolean") out[k] = val;
  };

  keepScalar("@type", Array.isArray(rec["@type"]) ? rec["@type"].join(", ") : rec["@type"]);
  keepScalar("name", rec.name);
  keepScalar("headline", rec.headline);
  keepScalar("description", rec.description);
  keepScalar("datePublished", rec.datePublished);
  keepScalar("jobLocation", typeof rec.jobLocation === "object" ? JSON.stringify(rec.jobLocation) : rec.jobLocation);
  keepScalar("baseSalary", typeof rec.baseSalary === "object" ? JSON.stringify(rec.baseSalary) : rec.baseSalary);
  keepScalar("author", extractNamedField(rec.author));
  keepScalar("brand", extractNamedField(rec.brand));

  const offers = extractOfferSummary(rec.offers);
  if (offers) out.offers = offers;
  const rating = extractRatingSummary(rec.aggregateRating);
  if (rating) out.aggregateRating = rating;
  const faqs = extractFaqSummary(rec.mainEntity);
  if (faqs) out.faqs = faqs;

  return Object.keys(out).length > 0 ? out : null;
}

const META_KEY_RE =
  /^(description|og:title|og:description|og:type|og:site_name|article:published_time|article:author|product:price:amount|product:price:currency)$/i;

function extractMetaTags(html: string): Record<string, string> {
  const metadata: Record<string, string> = {};
  const canMatch =
    /<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html) ||
    /<link[^>]*href=["']([^"']+)["'][^>]*rel=["']canonical["']/i.exec(html);
  if (canMatch) metadata.canonical = decodeHtmlEntities(canMatch[1]).trim();

  for (const m of html.matchAll(/<meta\s+([^>]+)>/gi)) {
    const attrs = m[1];
    const keyM = /(?:property|name)=["']([^"']+)["']/i.exec(attrs);
    const valM = /content=["']([^"']*)["']/i.exec(attrs);
    if (!keyM || !valM) continue;
    const key = keyM[1].trim();
    const val = decodeHtmlEntities(valM[1]).replace(/\s+/g, " ").trim();
    if (val && META_KEY_RE.test(key)) {
      metadata[key] = val.slice(0, 320);
    }
  }
  return metadata;
}

function extractJsonLdBlocks(html: string): Array<Record<string, unknown>> {
  const structuredData: Array<Record<string, unknown>> = [];
  for (const m of html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    if (structuredData.length >= 6) break;
    const rawJson = (m[1] || "").trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      const items: unknown[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>)["@graph"])
          ? ((parsed as Record<string, unknown>)["@graph"] as unknown[])
          : [parsed];
      for (const item of items) {
        if (structuredData.length >= 6) break;
        const summary = summarizeJsonLdNode(item);
        if (summary) structuredData.push(summary);
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }
  return structuredData;
}

function htmlTableInnerToMarkdown(tblInner: string): string | null {
  const rows: string[][] = [];
  for (const trMatch of tblInner.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    if (rows.length >= 31) break;
    const cells: string[] = [];
    for (const cellMatch of trMatch[1].matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
      cells.push(stripHtmlTags(cellMatch[1]).replace(/\|/g, "/").slice(0, 90));
    }
    if (cells.some(Boolean)) rows.push(cells);
  }
  if (rows.length < 2) return null;
  const colCount = Math.min(12, Math.max(...rows.map((r) => r.length)));
  if (colCount < 2) return null;
  const padRow = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] || "");
  const header = padRow(rows[0]);
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...rows.slice(1).map((r) => `| ${padRow(r).join(" | ")} |`),
  ].join("\n");
}

export function extractHtmlStructuredData(html: string): ExtractedHtmlStructuredData {
  const metadata = extractMetaTags(html);
  const structuredData = extractJsonLdBlocks(html);

  const cleanHtml = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");

  const headings: string[] = [];
  for (const m of cleanHtml.matchAll(/<(h[1-4])[^>]*>([\s\S]*?)<\/\1>/gi)) {
    if (headings.length >= 30) break;
    const txt = stripHtmlTags(m[2]);
    if (txt && txt.length <= 180) headings.push(`${m[1].toLowerCase()}: ${txt}`);
  }

  const tables: string[] = [];
  for (const tblMatch of cleanHtml.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    if (tables.length >= 10) break;
    const md = htmlTableInnerToMarkdown(tblMatch[1]);
    if (md) tables.push(md);
  }

  return { metadata, structuredData, headings, tables };
}

function convertHtmlBodyFragment(fragment: string, stripNavHeaderFooter: boolean): string {
  let work = fragment;
  if (stripNavHeaderFooter) {
    work = work
      .replace(/<nav[\s\S]*?<\/nav>/gi, "\n")
      .replace(/<footer[\s\S]*?<\/footer>/gi, "\n")
      .replace(/<aside[\s\S]*?<\/aside>/gi, "\n")
      .replace(/<header[\s\S]*?<\/header>/gi, "\n");
  }

  const codePlaceholders: string[] = [];
  work = work.replace(
    /<pre[^>]*>(?:\s*<code(?:[^>]*class=["'][^"']*language-([a-z0-9_+-]+)[^"']*["'])?[^>]*>)?([\s\S]*?)(?:<\/code>\s*)?<\/pre>/gi,
    (_, lang: string | undefined, inner: string) => {
      const cleanCode = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/^\n+|\n+$/g, "");
      const idx = codePlaceholders.length;
      codePlaceholders.push(`\n\`\`\`${lang || ""}\n${cleanCode}\n\`\`\`\n`);
      return `\n__BITTER_CODE_${idx}__\n`;
    }
  );

  work = work.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tblInner: string) => {
    const md = htmlTableInnerToMarkdown(tblInner);
    return md ? `\n${md}\n` : "\n";
  });

  work = work
    .replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, inner: string) => {
      const level = Number(tag[1]) || 2;
      return `\n${"#".repeat(level)} ${stripHtmlTags(inner)}\n`;
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => `\n- ${stripHtmlTags(inner)}`)
    .replace(/<(?:p|div|section|article|tr|br|hr)[^>]*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|tr|table|ul|ol)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  let cleaned = decodeHtmlEntities(work)
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  for (let i = 0; i < codePlaceholders.length; i++) {
    cleaned = cleaned.replace(`__BITTER_CODE_${i}__`, codePlaceholders[i]);
  }
  return cleaned.trim();
}

export function htmlToCleanText(html: string): {
  title: string;
  description: string;
  text: string;
  links: Array<{ text: string; href: string }>;
  metadata: Record<string, string>;
  structuredData: Array<Record<string, unknown>>;
  headings: string[];
  tables: string[];
} {
  const { metadata, structuredData, headings, tables } = extractHtmlStructuredData(html);
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = (titleMatch ? stripHtmlTags(titleMatch[1]) : "") || metadata["og:title"] || "";
  const description = metadata.description || metadata["og:description"] || "";

  const links: Array<{ text: string; href: string }> = [];
  const seenLinks = new Set<string>();
  for (const m of html.matchAll(/<a[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (links.length >= 60) break;
    const href = decodeHtmlEntities(m[1]).trim();
    const label = stripHtmlTags(m[2]);
    if (href && !href.startsWith("javascript:") && !seenLinks.has(href)) {
      seenLinks.add(href);
      links.push({ text: label || href, href });
    }
  }

  const strippedScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "\n")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<template[\s\S]*?<\/template>/gi, " ")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  let text = "";
  const articleMatch = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(strippedScripts);
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(strippedScripts);
  if (articleMatch) {
    const artText = convertHtmlBodyFragment(articleMatch[1], false);
    if (artText.length >= 260) text = artText;
  }
  if (!text && mainMatch) {
    const mainText = convertHtmlBodyFragment(mainMatch[1], true);
    if (mainText.length >= 260) text = mainText;
  }
  if (!text) {
    text = convertHtmlBodyFragment(strippedScripts, true);
  }

  return { title, description, text, links, metadata, structuredData, headings, tables };
}

export function formatScrapeMetadataHeader(
  title: string,
  description: string,
  metadata: Record<string, string>,
  structuredData: Array<Record<string, unknown>>
): string {
  const parts: string[] = [];
  if (title) parts.push(`# ${title}`);
  if (description) parts.push(`> ${description}`);

  const metaFacts: string[] = [];
  const priceAmount = metadata["product:price:amount"];
  const priceCurrency = metadata["product:price:currency"] || "";
  if (priceAmount) metaFacts.push(`Price: ${priceCurrency} ${priceAmount}`.trim());
  if (metadata["article:author"]) metaFacts.push(`Author: ${metadata["article:author"]}`);
  if (metadata["article:published_time"]) metaFacts.push(`Published: ${metadata["article:published_time"]}`);

  const primaryLd = structuredData[0];
  if (primaryLd) {
    if (primaryLd.offers && typeof primaryLd.offers === "object") {
      const o = primaryLd.offers as Record<string, unknown>;
      if (o.price !== undefined && !priceAmount) {
        metaFacts.push(`Price: ${o.priceCurrency || ""} ${o.price}`.trim());
      }
    }
    if (primaryLd.aggregateRating && typeof primaryLd.aggregateRating === "object") {
      const ar = primaryLd.aggregateRating as Record<string, unknown>;
      metaFacts.push(`Rating: ${ar.ratingValue}${ar.reviewCount ? ` (${ar.reviewCount} reviews)` : ""}`);
    }
    if (typeof primaryLd.author === "string" && !metadata["article:author"]) {
      metaFacts.push(`Author: ${primaryLd.author}`);
    }
  }

  if (metaFacts.length > 0) {
    parts.push(`**Extracted Metadata:** ${metaFacts.slice(0, 4).join(" | ")}`);
  }
  return parts.join("\n\n");
}
