import type { AvailableModel } from "@/lib/models";
import { isNonAgentOrLowQualityModel, stripProviderNamespace } from "@/lib/models";

export type TaskComplexityTier = "instant" | "standard" | "deep";

export interface TurnComplexityInput {
  message: string;
  historyCount: number;
  toolProfile: string;
  isDeepCoding: boolean;
  isDesktopControlTurn: boolean;
  autoDeepResearch: boolean;
  hasAttachments: boolean;
  hasDirectSkill: boolean;
  repoFileCount: number;
  hasLocalWorkspace?: boolean;
  hasPriorTools?: boolean;
}

export interface TurnComplexityDecision {
  tier: TaskComplexityTier;
  reason: string;
  skipSlowMcpWait: boolean;
  skipHeavyRepoMap: boolean;
  effortOverride?: "low" | "medium" | "high";
}

const MCP_EXPLICIT_HINT_RE =
  /\b(mcp|figma|mobbin|supabase|shadcn|tabler|wingo|rspy|remote[-_ ]?spy|codebase[-_ ]?memory|graph)\b/i;

const DEEP_COMPLEXITY_RE =
  /\b(architect(?:ure)?|arsitektur|refactor|rombak|migra(?:te|si|tion)|full-?stack|end-to-end|swe-?bench|traceback|stack\s*trace|race\s+condition|deadlock|memory\s+leak|security\s+audit|audit\s+penuh|deep\s+dive|multi-?file|seluruh\s+(?:project|proyek|codebase|repo)|semua\s+(?:file|modul|halaman)|solve_with_tournament|tournament|benchmark|optimasi\s+mendalam)\b/i;

const PURE_GREETING_OR_ACK_RE =
  /^\s*(?:halo+|hai+|hi+|hello+|hey+|oke+|ok+|siap+|makasih|terima\s+kasih|thanks|thank\s+you|mantap|keren|bagus|sip|yo+|tes|test)(?:\s+(?:makasih|terima\s+kasih|thanks|sip|ya|bro|bang|kak|gan))?\s*[!.?]*\s*$/i;

const PURE_CONCEPTUAL_QA_RE =
  /^\s*(?:apa\s+(?:itu|beda|bedanya|kepanjangan|fungsi|maksud|pengertian)|siapa\s+(?:itu|ceo|pendiri|pembuat)|sebutkan\s+\d+|jelaskan\s+(?:apa|beda|bedanya|konsep|singkat)|bedanya\s+|perbedaan\s+|what\s+(?:is|are|does)|who\s+(?:is|was)|explain\s+(?:what|the\s+difference)|difference\s+between|define\s+|list\s+\d+)\b/i;

export const ACTION_OR_CODING_TASK_RE =
  /(?:https?:\/\/|\b(?:buat(?:kan)?|bikin(?:kan)?|tambah(?:kan)?|tambh(?:akan)?|ubah|ganti|edit|fix|perbaiki|improve|imporove|tingkat(?:kan)?|optim(?:asi|ize)?|refactor|hapus|delete|update|upgrade|debug|implement(?:asi)?|scan|run|jalan(?:kan)?|deploy|install|build|compile|script|scrript|kode|code|logic|logika|fitur|feature|bug|error|config|file|folder|repo|github|mcp|tool|roblox|luau|lua|ui|api|server|database|sql)\b)/i;

/**
 * Classifies a turn into 3 speed-vs-depth tiers.
 * Strictly reserves `instant` ONLY for unambiguous trivial greetings or pure conceptual Q&A
 * (never coding, MCP, feature edits, or ongoing tool sessions) so complex work is never downgraded.
 */
