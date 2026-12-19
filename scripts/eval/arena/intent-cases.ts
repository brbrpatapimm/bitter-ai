import { classifyChatTurnIntent } from "@/lib/chat/intent-router";
import type { ArenaCase } from "../arena-types";

export function buildIntentCases(): ArenaCase[] {
  return [
    {
      id: "AR-INT-01",
      pillar: "Intent Routing",
      name: "Contact-info query mentioning 'whatsapp' never hijacks into Desktop Control mode",
      run: () => {
        const res = classifyChatTurnIntent({
          message: "apakah kmau menemukan data nya? whatsapp,no telp,email atau apapun",
          historyRows: [],
          canUseLocalFs: true,
          isPlanMode: false,
          hasImageAttachments: false,
          hasAnyAttachments: false,
        });
        return !res.isDesktopControlTurn && res.turnMode !== "desktop";
      },
    },
    {
      id: "AR-INT-02",
      pillar: "Intent Routing",
      name: "Short research follow-up never inherits Desktop mode from assistant prose mentioning browser/WhatsApp",
      run: () => {
        const res = classifyChatTurnIntent({
          message: 'saya cuman menebak nama asli nya ""Zhillan Zhalila" lahir antara 2005 dan 2006',
          historyRows: [
            { role: "user", content: 'saya cuman menebak nama asli nya ""Zhillan Zhalila" lahir antara 2005 dan 2006' },
            { role: "assistant", content: "Buka browser Brave atau WhatsApp lalu klik profil Instagram @_zhillan untuk mengecek kontak." },
            { role: "user", content: "cari data lengkap orang dengan instagram _zhillan" },
          ],
          canUseLocalFs: true,
          isPlanMode: false,
          hasImageAttachments: false,
          hasAnyAttachments: false,
        });
        return !res.isDesktopControlTurn && !res.previousTurnUsedDesktopTools;
      },
    },
    {
      id: "AR-INT-03",
      pillar: "Intent Routing",
      name: "'oke langsung skip nama orang' does not misfire media-skip desktop control",
      run: () => {
        const res = classifyChatTurnIntent({
          message: "oke langsung skip nama orang",
          historyRows: [],
          canUseLocalFs: true,
          isPlanMode: false,
          hasImageAttachments: false,
          hasAnyAttachments: false,
        });
        return !res.isDesktopControlTurn;
      },
    },
    {
      id: "AR-INT-04",
      pillar: "Intent Routing",
      name: "Explicit desktop commands ('buka brave...', 'kirim pesan ke budi di whatsapp') route to desktop mode",
      run: () => {
        const a = classifyChatTurnIntent({
          message: "buka brave cari lagu tulus di youtube",
          historyRows: [],
          canUseLocalFs: true,
          isPlanMode: false,
          hasImageAttachments: false,
          hasAnyAttachments: false,
        });
        const b = classifyChatTurnIntent({
          message: "kirim pesan halo ke budi di whatsapp",
          historyRows: [],
          canUseLocalFs: true,
          isPlanMode: false,
          hasImageAttachments: false,
          hasAnyAttachments: false,
        });
        return a.turnMode === "desktop" && b.turnMode === "desktop";
      },
    },
    {
      id: "AR-INT-05",
      pillar: "Intent Routing",
      name: "Contact disambiguation follow-up continues desktop mode ONLY after real desktop tool call",
      run: () => {
        const res = classifyChatTurnIntent({
          message: "Genta Patra Nugraha",
          historyRows: [
            { role: "user", content: "Genta Patra Nugraha" },
            {
              role: "assistant",
              content: "Pilih kontak tujuan:",
              tool_calls: [{ id: "ask_wa_123", kind: "ask_user" }],
            },
            { role: "user", content: "kirim pesan halo ke genta di whatsapp" },
          ],
          canUseLocalFs: true,
          isPlanMode: false,
          hasImageAttachments: false,
          hasAnyAttachments: false,
        });
        return res.previousTurnUsedDesktopTools && res.isDesktopControlTurn;
      },
    },
  ];
}
