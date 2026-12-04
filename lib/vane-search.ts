import type { VaneSearchSource } from "@/lib/web-tools";

export type VaneOptimizationMode = "speed" | "balanced" | "quality";
export type VaneFocusSource = Exclude<VaneSearchSource, "all">;

export interface VaneClassification {
  cleanQuery: string;
  mode: VaneOptimizationMode;
  sources: VaneFocusSource[];
  isExplicitSearchCommand: boolean;
  isExplicitResearchCommand: boolean;
  language: "id" | "en";
}

const INDONESIAN_SIGNAL_RE =
  /\b(apa|bagaimana|kenapa|mengapa|bandingkan|perbandingan|terbaik|terbaru|rekomendasi|kelebihan|kekurangan|riset|analisis|analisa|pengalaman|menurut|untuk|dengan|yang|cara|jelaskan|daftar|berapa|harga|berita|cari|tentang|nama|orang|kalau|sudah|kasi|kasih|profil|kasus|siapa|indonesia)\b/i;

const ACADEMIC_SIGNAL_RE =
  /\b(paper|papers|arxiv|journal|jurnal|study|studi|penelitian|ilmiah|scientific|academic|akademik|literature review|tinjauan pustaka|citation|sitasi|ieee|acm|pubmed|meta-analysis|theorem|empiris|benchmark paper)\b/i;

const DISCUSSIONS_SIGNAL_RE =
  /\b(reddit|forum|diskusi|discussion|review|ulasan|pengalaman|opinion|opini|worth it|layak|pros cons|pro kontra|keluhan|masalah umum|community|komunitas|hacker news|stackoverflow)\b/i;

const CODE_SIGNAL_RE =
  /\b(github|repo|repository|library|framework|sdk|api|cli|npm|rust|typescript|python|nextjs|next\.js|react|tauri|docker|postgres|supabase|sql|error|bug|stack trace|open[- ]source)\b/i;

const NEWS_SIGNAL_RE =
  /\b(berita|news|terbaru|terkini|latest|release|rilis|launch|announced|update|harga|pricing|2025|2026|hari ini|minggu ini|bulan ini|trending)\b/i;

const SOCIAL_SIGNAL_RE =
  /\b(reddit|twitter|x\.com|tweet|tiktok|instagram|ig|facebook|fb|youtube|yt|linkedin|threads|bluesky|bsky|social\s*media|sosmed|medsos|media\s*sosial|viral|trending|creator|influencer|netizen|konten\s*kreator|channel|akun|account|who\s+is|siapa|nama\s+orang|profil|profile)\b/i;

const QUALITY_SIGNAL_RE =
  /\b(deep research|riset mendalam|riset lengkap|analisis mendalam|analisa mendalam|comprehensive|in-depth|laporan lengkap|studi komparatif|perbandingan lengkap|literature review|tinjauan pustaka)\b/i;

const SPEED_SIGNAL_RE =
  /\b(cepat|ringkas|singkat|quick|brief|summary|tldr|tl;dr|sekilas)\b/i;

/**
 * Checks if the prompt explicitly invokes Bitter's Vane `/search` command.
 */
export function isVaneSearchPrompt(userMessage: string, hasAttachments = false): boolean {
  if (hasAttachments) return false;
  return /^\/search(?:\s+.+)?$/i.test(userMessage.trim());
}

/**
 * Vane (Perplexica) Query Classifier:
 * Extracts optimization mode (Speed / Balanced / Quality), focus sources
 * (Web / Academic / Discussions / Code / News), and clean search topic.
 */
export function classifyVaneQuery(rawPrompt: string): VaneClassification {
  let text = rawPrompt.trim();
  const isExplicitSearchCommand = /^\/search\b/i.test(text);
  const isExplicitResearchCommand = /^\/research\b/i.test(text);

  text = text.replace(/^\/(?:search|research)\s*/i, "").trim();

  // Parse optional inline flags: --speed, --balanced, --quality, --academic, --discussions, --code, --news, --web
  let explicitMode: VaneOptimizationMode | null = null;
  const explicitSources = new Set<VaneFocusSource>();

  text = text
    .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, (_m, flag: string) => {
      const low = flag.toLowerCase();
      if (low === "speed" || low === "balanced" || low === "quality") {
        explicitMode = low;
      } else if (
        low === "academic" ||
        low === "discussions" ||
        low === "code" ||
        low === "news" ||
        low === "social" ||
        low === "web"
      ) {
        explicitSources.add(low);
      }
      return "";
    })
    .replace(/\s+/g, " ")
    .trim();

  let mode: VaneOptimizationMode;
  if (explicitMode) {
    mode = explicitMode;
  } else if (isExplicitResearchCommand || QUALITY_SIGNAL_RE.test(text)) {
    mode = "quality";
  } else if (isExplicitSearchCommand && SPEED_SIGNAL_RE.test(text)) {
    mode = "speed";
  } else if (isExplicitSearchCommand) {
    mode = "balanced";
  } else if (SPEED_SIGNAL_RE.test(text)) {
    mode = "speed";
  } else {
    mode = "balanced";
  }

  let sources: VaneFocusSource[];
  if (explicitSources.size > 0) {
    sources = Array.from(explicitSources);
  } else {
    const auto = new Set<VaneFocusSource>(["web"]);
    if (SOCIAL_SIGNAL_RE.test(text) || /["“”][^"“”]{2,60}["“”]/.test(text)) {
      auto.add("social");
    }
    if (ACADEMIC_SIGNAL_RE.test(text)) auto.add("academic");
    if (DISCUSSIONS_SIGNAL_RE.test(text)) auto.add("discussions");
    if (CODE_SIGNAL_RE.test(text)) auto.add("code");
    if (NEWS_SIGNAL_RE.test(text)) auto.add("news");
    sources = Array.from(auto).slice(0, 4);
  }

  const language: "id" | "en" = INDONESIAN_SIGNAL_RE.test(text) ? "id" : "en";

  return {
    cleanQuery: text,
    mode,
    sources,
    isExplicitSearchCommand,
    isExplicitResearchCommand,
    language,
  };
}

