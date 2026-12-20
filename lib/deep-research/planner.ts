import "server-only";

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

export const STOP_WORDS = new Set([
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

export function trimToWordBoundary(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars);
  const lastSpace = sliced.lastIndexOf(" ");
  return (lastSpace >= Math.floor(maxChars * 0.6) ? sliced.slice(0, lastSpace) : sliced).trim();
}

export function isDeepResearchPrompt(userMessage: string, hasAttachments = false): boolean {
  if (hasAttachments) return false;
  const trimmed = userMessage.trim();
  if (/^\/research(?:\s+.+)?$/i.test(trimmed)) return true;
  if (trimmed.length < 16 || trimmed.startsWith("/")) return false;
  if (NON_RESEARCH_RE.test(trimmed) || NON_RESEARCH_PREFERENCE_OR_META_RE.test(trimmed)) {
    return false;
  }
  if (DEEP_RESEARCH_EXPLICIT_RE.test(trimmed)) return true;
  return (
    trimmed.length >= 28 &&
    DEEP_RESEARCH_INTENT_A_RE.test(trimmed) &&
    DEEP_RESEARCH_INTENT_B_RE.test(trimmed)
  );
}

export function stripResearchPrefix(topic: string): string {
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

export function distillSearchCore(rawTopic: string, maxWords = 8): string {
  const stripped = rawTopic
    .replace(/^\/(?:research|search)\s+/i, "")
    .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
    .trim();
  const primarySentence = stripped.split(/(?:\.\s+|\n)/)[0] || stripped;
  const tokens = primarySentence
    .replace(/[():,;"'!?]/g, " ")
    .replace(/\s*\/\s*/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[-–—]+|[-–—]+$/g, ""))
    .filter((t) => {
      if (t.length < 2) return false;
      const low = t.toLowerCase();
      return !STOP_WORDS.has(low) && !/^(?:vs\.?|versus)$/i.test(low);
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

export function extractComparisonEntities(rawTopic: string): string[] {
  const firstSentence =
    rawTopic
      .replace(/^\/(?:research|search)\s+/i, "")
      .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
      .split(/(?:\.\s+|\n)/)[0] || rawTopic;

  const entityWord = "(?:(?!(?:vs\\.?|versus)\\b)[A-Za-z0-9][A-Za-z0-9._+-]{0,24})";
  const entityPart = `${entityWord}(?:\\s+${entityWord})?`;
  const chainRe = new RegExp(`(${entityPart}(?:\\s+(?:vs\\.?|versus)\\s+${entityPart}){1,4})`, "gi");
  const matches = [...firstSentence.matchAll(chainRe)];
  if (matches.length === 0) return [];

  let best: string[] = [];
  for (const m of matches) {
    const parts = (m[1] || "")
      .split(/\s+(?:vs\.?|versus)\s+/i)
      .map((p) => {
        const words = p.trim().split(/\s+/);
        while (words.length > 1 && STOP_WORDS.has(words[words.length - 1].toLowerCase())) words.pop();
        while (words.length > 1 && STOP_WORDS.has(words[0].toLowerCase())) words.shift();
        return words.join(" ").trim();
      })
      .filter((p) => p.length >= 2);
    if (parts.length > best.length) best = parts;
  }
  return best.slice(0, 5);
}

interface PromptSubterms {
  paperTerms: string[];
  metricTerms: string[];
  hardwareTerms: string[];
}

function extractPromptSubterms(rawTopic: string): PromptSubterms {
  const paperTerms: string[] = [];
  const metricTerms: string[] = [];
  const hardwareTerms: string[] = [];

  for (const m of rawTopic.matchAll(/([^().,;]{0,45})\(([^()]{3,140})\)/g)) {
    const before = (m[1] || "").toLowerCase();
    const items = (m[2] || "")
      .split(/[,;/]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 40);

    if (
      /paper|ilmiah|studi|study|arxiv|algoritm|attention|decoding/i.test(before) ||
      items.some((i) => /attention|decoding|rag|transformer|diffusion|quantiz|cache/i.test(i))
    ) {
      paperTerms.push(...items);
    } else if (
      /benchmark|kuantitatif|metric|metrik|latency|throughput/i.test(before) ||
      items.some((i) => /tok|ttft|throughput|latency|overhead|vram|ram|fps/i.test(i))
    ) {
      metricTerms.push(...items);
    } else if (
      /gpu|cpu|hardware|consumer|rtx|vram|device/i.test(before) ||
      items.some((i) => /rtx|a100|h100|gb|vram|cuda|apple|m[1-4]/i.test(i))
    ) {
      hardwareTerms.push(...items);
    }
  }

  return {
    paperTerms: Array.from(new Set(paperTerms)).slice(0, 4),
    metricTerms: Array.from(new Set(metricTerms)).slice(0, 4),
    hardwareTerms: Array.from(new Set(hardwareTerms)).slice(0, 3),
  };
}

function buildMultiEntityAngles(
  entities: string[],
  subterms: PromptSubterms,
  year: number
): string[] {
  const entityChain = entities.join(" vs ");
  const entitySpace = entities.join(" ");
  const hwHint = subterms.hardwareTerms.slice(0, 2).join(" ");
  const metricHint = subterms.metricTerms.slice(0, 3).join(" ");
  const paperHint = subterms.paperTerms.slice(0, 3).join(" ");

  const angles = [
    trimToWordBoundary(`${entityChain} ${hwHint ? `${hwHint} ` : ""}benchmark ${year}`, 92),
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

function buildQuotedEntityAngles(topic: string, year: number): string[] | null {
  const quotedEntities = [...topic.matchAll(/["“”]([^"“”]{2,60})["“”]/g)]
    .map((m) => (m[1] || "").trim())
    .filter((q) => q.length >= 2);
  if (quotedEntities.length === 0) return null;
  const primary = quotedEntities[0];
  const isId = /\b(yang|dan|tentang|cari|nama|orang|berita|profil|kasus|link|kalau|sudah|kasi|kasih)\b/i.test(
    topic
  );
  return isId
    ? [`"${primary}"`, `"${primary}" berita terbaru`, `"${primary}" profil biodata`, `${primary} ${year}`]
    : [`"${primary}"`, `"${primary}" latest news profile`, `"${primary}" background biography`, `${primary} ${year}`];
}

export function buildResearchAngles(topic: string, customAngles?: string[]): string[] {
  if (Array.isArray(customAngles) && customAngles.length > 0) {
    const valid = customAngles.map((a) => a.trim()).filter((a) => a.length >= 3).slice(0, 5);
    if (valid.length > 0) return valid;
  }

  const year = new Date().getFullYear();
  const entities = extractComparisonEntities(topic);
  const subterms = extractPromptSubterms(topic);
  const shortCore = distillSearchCore(topic, 7);

  if (entities.length >= 3) {
    return buildMultiEntityAngles(entities, subterms, year);
  }

  const cleanTopic = stripResearchPrefix(topic);
  const shortVsMatch =
    entities.length === 2
      ? [cleanTopic, entities[0], entities[1]]
      : /^(.{2,45}?)\s+(?:vs\.?|versus|dibanding(?:kan)?(?:\s+dengan)?)\s+(.{2,45})$/i.exec(cleanTopic);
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

  if (entities.length === 0) {
    const quotedAngles = buildQuotedEntityAngles(topic, year);
    if (quotedAngles) return quotedAngles;
  }

  const base = cleanTopic.length <= 85 ? cleanTopic : shortCore;
  if (/\b(pasar|market|kompetitor|competitor|bisnis|business|industri|industry|harga|pricing|startup)\b/i.test(topic)) {
    return [
      trimToWordBoundary(`${base} ${year} market overview report`, 88),
      trimToWordBoundary(`${base} ${year} statistics growth numbers`, 88),
      trimToWordBoundary(`${base} top competitors pricing comparison`, 88),
      trimToWordBoundary(`${base} risks challenges trends ${year}`, 88),
    ];
  }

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

  return [
    trimToWordBoundary(base, 85),
    trimToWordBoundary(`${base} ${year} benchmark data statistics`, 88),
    trimToWordBoundary(`${base} architecture implementation best practices`, 88),
    trimToWordBoundary(`${base} comparison pros cons limitations ${year}`, 88),
  ];
}

export function extractKeywords(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  return Array.from(new Set(tokens)).slice(0, 14);
}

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
  const corpus = round1Evidence.map((e) => `${e.title} ${e.snippet}`).join(" ").toLowerCase();

  const candidates: string[] = [
    !/benchmark|latency|performance|metric|score|throughput/.test(corpus)
      ? trimToWordBoundary(`${base} quantitative benchmarks performance metrics ${year}`, 88)
      : trimToWordBoundary(`${base} production case study lessons learned ${year}`, 88),
    !/security|vulnerability|limitation|drawback|risk|caveat/.test(corpus)
      ? trimToWordBoundary(`${base} security risks limitations pitfalls critique`, 88)
      : trimToWordBoundary(`${base} official documentation github specification ${year}`, 88),
  ];

  return candidates.filter((q) => !existing.has(q.toLowerCase().trim())).slice(0, 2);
}