export function classifyTurnComplexity(input: TurnComplexityInput): TurnComplexityDecision {
  const trimmed = (input.message || "").trim();
  const mentionsMcp = MCP_EXPLICIT_HINT_RE.test(trimmed);

  // 1. Deep tier: giant-repo bugs, stacktraces, multi-file refactors, deep research, or long complex prompts
  const hasTraceback =
    /(?:Traceback \(most recent call last\)|AssertionError|TypeError|SyntaxError|ReferenceError|FAILED\s+\S+::|error TS\d{4}:)/i.test(
      trimmed
    );
  const isDeep =
    input.autoDeepResearch ||
    DEEP_COMPLEXITY_RE.test(trimmed) ||
    hasTraceback ||
    (input.repoFileCount >= 500 && trimmed.length >= 90) ||
    trimmed.length >= 650;

  if (isDeep) {
    return {
      tier: "deep",
      reason: hasTraceback
        ? "traceback_or_failure"
        : input.repoFileCount >= 500
          ? "giant_repo_task"
          : "multi_file_or_complex",
      skipSlowMcpWait: !mentionsMcp && input.repoFileCount >= 500,
      skipHeavyRepoMap: false,
      effortOverride: "high",
    };
  }

  // 2. Instant tier: STRICTLY pure greetings/acks or short conceptual Q&A with zero coding/action/MCP signals
  const hasActionOrCodingSignal = ACTION_OR_CODING_TASK_RE.test(trimmed) || mentionsMcp;
  const isPureGreeting =
    !input.hasAttachments &&
    !input.hasDirectSkill &&
    !input.isDesktopControlTurn &&
    trimmed.length < 48 &&
    PURE_GREETING_OR_ACK_RE.test(trimmed);

  const isPureConceptualQa =
    !input.isDeepCoding &&
    !input.hasLocalWorkspace &&
    !input.hasPriorTools &&
    !input.hasAttachments &&
    !input.hasDirectSkill &&
    !input.isDesktopControlTurn &&
    !hasActionOrCodingSignal &&
    trimmed.length < 180 &&
    PURE_CONCEPTUAL_QA_RE.test(trimmed);

  if (isPureGreeting || isPureConceptualQa) {
    return {
      tier: "instant",
      reason: isPureGreeting ? "pure_greeting" : "pure_conceptual_qa",
      skipSlowMcpWait: !mentionsMcp && !input.hasPriorTools,
      skipHeavyRepoMap: true,
      effortOverride: "low",
    };
  }

  // 3. Standard tier: normal coding, MCP tasks, feature work, and follow-up edits
  return {
    tier: "standard",
    reason: "standard_coding",
    skipSlowMcpWait: false,
    skipHeavyRepoMap: input.repoFileCount > 120,
  };
}

const INSTANT_FAST_MODEL_PATTERNS: RegExp[] = [
  /nemotron-3\.5-lightning/i,
  /gemini-4-hydrogen-low/i,
  /gemini-4-carbon-low/i,
  /gemini-3(?:\.\d)?-flash/i,
  /gemini-2\.5-flash(?!.*thinking)/i,
  /gemini-2\.0-flash/i,
  /claude-(?:haiku|sonnet)-(?:4|5)(?:.*low)?/i,
  /gemini-4-neon-low/i,
  /gpt-4\.1-mini|gpt-4o-mini/i,
  /mistral-small-3\.2-24b|qwen3\.8-27b|qwen3\.6-27b/i,
  /qwen3-coder|qwen2\.5-coder(?!.*(?:1\.5b|3b))/i,
  /deepseek-chat|deepseek-v3/i,
  /llama-3\.3-70b|llama-4-scout|mimo-v2\.\d-flash|minimax-m3\.1-flash|glm-5\.\d-flash/i,
];

const HEAVY_SLOW_THINKING_RE =
  /(?:hydrogen-high|hydrogen-xhigh|carbon-high|neon-xhigh|neon-high|opus|deepseek-r[12]|reasoner|thinking|\bo[134](?:-|$)|550b|405b|397b|253b|235b)/i;

const ROLEPLAY_OR_TINY_NOISE_RE =
  /(?:stheno|behemoth|cydonia|skyfall|magnum|heretic|lumimaid|mythomax|euryale|noromaid|fimbulvetr|-3b-|-1\.5b-)/i;

function getProviderPrefixKey(modelId: string): string {
  const sep = modelId.indexOf("::");
  return sep > 0 ? modelId.slice(0, sep) : "freellm";
}

/**
 * Ranks fast, low-latency, high-clarity models for `tier === "instant"` easy turns
 * (target 1-3s TTFT) while keeping the full fallback chain intact if fast models are busy.
 * Never promotes unverified `custom-*` proxies ahead of built-in/local healthy providers
 * and caps each provider prefix to at most 2 slots so failover crosses providers immediately.
 */