/**
 * Generates 3 contextual Vane/Perplexica-style follow-up questions matching the user's language.
 */
export function buildVaneFollowUpQuestions(
  topic: string,
  sources: VaneFocusSource[],
  language: "id" | "en"
): string[] {
  const quotedSubject = /["“”]([^"“”]{2,60})["“”]/.exec(topic)?.[1]?.trim() || "";
  const cleaned = topic
    .replace(/^\/(?:search|research)\s+/i, "")
    .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
    .replace(
      /^(?:please\s+|tolong\s+|coba\s+)?(?:deep research\s+)?(?:(?:find|search|look\s+up|tell\s+me)\s+(?:about\s+)?(?:who\s+is\s+)?|who\s+is\s+|cari\s+tentang\s+(?:nama\s+orang\s+)?|bandingkan(?:\s+secara\s+mendalam)?|compare\s+|tinjauan pustaka(?:\s+mendalam)?(?:\s+mengenai)?|riset mendalam(?:\s+tentang)?)\s*/i,
      ""
    )
    .split(/(?:\.\s+|\n)/)[0]
    .replace(/[?!.]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  let shortTopic = quotedSubject || cleaned;
  if (shortTopic.length > 56) {
    const cut = shortTopic.slice(0, 56);
    const sp = cut.lastIndexOf(" ");
    shortTopic = (sp >= 28 ? cut.slice(0, sp) : cut).trim();
  }
  shortTopic = shortTopic.replace(/[:;,.\-–—]+$/, "").trim();
  if (!shortTopic) return [];

  const isComparison = /\b(?:vs\.?|versus|bandingkan|compare|perbandingan)\b/i.test(shortTopic);
  const isPersonOrNews =
    Boolean(quotedSubject) ||
    /\b(who\s+is|person|biography|bio|profile|founder|ceo|creator|artist|news|incident|case|headline|nama\s+orang|siapa|profil|biodata|tokoh|artis|kreator|kasus|berita)\b/i.test(
      topic
    );
  const hasAcademic = sources.includes("academic");
  const hasCode = sources.includes("code");

  if (language === "id") {
    if (isPersonOrNews && !isComparison) {
      return [
        `Bagaimana kronologi lengkap pemberitaan terkait ${shortTopic}?`,
        `Apakah ada klarifikasi resmi atau perkembangan terbaru tentang ${shortTopic}?`,
        `Apa saja sumber berita utama yang membahas ${shortTopic}?`,
      ];
    }
    if (isComparison) {
      return [
        `Mana yang lebih hemat biaya & mudah di-maintain untuk ${shortTopic}?`,
        `Apa kelemahan atau risiko utama dari masing-masing opsi pada ${shortTopic}?`,
        `Rekomendasi terbaik untuk skala produksi pada ${shortTopic}?`,
      ];
    }
    if (hasAcademic) {
      return [
        `Apa temuan empiris atau benchmark terbaru terkait ${shortTopic}?`,
        `Apa keterbatasan metodologi dan kritik utama pada studi ${shortTopic}?`,
        `Bagaimana penerapan praktis ${shortTopic} di industri saat ini?`,
      ];
    }
    if (hasCode) {
      return [
        `Bagaimana arsitektur dan contoh implementasi terbaik untuk ${shortTopic}?`,
        `Apa alternatif open-source terkuat untuk ${shortTopic} saat ini?`,
        `Apa kendala performa atau keamanan yang sering muncul di ${shortTopic}?`,
      ];
    }
    return [
      `Apa perbandingan alternatif terbaik selain ${shortTopic}?`,
      `Apa kelebihan, kekurangan, dan risiko utama ${shortTopic}?`,
      `Bagaimana tren dan perkembangan terbaru ${shortTopic} saat ini?`,
    ];
  }

  if (isPersonOrNews && !isComparison) {
    return [
      `What is the full timeline of recent coverage around ${shortTopic}?`,
      `Are there any official statements or latest updates on ${shortTopic}?`,
      `Which primary news outlets and sources cover ${shortTopic}?`,
    ];
  }

  if (isComparison) {
    return [
      `Which option has lower long-term cost and maintenance for ${shortTopic}?`,
      `What are the biggest real-world limitations in ${shortTopic}?`,
      `Which choice is recommended for production workloads in ${shortTopic}?`,
    ];
  }
  if (hasAcademic) {
    return [
      `What are the latest empirical benchmarks on ${shortTopic}?`,
      `What key limitations or critiques appear in recent ${shortTopic} studies?`,
      `How is ${shortTopic} applied in real-world production systems?`,
    ];
  }
  if (hasCode) {
    return [
      `What is the recommended production architecture for ${shortTopic}?`,
      `What are the strongest open-source alternatives to ${shortTopic}?`,
      `What common performance or security pitfalls occur with ${shortTopic}?`,
    ];
  }
  return [
    `What are the top alternatives to ${shortTopic} right now?`,
    `What are the main pros, cons, and risks of ${shortTopic}?`,
    `What are the latest trends and updates around ${shortTopic}?`,
  ];
}
