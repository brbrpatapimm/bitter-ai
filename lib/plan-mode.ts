import type { PlanApprovalItem, PlanStep } from "@/lib/types";

export type PlanTriggerKind = "manual" | "auto";
export type PlanCardLang = "id" | "en";

const INDONESIAN_SIGNAL_RE =
  /\b(saya|aku|kamu|tolong|buatkan|bikin|ubah|ganti|tambah|tambahkan|hapus|perbaiki|rencana|rancang|bangun|rombak|migrasi|pakai|dengan|untuk|yang|tidak|jangan|bisa|sudah|belum|lanjut|gimana|kenapa|apakah|coba|cek|fitur|halaman|tombol|tampilan|tampilkan|lihat|kasih|beri|berikan|masuk|jalan|jalankan|mulai|siapkan|susun|setuju|setujui|kembangkan|pengembangan|aplikasi|sistem|kode|proyek)\b/i;

const DIRECT_EXECUTION_OVERRIDE_RE =
  /\b(langsung\s+(aja|saja|kerjain|kerjakan|eksekusi|fix|buat|buatkan|gas|jalan|ubah|patch|ganti|hapus|terapkan)|just\s+(do|build|fix|run|implement|apply|make)|skip\s+plan|tanpa\s+plan|no\s+plan|approved\.?\s*execute|setuju\.?\s*jalankan|lanjut\s+eksekusi|langsung\s+eksekusi)\b/i;

const EXPLICIT_PLAN_REQUEST_RE =
  /\b(mode\s+plan(?:ning)?|plan(?:ning)?\s+mode|masuk\s+(?:ke\s+)?(?:mode\s+)?plan(?:ning)?|tampilkan\s+\/?plan|tampilkan\s+rencana|show\s+\/?plan|buatkan\s+rencana|bikin\s+rencana|bikin\s+plan|buatkan\s+plan|plan\s+dulu|rencana\s+dulu|rancang\s+dulu|rencana\s+implementasi|draft\s+a?\s*plan|make\s+a?\s*plan|create\s+a?\s*plan|plan\s+before|planning\s+dulu|susun\s+rencana)\b/i;

const NON_PLAN_QUESTION_OR_SIMPLE_RE =
  /^\s*(apakah|kenapa|mengapa|gimana|bagaimana|berapa|apa\s+itu|jelaskan|coba\s+cek|cek\s+|review|analisa|bandingkan|kasih\s+referensi|berikan\s+referensi|buatkan\s+referensi|what\s+is|why\s+|how\s+does|check\s+|explain\s+|compare\s+)/i;

const BIG_ARCHITECTURAL_INTENT_RE =
  /\b(bangun\s+(aplikasi|sistem|web|website|platform|mod|project|fitur\s+lengkap)|build\s+(a\s+)?(full|complete|new\s+app|system|platform|architecture)|from\s+scratch|dari\s+nol|rombak\s+(total|besar|keseluruhan|arsitektur)|full[- ]stack|multi[- ]?(module|modul|service|layanan|layer)|migrasi\s+(database|schema|skema|sistem|besar)|database\s+migration|schema\s+migration|redesign\s+(keseluruhan|total|full)|refactor\s+(seluruh|besar|arsitektur|entire)|sistem\s+(login|auth|autentikasi|pembayaran|payment|checkout|role|permission)\s+dan\s+|end[- ]to[- ]end\s+(system|architecture|flow))\b/i;

/**
 * Detect user's prompt language for Match-Prompt plan UI labels ("id" vs "en").
 */
export function detectPlanLanguage(text: string): PlanCardLang {
  const sample = (text || "").trim();
  if (!sample) return "en";
  return INDONESIAN_SIGNAL_RE.test(sample) ? "id" : "en";
}

/**
 * Parse a manual `/plan ...` slash command (leading or natural inline like "tampilkan /plan")
 * without tripping ACP slash sanitizers.
 */