export function resolveInstantFastModelChain(
  liveModels: AvailableModel[],
  fallbackChain: string[]
): string[] {
  const ready = liveModels.filter(
    (m) =>
      m.available !== false &&
      m.executionStatus !== "exhausted" &&
      m.excludeFromAutoPool !== true &&
      m.providerTier !== "paid" &&
      m.providerTier !== "custom" &&
      !m.id.startsWith("custom-") &&
      !isNonAgentOrLowQualityModel(m.id) &&
      !ROLEPLAY_OR_TINY_NOISE_RE.test(m.id)
  );

  const scored = ready.map((m, idx) => {
    const bare = stripProviderNamespace(m.id);
    let score = 0;
    // Prefer direct fast HTTP API or low-thinking local ACP over heavy high-thinking models
    if (HEAVY_SLOW_THINKING_RE.test(m.id)) {
      score -= 300;
    }
    if (!/^(antigravity|gemini-cli|claude-cli|codex-cli)::/i.test(m.id)) {
      score += 110;
    } else if (/low|flash|mini|haiku/i.test(bare)) {
      score += 100;
    }
    for (let i = 0; i < INSTANT_FAST_MODEL_PATTERNS.length; i++) {
      if (INSTANT_FAST_MODEL_PATTERNS[i].test(bare) || INSTANT_FAST_MODEL_PATTERNS[i].test(m.id)) {
        score += 240 - i * 14;
        break;
      }
    }
    if (m.executionStatus === "ready") score += 45;
    return { id: m.id, providerKey: getProviderPrefixKey(m.id), score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const perProviderCounts = new Map<string, number>();
  const fastTop: string[] = [];
  for (const s of scored) {
    if (s.score <= 0) break;
    const used = perProviderCounts.get(s.providerKey) ?? 0;
    if (used >= 2) continue;
    perProviderCounts.set(s.providerKey, used + 1);
    fastTop.push(s.id);
    if (fastTop.length >= 6) break;
  }
  return Array.from(new Set([...fastTop, ...fallbackChain]));
}

/**
 * When the user explicitly selected a heavy thinking variant (e.g. `antigravity::gemini-4-hydrogen-high`
 * or `antigravity::claude-sonnet-5-5-high`) and sends a trivial `tier === "instant"` turn,
 * downshifts strictly within the SAME model family to its `-low` sibling if available in the live catalog.
 * Standard and deep turns keep the exact pinned `-high`/`-xhigh` variant untouched.
 */
export function resolveInstantSameFamilyVariant(
  explicitModelId: string,
  liveModels: AvailableModel[]
): string {
  const match = explicitModelId.match(/^(.*)-(?:xhigh|high|medium)$/i);
  if (!match) return explicitModelId;
  const lowCandidate = `${match[1]}-low`;
  const found = liveModels.find(
    (m) =>
      m.id.toLowerCase() === lowCandidate.toLowerCase() &&
      m.available !== false &&
      m.executionStatus !== "exhausted"
  );
  return found ? found.id : explicitModelId;
}

const BITTER_SELF_HELP_RE =
  /(?:(?:cara|gimana|bagaimana|how\s+to|where\s+to|dimana)\s+(?:pasang|install|instal|setup|atur|tambah(?:kan)?|aktifkan|enable|add|configure|pakai|connect|hubungkan)\b[\s\S]{0,60}\b(?:mcp|skill|provider|gateway|ollama|lm\s*studio|local\s+llm|privacy\s+mode|bitter)\b|\b(?:pasang\s+mcp|tambah\s+mcp|install\s+mcp|add\s+mcp|mcp-servers\.json|setting(?:s)?\s+bitter|konfigurasi\s+mcp)\b)/i;

/**
 * Returns a concise self-knowledge guide ONLY when the user asks how to configure/use
 * Bitter AI itself (MCP servers, Skills, Gateways, Local LLMs, /compact), preventing
 * the agent from wasting 1-2 minutes digging through `AppData\Local\Bitter AI\resources`.
 */
export function buildBitterSelfHelpBlock(message: string): string {
  if (!BITTER_SELF_HELP_RE.test(message || "")) return "";
  return [
    "",
    "<bitter_app_guide>",
    "How to configure Bitter AI (answer directly from this guide — NEVER inspect `AppData\\Local\\Bitter AI\\resources` with run_command):",
    "1. MCP Servers: Open Settings -> Customizations -> MCP Servers -> Add Server (supports stdio command+args or HTTP URL; toggle ON). Stored in `~/.bitter-ai/mcp-servers.json`.",
    "2. Local CLIs don't require MCP: Before advising MCP setup for a tool (e.g. `rea`, `gh`, `git`, `python`, `ffmpeg`), check if the CLI is already installed locally via `Get-Command <tool>` — Bitter AI can run local CLIs directly with `run_command`.",
    "3. Skills: Settings -> Customizations -> Skills, or place `SKILL.md` in `~/.bitter-ai/skills/<slug>/`, `<workspace>/.agents/skills/`, or `~/.gemini/config/skills/`.",
    "4. Models & Local Offline LLMs: Settings -> Gateways (Antigravity, OpenRouter, custom OpenAI/Anthropic) and Overview -> Intelligence (auto-discovers Ollama :11434, LM Studio :1234, llama.cpp :8080, Atomic :1337, Local-Only Privacy Mode, RAM Trim, Context Meter & `/compact`).",
    "</bitter_app_guide>",
  ].join("\n");
}

export interface SlashSkillCandidate {
  slug: string;
  name: string;
  description: string;
}

/**
 * Matches a user `/cmd` invocation against enabled skills by:
 * 1) exact slug or hyphenated name,
 * 2) slug word-initial acronym (e.g. `/rea` -> `reverse-engineer-anything`), or
 * 3) whole-word mention in the skill description (for >= 3-char acronyms).
 */
export function matchSkillBySlashCommand<T extends SlashSkillCandidate>(
  slashCmd: string,
  skills: T[]
): T | null {
  const cmd = slashCmd.trim().toLowerCase();
  if (!cmd) return null;

  const exact = skills.find(
    (s) =>
      s.slug.toLowerCase() === cmd ||
      s.name.toLowerCase().replace(/\s+/g, "-") === cmd
  );
  if (exact) return exact;

  if (cmd.length >= 2) {
    const byAcronym = skills.find((s) => {
      const words = s.slug
        .toLowerCase()
        .split(/[-_\s]+/)
        .filter(Boolean);
      if (words.length < 2) return false;
      const acronym = words.map((w) => w[0]).join("");
      return acronym === cmd;
    });
    if (byAcronym) return byAcronym;
  }

  if (cmd.length >= 3) {
    const escaped = cmd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wordRe = new RegExp(`\\b${escaped}\\b`, "i");
    const byDesc = skills.find((s) => wordRe.test(s.description || ""));
    if (byDesc) return byDesc;
  }

  return null;
}

const BUILTIN_SLASH_CMDS = new Set([
  "review",
  "research",
  "plan",
  "control-device",
  "compact",
]);

/**
 * Injects a concise hint when the user starts a prompt with `/<tool>` (e.g. `/rea game.exe`)
 * so Bitter checks installed local CLIs via `Get-Command` or the matched skill instead of
 * assuming an MCP server is required.
 */
export function buildSlashCommandCliHintBlock(
  slashCmd: string | null,
  matchedSkill: SlashSkillCandidate | null
): string {
  if (!slashCmd || BUILTIN_SLASH_CMDS.has(slashCmd.toLowerCase())) return "";
  const cleanCmd = slashCmd.replace(/[^a-zA-Z0-9._:-]/g, "");
  if (!cleanCmd) return "";
  if (matchedSkill) {
    return `\n<slash_command_hint>\nUser invoked '/${cleanCmd}', matched to skill '${matchedSkill.slug}'. Note: if '${cleanCmd}' is also a local CLI (check via \`Get-Command ${cleanCmd} -ErrorAction SilentlyContinue\`), you may run it directly via \`run_command\` without needing an MCP server.\n</slash_command_hint>`;
  }
  return `\n<slash_command_hint>\nUser invoked '/${cleanCmd}'. Before assuming '${cleanCmd}' is unavailable or requires an MCP server, check if '${cleanCmd}' is an installed local CLI (\`Get-Command ${cleanCmd} -ErrorAction SilentlyContinue\`) and invoke it directly via \`run_command\` if present.\n</slash_command_hint>`;
}
