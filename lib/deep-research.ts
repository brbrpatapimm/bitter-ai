import "server-only";
import fs from "fs";
import path from "path";
import {
  runWebSearch,
  scrapeWebUrl,
  type VaneSearchSource,
  type WebSearchResult,
} from "@/lib/web-tools";
import {
  buildVaneFollowUpQuestions,
  classifyVaneQuery,
  type VaneFocusSource,
  type VaneOptimizationMode,
} from "@/lib/vane-search";
import type { ResearchSourceEntry } from "@/lib/types";

export interface DeepResearchProgress {
  stage: "planning" | "round1" | "round2" | "local" | "synthesis";
  message: string;
  queriesCount?: number;
  sourcesCount?: number;
}

export interface DeepResearchOptions {
  angles?: string[];
  maxSources?: number;
  /** Vane optimization mode: speed (fast), balanced (default), quality (deep recursive). */
  mode?: VaneOptimizationMode;
  /** Vane focus sources: web, academic, discussions, code, news. */
  focusSources?: VaneFocusSource[];
  /** Research tree depth: 1 = single parallel pass, 2 = recursive Round-2 follow-up gap filler. */
  depth?: 1 | 2;
  /** Optional local workspace path for hybrid (web + local docs) grounding. */
  localCwd?: string;
  /** Force including matching local workspace docs even if prompt doesn't explicitly mention local files. */
  includeLocalDocs?: boolean;
  onProgress?: (progress: DeepResearchProgress) => void;
}

export interface DeepResearchResult {
  ok: boolean;
  topic: string;
  mode: VaneOptimizationMode;
  focusSources: VaneFocusSource[];
  queriesRun: string[];
  sources: ResearchSourceEntry[];
  followUpQuestions: string[];
  evidenceBlock: string;
  durationMs: number;
  depth: number;
  localDocsCount: number;
  error?: string;
}

const DEEP_RESEARCH_EXPLICIT_RE =
  /\b(deep research|riset mendalam|riset lengkap|penelitian mendalam|analisis mendalam|analisa mendalam|studi komparatif|perbandingan lengkap|bandingkan secara mendalam|bandingkan lengkap|laporan lengkap|laporan riset|investigasi mendalam|comprehensive report|in-depth analysis|in-depth research|compare in depth|market research|riset pasar|riset kompetitor|competitor analysis|literature review|tinjauan pustaka|cari data dan referensi|referensi lengkap|perplexity|gpt-?researcher)\b/i;

const DEEP_RESEARCH_INTENT_A_RE =
  /\b(riset|research|bandingkan|perbandingan|compare|comparison|analisis pasar|tren terbaru|perkembangan terbaru|benchmark|pro kontra|pros and cons|kelebihan dan kekurangan|review mendalam|evaluasi mendalam|state of the art|survey)\b/i;

const DEEP_RESEARCH_INTENT_B_RE =
  /\b(terbaru|2025|2026|lengkap|mendalam|detail|komprehensif|referensi|sumber|data|fakta|statistik|kompetitor|alternatif|terbaik|vs|versus|mana yang lebih baik)\b/i;

const NON_RESEARCH_RE =
  /\b(buka brave|buka chrome|buka spotify|buka discord|kirim chat|kirim pesan|whatsapp|play lagu|pause lagu|tutup app|close app|edit file|fix bug|compile|build exe|npm run|git status|git diff|refactor)\b/i;

const NON_RESEARCH_PREFERENCE_OR_META_RE =
  /\b(?:aturan\s+permanen|simpan\s+(?:preferensi|memori|aturan)|save\s+memory|mulai\s+sekarang[,:\s]+(?:selalu|jangan)|selalu\s+(?:gunakan|pakai|jawab|buat)\s+format|jangan\s+pernah\s+pakai\s+emoji)\b/i;

const HYBRID_LOCAL_SIGNAL_RE =
  /\b(proyek ini|project ini|repo ini|codebase|workspace|dokumen lokal|file lokal|bandingkan dengan kode|compare with (?:my|our|this) (?:project|repo|codebase|app)|local docs|readme)\b/i;

