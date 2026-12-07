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

const INSTANT_EASY_CODING_RE =
  /^\s*(?:fix\s+typo|perbaiki\s+typo|ganti\s+(?:teks|warna|judul|nama|label|font|ukuran)|ubah\s+(?:teks|warna|judul|nama|label|font|ukuran)|change\s+(?:text|color|title|label|font)|rename\s+\w+|jelaskan\s+(?:apa|fungsi|baris|kode|file|beda)|explain\s+(?:what|this|line|function|difference)|sebutkan|berikan\s+contoh|contoh\s+\w+|bedanya|perbedaan|difference\s+between|kenapa|mengapa|why\s+(?:is|does|do)|bagaimana\s+(?:cara|kerja)|how\s+(?:to|do|does)|ringkas|summarize|terjemahkan|translate|apa\s+(?:itu|beda|fungsi|maksud)|what\s+(?:is|are|does)|list\s+\d+|git\s+(?:status|log|branch|diff)|cek\s+git\s+status|halo|hai|hi|hello|oke|ok|siap|lanjut|makasih|thanks|terima\s+kasih)\b/i;

const WORKSPACE_BUILD_OR_CODEGEN_RE =
  /\b(?:buatkan\s+(?:aplikasi|web|website|script|kode|project|proyek|component|komponen|api|server|game)|build\s+(?:a|an|me)\b|create\s+(?:a|an)\s+(?:app|script|website|server|api|component)|write\s+(?:a\s+)?(?:complete|full|script|program|app|function|class)|implement(?:asi)?\b|debug\b|fix\s+bug)\b/i;

/**
 * Classifies a turn into 3 speed-vs-depth tiers so easy contexts respond in ~1-2.5s
 * instead of burning 15-22s on heavy deep-thinking models & cold MCP/code-graph waits,
 * while complex multi-file bugs & giant repos always get full flagship reasoning.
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

  // 2. Instant tier: casual chat, short Q&A, simple conceptual explanations, tiny 1-line/typo/color tweaks
  const isShortCasual =
    input.toolProfile === "casual" &&
    !input.hasAttachments &&
    !input.hasDirectSkill &&
    !input.isDesktopControlTurn &&
    trimmed.length < 280;

  const isEasyQuickPrompt =
    !input.hasAttachments &&
    !input.hasDirectSkill &&
    !input.isDesktopControlTurn &&
    trimmed.length < 220 &&
    INSTANT_EASY_CODING_RE.test(trimmed);

  const isShortWorkspaceFreeQa =
    !input.hasLocalWorkspace &&
    !input.hasAttachments &&
    !input.hasDirectSkill &&
    !input.isDesktopControlTurn &&
    trimmed.length < 240 &&
    !WORKSPACE_BUILD_OR_CODEGEN_RE.test(trimmed);

  if (isShortCasual || isEasyQuickPrompt || isShortWorkspaceFreeQa) {
    return {
      tier: "instant",
      reason: isShortCasual
        ? "casual_turn"
        : isEasyQuickPrompt
          ? "easy_quick_prompt"
          : "short_conceptual_qa",
      skipSlowMcpWait: !mentionsMcp,
      skipHeavyRepoMap: true,
      effortOverride: "low",
    };
  }

  // 3. Standard tier: normal coding/editing in small & medium repos
  return {
    tier: "standard",
    reason: "standard_coding",
    skipSlowMcpWait: !mentionsMcp && !input.hasDirectSkill,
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
