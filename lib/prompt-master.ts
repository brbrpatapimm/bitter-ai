/**
 * Bitter AI built-in Prompt Master engine (inspired by nidhinjs/prompt-master).
 *
 * Runs deterministically in <1ms (zero extra LLM call) to normalize short or
 * underspecified user prompts into a high-signal Primacy-Zone brief:
 *  - Resolved intent archetype & load-bearing action contract
 *  - Carry-forward context anchor from recent turns (so "ini", "tadi", "lanjut" resolve immediately)
 *  - Smart UI-MCP tool pruning so non-UI turns don't pay 5,000+ schema tokens on Step 0
 */

export type PromptMasterIntent =
  | "prompt_craft"
  | "fix_debug"
  | "build_create"
  | "modify_ui"
  | "audit_optimize"
  | "desktop_control"
  | "research"
  | "general_task";

export interface PromptMasterInput {
  message: string;
  recentContext?: string;
  workspaceCwd?: string;
  stackHint?: string;
  isDesktopControlTurn?: boolean;
  isPlanMode?: boolean;
}

export interface PromptMasterBrief {
  intent: PromptMasterIntent;
  isShortPrompt: boolean;
  isDirectSimple: boolean;
  hasDeicticReference: boolean;
  promptBlock: string;
}

const DIRECT_SIMPLE_COMMAND_RE =
  /^(?:tolong\s+|please\s+|coba\s+|bantu\s+|langsung\s+)?(?:(?:git\s+)?clone\b|git\s+(?:pull|push|status|log|diff|fetch|checkout|branch|init)\b|(?:npm|pnpm|yarn|bun|pip|uv|cargo|winget|choco|scoop)\s+(?:install|i|add|run|build|test|dev|start|update|upgrade)\b|(?:install|instal|pasang|setup|download|unduh|extract|ekstrak|update|upgrade)\s+[a-z0-9._-]+|(?:jalankan|run|eksekusi|execute)\s+`?[\w.-]+|(?:buat(?:kan)?|bikin)\s+folder\b|mkdir\b|(?:baca|read|cek|check|lihat|tampilkan|show|list)\s+(?:file|folder|isi|versi|version|status|port|log)\b)/i;

const EXPLICIT_FINISH_NOW_RE =
  /\b(sampai\s+selesai|sampai\s+beres|sampai\s+jalan|langsung\s+(?:install|instal|eksekusi|kerjakan|jalan(?:kan)?|fix|perbaiki|benerin|build|setup|clone)|tanpa\s+tanya|jangan\s+nanya|without\s+asking|end[\s-]to[\s-]end|all\s+the\s+way)\b/i;

/**
 * Returns true when the user gave a clear, unambiguous direct command (e.g. `clone project ini https://...`,
 * `install ghidra windows sampai selesai`, `npm install`, `git status`, `buat folder X`, `cek versi node`)
 * that must be executed immediately end-to-end without stopping to ask "Balas lanjut" or `ask_user` popups.
 */
export function isDirectSimpleCommand(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 260) return false;
  if (DIRECT_SIMPLE_COMMAND_RE.test(trimmed)) return true;
  if (EXPLICIT_FINISH_NOW_RE.test(trimmed)) return true;
  // Also match "clone <anything> https://github.com/..." or "download repo https://..."
  if (/\b(?:git\s+)?clone\b/i.test(trimmed) && /https?:\/\/\S+|git@\S+/i.test(trimmed)) {
    return true;
  }
  return false;
}

const PURE_GREETING_RE =
  /^(halo|hai|hi|hello|hey|p|ping|tes|test|makasih|thanks|thank you|terima kasih|ok|oke|siap)[!.\s?]*$/i;

const DEICTIC_REF_RE =
  /\b(ini|itu|tadi|sebelumnya|barusan|yang\s+tadi|lanjut(?:kan)?|teruskan|sama|kaya\s+tadi|this|that|it|above|previous|last\s+one|same|continue|keep\s+going)\b/i;

const PROMPT_CRAFT_RE =
  /\b(buat(?:kan)?\s+prompt|tulis(?:kan)?\s+prompt|perbaiki\s+prompt|optimasi\s+prompt|write\s+(?:me\s+)?a\s+prompt|fix\s+(?:this|my)\s+prompt|improve\s+(?:this|my)\s+prompt|optimi[sz]e\s+(?:this|my)\s+prompt|prompt\s+master|\/prompt-master)\b/i;

const FIX_DEBUG_RE =
  /\b(fix|benerin|perbaiki|betulin|error|bug|crash|gagal|broken|rusak|stuck|hang|timeout|kenapa|why\s+is|debug|troubleshoot)\b/i;

const AUDIT_OPTIMIZE_RE =
  /\b(audit|analisa|analisis|optimize|optimasi|performa|performance|lambat|berat|lemot|review|cek\s+semua|memory\s+leak|bottleneck)\b/i;