const AUTHORITATIVE_DOMAIN_RE =
  /(?:^|\.)(?:github\.com|arxiv\.org|nature\.com|ieee\.org|acm\.org|nih\.gov|europa\.eu|who\.int|worldbank\.org|oecd\.org|developer\.mozilla\.org|react\.dev|nextjs\.org|typescriptlang\.org|rust-lang\.org|python\.org|openai\.com|anthropic\.com|deepmind\.google|ai\.google\.dev|cloud\.google\.com|aws\.amazon\.com|learn\.microsoft\.com|vercel\.com|supabase\.com|cloudflare\.com|stripe\.com|stackoverflow\.com|huggingface\.co|wikipedia\.org)$/i;

const SOCIAL_DOMAIN_RE =
  /(?:^|\.)(?:reddit\.com|bsky\.app|youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|fb\.com|x\.com|twitter\.com|threads\.net|linkedin\.com)$/i;

const LOW_SIGNAL_DOMAIN_RE =
  /(?:^|\.)(?:pinterest\.com|quora\.com|scribd\.com|slideshare\.net)$/i;

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has",
  "about", "into", "your", "what", "which", "when", "where", "how", "why", "can", "will",
  "include", "including", "provide", "explain", "compare", "comparison", "deep", "research",
  "analysis", "comprehensive", "report", "detailed", "complete", "table", "latest", "best",
  "real", "world", "issues", "risks", "recommendations", "based", "using", "between",
  "dan", "yang", "untuk", "dari", "dengan", "pada", "adalah", "atau", "ini", "itu", "bisa",
  "akan", "juga", "tentang", "mengenai", "secara", "lebih", "paling", "saja", "tolong", "coba",
  "riset", "mendalam", "lengkap", "analisis", "analisa", "laporan", "bandingkan", "perbandingan",
  "sertakan", "data", "temuan", "terbaru", "masalah", "nyata", "komunitas", "tabel", "risiko",
  "serta", "rekomendasi", "terbaik", "dibandingkan", "lokal", "di", "ke", "dalam", "tinjauan",
  "pustaka", "efektivitas", "studi", "ilmiah", "pengalaman", "kapan", "justru", "kalah",
  "tugas", "deteksi", "hasil", "keterbatasan", "metodologi", "ada", "desain", "aplikasi",
]);

function trimToWordBoundary(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars);
  const lastSpace = sliced.lastIndexOf(" ");
  return (lastSpace >= Math.floor(maxChars * 0.6) ? sliced.slice(0, lastSpace) : sliced).trim();
}

/**
 * Automatically detects whether a user's prompt merits Bitter Deep Research multi-source
 * investigation — zero manual toggle button required (also supports explicit `/research`).
 * Strictly avoids triggering on desktop control, short chat, or local coding edits.
 */
export function isDeepResearchPrompt(userMessage: string, hasAttachments = false): boolean {
  if (hasAttachments) return false;
  const trimmed = userMessage.trim();
  if (/^\/research(?:\s+.+)?$/i.test(trimmed)) return true;
  if (trimmed.length < 16 || trimmed.startsWith("/")) return false;
  if (NON_RESEARCH_RE.test(trimmed)) return false;
  if (NON_RESEARCH_PREFERENCE_OR_META_RE.test(trimmed)) return false;

  if (DEEP_RESEARCH_EXPLICIT_RE.test(trimmed)) return true;

  if (
    trimmed.length >= 28 &&
    DEEP_RESEARCH_INTENT_A_RE.test(trimmed) &&
    DEEP_RESEARCH_INTENT_B_RE.test(trimmed)
  ) {
    return true;
  }

  return false;
}