export function parseManualPlanSlash(raw: string): {
  isSlashPlan: boolean;
  prompt: string;
} {
  const trimmed = (raw || "").trim();
  const leading = /^\/plan(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (leading) {
    return {
      isSlashPlan: true,
      prompt: (leading[1] || "").trim(),
    };
  }
  const inlineInvokeRe =
    /\b(?:tampilkan|masuk(?:\s+ke)?|pakai|gunakan|buka|buat(?:kan)?|bikin|show|use|open|enter|run|start)\s+\/plan(?:\s|$)/i;
  if (inlineInvokeRe.test(trimmed)) {
    const cleaned = trimmed.replace(/(?:^|\s)\/plan(?=\s|$)/gi, " ").replace(/\s+/g, " ").trim();
    const isId = detectPlanLanguage(trimmed) === "id";
    return {
      isSlashPlan: true,
      prompt:
        cleaned ||
        (isId
          ? "Tampilkan rencana implementasi dari diskusi kita saat ini"
          : "Show the implementation plan for our current discussion"),
    };
  }
  return { isSlashPlan: false, prompt: trimmed };
}

/**
 * Non-locking Smart Auto-Plan detector.
 * Returns true ONLY when the user explicitly requests a plan OR submits a genuinely
 * large, multi-module, architectural, or risky build request — NEVER interrupts
 * normal edits, quick bugfixes, Q&A, commands, or "langsung aja" directives.
 */
const PLAN_MODE_MUTATING_TOOLS = new Set([
  "write_file",
  "edit_file",
  "delete_file",
  "apply_patch",
  "apply_file_batch",
  "rollback_checkpoint",
  "schedule_automation",
  "control_app",
]);

const PLAN_MODE_MUTATING_SHELL_RE =
  /\b(?:git\s+(?:commit|push|merge|rebase|reset|checkout|clean|cherry-pick|apply)|rm\s+-|del\s+|remove-item|set-content|out-file|mv\s+|move-item|npm\s+(?:install|publish|uninstall)|pnpm\s+(?:add|remove)|yarn\s+(?:add|remove)|chmod|chown)\b/i;

/**
 * Shared read-only enforcement for plan-only mode across parent turns, child subagents,
 * and background jobs. Blocks mutating file/shell/automation tools consistently.
 */
export function isMutatingToolBlockedInPlanMode(
  toolName: string,
  args?: Record<string, unknown>
): boolean {
  const norm = (toolName || "").trim().toLowerCase();
  if (!norm) return false;
  if (PLAN_MODE_MUTATING_TOOLS.has(norm)) return true;
  if (norm === "run_command" || norm === "shell") {
    const cmd = typeof args?.command === "string" ? args.command : "";
    if (!cmd.trim()) return true;
    return PLAN_MODE_MUTATING_SHELL_RE.test(cmd) || /[>]{1,2}\s*\S/.test(cmd);
  }
  return false;
}

/**
 * Removes fenced code blocks, markdown blockquotes, quoted strings, and inline
 * code literals so words like "perbaiki" or "just do it" inside quotes cannot
 * spoof intent classification or bypass read-only Plan Mode.
 */
export function stripQuotedSegments(raw: string): string {
  return (raw || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*>.*$/gm, " ")
    .replace(/“[^”\n]*”/g, " ")
    .replace(/"[^"\n]*"/g, " ")
    .replace(/'[^'\n]*'/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function shouldAutoTriggerPlanMode(opts: {
  message: string;
  skipAutoPlan?: boolean;
  isDesktopControlTurn?: boolean;
  lockSecondInterview?: boolean;
}): boolean {
  if (opts.skipAutoPlan || opts.isDesktopControlTurn || opts.lockSecondInterview) {
    return false;
  }
  const msg = (opts.message || "").trim();
  if (!msg) return false;
  const unquoted = stripQuotedSegments(msg);
  if (DIRECT_EXECUTION_OVERRIDE_RE.test(unquoted)) return false;
  if (EXPLICIT_PLAN_REQUEST_RE.test(unquoted)) return true;

  // Never interrupt short messages, questions, reviews, or quick tweaks
  if (unquoted.length < 95) return false;
  if (NON_PLAN_QUESTION_OR_SIMPLE_RE.test(unquoted)) return false;

  return BIG_ARCHITECTURAL_INTENT_RE.test(unquoted);
}