const MODIFY_UI_RE =
  /\b(ui|ux|design|desain|redesign|tampilan|layout|warna|theme|dark\s+mode|light\s+mode|tombol|button|card|modal|dialog|sidebar|header|footer|navbar|loading|splash|animasi|animation|css|tailwind|icon|font)\b/i;

const BUILD_CREATE_RE =
  /\b(buat(?:kan)?|bikin(?:kan)?|tambah(?:kan|in)?|create|build|add|implement|integrasi|integrate|tanamkan|pasang|setup|scaffold|generate)\b/i;

const RESEARCH_RE =
  /\b(riset|research|bandingkan|compare|cari\s+tahu|dokumentasi|docs|terbaru|latest|berita|news|harga|price)\b/i;

export function classifyPromptIntent(
  message: string,
  isDesktopControlTurn = false
): PromptMasterIntent {
  if (isDesktopControlTurn) return "desktop_control";
  if (PROMPT_CRAFT_RE.test(message)) return "prompt_craft";
  if (FIX_DEBUG_RE.test(message)) return "fix_debug";
  if (AUDIT_OPTIMIZE_RE.test(message)) return "audit_optimize";
  if (MODIFY_UI_RE.test(message)) return "modify_ui";
  if (BUILD_CREATE_RE.test(message)) return "build_create";
  if (RESEARCH_RE.test(message)) return "research";
  return "general_task";
}

function summarizeCarryForward(recentContext?: string): string {
  if (!recentContext) return "";
  const lines = recentContext
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("<") && !l.startsWith("```"))
    .slice(0, 4);
  if (lines.length === 0) return "";
  return lines.join(" | ").slice(0, 320);
}

const LANDING_DESIGN_RE =
  /\b(landing\s*page|website|halaman\s+web|web\s+portfolio|company\s+profile|homepage)\b/i;

function isUnderspecifiedWebDesignPrompt(message: string): boolean {
  const trimmed = message.trim();
  if (!LANDING_DESIGN_RE.test(trimmed)) return false;
  if (trimmed.length > 220) return false;
  // Check if user already named a concrete product/brand/industry
  const hasConcreteSubject =
    /\b(kopi|coffee|cafe|restoran|restaurant|jam\s+tangan|watch|arsitek|architect|klinik|clinic|hotel|villa|fashion|sepatu|shoes|kamera|camera|audio|speaker|headphone|saas|fintech|bank|kursus|course|sekolah|school|kampus|universitas|rumah\s+sakit|hospital|properti|real\s+estate|travel|wisata|fotografi|photography|gym|fitness|bakery|roastery|skincare|parfum|perfume|furniture|mebel|otomotif|motor|mobil|game|podcast|buku|book|event|konferensi|conference|marketplace|toko|store|shop)\b/i.test(
      trimmed
    );
  return !hasConcreteSubject;
}

function buildActionContract(
  intent: PromptMasterIntent,
  isPlanMode: boolean,
  message = ""
): string {
  if (isPlanMode) {
    return "Inspect only the directly relevant files (max 2-3 reads) and output a crisp bullet-only plan immediately.";
  }
  if ((intent === "build_create" || intent === "modify_ui") && isUnderspecifiedWebDesignPrompt(message)) {
    return "Creative landing-page prompt lacks a concrete product/brand subject. Either call `ask_user` ONCE with 2 crisp choices (1: product/brand concept with a bold concrete '(Recommended)' option, 2: visual direction like Swiss Editorial / Brutalist / Luxury Print — never 'clean and modern') OR if user said to proceed directly, commit to a vivid real-world brand with real visuals via `generate_image` and verify via `preview_web` + batch `edit_file`. NEVER invent a self-referential 'Design Studio' talking about 4px grids or WCAG ratios.";
  }
  switch (intent) {
    case "prompt_craft":
      return "Extract 9 dimensions silently (task, target tool, format, constraints, input, context, audience, success criteria, examples), strip filler, and output ONE copyable production-ready prompt + 1-line Target & Optimization note.";
    case "fix_debug":
      return "Jump straight to the failing symbol/file/log from context, trace the real root cause, fix it cleanly (including any obvious adjacent edge case in touched files), self-recover if a first attempt fails, and verify.";
    case "audit_optimize":
      return "Find the highest-impact measurable bottlenecks/faults with exact path:line evidence, apply targeted improvements directly when requested, and highlight 1-2 smart next wins if relevant.";
    case "modify_ui":
      return "Locate the exact UI component, preserve the design system while proactively elevating polish/spacing/responsiveness/states, apply clean surgical edits, and verify types/lint.";
    case "build_create":
      return "Think like a product-minded engineer: infer smart defaults from the active workspace stack, honor any explicitly requested folder name, reply & label UI in the user's language, build a cohesive working implementation immediately on attempt #1 (only use ask_user if genuinely blocked on a major irreversible choice), and verify both render AND interactive controls (use preview_web with `interactions` for games/interactive UIs).";
    case "desktop_control":
      return "Execute the target desktop/browser action directly with minimal calls, adapting automatically to alternative controls/shortcuts if the first step doesn't respond.";
    case "research":
      return "Gather high-signal live facts via web_search/scrape_url, synthesize actionable insights (not just raw links), and suggest a helpful next step if relevant.";
    case "general_task":
    default:
      return "Read between the lines to grasp the user's real goal using active workspace + recent context, take proactive initiative to solve it end-to-end, adapt if a hurdle appears, and keep the answer natural and useful.";
  }
}

