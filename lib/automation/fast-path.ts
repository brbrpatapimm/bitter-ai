import "server-only";

import { controlDesktopApp } from "./control";
import { CODING_OR_ANALYSIS_INTENT_RE, expandSequentialMessages } from "./intent";
import { evaluateAppControlSafety } from "./safety";
import type { ControlAppResult, DirectFastPathMatch } from "./types";

function detectBrowserApp(low: string): string {
  if (low.includes("chrome")) return "chrome";
  if (low.includes("edge")) return "edge";
  return "brave";
}

function detectMediaApp(low: string): string {
  if (low.includes("spotify")) return "spotify";
  if (low.includes("vlc")) return "vlc";
  if (low.includes("chrome")) return "chrome";
  return "brave";
}

function matchMediaFastPath(raw: string, low: string): DirectFastPathMatch | null {
  if (
    raw.length > 75 ||
    /\b(cari|search|ganti lagu|ganti nama|playlist|kirim|chat|pesan|http|www\.)\b/i.test(low)
  ) {
    return null;
  }
  const mediaApp = detectMediaApp(low);

  if (
    /^(?:tolong\s+|coba\s+|langsung\s+|tinggal\s+(?:di\s+)?)?(?:play|putar|mainkan)(?:\s+(?:lagu(?:nya)?|vidio(?:nya)?|video(?:nya)?|musik(?:nya)?))?(?:\s+di\s+(?:brave|chrome|youtube|spotify|vlc))?[!.]?$/i.test(
      raw
    )
  ) {
    return {
      label: `Play media on ${mediaApp}`,
      params: { app: mediaApp, action: "media", mediaAction: "play", tabMatch: "youtube" },
      formatReply: (r) =>
        r.title ? `Selesai. **${r.title}** sedang diputar.` : "Selesai. Media sedang diputar.",
    };
  }
  if (
    /^(?:tolong\s+|coba\s+)?(?:pause|jeda|stop|berhenti(?:kan)?)(?:\s+(?:lagu(?:nya)?|vidio(?:nya)?|video(?:nya)?|musik(?:nya)?))?(?:\s+di\s+(?:brave|chrome|youtube|spotify|vlc))?[!.]?$/i.test(
      raw
    )
  ) {
    return {
      label: `Pause media on ${mediaApp}`,
      params: { app: mediaApp, action: "media", mediaAction: "pause", tabMatch: "youtube" },
      formatReply: (r) =>
        r.title ? `Selesai. **${r.title}** di-pause.` : "Selesai. Media di-pause.",
    };
  }
  if (
    /^(?:tolong\s+|coba\s+)?(?:next|skip|lagu selanjutnya|video selanjutnya|next lagu|skip lagu)[!.]?$/i.test(
      raw
    )
  ) {
    return {
      label: `Next track on ${mediaApp}`,
      params: { app: mediaApp, action: "media", mediaAction: "next", tabMatch: "youtube" },
      formatReply: () => "Selesai. Pindah ke lagu/video berikutnya.",
    };
  }
  if (
    /^(?:tolong\s+|coba\s+)?(?:previous|prev|lagu sebelumnya|video sebelumnya)[!.]?$/i.test(raw)
  ) {
    return {
      label: `Previous track on ${mediaApp}`,
      params: { app: mediaApp, action: "media", mediaAction: "previous", tabMatch: "youtube" },
      formatReply: () => "Selesai. Kembali ke lagu/video sebelumnya.",
    };
  }
  if (/^(?:tolong\s+|coba\s+)?(?:mute|unmute|bisukan)(?:\s+(?:suara|audio|video|lagu))?[!.]?$/i.test(raw)) {
    return {
      label: `Toggle mute on ${mediaApp}`,
      params: { app: mediaApp, action: "media", mediaAction: "mute", tabMatch: "youtube" },
      formatReply: () => "Selesai. Status mute diubah.",
    };
  }
  if (/^(?:tolong\s+|coba\s+)?(?:volume up|besarkan volume|naikkan volume|kerasin suara)[!.]?$/i.test(raw)) {
    return {
      label: "Volume up",
      params: { action: "media", mediaAction: "volume_up" },
      formatReply: () => "Selesai. Volume dinaikkan.",
    };
  }
  if (/^(?:tolong\s+|coba\s+)?(?:volume down|kecilkan volume|turunkan volume|pelanin suara)[!.]?$/i.test(raw)) {
    return {
      label: "Volume down",
      params: { action: "media", mediaAction: "volume_down" },
      formatReply: () => "Selesai. Volume diturunkan.",
    };
  }
  return null;
}