/**
 * Build the dynamic `<plan_mode>` system directive (injected ONLY when Plan Mode is active,
 * keeping the core system prompt budget untouched).
 * Produces a Vibe-Coder-friendly, zero-jargon Summary + Steps plan matching the prompt's language.
 */
export function buildPlanModeDirective(
  trigger: PlanTriggerKind,
  lang: PlanCardLang
): string {
  const langRule =
    lang === "id"
      ? "Write ENTIRELY in natural, everyday Indonesian matching the user's prompt."
      : "Write ENTIRELY in natural, everyday language matching the user's prompt.";

  const triggerNote =
    trigger === "auto"
      ? "Smart Auto-Plan activated because this task is large/architectural (the user can approve or adjust before any file changes)."
      : "Manual Plan Mode is active (read-only until the user approves).";

  return [
    "",
    "<plan_mode>",
    `${triggerNote} READ-ONLY: inspect relevant files with read-only tools only; do NOT edit files or run mutating commands.`,
    "1. Call ask_user AT MOST ONCE if genuinely ambiguous. If the user already answered, output the final plan right away.",
    `2. ${langRule}`,
    "3. Write for ANY user (including non-coders / Vibe Coders): ZERO coding jargon, ZERO internal symbol/file names, ZERO CLI commands, ZERO filler.",
    "4. Call `present_plan({ title, summary, steps })` directly with 1 short plain title, 1 concise human summary sentence, and 3–5 clear plain-language steps (and NEVER add a closing 'please approve' sentence — the Approve button renders automatically inside the Plan card).",
    "</plan_mode>",
  ].join("\n");
}

function cleanLine(raw: string): string {
  return raw
    .replace(/^#{1,4}\s+/, "")
    .replace(/^\*\*([^*]+)\*\*\s*:?$/, "$1")
    .replace(/^\*\*([^*]+)\*\*\s*[-—:]\s*/, "$1 — ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract structured Summary + Steps Ghost Card data from the AI's Plan Mode reply
 * and `update_plan` checklist so the UI renders clean, non-redundant human steps.
 */
export function buildPlanApprovalPayload(opts: {
  assistantText: string;
  planSteps: PlanStep[];
  trigger: PlanTriggerKind;
  userPrompt: string;
}): Omit<PlanApprovalItem, "id" | "kind" | "status"> {
  const lang = detectPlanLanguage(opts.userPrompt || opts.assistantText);
  const rawLines = (opts.assistantText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let title = "";
  const summaryParts: string[] = [];
  const extractedSteps: string[] = [];

  for (const line of rawLines) {
    // Skip raw markdown table/divider/code fence lines
    if (/^(\|---|```|---+|\*\*\*+)$/.test(line)) continue;

    const numbered = /^(?:\d+[.)]|[-*•])\s+(.+)$/.exec(line);
    if (numbered) {
      const cleaned = cleanLine(numbered[1]);
      if (cleaned && extractedSteps.length < 6) {
        extractedSteps.push(cleaned);
      }
      continue;
    }

    const cleaned = cleanLine(line);
    if (!cleaned) continue;

    if (!title) {
      // If first line is very long (>92 chars), treat as summary instead of title
      if (cleaned.length <= 92) {
        title = cleaned;
      } else {
        summaryParts.push(cleaned);
      }
    } else if (summaryParts.length < 2 && extractedSteps.length === 0) {
      summaryParts.push(cleaned);
    }
  }

  // Prefer explicit update_plan steps if clean & meaningful, otherwise parsed numbered steps
  const checklistSteps = (opts.planSteps || [])
    .map((s) => cleanLine(s.title))
    .filter(
      (t) =>
        t.length > 0 &&
        !/^(analyze request|summarize & respond|drafting response)$/i.test(t)
    );

  const steps =
    extractedSteps.length >= 2
      ? extractedSteps.slice(0, 6)
      : checklistSteps.length > 0
        ? checklistSteps.slice(0, 6)
        : extractedSteps.slice(0, 6);

  const fallbackTitle =
    lang === "id" ? "Rencana pengerjaan" : "Implementation plan";

  return {
    trigger: opts.trigger,
    title: title || fallbackTitle,
    summary: summaryParts.join(" ").trim() || undefined,
    steps,
    lang,
  };
}
