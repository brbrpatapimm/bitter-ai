import "server-only";
import type { FollowUpChip } from "@/lib/types";

/**
 * Tracks repeated tool failures during an agent turn and injects an Adaptive Strategy-Switching
 * reflection nudge after 2 failures on the same strategy (up to 3 strategies before asking the user).
 */
export class AdaptiveStrategyTracker {
  private failureCounts = new Map<string, number>();
  private consecutiveFailures = 0;
  private reflectionsEmitted = 0;

  public record(toolName: string, actionKey: string, ok: boolean, errorText?: string): string | null {
    const key = `${toolName}:${actionKey}`;
    if (ok) {
      this.consecutiveFailures = 0;
      this.failureCounts.delete(key);
      return null;
    }

    const nextCount = (this.failureCounts.get(key) ?? 0) + 1;
    this.failureCounts.set(key, nextCount);
    this.consecutiveFailures += 1;

    if (this.reflectionsEmitted >= 2) {
      if (this.consecutiveFailures >= 4) {
        return `<strategy_reflection>Multiple approaches failed (${errorText || "repeated tool error"}). Stop retrying the same method — use ask_user (QuestionDock) with 2-3 clear options to ask the user how they want to proceed.</strategy_reflection>`;
      }
      return null;
    }

    if (nextCount === 2 || this.consecutiveFailures === 3) {
      this.reflectionsEmitted += 1;
      const hint =
        toolName === "control_app" || toolName === "inspect_app_ui"
          ? "Pivot strategy: if UI click/selector failed, switch to a built-in macro (whatsapp_send / google_forms_build), CDP batch/eval_js, or inspect_app_ui with a narrower search keyword. Never repeat the exact same failing call."
          : toolName === "edit_file"
            ? "Pivot strategy: read the exact target lines with read_file before retrying edit_file so whitespace/context matches verbatim."
            : toolName === "run_command"
              ? /\b(python|pip|cli-hub|cli-anything|not recognized|command not found|is not recognized)\b/i.test(
                  errorText || ""
                )
                ? "Pivot strategy (Proactive Initiative): a required CLI or Python runtime appears missing or not on PATH. Refresh PATH from Windows registry first, check `uv` / `winget` availability, and proactively install `cli-anything-hub` (or ask_user with a 1-click option to auto-install Python 3.12 via winget/uv and continue) rather than giving up."
                : "Pivot strategy: inspect the exact exit error output and fix the root cause instead of re-running the identical command."
              : "Pivot strategy: try an alternative tool or approach rather than repeating the same failing step.";
      return `<strategy_reflection>Approach "${key}" failed ${nextCount}x (${(errorText || "error").slice(0, 180)}). ${hint}</strategy_reflection>`;
    }

    return null;
  }
}

export interface LearnedHabitCandidate {
  note: string;
  scope: "global" | "workspace";
}

/**
 * Automatically extracts durable user preferences, corrections, and contact/app aliases
 * from natural conversation turns — zero extra LLM call needed!
 */
export function extractAutoLearnedHabits(
  userMessage: string,
  prevAssistantText = ""
): LearnedHabitCandidate[] {
  const raw = userMessage.trim();
  if (raw.length < 8 || raw.length > 420 || raw.startsWith("/")) return [];

  const found: LearnedHabitCandidate[] = [];
  const low = raw.toLowerCase();

  // 1. Explicit correction / habit directive ("jangan pakai X, pakai Y", "selalu pakai X", "ingat bahwa ...")
  const corrMatch =
    /\b(?:jangan\s+(?:pakai|pake|gunakan)\s+([a-z0-9 ._-]{2,28})[\s,]+(?:pakai|pake|gunakan)\s+([a-z0-9 ._-]{2,36}))/i.exec(raw);
  if (corrMatch) {
    found.push({
      note: `User preference: prefer ${corrMatch[2].trim()} instead of ${corrMatch[1].trim()}.`,
      scope: "global",
    });
  }

  const alwaysMatch =
    /\b(?:mulai sekarang|ingat(?:kan)?\s+bahwa|selalu\s+(?:pakai|gunakan|jawab)|always\s+use|remember\s+that|never\s+use)\s+([^.!?\n]{6,110})/i.exec(raw);
  if (alwaysMatch && found.length === 0) {
    found.push({
      note: `User rule: ${alwaysMatch[0].trim().slice(0, 120)}`,
      scope: "global",
    });
  }

  // 2. Browser default habit ("browser utama saya brave", "pakai brave aja")
  const browserHabit =
    /\b(?:browser\s+(?:utama|default)\s+(?:saya\s+)?(?:adalah\s+)?|pakai\s+)(brave|chrome|edge)(?:\s+(?:aja|saja|ya))?\b/i.exec(raw);
  if (browserHabit && (/\b(utama|default|aja|saja)\b/i.test(low) || /\bchrome\b/i.test(prevAssistantText))) {
    const bName = browserHabit[1].charAt(0).toUpperCase() + browserHabit[1].slice(1).toLowerCase();
    found.push({
      note: `Preferred desktop browser: ${bName}.`,
      scope: "global",
    });
  }

  // 3. Explicit alias / full name correction ("nama aslinya ...", "kontak X = Y")
  const aliasMatch =
    /\b(?:nama\s+(?:lengkap|asli)(?:nya)?\s*[:=]\s*|kontak\s+([a-z0-9_-]{2,20})\s*(?:=|adalah|itu)\s*)([A-Za-z0-9 ._-]{3,50})/i.exec(raw);
  if (aliasMatch) {
    const shortName = aliasMatch[1]?.trim();
    const fullName = aliasMatch[2]?.trim();
    if (fullName) {
      found.push({
        note: shortName
          ? `Contact alias: "${shortName}" refers to "${fullName}".`
          : `User clarification: exact name is "${fullName}".`,
        scope: "global",
      });
    }
  }

  return found.slice(0, 2);
}