function stripResearchPrefix(topic: string): string {
  const cleaned = topic
    .replace(/^\/(?:research|search)\s+/i, "")
    .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
    .replace(
      /^(?:tolong\s+|coba\s+|please\s+)?(?:lakukan\s+|buatkan\s+|cari\s+|run\s+)?(?:deep research|riset mendalam|riset lengkap|penelitian mendalam|analisis mendalam|analisa mendalam|tinjauan pustaka(?:\s+mendalam)?|studi komparatif|bandingkan(?:\s+secara\s+mendalam)?)\s*(?:tentang|mengenai|soal|terkait|on|about)?\s*/i,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();
  return trimToWordBoundary(cleaned, 140);
}

/**
 * Distills a long multi-sentence Indonesian/English research prompt into a compact,
 * high-signal search core (5-9 keywords, clean word boundary, zero raw punctuation soup)
 * so every metasearch engine returns relevant results instead of 0 hits.
 */
export function distillSearchCore(rawTopic: string, maxWords = 8): string {
  const stripped = rawTopic
    .replace(/^\/(?:research|search)\s+/i, "")
    .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
    .trim();
  // Focus on the primary clause/sentence first (where core subject lives)
  const primarySentence = stripped.split(/(?:\.\s+|\n)/)[0] || stripped;
  const tokens = primarySentence
    .replace(/[():,;"'!?]/g, " ")
    .replace(/\s*\/\s*/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[-–—]+|[-–—]+$/g, ""))
    .filter((t) => {
      if (t.length < 2) return false;
      const low = t.toLowerCase();
      if (STOP_WORDS.has(low)) return false;
      if (/^(?:vs\.?|versus)$/i.test(low)) return false;
      return true;
    });

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    const key = tok.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(tok);
    if (unique.length >= maxWords) break;
  }
  return trimToWordBoundary(unique.join(" "), 80) || trimToWordBoundary(stripResearchPrefix(rawTopic), 72);
}

/**
 * Extracts multi-way comparison entities ("A vs B vs C vs D") from anywhere in the prompt,
 * preferring the first substantive entity chain.
 */
export function extractComparisonEntities(rawTopic: string): string[] {
  const firstSentence =
    rawTopic
      .replace(/^\/(?:research|search)\s+/i, "")
      .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
      .split(/(?:\.\s+|\n)/)[0] || rawTopic;

  // Match "Entity1 vs Entity2 [vs Entity3 [vs Entity4]]" without letting entity words swallow "vs"
  const entityWord = "(?:(?!(?:vs\\.?|versus)\\b)[A-Za-z0-9][A-Za-z0-9._+-]{0,24})";
  const entityPart = `${entityWord}(?:\\s+${entityWord})?`;
  const chainRe = new RegExp(
    `(${entityPart}(?:\\s+(?:vs\\.?|versus)\\s+${entityPart}){1,4})`,
    "gi"
  );
  const matches = [...firstSentence.matchAll(chainRe)];
  if (matches.length === 0) return [];

  // Choose the match with the most compared entities (e.g. 4-way beats trailing 2-way)
  let best: string[] = [];
  for (const m of matches) {
    const rawChain = m[1] || "";
    const parts = rawChain
      .split(/\s+(?:vs\.?|versus)\s+/i)
      .map((p) => {
        const words = p.trim().split(/\s+/);
        while (words.length > 1 && STOP_WORDS.has(words[words.length - 1].toLowerCase())) {
          words.pop();
        }
        while (words.length > 1 && STOP_WORDS.has(words[0].toLowerCase())) {
          words.shift();
        }
        return words.join(" ").trim();
      })
      .filter((p) => p.length >= 2);
    if (parts.length > best.length) {
      best = parts;
    }
  }
  return best.slice(0, 5);
}

/**
 * Extracts technical/academic/hardware sub-terms embedded in parentheses or clauses
 * (e.g. "(PagedAttention, RadixAttention, speculative decoding)", "(RTX 4090 / 5090)").
 */
function extractPromptSubterms(rawTopic: string): {
  paperTerms: string[];
  metricTerms: string[];
  hardwareTerms: string[];
} {
  const paperTerms: string[] = [];
  const metricTerms: string[] = [];
  const hardwareTerms: string[] = [];

  // Extract parenthetical groups and inspect nearby context
  for (const m of rawTopic.matchAll(/([^().,;]{0,45})\(([^()]{3,140})\)/g)) {
    const before = (m[1] || "").toLowerCase();
    const inside = m[2] || "";
    const items = inside
      .split(/[,;/]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 40);

    if (/paper|ilmiah|studi|study|arxiv|algoritm|attention|decoding/i.test(before) ||
        items.some((i) => /attention|decoding|rag|transformer|diffusion|quantiz|cache/i.test(i))) {
      paperTerms.push(...items);
    } else if (/benchmark|kuantitatif|metric|metrik|latency|throughput/i.test(before) ||
        items.some((i) => /tok|ttft|throughput|latency|overhead|vram|ram|fps/i.test(i))) {
      metricTerms.push(...items);
    } else if (/gpu|cpu|hardware|consumer|rtx|vram|device/i.test(before) ||
        items.some((i) => /rtx|a100|h100|gb|vram|cuda|apple|m[1-4]/i.test(i))) {
      hardwareTerms.push(...items);
    }
  }

  return {
    paperTerms: Array.from(new Set(paperTerms)).slice(0, 4),
    metricTerms: Array.from(new Set(metricTerms)).slice(0, 4),
    hardwareTerms: Array.from(new Set(hardwareTerms)).slice(0, 3),
  };
}

/**
 * Vane + GPT-Researcher Planner: decomposes short OR long multi-sentence topics into 4-5
 * concise, search-engine-ready sub-queries (5-10 words each, <= 90 chars) covering
 * head-to-head comparison, benchmarks, papers/architecture, production issues, and risks.
 */
export function buildResearchAngles(topic: string, customAngles?: string[]): string[] {
  if (Array.isArray(customAngles) && customAngles.length > 0) {
    const valid = customAngles.map((a) => a.trim()).filter((a) => a.length >= 3).slice(0, 5);
    if (valid.length > 0) return valid;
  }

  const year = new Date().getFullYear();
  const entities = extractComparisonEntities(topic);
  const subterms = extractPromptSubterms(topic);
  const shortCore = distillSearchCore(topic, 7);

  // 1. Multi-way comparison (3-5 entities, e.g. "llama.cpp vs vLLM vs SGLang vs Ollama")
  if (entities.length >= 3) {
    const entityChain = entities.join(" vs ");
    const entitySpace = entities.join(" ");
    const hwHint = subterms.hardwareTerms.slice(0, 2).join(" ");
    const metricHint = subterms.metricTerms.slice(0, 3).join(" ");
    const paperHint = subterms.paperTerms.slice(0, 3).join(" ");

    const angles = [
      trimToWordBoundary(
        `${entityChain} ${hwHint ? `${hwHint} ` : ""}benchmark ${year}`,
        92
      ),
      paperHint
        ? trimToWordBoundary(`${paperHint} LLM inference paper ${year}`, 90)
        : trimToWordBoundary(`${entitySpace} architecture KV cache performance ${year}`, 90),
      metricHint
        ? trimToWordBoundary(`${entitySpace} ${metricHint}`, 90)
        : trimToWordBoundary(`${entitySpace} throughput latency memory benchmark`, 90),
      trimToWordBoundary(`${entitySpace} production issues limitations tradeoffs`, 90),
      trimToWordBoundary(`${entitySpace} security multi-tenant deployment best practices`, 90),
    ];
    return Array.from(new Set(angles.filter(Boolean))).slice(0, 5);
  }

  // 2. Clean 2-way comparison ("X vs Y" / "bandingkan X dengan Y")
  const cleanTopic = stripResearchPrefix(topic);
  const shortVsMatch =
    entities.length === 2
      ? [cleanTopic, entities[0], entities[1]]
      : /^(.{2,45}?)\s+(?:vs\.?|versus|dibanding(?:kan)?(?:\s+dengan)?)\s+(.{2,45})$/i.exec(
          cleanTopic
        );
  if (shortVsMatch) {
    const left = shortVsMatch[1].trim();
    const right = shortVsMatch[2].trim();
    const hwHint = subterms.hardwareTerms.slice(0, 2).join(" ");
    return [
      trimToWordBoundary(`${left} vs ${right} ${hwHint ? `${hwHint} ` : ""}${year} comparison benchmark`, 90),
      trimToWordBoundary(`${left} ${year} strengths limitations pricing architecture`, 88),
      trimToWordBoundary(`${right} ${year} strengths limitations pricing architecture`, 88),
      trimToWordBoundary(`${left} vs ${right} real world production tradeoffs`, 88),
    ];
  }

  // 2b. Quoted person/entity research (e.g. `deep research cari tentang nama orang "Salman Chan" kalau sudah bertemu kasi link nya juga`)
  const quotedEntities = [...topic.matchAll(/["“”]([^"“”]{2,60})["“”]/g)]
    .map((m) => (m[1] || "").trim())
    .filter((q) => q.length >= 2);
  if (quotedEntities.length > 0 && entities.length === 0) {
    const primaryEntity = quotedEntities[0];
    const isId = /\b(yang|dan|tentang|cari|nama|orang|berita|profil|kasus|link|kalau|sudah|kasi|kasih)\b/i.test(
      topic
    );
    return isId
      ? [
          `"${primaryEntity}"`,
          `"${primaryEntity}" berita terbaru`,
          `"${primaryEntity}" profil biodata`,
          `${primaryEntity} ${year}`,
        ]
      : [
          `"${primaryEntity}"`,
          `"${primaryEntity}" latest news profile`,
          `"${primaryEntity}" background biography`,
          `${primaryEntity} ${year}`,
        ];
  }

  // 3. Long / complex prompt distillation (> 85 chars) -> concise keyword-driven sub-queries
  const base = cleanTopic.length <= 85 ? cleanTopic : shortCore;

  // Market / competitor / business research
  if (/\b(pasar|market|kompetitor|competitor|bisnis|business|industri|industry|harga|pricing|startup)\b/i.test(topic)) {
    return [
      trimToWordBoundary(`${base} ${year} market overview report`, 88),
      trimToWordBoundary(`${base} ${year} statistics growth numbers`, 88),
      trimToWordBoundary(`${base} top competitors pricing comparison`, 88),
      trimToWordBoundary(`${base} risks challenges trends ${year}`, 88),
    ];
  }

  // Academic / literature review prompt
  if (
    subterms.paperTerms.length > 0 ||
    /\b(paper|arxiv|tinjauan pustaka|literature review|studi ilmiah|empiris|rag|graphrag|llm)\b/i.test(topic)
  ) {
    const paperHint = subterms.paperTerms.slice(0, 3).join(" ");
    const metricHint = subterms.metricTerms.slice(0, 3).join(" ");
    return [
      trimToWordBoundary(`${base} ${year} benchmark evaluation`, 88),
      paperHint
        ? trimToWordBoundary(`${paperHint} paper survey ${year}`, 88)
        : trimToWordBoundary(`${base} arxiv research paper survey`, 88),
      metricHint
        ? trimToWordBoundary(`${base} ${metricHint}`, 88)
        : trimToWordBoundary(`${base} accuracy latency cost comparison`, 88),
      trimToWordBoundary(`${base} limitations failure cases production tradeoffs`, 88),
    ];
  }

  // Default 4-angle technical / analytical decomposition
  return [
    trimToWordBoundary(base, 85),
    trimToWordBoundary(`${base} ${year} benchmark data statistics`, 88),
    trimToWordBoundary(`${base} architecture implementation best practices`, 88),
    trimToWordBoundary(`${base} comparison pros cons limitations ${year}`, 88),
  ];
}

function extractKeywords(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  return Array.from(new Set(tokens)).slice(0, 14);
}

/**
 * Scores a web search candidate by domain authority, keyword relevance, and freshness
 * so high-signal primary sources outrank SEO listicles and forums.
 */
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

/**
 * Relevance-filtered chunk extractor: selects the highest keyword-density paragraphs
 * from a scraped page instead of blindly keeping navigation boilerplate from the top.
 */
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

  if (paragraphs.length === 0) {
    return cleaned.slice(0, maxChars);
  }

  const scored = paragraphs.map((p, idx) => {
    const lower = p.toLowerCase();
    let hits = 0;
    for (const kw of keywords) {
      if (lower.includes(kw)) hits += 1;
    }
    // Slight bonus for numbers/metrics/benchmarks & early summary paragraphs
    const hasMetrics = /\b\d+(?:\.\d+)?%|\$\d+|\b\d+(?:,\d{3})+\b|\b(?:ms|sec|GB|MB|TB|tokens)\b/i.test(p)
      ? 2
      : 0;
    const earlyBonus = idx < 3 ? 1.5 : 0;
    return { p, idx, score: hits * 2 + hasMetrics + earlyBonus };
  });

  // Pick top-scoring paragraphs up to maxChars, then restore original reading order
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

/**
 * Generates up to 2 targeted Round-2 recursive follow-up queries based on Round-1 findings
 * (GPT-Researcher deep tree pattern: drills into concrete evidence, benchmarks, and critiques).
 */
export function buildRecursiveFollowUpQueries(
  topic: string,
  round1Queries: string[],
  round1Evidence: Array<{ title: string; snippet: string }>
): string[] {
  const entities = extractComparisonEntities(topic);
  const base =
    entities.length >= 2
      ? trimToWordBoundary(entities.join(" vs "), 60)
      : distillSearchCore(topic, 6);
  const existing = new Set(round1Queries.map((q) => q.toLowerCase().trim()));
  const year = new Date().getFullYear();

  const corpus = round1Evidence
    .map((e) => `${e.title} ${e.snippet}`)
    .join(" ")
    .toLowerCase();

  const candidates: string[] = [];
  if (!/benchmark|latency|performance|metric|score|throughput/.test(corpus)) {
    candidates.push(trimToWordBoundary(`${base} quantitative benchmarks performance metrics ${year}`, 88));
  } else {
    candidates.push(trimToWordBoundary(`${base} production case study lessons learned ${year}`, 88));
  }

  if (!/security|vulnerability|limitation|drawback|risk|caveat/.test(corpus)) {
    candidates.push(trimToWordBoundary(`${base} security risks limitations pitfalls critique`, 88));
  } else {
    candidates.push(trimToWordBoundary(`${base} official documentation github specification ${year}`, 88));
  }

  return candidates.filter((q) => !existing.has(q.toLowerCase().trim())).slice(0, 2);
}

/**
 * Hybrid Research helper: scans up to 3 high-relevance local workspace documents
 * (README, docs, markdown, package.json) when the prompt references the local project.
 */
function gatherLocalResearchDocs(
  localCwd: string,
  keywords: string[],
  maxFiles = 3
): Array<{ relPath: string; title: string; excerpt: string }> {
  if (!localCwd || !fs.existsSync(localCwd)) return [];
  const allowedExt = new Set([".md", ".txt", ".json", ".toml", ".yaml", ".yml"]);
  const skipDirs = new Set(["node_modules", ".git", ".next", "target", "dist", "build", ".turbo"]);
  const found: Array<{ relPath: string; score: number; content: string }> = [];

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
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!allowedExt.has(ext)) continue;
      try {
        const stat = fs.statSync(full);
        if (stat.size === 0 || stat.size > 120_000) continue;
        const content = fs.readFileSync(full, "utf8");
        const relPath = path.relative(localCwd, full).replace(/\\/g, "/");
        const lower = `${relPath}\n${content.slice(0, 4000)}`.toLowerCase();
        let score = /readme\.md$|package\.json$|architecture|spec|design/i.test(relPath) ? 5 : 1;
        for (const kw of keywords) {
          if (lower.includes(kw)) score += 2;
        }
        if (score >= 3) {
          found.push({ relPath, score, content });
        }
      } catch {
        // Ignore unreadable local file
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

function safeDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl.slice(0, 32);
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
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

/**
 * Bitter Deep Research (GPT-Researcher Architecture — Native TypeScript):
 * 1. Planner: decomposes topic into 4-5 orthogonal sub-queries.
 * 2. Round 1 Parallel Execution: searches all sub-queries concurrently & authority-ranks domains.
 * 3. Round 2 Recursive Tree (when depth=2): fires targeted gap-filling follow-up queries in parallel.
 * 4. Parallel Deep Scrape + Relevance Excerpt Extraction (up to 7 full scraped docs, 10-12 total sources).
 * 5. Hybrid Local Docs: merges relevant local workspace documents when requested.
 * 6. Publisher Pack: returns numbered citations + dense fact-rich evidence for publication-grade synthesis.
 */
export async function runDeepResearch(
  topic: string,
  opts: DeepResearchOptions = {}
): Promise<DeepResearchResult> {
  const startedAt = Date.now();
  const classification = classifyVaneQuery(topic);
  const mode: VaneOptimizationMode =
    opts.mode ??
    (opts.depth === 1 ? "balanced" : classification.mode);
  const focusSources: VaneFocusSource[] =
    Array.isArray(opts.focusSources) && opts.focusSources.length > 0
      ? opts.focusSources
      : classification.sources;
  const cleanTopic = stripResearchPrefix(classification.cleanQuery) || classification.cleanQuery || topic.trim();
  const depth: 1 | 2 =
    opts.depth ?? (mode === "quality" ? 2 : 1);

  if (!cleanTopic) {
    return {
      ok: false,
      topic: "",
      mode,
      focusSources,
      queriesRun: [],
      sources: [],
      followUpQuestions: [],
      evidenceBlock: "",
      durationMs: 0,
      depth,
      localDocsCount: 0,
      error: "Topic is required for deep_research.",
    };
  }

  const keywords = extractKeywords(cleanTopic);
  const plannedAngles = buildResearchAngles(classification.cleanQuery || topic, opts.angles);
  const angleLimit = mode === "speed" ? 2 : mode === "balanced" ? 3 : 5;
  const round1Queries = plannedAngles.slice(0, angleLimit);
  const defaultMaxSources = mode === "speed" ? 5 : mode === "balanced" ? 8 : 10;
  const maxSources = Math.min(12, Math.max(4, opts.maxSources ?? defaultMaxSources));

  opts.onProgress?.({
    stage: "planning",
    message: `Vane (${mode}) · ${round1Queries.length} queries · ${focusSources.join(", ")}`,
    queriesCount: round1Queries.length,
  });

  // 1. Round 1: Parallel Vane multi-source & multi-angle search
  opts.onProgress?.({
    stage: "round1",
    message: `Searching ${round1Queries.length} angles across ${focusSources.join(" + ")}...`,
    queriesCount: round1Queries.length,
  });

  const searchTimeoutMs = mode === "speed" ? 5500 : 8000;
  const round1Batches = await Promise.all(
    round1Queries.map((q, idx) => {
      // Distribute specialized Vane focus sources across angles so academic/discussions/code/news all contribute
      const assignedSource: VaneSearchSource =
        focusSources.length === 1
          ? focusSources[0]
          : idx === 0
            ? focusSources[0] === "web"
              ? "all"
              : focusSources[0]
            : focusSources[idx % focusSources.length] || "all";
      return withTimeout(runWebSearch(q, 6, assignedSource), searchTimeoutMs, {
        query: q,
        results: [] as WebSearchResult[],
      });
    })
  );

  const seenUrl = new Set<string>();
  const domainCount = new Map<string, number>();
  const pool: Array<WebSearchResult & { domain: string; score: number; round: number }> = [];

  const absorbBatch = (batches: Array<{ results?: WebSearchResult[] }>, roundNum: number) => {
    for (const batch of batches) {
      for (const item of batch.results || []) {
        if (!item.url || !/^https?:\/\//i.test(item.url)) continue;
        const normUrl = item.url.split("#")[0].replace(/\/+$/, "");
        if (seenUrl.has(normUrl)) continue;
        const domain = safeDomain(normUrl);
        const cnt = domainCount.get(domain) ?? 0;
        if (cnt >= 2) continue;
        seenUrl.add(normUrl);
        domainCount.set(domain, cnt + 1);
        const candidate = { ...item, url: normUrl, domain };
        pool.push({
          ...candidate,
          score: scoreResearchCandidate(candidate, keywords, focusSources),
          round: roundNum,
        });
      }
    }
  };

  absorbBatch(round1Batches, 1);

  const allQueriesRun = [...round1Queries];

  // 2. Round 2 (Recursive Deep Tree): fire 2 targeted gap-filling queries in parallel
  if (depth === 2 && Date.now() - startedAt < 12_000) {
    const followUps = buildRecursiveFollowUpQueries(
      cleanTopic,
      round1Queries,
      pool.slice(0, 8).map((p) => ({ title: p.title || "", snippet: p.snippet || "" }))
    );
    if (followUps.length > 0) {
      allQueriesRun.push(...followUps);
      opts.onProgress?.({
        stage: "round2",
        message: `Running ${followUps.length} recursive follow-up queries...`,
        queriesCount: allQueriesRun.length,
        sourcesCount: pool.length,
      });
      const round2Batches = await Promise.all(
        followUps.map((q) =>
          withTimeout(runWebSearch(q, 5), 7000, {
            query: q,
            results: [] as WebSearchResult[],
          })
        )
      );
      absorbBatch(round2Batches, 2);
    }
  }

  // 3. Hybrid Local Document Grounding (if local workspace is active and relevant)
  const shouldGatherLocal =
    Boolean(opts.localCwd) &&
    (Boolean(opts.includeLocalDocs) || HYBRID_LOCAL_SIGNAL_RE.test(topic));
  const localDocs = shouldGatherLocal && opts.localCwd
    ? gatherLocalResearchDocs(opts.localCwd, keywords, 3)
    : [];

  // Sort web pool by authority + relevance score and select top diverse sources
  pool.sort((a, b) => b.score - a.score);
  const selectedWeb = pool.slice(0, maxSources);

  if (selectedWeb.length === 0 && localDocs.length === 0) {
    return {
      ok: false,
      topic: cleanTopic,
      mode,
      focusSources,
      queriesRun: allQueriesRun,
      sources: [],
      followUpQuestions: [],
      evidenceBlock: "",
      durationMs: Date.now() - startedAt,
      depth,
      localDocsCount: 0,
      error: "No live web or local sources returned for this research topic.",
    };
  }

  // 4. Parallel deep-read scrape scaled by Vane optimization mode (speed=2, balanced=4, quality=7)
  const scrapeCap = mode === "speed" ? 2 : mode === "balanced" ? 4 : 7;
  const scrapeTimeoutMs = mode === "speed" ? 4500 : mode === "balanced" ? 5500 : 6000;
  const scrapeTargetCount = Math.min(scrapeCap, selectedWeb.length);
  const scrapedList = await Promise.all(
    selectedWeb.slice(0, scrapeTargetCount).map((cand) =>
      withTimeout(
        scrapeWebUrl(cand.url, "markdown").catch(() => null),
        scrapeTimeoutMs,
        null
      )
    )
  );

  const sources: ResearchSourceEntry[] = [];
  const evidenceParts: string[] = [];

  selectedWeb.forEach((cand, idx) => {
    const num = idx + 1;
    const scraped = idx < scrapeTargetCount ? scrapedList[idx] : null;
    const title = (scraped?.title || cand.title || cand.domain).trim().slice(0, 120);
    const rawScraped = scraped && !scraped.error && scraped.content ? scraped.content : "";
    const bodyText = rawScraped
      ? extractHighSignalExcerpts(rawScraped, keywords, 2200)
      : (cand.snippet || "").trim().slice(0, 650);

    sources.push({
      index: num,
      title,
      url: cand.url,
      domain: cand.domain,
      snippet: (cand.snippet || bodyText.slice(0, 220)).slice(0, 240),
      sourceType: "web",
      round: cand.round,
    });

    evidenceParts.push(
      `[${num}] ${title} (${cand.domain} · Round ${cand.round})\nURL: ${cand.url}\nEvidence:\n${bodyText || "(snippet unavailable)"}`
    );
  });

  // Append local hybrid sources cleanly
  localDocs.forEach((doc, idx) => {
    const num = selectedWeb.length + idx + 1;
    sources.push({
      index: num,
      title: doc.title,
      url: `file:///${path.join(opts.localCwd!, doc.relPath).replace(/\\/g, "/")}`,
      domain: `local/${doc.relPath}`,
      snippet: doc.excerpt.slice(0, 220),
      sourceType: "local",
      round: 1,
    });
    evidenceParts.push(
      `[${num}] ${doc.title} (Local Workspace Document)\nPath: ${doc.relPath}\nEvidence:\n${doc.excerpt}`
    );
  });

  opts.onProgress?.({
    stage: "synthesis",
    message: `Analyzed ${sources.length} sources across ${allQueriesRun.length} queries`,
    queriesCount: allQueriesRun.length,
    sourcesCount: sources.length,
  });

  const followUpQuestions = buildVaneFollowUpQuestions(
    cleanTopic,
    focusSources,
    classification.language
  );

  return {
    ok: true,
    topic: cleanTopic,
    mode,
    focusSources,
    queriesRun: allQueriesRun,
    sources,
    followUpQuestions,
    evidenceBlock: evidenceParts.join("\n\n---\n\n"),
    durationMs: Date.now() - startedAt,
    depth,
    localDocsCount: localDocs.length,
  };
}
