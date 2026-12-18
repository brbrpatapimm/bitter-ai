export const CODING_OR_ANALYSIS_INTENT_RE =
  /\b(code|kode|coding|debug|refactor|bug|error|typescript|javascript|python|rust|java|gradle|fabric|forge|neoforge|mixin|react|next\.?js|tailwind|css|html|sql|postgres|supabase|git|commit|branch|pr|pull request|compile|build|lint|unit test|run test|npm test|vitest|jest|pytest|cargo test|analisa|analisis|analyze|explain|jelaskan|review|audit|architect|arsitektur|algoritma|algorithm|pdf|docx|excel|csv|kuesioner|kuisioner|buatkan website|landing page|scrape|search web|riset|research|file|folder|src\/|app\/|lib\/|component|komponen|ui|ux|gui|hud|mockup|wireframe|desain|design|layout|referensi|tampilan|tema|theme|animasi|loading\s+screen|dashboard|sidebar|modal|navbar|plugin|extension|mod|mods|minecraft|keybind|config|auto\s*farm|mcp|rspy|remote[-_ ]?spy|inbound[-_ ]?spy|spy[-_ ]?namecall|spy[-_ ]?closure|fire[-_ ]?remote|luau|lua|script|decompile|inject|hook|anticheat|anti[-_ ]?cheat|execute_file|live_reload|write_file|edit_file)\b|mcp__[a-z0-9_]+|```|\.(?:ts|tsx|js|jsx|py|rs|go|java|lua|luau|html|css|scss|json|sql|md|ps1|sh)\b/i;

export const NON_DESKTOP_RESEARCH_OR_INFO_RE =
  /\b(?:deep\s*research|cari\s+(?:data|nama|orang|info|informasi|profil|biodata|identitas|akun|jejak)|menemukan\s+data|no\.?\s*(?:telp|telepon|hp|wa|whatsapp)|nomor\s*(?:telp|telepon|hp|wa|whatsapp)|alamat\s*email|media\s*sosial|sosmed|pddikti|nim\b|nisn\b|kelulusan|berkuliah|kuliah\s+di\s*mana|menebak\s+nama|nama\s+asli|nama\s+lengkap|biodata|identitas|data\s+seseorang|skip\s+(?:nama|orang|pencarian|ini|dulu|aja))\b|^\s*(?:apakah\s+(?:kamu|kmau|anda|kau|lo|lu)|apa\s+(?:kamu|kmau|anda))\s+(?:menemukan|dapat|mendapatkan|tau|tahu|sudah\s+(?:nge\s*)?cek|ketemu|punya\s+data)\b/i;

const EXPLICIT_DESKTOP_ACTION_RE =
  /\b(?:(?:buka|membuka|open|jalankan|launch|tutup|menutup|close|matikan|kill|quit|exit|fokus|focus|minimize|maximize|pindah(?:\s+ke)?|switch(?:\s+to)?)\s+(?:discord|chrome|brave|edge|spotify|whatsapp|wa(?:\s+web)?|telegram|notepad|vlc|steam|obs|zoom|slack|teams|calculator|calc|explorer|youtube|google\s+forms?|tab|aplikasi|app|window|jendela)|klik|click|double\s*click|right\s*click|hover|drag|seret|geser|scroll|gulir|tekan\s+tombol|press\s+key|ketik(?:kan)?\s+\S|type\s+\S|kirim\s+(?:chat|pesan|wa|whatsapp)|cari\s+kontak|cari\s+kotan|isi\s+(?:google\s+)?form|aktifkan\s+cdp|buka\s+tab|tab\s+baru|tutup\s+tab|buka\s+app|buka\s+aplikasi|tutup\s+app|tutup\s+aplikasi|matikan\s+aplikasi|gerakkan\s+mouse|gerakan\s+mouse|pindahkan\s+kursor|layar\s+penuh|unmute|mute\s+(?:audio|volume|mic|tab|video|lagu|suara)|(?:pause|jeda)\s+(?:lagu|musik|video|youtube|spotify|playlist|track|audio|film|media)|(?:naikkan|turunkan|kecilkan|besarkan|atur|set)\s+volume|(?:putar|mainkan|play)\s+(?:lagu|musik|video|youtube|spotify|playlist|track)|\bdi\s*(?:play|pause|klik|tutup|buka|kirim)\b)\b|^\s*(?:pause|jeda)\s*$/i;

const DESKTOP_APP_TARGET_RE =
  /\b(?:brave|chrome|edge|youtube|spotify|discord|whatsapp|wa\s+web|telegram|notepad|vlc|google\s+forms?|steam|obs|zoom|slack|teams)\b/i;

const DESKTOP_CONTROL_VERB_RE =
  /\b(?:buka|open|jalankan|launch|tutup|close|matikan|kill|quit|exit|klik|click|play|pause|jeda|putar|mainkan|next\s+(?:lagu|track|video)|skip\s+(?:lagu|track|video|iklan|ad)|mute|unmute|volume|scroll|kirim|send|chat|balas|reply|ketik|type|isi|fill|tab|fokus|focus|pindah|switch|cdp|cari\s+(?:lagu|video|kontak|kotan|channel)|tonton|watch)\b/i;

function hasDirectDesktopControlIntent(text: string): boolean {
  if (!text) return false;
  if (EXPLICIT_DESKTOP_ACTION_RE.test(text)) return true;
  return DESKTOP_APP_TARGET_RE.test(text) && DESKTOP_CONTROL_VERB_RE.test(text);
}

export function isPureDesktopControlTurn(
  userMessage: string,
  recentContextText = "",
  hasAttachments = false,
  options?: { previousTurnUsedDesktopTools?: boolean }
): boolean {
  if (hasAttachments) return false;
  const trimmed = userMessage.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.length > 260) return false;
  if (CODING_OR_ANALYSIS_INTENT_RE.test(trimmed)) return false;
  if (NON_DESKTOP_RESEARCH_OR_INFO_RE.test(trimmed)) return false;

  if (hasDirectDesktopControlIntent(trimmed)) return true;

  if (trimmed.length <= 80) {
    if (options?.previousTurnUsedDesktopTools === true) return true;
    const ctxTrimmed = recentContextText.trim();
    const isLongOrStructuredPlanningCtx =
      ctxTrimmed.length > 220 || /^\s*1\.\s+/m.test(ctxTrimmed);
    if (
      ctxTrimmed &&
      !isLongOrStructuredPlanningCtx &&
      hasDirectDesktopControlIntent(ctxTrimmed) &&
      !CODING_OR_ANALYSIS_INTENT_RE.test(ctxTrimmed) &&
      !NON_DESKTOP_RESEARCH_OR_INFO_RE.test(ctxTrimmed)
    ) {
      return true;
    }
  }
  return false;
}

export function expandSequentialMessages(rawText: string): string[] | null {
  const clean = rawText.trim().replace(/^["']|["']$/g, "");
  const m =
    /^([A-Za-z0-9 _-]{0,30}?)(\d{1,3})\s*(?:sampai|hingga|to|-|–)\s*(?:\1)?(\d{1,3})$/i.exec(
      clean
    );
  if (m) {
    const prefix = m[1] || "";
    const start = Number.parseInt(m[2], 10);
    const end = Number.parseInt(m[3], 10);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && end - start <= 14) {
      const out: string[] = [];
      for (let i = start; i <= end; i++) out.push(`${prefix}${i}`);
      return out;
    }
  }

  const repeatMatch = /^(.+?)\s+(\d{1,2})\s*(?:x|kali)$/i.exec(clean);
  if (repeatMatch) {
    const phrase = repeatMatch[1].trim().replace(/^["']|["']$/g, "");
    const count = Number.parseInt(repeatMatch[2], 10);
    if (phrase.length >= 1 && Number.isFinite(count) && count >= 2 && count <= 15) {
      return Array.from({ length: count }, () => phrase);
    }
  }

  return null;
}
