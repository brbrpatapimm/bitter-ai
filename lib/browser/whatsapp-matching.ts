export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

const WA_SUBTITLE_NOISE_RE =
  /(juga ada di grup ini|is also in this group|sedang mengetik|typing\b|merekam audio|recording audio|pesan ini dihapus|this message was deleted|menghapus pesan|bergabung menggunakan|created group|menambahkan|ditambahkan|klik di sini untuk info|click here for contact info)/i;

export function isWhatsAppSubtitleNoise(text: string): boolean {
  return WA_SUBTITLE_NOISE_RE.test(text);
}

export function isMatchingChatHeader(headerName: string, targetName: string): boolean {
  const cleanStr = (s: string) =>
    s
      .replace(WA_SUBTITLE_NOISE_RE, "")
      .replace(/[…]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

  const h = cleanStr(headerName);
  const t = cleanStr(targetName);
  if (!h || !t) return false;
  if (h === t) return true;

  const minLen = Math.min(h.length, t.length);
  if (minLen >= 3 && (h.startsWith(t) || t.startsWith(h))) return true;

  const hWords = h.split(/[\s._-]+/).filter(Boolean);
  const tWords = t.split(/[\s._-]+/).filter(Boolean);
  if (hWords.length === 0 || tWords.length === 0) return false;

  const shorter = tWords.length <= hWords.length ? tWords : hWords;
  const longer = tWords.length <= hWords.length ? hWords : tWords;
  if (
    shorter.every((sw) =>
      longer.some((lw) => lw === sw || (sw.length >= 3 && lw.startsWith(sw)))
    )
  ) {
    return true;
  }

  if (hWords.length === 1 && tWords.length === 1 && minLen >= 4) {
    return levenshteinDistance(h, t) <= 1;
  }

  return false;
}

function scoreFuzzyTypo(qTokens: string[], words: string[]): number {
  let bestFuzzy = 0;
  for (const qt of qTokens) {
    if (qt.length < 3) continue;
    const maxDist = qt.length >= 5 ? 2 : 1;
    for (const w of words) {
      if (Math.abs(w.length - qt.length) > maxDist + 1) continue;
      const dist = levenshteinDistance(qt, w.slice(0, Math.max(qt.length, w.length)));
      if (dist <= maxDist) {
        bestFuzzy = Math.max(bestFuzzy, dist === 1 ? 60 : 52);
      }
    }
  }
  return bestFuzzy;
}

function scoreCandidateName(q: string, qTokens: string[], rawName: string): number {
  const low = rawName.trim().toLowerCase().replace(/\s+/g, " ");
  const words = low.split(/[\s._-]+/).filter(Boolean);

  if (low === q) return 100;
  if (low.startsWith(q)) return 88;
  if (words.some((w) => w === q)) return 85;
  if (words.some((w) => w.startsWith(q))) return 80;
  if (low.includes(q)) return 72;
  if (qTokens.length > 1 && qTokens.every((qt) => low.includes(qt))) return 76;
  return scoreFuzzyTypo(qTokens, words);
}

export function rankFuzzyContactMatches<
  T extends { name: string; section?: "chat" | "group" | "unknown" },
>(
  query: string,
  candidates: T[],
  preferDirectChats = true
): { selected: T | null; ambiguous: T[] } {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q || candidates.length === 0) return { selected: null, ambiguous: [] };
  const qTokens = q.split(/\s+/).filter(Boolean);

  const seen = new Set<string>();
  const unique: T[] = [];
  for (const c of candidates) {
    const norm = c.name.trim().toLowerCase().replace(/\s+/g, " ");
    if (!norm || isWhatsAppSubtitleNoise(norm) || seen.has(norm)) continue;
    seen.add(norm);
    unique.push(c);
  }

  const scored: Array<{ item: T; score: number }> = [];
  for (const item of unique) {
    const score = scoreCandidateName(q, qTokens, item.name);
    if (score >= 52) scored.push({ item, score });
  }
  if (scored.length === 0) return { selected: null, ambiguous: [] };

  let candidatePool = scored;
  if (
    preferDirectChats &&
    scored.some((s) => s.item.section === "chat") &&
    scored.some((s) => s.item.section === "group")
  ) {
    candidatePool = scored.filter((s) => s.item.section !== "group");
  }

  candidatePool.sort((a, b) => b.score - a.score);

  const exactMatches = candidatePool.filter((s) => s.score === 100);
  if (exactMatches.length === 1) {
    return { selected: exactMatches[0].item, ambiguous: [] };
  }

  const topScore = candidatePool[0].score;
  const closeGroup = candidatePool.filter((s) => s.score >= Math.max(52, topScore - 18));
  if (closeGroup.length === 1) {
    return { selected: closeGroup[0].item, ambiguous: [] };
  }

  return {
    selected: null,
    ambiguous: closeGroup.slice(0, 5).map((s) => s.item),
  };
}