/**
 * Deterministically produces 2-3 ultra-crisp 1-click Follow-Up Chips based on what tools ran
 * in the completed turn — giving proactive Bitter AI initiative with zero latency!
 */
export function generateSmartFollowUpChips(params: {
  toolsUsed: string[];
  hadDeepResearch: boolean;
  hadFileEdits: boolean;
  hadVerification: boolean;
  hadDesktopControl: boolean;
  lastDesktopAction?: string;
  hasAskUser: boolean;
  isPlanMode: boolean;
  userMessage: string;
}): FollowUpChip[] {
  // Never clutter when an interactive QuestionDock or Plan Approval card is already waiting
  if (params.hasAskUser || params.isPlanMode) return [];

  if (params.hadDeepResearch) {
    return [
      {
        label: "Compare in summary table",
        prompt: "Buatkan tabel perbandingan ringkas dari temuan riset di atas beserta rekomendasinya.",
      },
      {
        label: "Dig deeper into risks & tradeoffs",
        prompt: "Lakukan analisis lebih dalam soal risiko, kelemahan, dan tradeoff dari opsi-opsi di atas.",
      },
      {
        label: "Save report as Markdown",
        prompt: "Simpan laporan riset lengkap di atas ke file Markdown di workspace aktif.",
      },
    ];
  }

  if (params.hadFileEdits && !params.hadVerification) {
    return [
      {
        label: "Run verification",
        prompt: "Jalankan run_verification (typecheck, lint, test) untuk memastikan semua perubahan lulus bersih.",
      },
      {
        label: "Review git diff",
        prompt: "Cek git diff dari perubahan barusan dan pastikan tidak ada bug atau edge case.",
      },
    ];
  }

  if (params.hadFileEdits && params.hadVerification) {
    return [
      {
        label: "Inspect git status",
        prompt: "Cek git status dan ringkas semua file yang berubah.",
      },
      {
        label: "Add unit tests",
        prompt: "Tambahkan unit test untuk memverifikasi perilaku fitur/perbaikan yang baru kita buat.",
      },
    ];
  }

  if (params.hadDesktopControl) {
    if (params.lastDesktopAction === "google_forms_build") {
      return [
        {
          label: "Add Apps Script auto-scoring",
          prompt: "Buatkan Google Apps Script auto-scoring untuk Google Form yang baru dibuat.",
        },
        {
          label: "Inspect form tabs",
          prompt: "Cek tab browser aktif untuk memverifikasi struktur form.",
        },
      ];
    }
    if (params.lastDesktopAction === "search_youtube" || params.lastDesktopAction === "media") {
      return [
        { label: "Pause / Play", prompt: "pause lagunya" },
        { label: "Next track", prompt: "next lagu" },
      ];
    }
    if (params.lastDesktopAction === "whatsapp_send") {
      return [
        {
          label: "Check active tabs",
          prompt: "Lihat daftar tab browser yang sedang terbuka.",
        },
      ];
    }
  }

  // Analysis of attached documents / PDFs
  if (/\b(kuisioner|kuesioner|pdf|dokumen|analisa|analisis)\b/i.test(params.userMessage)) {
    return [
      {
        label: "Turn into Google Form",
        prompt: "Buatkan struktur ini langsung menjadi Google Form di Brave browser saya.",
      },
      {
        label: "Export action plan",
        prompt: "Ringkas poin perbaikan prioritas menjadi checklist langkah konkret.",
      },
    ];
  }

  return [];
}