function matchLaunchFastPath(raw: string): DirectFastPathMatch | null {
  const launchMatch =
    /^(?:tolong\s+|coba\s+)?(?:buka|open|jalankan|launch)\s+(?:app|aplikasi\s+)?(spotify|discord|whatsapp|telegram|notepad|calculator|kalkulator|brave|chrome|edge|vlc|vscode|vs code|capcut|obs|steam|explorer|paint)(?:\s+saya)?[!.]?$/i.exec(
      raw
    );
  if (!launchMatch) return null;
  const appTarget = launchMatch[1].trim();
  const mappedTarget = /^kalkulator$/i.test(appTarget)
    ? "calc"
    : /^vs ?code$/i.test(appTarget)
      ? "Visual Studio Code"
      : appTarget;
  return {
    label: `Launch ${appTarget}`,
    params: { action: "launch", target: mappedTarget },
    formatReply: () => `Selesai. **${appTarget}** sudah dibuka.`,
  };
}

function matchYoutubeFastPath(raw: string, browserApp: string): DirectFastPathMatch | null {
  const hasComplexYoutubeIntent =
    /\b(?:playlist|paling\s+rame|paling\s+ramai|terpopuler|terbanyak|paling\s+banyak|top\s+\d+|pilih\s+yang)\b/i.test(
      raw
    );
  if (hasComplexYoutubeIntent) return null;

  const ytPatterns = [
    /(?:cari|search|putar|play|mainkan)\s+(?:(?:di\s+)?youtube\s+)?(?:nama\s+)?(?:lagu|vidio|video|musik)?\s*(.+?)\s+(?:di\s+youtube)(?:\s+(?:dan|lalu|,)\s*(play|putar|mainkan|klik|click).*)?$/i,
    /youtube[\s\S]{0,60}?(?:langsung\s+)?(?:cari|search|putar|play|mainkan)\s+(?:nama\s+)?(?:lagu|vidio|video|musik|penelurusan\s+nama\s+lagu)?\s*(.+)$/i,
  ];
  for (const rx of ytPatterns) {
    const m = rx.exec(raw);
    if (!m?.[1]) continue;
    const wantsPlay = /\b(play|putar|mainkan|klik|click)\b/i.test(raw);
    const cleanedQuery = m[1]
      .replace(/\b(?:dan|lalu|kemudian|,)\s*(?:langsung\s+)?(?:play|putar|mainkan|klik|click).*$/i, "")
      .replace(/\b(?:yang paling teratas|paling atas|teratas)\b/gi, "")
      .trim()
      .replace(/^["'“”]+|["'“”]+$/g, "")
      .trim();
    if (cleanedQuery.length < 2 || cleanedQuery.length > 90) continue;
    return {
      label: `Search YouTube "${cleanedQuery}"`,
      params: {
        app: browserApp,
        action: "search_youtube",
        query: cleanedQuery,
        autoplay: wantsPlay,
        tabMatch: "youtube",
      },
      formatReply: (r) => {
        const topTitle = r.results?.[0]?.title || r.title || cleanedQuery;
        if (wantsPlay) {
          const paused = r.videoState?.paused === true;
          return paused
            ? `YouTube membuka **${topTitle}**, namun video masih dalam kondisi pause.`
            : `Selesai. Memutar **${topTitle}** di YouTube (${browserApp}).`;
        }
        return `Selesai. Hasil pencarian YouTube untuk **"${cleanedQuery}"** sudah dibuka di ${browserApp}.`;
      },
    };
  }
  return null;
}

function matchWhatsAppFastPath(
  raw: string,
  low: string,
  browserApp: string
): DirectFastPathMatch | null {
  const hasWaOrContactSignal =
    /\b(whatsapp|wa web|kontak|kotan|contact)\b/i.test(low) ||
    /\bkirim\s+(?:chat|pesan|wa)\b/i.test(low) ||
    /^kirim\s+"[^"]+"\s+ke\s+/i.test(raw) ||
    (/^(?:tolong\s+|coba\s+)?(?:kirim|send)\s+.+?\s+(?:ke|to)\s+[A-Za-z0-9 ._'-]{2,45}[.!]*$/i.test(
      raw
    ) &&
      !/\b(email|gmail|outlook|telegram|discord|slack|file|folder|github|repo)\b/i.test(low));
  if (!hasWaOrContactSignal || !/\b(kirim|send)\b/i.test(low)) return null;

  const waPatternA =
    /(?:kirim|send)\s+(?:chat|pesan|wa)?\s*["']?([^"']+?)["']?\s+(?:ke|to)\s+(?:kontak\s+|kotan\s+)?([A-Za-z0-9 ._'-]{2,55})(?:\s*\(recommended\))?(?:\s+(?:di|on)\s+whatsapp(?:\s+web)?)?[!.]?$/i.exec(
      raw
    );
  const waPatternB =
    /(?:cari\s+(?:nama\s+)?(?:kontak|kotan|contact)\s+)([A-Za-z0-9 ._'-]{2,45}?)(?:[\s,]+(?:dan|lalu|terus|kemudian)\s+(?:kamu\s+|tolong\s+|coba\s+)?|\s*,\s*|\s+)(?:(?:kamu|coba|tolong)\s+)?(?:kirim|send)\s+(?:chat|pesan|wa)?\s*["']?([^"']+?)["']?(?:\s+ke\s+dia)?[!.]?$/i.exec(
      raw
    );
  const waPatternC =
    /(?:kirim|send)\s+(?:chat|pesan|wa)?\s*(?:ke|to)\s+(?:kontak\s+|kotan\s+)?([A-Za-z0-9 ._'-]{2,45}?)(?:\s*(?::|dan\s+bilang|bilang|isi(?:nya)?)\s+)["']?(.+?)["']?(?:\s+(?:di|on)\s+whatsapp(?:\s+web)?)?[!.]?$/i.exec(
      raw
    );

  const contact = (
    waPatternC ? waPatternC[1] : waPatternB ? waPatternB[1] : waPatternA ? waPatternA[2] : ""
  )
    .replace(/\s*\(recommended\)\s*$/i, "")
    .replace(/\s+(?:dan|lalu|terus|kemudian)(?:\s+kamu)?$/i, "")
    .trim();
  const rawMsgText = (
    waPatternC ? waPatternC[2] : waPatternB ? waPatternB[2] : waPatternA ? waPatternA[1] : ""
  ).trim();

  if (contact.length < 2 || rawMsgText.length < 1 || /\b(dia|itu|sini|sana)\b/i.test(contact)) {
    return null;
  }

  const expanded = expandSequentialMessages(rawMsgText);
  return {
    label: `WhatsApp Web -> ${contact}`,
    params: {
      app: browserApp,
      action: "whatsapp_send",
      contact,
      text: expanded ? expanded[0] : rawMsgText,
      ...(expanded ? { messages: expanded } : {}),
    },
    formatReply: (r) =>
      r.detail
        ? `Selesai. ${r.detail}.`
        : expanded
          ? `Selesai. **${expanded.length} pesan** (${expanded[0]} .. ${expanded[expanded.length - 1]}) terkirim ke **${contact}** di WhatsApp Web.`
          : `Selesai. Pesan **"${rawMsgText}"** terkirim ke **${contact}** di WhatsApp Web.`,
  };
}

function matchOpenUrlFastPath(raw: string, browserApp: string): DirectFastPathMatch | null {
  const urlMatch =
    /^(?:tolong\s+|coba\s+)?buka\s+(tab\s+baru\s+)?(https?:\/\/[^\s]+)(?:\s+di\s+(brave|chrome|edge))?[!.]?$/i.exec(
      raw
    );
  if (!urlMatch) return null;
  const openNewTab = Boolean(urlMatch[1]);
  const url = urlMatch[2].trim();
  const targetBrowser = (urlMatch[3] || browserApp).toLowerCase();
  return {
    label: `Open ${url}`,
    params: {
      app: targetBrowser,
      action: "navigate_url",
      url,
      openNewTab,
    },
    formatReply: (r) =>
      `Selesai. Membuka **${r.title || url}** di ${targetBrowser}${openNewTab ? " (tab baru)" : ""}.`,
  };
}

/**
 * Recognizes crystal-clear, unambiguous instant desktop/browser commands so Bitter AI
 * can execute them in <1-2 seconds with ZERO LLM wait.
 */
export function matchDirectDesktopFastPath(userMessage: string): DirectFastPathMatch | null {
  const raw = userMessage.trim();
  if (!raw || raw.startsWith("/") || raw.length > 180) return null;
  if (CODING_OR_ANALYSIS_INTENT_RE.test(raw)) return null;

  const low = raw.toLowerCase();
  const browserApp = detectBrowserApp(low);

  return (
    matchMediaFastPath(raw, low) ||
    matchLaunchFastPath(raw) ||
    matchYoutubeFastPath(raw, browserApp) ||
    matchWhatsAppFastPath(raw, low, browserApp) ||
    matchOpenUrlFastPath(raw, browserApp)
  );
}

export async function tryDirectDesktopFastPath(userMessage: string): Promise<{
  matched: boolean;
  label?: string;
  reply?: string;
  result?: ControlAppResult;
  ambiguousContacts?: string[];
  pendingMessageText?: string;
  pendingContactQuery?: string;
}> {
  const spec = matchDirectDesktopFastPath(userMessage);
  if (!spec) return { matched: false };

  if (evaluateAppControlSafety(spec.params).sensitive) {
    return { matched: false };
  }

  const res = await controlDesktopApp(spec.params);

  if (res.ambiguousContacts && res.ambiguousContacts.length >= 2) {
    return {
      matched: true,
      label: spec.label,
      reply: `Ditemukan **${res.ambiguousContacts.length} kontak** yang mendekati **"${spec.params.contact}"** di WhatsApp Web. Pilih kontak tujuan di bawah:`,
      result: res,
      ambiguousContacts: res.ambiguousContacts,
      pendingMessageText: spec.params.text,
      pendingContactQuery: spec.params.contact,
    };
  }

  if (!res.ok || res.verifiedChanged === false) {
    return { matched: false };
  }
  if (spec.params.action === "search_youtube" && spec.params.autoplay && res.videoState?.paused) {
    return { matched: false };
  }

  return {
    matched: true,
    label: spec.label,
    reply: spec.formatReply(res),
    result: res,
  };
}