/**
 * Generates a compact, load-bearing Primacy-Zone context anchor for short,
 * underspecified, or follow-up prompts so Bitter AI understands intent on Step 0
 * without burning multiple exploratory turns.
 */
export function buildPromptMasterBrief(input: PromptMasterInput): PromptMasterBrief | null {
  const trimmed = input.message.trim();
  if (!trimmed || PURE_GREETING_RE.test(trimmed)) {
    return null;
  }

  const intent = classifyPromptIntent(trimmed, Boolean(input.isDesktopControlTurn));
  const isShortPrompt = trimmed.length <= 180;
  const isDirectSimple = isDirectSimpleCommand(trimmed);
  const hasDeicticReference = DEICTIC_REF_RE.test(trimmed);

  // Only inject when helpful: short/underspecified prompts, direct commands, deictic follow-ups, or prompt-craft requests
  if (!isShortPrompt && !isDirectSimple && !hasDeicticReference && intent !== "prompt_craft") {
    return null;
  }

  const carryForward = summarizeCarryForward(input.recentContext);
  const contract = isDirectSimple
    ? "AUTONOMOUS_EXECUTION: Clear action goal detected. Execute all required steps end-to-end right now (install, extract, configure, clone, fix, verify) and self-recover automatically if a step hits a snag. Never pause mid-way to ask 'Apakah rencana ini sesuai? Balas lanjut' or nag with `ask_user` popups; leave optional destructive cleanup untouched and mention it briefly at the end."
    : buildActionContract(intent, Boolean(input.isPlanMode), trimmed);

  const lines: string[] = [
    "",
    `<prompt_master_intent mode="${intent}" short="${isShortPrompt ? "1" : "0"}" direct="${isDirectSimple ? "1" : "0"}">`,
    `INTENT_GUIDE: ${contract}`,
  ];

  if (input.workspaceCwd) {
    lines.push(`ACTIVE_WORKSPACE: ${input.workspaceCwd}`);
  }
  if (input.stackHint && !isDirectSimple) {
    lines.push(`STACK_HINT: ${input.stackHint}`);
  }
  if (carryForward && !isDirectSimple && (hasDeicticReference || isShortPrompt)) {
    lines.push(`CARRY_FORWARD_CONTEXT: ${carryForward}`);
  }
  lines.push(
    isDirectSimple
      ? "PROACTIVE_DRIVE: Execute end-to-end until verified working; adapt automatically if an error occurs. Zero 'Balas lanjut' pauses or unnecessary confirmation popups."
      : "PROACTIVE_DRIVE: Take ownership of the user's real goal instead of acting rigidly. Infer sensible defaults, self-recover from tool/command snags, verify results, and adapt depth naturally without asking 'Balas lanjut'."
  );
  lines.push("</prompt_master_intent>");

  return {
    intent,
    isShortPrompt,
    isDirectSimple,
    hasDeicticReference,
    promptBlock: lines.join("\n"),
  };
}

const UI_MCP_SERVER_RE = /\b(shadcn|wingo-ui|tabler|figma|mobbin|ui|icons?)\b/i;

const UI_REQUEST_SIGNAL_RE =
  /\b(ui|ux|component|komponen|shadcn|wingo|tabler|figma|mobbin|icon|ikon|design|desain|redesign|website|web\s*app|landing\s*page|dashboard|halaman|page|layout|navbar|sidebar|modal|dialog|button|tombol|card|form|chart|grafik|theme|tailwind|css|style|styling|frontend|front-end|mcp)\b/i;

/**
 * Prunes heavy UI-component MCP tool schemas (shadcn, wingo-ui, tabler, figma, etc.)
 * on non-UI turns to save 3,000-6,000 prompt tokens and cut Step 0 TTFT dramatically.
 * Non-UI MCP servers (database, git, APIs, etc.) are always preserved.
 */
export function filterRelevantMcpBindings<T extends { server: { id: string; name: string } }>(
  bindings: T[],
  message: string,
  recentContext = ""
): T[] {
  if (bindings.length === 0) return bindings;
  // Strip URLs before checking UI keywords so cloning e.g. github.com/.../Website-Foo doesn't attach 40 UI MCP schemas
  const stripUrls = (s: string) => s.replace(/https?:\/\/\S+/gi, " ");
  const combined = `${stripUrls(message)}\n${stripUrls(recentContext.slice(0, 600))}`;
  const wantsUiTools = UI_REQUEST_SIGNAL_RE.test(combined);
  if (wantsUiTools) return bindings;

  return bindings.filter((b) => {
    const serverLabel = `${b.server.id} ${b.server.name}`;
    return !UI_MCP_SERVER_RE.test(serverLabel);
  });
}
