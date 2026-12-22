import type { DetectedUserQuestion } from "./types";

const MONOLOGUE_LEAK_PHRASES: RegExp[] = [
  /\bi['’]ll call the tool\b/i,
  /\bneed to actually make the tool call\b/i,
  /\bi['’]ll respond with tool calls?\b/i,
  /\bsince i['’]m in final mode\b/i,
  /\bi already said\s+["']?i['’]ll\b/i,
  /\blet us (?:do it|execute|construct them|make the edits|do it properly)\b/i,
  /\breplace_string_in_file\b/i,
  /\bmulti_replace\b/i,
  /\bshould just do it\b/i,
  /\bi['’]ll apply them now\b/i,
  /\bi['’]ll verify the exact strings\b/i,
  /\blet['’]s call the tool\b/i,
];

/**
 * Detects runaway internal chain-of-thought self-talk loops emitted into user-facing text.
 */
export function detectMonologueLoop(text: string): { isLoop: boolean; reason?: string } {
  if (!text || text.length < 180) return { isLoop: false };
  const prose = text.replace(/```[\s\S]*?```/g, " ").trim();
  if (prose.length < 140) return { isLoop: false };

  let phraseHits = 0;
  for (const re of MONOLOGUE_LEAK_PHRASES) {
    if (re.test(prose)) phraseHits++;
  }
  if (phraseHits >= 2) {
    return { isLoop: true, reason: `leaked_tool_monologue (${phraseHits} signals)` };
  }

  if (prose.length >= 420) {
    const words = prose
      .toLowerCase()
      .replace(/[^a-z0-9\s']/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 0);
    if (words.length >= 65) {
      const seen = new Set<string>();
      let repeats = 0;
      const totalShingles = words.length - 3;
      for (let i = 0; i < totalShingles; i++) {
        const shingle = `${words[i]} ${words[i + 1]} ${words[i + 2]} ${words[i + 3]}`;
        if (seen.has(shingle)) repeats++;
        else seen.add(shingle);
      }
      const repeatRatio = repeats / Math.max(1, totalShingles);
      if (repeatRatio >= 0.42) {
        return { isLoop: true, reason: `repetitive_degeneration (${Math.round(repeatRatio * 100)}%)` };
      }
    }
  }

  return { isLoop: false };
}

/**
 * Returns true if the user prompt is a substantive task rather than a tiny greeting.
 */
export function isSubstantiveTaskPrompt(message: string, hasAttachments: boolean): boolean {
  if (hasAttachments) return true;
  const trimmed = message.trim();
  if (trimmed.length >= 18 || trimmed.startsWith("/")) return true;
  return /^(fix|buat|ubah|edit|cari|cek|check|build|run|test|git|list|read|baca|hapus|debug)/i.test(
    trimmed
  );
}

function buildConfirmationOptions(cleanQ: string, isIndonesian: boolean): string[] {
  const isCloseQ = /\b(tutup|close)\b/i.test(cleanQ);
  const isDeleteQ = /\b(hapus|delete|remove)\b/i.test(cleanQ);
  if (isIndonesian) {
    if (isCloseQ) return ["Ya, tutup sekarang (Recommended)", "Batal — biarkan tetap terbuka"];
    if (isDeleteQ) return ["Ya, hapus sekarang", "Batal — jangan hapus (Recommended)"];
    return ["Ya, lanjutkan (Recommended)", "Tidak / Batal"];
  }
  if (isCloseQ) return ["Yes, close it now (Recommended)", "Cancel — keep it open"];
  if (isDeleteQ) return ["Yes, delete it", "Cancel — keep it (Recommended)"];
  return ["Yes, proceed (Recommended)", "No / Cancel"];
}

function extractNumberedOptionsQuestion(
  lines: string[],
  prose: string
): DetectedUserQuestion[] | null {
  const optionLines: string[] = [];
  for (const line of lines) {
    const m = /^(?:\d+[.)]\s+|[-*]\s+\*\*[^*]+\*\*[:\-–—]\s*)(.+)$/.exec(line);
    if (m && /^\d+[.)]\s+/.test(line)) {
      const cleaned = m[1].replace(/\*\*/g, "").replace(/`/g, "").trim();
      if (cleaned.length >= 2 && cleaned.length <= 130) optionLines.push(cleaned);
    }
  }
  if (optionLines.length < 2 || optionLines.length > 5) return null;

  const questionLine = [...lines]
    .reverse()
    .find((l) => {
      const plain = cleanInlineMarkdown(l).replace(/^#+\s*/, "").trim();
      return plain.endsWith("?") && plain.length >= 8 && plain.length <= 240;
    });
  if (
    !questionLine &&
    !/\b(pilih|choose|select|opsi|option|pilihan|yang mana|mana yang|which one)\b/i.test(prose)
  ) {
    return null;
  }

  const qText = cleanInlineMarkdown(questionLine || lines[0])
    .replace(/^#+\s*/, "")
    .trim();
  return [
    {
      question: qText,
      options: optionLines,
      isMultiSelect: /\b(boleh lebih dari satu|pilih beberapa|select all|multiple)\b/i.test(prose),
    },
  ];
}

function extractActionConfirmationQuestion(
  lines: string[],
  isIndonesian: boolean
): DetectedUserQuestion[] | null {
  const tailLines = lines.slice(-3).join(" ");
  if (!tailLines.includes("?")) return null;

  const sentences = tailLines
    .split(/(?<=[.!?])(?:\*{0,2})\s+/)
    .map((s) => cleanInlineMarkdown(s))
    .filter((s) => s.endsWith("?"));
  const lastQ = sentences[sentences.length - 1];
  if (!lastQ || lastQ.length < 8 || lastQ.length > 220) return null;

  const isActionConfirm =
    /\b(konfirmasi|confirm|lanjut|lanjutkan|proceed|continue|tutup|close|hapus|delete|install|jalankan|run|eksekusi|execute|mau saya|ingin saya|apakah kamu|apakah anda|should i|would you like|do you want|want me to|ready to)\b/i.test(
      lastQ
    );
  if (!isActionConfirm) return null;

  const cleanQ = lastQ.replace(/\*\*/g, "").trim();
  return [{ question: cleanQ, options: buildConfirmationOptions(cleanQ, isIndonesian), isMultiSelect: false }];
}

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripQuestionHeadingPrefix(line: string): string {
  return cleanInlineMarkdown(
    line
      .replace(/^#+\s*/, "")
      .replace(/^(?:❓|❔|\?)\s*/, "")
      .replace(/^(?:\*{0,2})?(?:Q\d+|Question\s+\d+)(?:\*{0,2})?\s*[:\-–—.]\s*/i, "")
  );
}

function buildRecommendedPairOptions(recRaw: string | null, isIndonesian: boolean): string[] {
  if (recRaw) {
    const cleanRec = cleanInlineMarkdown(recRaw)
      .replace(/^(?:➡️|->|→|recommended\s*:|rekomendasi\s*:)\s*/i, "")
      .trim()
      .slice(0, 110);
    if (cleanRec.length >= 2) {
      const labeledRec = /\(recommended\)/i.test(cleanRec)
        ? cleanRec
        : `${cleanRec} (Recommended)`;
      return [
        labeledRec,
        isIndonesian ? "Tidak — pilih pendekatan lain" : "No — choose a different option",
      ];
    }
  }
  return isIndonesian
    ? ["Ya, setuju (Recommended)", "Tidak — pilih opsi lain"]
    : ["Yes, proceed with default (Recommended)", "No — choose a different option"];
}

function extractMultiQuestionBlocks(
  lines: string[],
  isIndonesian: boolean
): DetectedUserQuestion[] | null {
  const startPattern = /^(?:#+\s*)?(?:(?:❓|❔)\s*)?(?:\*{0,2})?(?:Q\d+|Question\s+\d+)(?:\*{0,2})?\s*[:\-–—.]/i;
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (startPattern.test(lines[i])) starts.push(i);
  }
  if (starts.length === 0) return null;

  const parsed: DetectedUserQuestion[] = [];
  for (let idx = 0; idx < starts.length && parsed.length < 6; idx++) {
    const begin = starts[idx];
    const end = idx + 1 < starts.length ? starts[idx + 1] : lines.length;
    const blockLines = lines.slice(begin, end);
    const qText = stripQuestionHeadingPrefix(blockLines[0]).slice(0, 220);
    if (qText.length < 6) continue;

    let recLine: string | null = null;
    const subChoices: string[] = [];
    for (const rawLine of blockLines.slice(1)) {
      if (/^(?:---+|\*\*\*+)$/.test(rawLine)) break;
      if (/^(?:➡️|->|→|recommended\s*:|rekomendasi\s*:)/i.test(rawLine)) {
        recLine = rawLine;
        continue;
      }
      const optMatch = /^(?:[a-eA-E][.)]|[-*•])\s+(.+)$/.exec(rawLine);
      if (optMatch) {
        const cleaned = cleanInlineMarkdown(optMatch[1]).slice(0, 110);
        if (cleaned.length >= 2) subChoices.push(cleaned);
      }
    }

    const options =
      subChoices.length >= 2
        ? subChoices.slice(0, 5)
        : buildRecommendedPairOptions(recLine, isIndonesian);
    parsed.push({ question: qText, options, isMultiSelect: false });
  }

  return parsed.length > 0 ? parsed : null;
}

function extractBulletedDecisionQuestions(
  lines: string[],
  prose: string,
  isIndonesian: boolean
): DetectedUserQuestion[] | null {
  if (!/\b(pilih|balas|keputusan|jawab|reply\s+with|choose|select|answer|clarify|decide)\b/i.test(prose)) {
    return null;
  }

  const parsed: DetectedUserQuestion[] = [];
  for (const line of lines) {
    const m = /^[-*•]\s+\*\*([^*]{2,60})\*\*\s*[:\-–—]\s*(.+\?)\s*$/.exec(line);
    if (!m) continue;
    const title = cleanInlineMarkdown(m[1]);
    const body = cleanInlineMarkdown(m[2]);
    const qText = `${title}: ${body}`.slice(0, 220);
    // Split clean comma/or/atau candidate lists if present inside the question body
    const strippedBody = body.replace(/\?$/, "").trim();
    const rawParts = strippedBody
      .split(/\s*(?:,|\batau\b|\bor\b)\s*/i)
      .map((p) => p.replace(/^(?:apakah|mau|pilih|seperti|misalnya)\s+/i, "").trim())
      .filter((p) => p.length >= 3 && p.length <= 70);
    const options =
      rawParts.length >= 2 && rawParts.length <= 5
        ? rawParts.map((opt, idx) => (idx === 0 ? `${opt} (Recommended)` : opt))
        : buildRecommendedPairOptions(null, isIndonesian);
    parsed.push({ question: qText, options, isMultiSelect: false });
    if (parsed.length >= 4) break;
  }

  return parsed.length >= 2 ? parsed : null;
}

/**
 * Fallback detector: extracts a structured interactive question card when an LLM ends
 * its response with a clear confirmation question, numbered choice list, or multi-question
 * interview round without calling `ask_user`.
 */
export function extractImplicitUserQuestion(assistantText: string): DetectedUserQuestion[] | null {
  if (!assistantText || assistantText.trim().length < 8) return null;
  const prose = assistantText.replace(/```[\s\S]*?```/g, "").trim();
  if (!prose || prose.length > 6500) return null;

  const isLockedCapabilityRefusal =
    /\/control-device/i.test(prose) &&
    /\b(terkunci|locked|tidak bisa|tidak dapat|cannot|unable|aktifkan|enable|belum aktif|jalankan perintah|kirim ulang|ketik)\b/i.test(
      prose
    );
  if (isLockedCapabilityRefusal) return null;

  const lines = prose
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const isIndonesian =
    /\b(apakah|konfirmasi|mau|pilih|lanjutkan|lanjut|tutup|hapus|batal|kamu|anda|yang mana|silakan|ingin|balas|keputusan)\b/i.test(
      prose
    );

  const multiQ = extractMultiQuestionBlocks(lines, isIndonesian);
  if (multiQ) return multiQ;

  if (prose.length > 2500) return null;

  const numbered = extractNumberedOptionsQuestion(lines, prose);
  if (numbered) return numbered;

  const bulleted = extractBulletedDecisionQuestions(lines, prose, isIndonesian);
  if (bulleted) return bulleted;

  return extractActionConfirmationQuestion(lines, isIndonesian);
}

const RESUME_CONTINUATION_RE =
  /^(?:(?:oke|ok|ya|iya|gas|sip|tolong|coba|silakan|please)\s+)*(?:lanjut(?:kan|in)?|teruskan|continue|resume|proceed|go\s+on|keep\s+going|coba\s+lagi|try\s+again|ulang(?:i)?|selesaikan|finish(?:\s+it)?)(?:\s+(?:tadi|yang\s+tadi|dong|ya|aja|saja|sekarang|now))?[.!?]*$/i;

export function shouldInjectResumeCheckpoint(
  userMessage: string,
  lastAssistantContent: string
): boolean {
  if (!lastAssistantContent || !/_Partial progress saved\b/i.test(lastAssistantContent)) {
    return false;
  }
  const trimmed = (userMessage || "").trim();
  if (!trimmed || trimmed.length > 80) return false;
  return RESUME_CONTINUATION_RE.test(trimmed);
}

export function looksLikePassiveDeferral(assistantText: string, userMessage: string): boolean {
  if (!assistantText || assistantText.trim().length < 24) return false;
  const tail = assistantText.trim().slice(-950);
  const asksToContinueLater =
    /\b(jika anda mau,\s*saya bisa|kalau (?:kamu |anda )?mau,\s*saya bisa|saya bisa (?:membuka|mencari|mengecek)[\s\S]{0,120}\bjika anda mau|mau saya (?:cari(?:kan)?|buka|lanjut(?:kan)?|eksekusi)|apakah rencana ini sesuai\?|balas ['"`]?lanjut['"`]?|if you(?:'d| would) like,?\s*i can (?:look up|find|fetch|search|proceed|continue)|i can (?:check|open|search)[\s\S]{0,120}\bif you(?:'d| would) like|shall i proceed)\b/i.test(
      tail
    );
  const listsUnopenedSources =
    /\b(belum (?:saya |sempat (?:saya )?)?(?:membuka|buka|mengecek|cek|memeriksa|periksa|verifikasi|mengakses|akses)\s+(?:artikel(?:nya)?|halaman(?:nya)?|situs(?:nya)?|domain(?:nya)?|tautan(?:nya)?|link(?:nya)?|sumber(?:nya)?)|(?:domain|situs|sumber|artikel|tautan|link)\s+yang\s+(?:perlu|harus|belum)\s+(?:dicek|dibuka|diperiksa|ditelusuri)|(?:haven't|have not|didn't|did not|not yet)\s+(?:opened|checked|visited|fetched|scraped|read|verified)\s+(?:the\s+|these\s+|those\s+)?(?:articles?|pages?|sites?|domains?|links?|sources?)|(?:domains?|sites?|sources?|articles?|links?)\s+(?:to check|to verify|to open|worth checking|that need checking))\b/i.test(
      tail
    );
  if (!asksToContinueLater && !listsUnopenedSources) return false;

  return /\b(link|url|sumber|source|sources|tautan|deep research|riset|research|cari|search|find|look up|cek|check|verify|telusuri|investigate|scraping|scrape|artikel|article|articles|berita|news|siapa|who is|install|instal|fix|perbaiki|benerin|tutup|close|buka|open|buat|create|jalankan|run|fetch|read)\b/i.test(
    userMessage
  );
}

export function looksLikeUnfulfilledActionAnnouncement(
  assistantText: string,
  userMessage: string
): boolean {
  const trimmed = (assistantText || "").trim();
  if (trimmed.length < 18 || trimmed.length > 1400 || trimmed.includes("```")) return false;

  const userAskedForAction =
    /\b(buat(?:kan)?|bikin(?:kan)?|create|build|make|write|tulis(?:kan)?|edit|ubah|fix|perbaiki|benerin|tambah(?:kan)?|implement(?:asi)?|install|instal|setup|refactor|redesign|poles|polish|konversi|convert|jalankan|run)\b/i.test(
      userMessage
    );
  if (!userAskedForAction) return false;

  return /\b(saya akan (?:langsung |segera )?(?:membuat|buat|membangun|bangun|menulis|tulis|mengedit|edit|memperbaiki|perbaiki|menjalankan|jalankan|memulai|mulai|mengerjakan|menyiapkan)|akan saya (?:langsung )?(?:buat|kerjakan|tulis|bangun|perbaiki)|mari kita (?:buat|bangun|mulai|tulis)|konsep yang saya pilih|i(?:'ll| will) (?:go ahead and |now |immediately |directly )?(?:create|build|make|write|edit|fix|update|implement|run|start|set up|generate)|let me (?:create|build|make|write|edit|fix|start|set up|generate)|i(?:'m| am) going to (?:create|build|make|write|implement))\b/i.test(
    trimmed
  );
}
