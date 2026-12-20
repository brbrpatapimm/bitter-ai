import "server-only";
import fs from "fs";
import path from "path";
import type { WebSearchResult } from "@/lib/web-tools";
import type { VaneFocusSource } from "@/lib/vane-search";

export const HYBRID_LOCAL_SIGNAL_RE =
  /\b(proyek ini|project ini|repo ini|codebase|workspace|dokumen lokal|file lokal|bandingkan dengan kode|compare with (?:my|our|this) (?:project|repo|codebase|app)|local docs|readme)\b/i;

const AUTHORITATIVE_DOMAIN_RE =
  /(?:^|\.)(?:github\.com|arxiv\.org|nature\.com|ieee\.org|acm\.org|nih\.gov|europa\.eu|who\.int|worldbank\.org|oecd\.org|developer\.mozilla\.org|react\.dev|nextjs\.org|typescriptlang\.org|rust-lang\.org|python\.org|openai\.com|anthropic\.com|deepmind\.google|ai\.google\.dev|cloud\.google\.com|aws\.amazon\.com|learn\.microsoft\.com|vercel\.com|supabase\.com|cloudflare\.com|stripe\.com|stackoverflow\.com|huggingface\.co|wikipedia\.org)$/i;

const SOCIAL_DOMAIN_RE =
  /(?:^|\.)(?:reddit\.com|bsky\.app|youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|fb\.com|x\.com|twitter\.com|threads\.net|linkedin\.com)$/i;

const LOW_SIGNAL_DOMAIN_RE =
  /(?:^|\.)(?:pinterest\.com|quora\.com|scribd\.com|slideshare\.net)$/i;

export function scoreResearchCandidate(
  item: WebSearchResult & { domain: string },
  keywords: string[],
  focusSources?: VaneFocusSource[]
): number {
  let score = 10;
  const domain = item.domain.toLowerCase();
  const haystack = `${item.title || ""} ${item.snippet || ""} ${item.url || ""}`.toLowerCase();
  const wantsSocial = Boolean(
    focusSources?.includes("social") || focusSources?.includes("discussions")
  );

  if (AUTHORITATIVE_DOMAIN_RE.test(domain) || /\.(gov|edu|org)$/i.test(domain)) {
    score += 12;
  } else if (SOCIAL_DOMAIN_RE.test(domain)) {
    score += wantsSocial ? 8 : -2;
  } else if (/^docs\.|blog\.|engineering\./i.test(domain)) {
    score += 7;
  } else if (LOW_SIGNAL_DOMAIN_RE.test(domain)) {
    score -= 10;
  }

  let matchedKw = 0;
  for (const kw of keywords) {
    if (haystack.includes(kw)) matchedKw += 1;
  }
  score += Math.min(matchedKw * 3, 18);

  const year = String(new Date().getFullYear());
  if (haystack.includes(year) || haystack.includes(String(new Date().getFullYear() - 1))) {
    score += 3;
  }
  if ((item.snippet || "").length >= 90) {
    score += 2;
  }

  return score;
}

export function extractHighSignalExcerpts(
  rawMarkdown: string,
  keywords: string[],
  maxChars = 2400
): string {
  const cleaned = rawMarkdown.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;

  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 35 && !/^(\[.*\]\(.*\)\s*){4,}$/.test(p));

  if (paragraphs.length === 0) return cleaned.slice(0, maxChars);

  const scored = paragraphs.map((p, idx) => {
    const lower = p.toLowerCase();
    let hits = 0;
    for (const kw of keywords) {
      if (lower.includes(kw)) hits += 1;
    }
    const hasMetrics = /\b\d+(?:\.\d+)?%|\$\d+|\b\d+(?:,\d{3})+\b|\b(?:ms|sec|GB|MB|TB|tokens)\b/i.test(p)
      ? 2
      : 0;
    const earlyBonus = idx < 3 ? 1.5 : 0;
    return { p, idx, score: hits * 2 + hasMetrics + earlyBonus };
  });

  const chosen: Array<{ p: string; idx: number }> = [];
  let used = 0;
  for (const item of [...scored].sort((a, b) => b.score - a.score)) {
    const snippet = item.p.slice(0, 700);
    if (used + snippet.length + 2 > maxChars && chosen.length > 0) continue;
    chosen.push({ p: snippet, idx: item.idx });
    used += snippet.length + 2;
    if (used >= maxChars) break;
  }

  chosen.sort((a, b) => a.idx - b.idx);
  return chosen.map((c) => c.p).join("\n\n").slice(0, maxChars);
}

export function gatherLocalResearchDocs(
  localCwd: string,
  keywords: string[],
  maxFiles = 3
): Array<{ relPath: string; title: string; excerpt: string }> {
  if (!localCwd || !fs.existsSync(localCwd)) return [];
  const allowedExt = new Set([".md", ".txt", ".json", ".toml", ".yaml", ".yml"]);
  const skipDirs = new Set(["node_modules", ".git", ".next", "target", "dist", "build", ".turbo"]);
  const found: Array<{ relPath: string; score: number; content: string }> = [];

  const scoreLocalFile = (full: string) => {
    try {
      const stat = fs.statSync(full);
      if (stat.size === 0 || stat.size > 120_000) return;
      const content = fs.readFileSync(full, "utf8");
      const relPath = path.relative(localCwd, full).replace(/\\/g, "/");
      const lower = `${relPath}\n${content.slice(0, 4000)}`.toLowerCase();
      let score = /readme\.md$|package\.json$|architecture|spec|design/i.test(relPath) ? 5 : 1;
      for (const kw of keywords) {
        if (lower.includes(kw)) score += 2;
      }
      if (score >= 3) found.push({ relPath, score, content });
    } catch {
      // Ignore unreadable local file
    }
  };

  const walk = (dir: string, depth: number) => {
    if (depth > 2 || found.length >= 24) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(full, depth + 1);
      } else if (allowedExt.has(path.extname(entry.name).toLowerCase())) {
        scoreLocalFile(full);
      }
    }
  };

  walk(localCwd, 0);
  found.sort((a, b) => b.score - a.score);
  return found.slice(0, maxFiles).map((item) => ({
    relPath: item.relPath,
    title: `Local: ${item.relPath}`,
    excerpt: extractHighSignalExcerpts(item.content, keywords, 1800),
  }));
}

export function safeDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl.slice(0, 32);
  }
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
