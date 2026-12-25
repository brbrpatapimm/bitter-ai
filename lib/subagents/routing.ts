import "server-only";
import {
  resolveDesktopFastModelChain,
  resolveModelChain,
  type AvailableModel,
} from "@/lib/models";
import { stripQuotedSegments } from "@/lib/plan-mode";
import type {
  AutoSubagentPlan,
  AutoSubagentPlanInput,
  SubagentPreset,
  SubagentRoleKey,
  SubagentRoutingMode,
  SubagentRoutingTier,
} from "./types";

const CLI_MODEL_PREFIX_RE = /^(antigravity|gemini-cli|claude-cli|codex-cli)::/i;

export function isCliModelId(modelId: string | null | undefined): boolean {
  return Boolean(modelId && CLI_MODEL_PREFIX_RE.test(modelId.trim()));
}

export function getProviderIdFromModel(modelId: string | null | undefined): string {
  const trimmed = (modelId ?? "").trim().toLowerCase();
  if (!trimmed) return "unknown";
  const idx = trimmed.indexOf("::");
  return idx > 0 ? trimmed.slice(0, idx) : "gateway";
}

/**
 * Returns the proven safe concurrency cap for a model/provider:
 * - Single-session CLI daemons stay serialized (1)
 * - API providers allow up to 4 concurrent read-only scouts or 2 concurrent writers
 */
export function getProviderConcurrencyLimit(
  modelId: string | null | undefined,
  opts?: { readOnly?: boolean }
): number {
  if (isCliModelId(modelId)) return 1;
  return opts?.readOnly ? 4 : 2;
}

/**
 * Adaptive step budget for fast_scout pre-flight agents:
 * 3 steps for small/medium repos, scaling up to 8 for giant repos (>500 files).
 */
export function resolveScoutStepBudget(repoFileCount: number): number {
  if (repoFileCount > 500) {
    return Math.min(8, 3 + Math.ceil((repoFileCount - 500) / 500) + 1);
  }
  return 3;
}

export function mapUiRoleToPreset(role: SubagentRoleKey): SubagentPreset {
  if (role === "explorer") return "researcher";
  return role;
}

export function presetToUiRole(preset: SubagentPreset): SubagentRoleKey {
  if (preset === "researcher" || preset === "custom") return "explorer";
  return preset;
}

function dedupeIds(lists: string[][]): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const id of list) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

/**
 * Prioritizes fast, tool-capable non-CLI API models for parallel sub-agents so they run truly
 * concurrently without contending on single-session CLI daemons or draining CLI quotas.
 */
export function resolveSubagentModelChain(
  liveModels: AvailableModel[],
  fallbackChain: string[]
): string[] {
  const byId = new Map(liveModels.map(model => [model.id, model]));
  const eligible = (id: string) => {
    const model = byId.get(id);
    return model?.available !== false && model?.supportsTools !== false &&
      model?.executionStatus !== "exhausted";
  };
  const nonCliLive = liveModels.filter(
    m => !CLI_MODEL_PREFIX_RE.test(m.id) && eligible(m.id) && !m.excludeFromAutoPool
  );
  const fallback = fallbackChain.filter(eligible);
  const nonCliFallback = fallback.filter(id => !CLI_MODEL_PREFIX_RE.test(id));
  // An empty desktop catalog generates synthetic aliases. For reviewers those
  // can fill every attempt slot before we reach the user's configured model.
  const fastNonCli = nonCliLive.length
    ? resolveDesktopFastModelChain(nonCliLive, nonCliFallback)
    : [];
  return dedupeIds([fastNonCli, nonCliFallback, fallback]);
}

export function resolveTieredSubagentModelChain(params: {
  preset: SubagentPreset;
  allowWrite: boolean;
  liveModels: AvailableModel[];
  fallbackChain: string[];
}): { tier: SubagentRoutingTier; modelChain: string[] } {
  const isSmartTier = params.preset === "coder" || params.allowWrite;
  if (!isSmartTier) {
    return {
      tier: "fast",
      modelChain: resolveSubagentModelChain(params.liveModels, params.fallbackChain),
    };
  }
  const smartest = resolveModelChain("smartest", params.liveModels);
  return { tier: "smart", modelChain: dedupeIds([params.fallbackChain, smartest]) };
}

/**
 * Session-aware sub-agent model resolver enforcing R01 (inherit_parent), R02 (pinning),
 * R03 (health/tool eligibility), R05 (cross-provider fallback policy & allowlist),
 * and R06 (custom per-role mapping including explorer <-> researcher).
 */
export function resolveSessionSubagentModelChain(params: {
  mode?: SubagentRoutingMode;
  preset: SubagentPreset;
  allowWrite?: boolean;
  requireTools?: boolean;
  parentSelectedModel?: string | null;
  parentActiveModel?: string | null;
  roleModels?: Partial<Record<SubagentRoleKey, string>>;
  pinnedModel?: string | null;
  allowCrossProviderFallback?: boolean;
  allowedFallbackModels?: string[];
  liveModels: AvailableModel[];
  fallbackChain: string[];
}): {
  mode: SubagentRoutingMode;
  tier: SubagentRoutingTier;
  requestedModel: string | null;
  modelChain: string[];
  reason: string;
} {
  const mode: SubagentRoutingMode = params.mode ?? "inherit_parent";
  const requireTools = params.requireTools !== false;
  const byId = new Map(params.liveModels.map((m) => [m.id, m]));
  const hasCatalog = params.liveModels.length > 0;
  const isEligible = (id: string): boolean => {
    const m = byId.get(id);
    if (!m) return !hasCatalog;
    if (m.available === false) return false;
    if (requireTools && m.supportsTools === false) return false;
    if (m.executionStatus === "exhausted") return false;
    return true;
  };

  // Explicit pin always wins and never mixes fallback candidates (R02)
  const pin = params.pinnedModel?.trim();
  if (pin) {
    return {
      mode,
      tier: params.preset === "coder" || params.allowWrite ? "smart" : "fast",
      requestedModel: pin,
      modelChain: [pin],
      reason: "explicit_pin",
    };
  }

  const allowCross =
    typeof params.allowCrossProviderFallback === "boolean"
      ? params.allowCrossProviderFallback
      : mode === "auto";
  const allowSet =
    Array.isArray(params.allowedFallbackModels) && params.allowedFallbackModels.length > 0
      ? new Set(params.allowedFallbackModels.map((s) => s.trim()).filter(Boolean))
      : null;

  const filterFallbacks = (primary: string | null, candidates: string[]): string[] => {
    const primaryProvider = primary ? getProviderIdFromModel(primary) : null;
    const out: string[] = [];
    const seen = new Set<string>();
    if (primary) {
      out.push(primary);
      seen.add(primary);
    }
    for (const id of candidates) {
      if (!id || seen.has(id)) continue;
      if (!isEligible(id)) continue;
      if (allowSet && !allowSet.has(id)) continue;
      if (!allowCross && primaryProvider && getProviderIdFromModel(id) !== primaryProvider) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  };

  if (mode === "custom") {
    const uiRole = presetToUiRole(params.preset);
    const configured = params.roleModels?.[uiRole]?.trim() || "";
    const primary = configured || params.parentSelectedModel?.trim() || params.parentActiveModel?.trim() || null;
    if (!primary) {
      return {
        mode,
        tier: "fast",
        requestedModel: null,
        modelChain: [],
        reason: `No model configured for role "${uiRole}" and no parent model available.`,
      };
    }
    const baseFallbacks = resolveSubagentModelChain(params.liveModels, params.fallbackChain);
    return {
      mode,
      tier: params.preset === "coder" || params.allowWrite ? "smart" : "fast",
      requestedModel: primary,
      modelChain: filterFallbacks(primary, baseFallbacks),
      reason: configured ? `custom_role:${uiRole}` : "custom_fallback_parent",
    };
  }

  if (mode === "inherit_parent") {
    const primary =
      params.parentSelectedModel?.trim() ||
      params.parentActiveModel?.trim() ||
      params.fallbackChain.find(isEligible) ||
      null;
    if (!primary) {
      return {
        mode,
        tier: "fast",
        requestedModel: null,
        modelChain: [],
        reason: "No parent selected or active model is available to inherit.",
      };
    }
    const baseFallbacks = dedupeIds([params.fallbackChain, resolveSubagentModelChain(params.liveModels, params.fallbackChain)]);
    return {
      mode,
      tier: params.preset === "coder" || params.allowWrite ? "smart" : "fast",
      requestedModel: primary,
      modelChain: filterFallbacks(primary, baseFallbacks),
      reason: params.parentSelectedModel?.trim() ? "inherit_explicit_parent" : "inherit_active_parent",
    };
  }

  // Auto mode preserves existing tiered routing
  const tiered = resolveTieredSubagentModelChain({
    preset: params.preset,
    allowWrite: Boolean(params.allowWrite),
    liveModels: params.liveModels,
    fallbackChain: params.fallbackChain,
  });
  const filtered = tiered.modelChain.filter((id) => isEligible(id));
  const primary = filtered[0] ?? null;
  return {
    mode: "auto",
    tier: tiered.tier,
    requestedModel: primary,
    modelChain: primary ? filterFallbacks(primary, filtered.slice(1)) : [],
    reason: `auto_${tiered.tier}`,
  };
}

const EXPLICIT_SUBAGENT_PRESETS = new Set<SubagentPreset>([
  "planner",
  "verifier",
  "reviewer",
  "coder",
  "researcher",
]);

export function resolveSubagentPreset(role: string, explicitPreset?: string): SubagentPreset {
  if (explicitPreset && EXPLICIT_SUBAGENT_PRESETS.has(explicitPreset as SubagentPreset)) {
    return explicitPreset as SubagentPreset;
  }
  const lower = role.toLowerCase();
  if (/\b(plan|planner|architect|design)\b/.test(lower)) return "planner";
  if (/\b(verify|verifier|test|qa|check)\b/.test(lower)) return "verifier";
  if (/\b(review|reviewer|audit|security|lint)\b/.test(lower)) return "reviewer";
  if (/\b(code|coder|implement|fix|refactor|engineer|dev)\b/.test(lower)) return "coder";
  if (/\b(research|researcher|explore|investigate|docs|web)\b/.test(lower)) return "researcher";
  return "custom";
}

export function getSubagentCapabilities(
  preset: SubagentPreset,
  canUseLocalFs: boolean,
  allowWrite: boolean
): { canWrite: boolean; canVerify: boolean; systemGuidance: string } {
  switch (preset) {
    case "planner":
      return {
        canWrite: false,
        canVerify: false,
        systemGuidance:
          "Focus exclusively on inspecting the codebase, symbols, and dependency graph without mutating files. Return an ordered implementation plan citing exact verified file paths, risks, and verification commands.",
      };
    case "verifier":
      return {
        canWrite: false,
        canVerify: canUseLocalFs,
        systemGuidance:
          "Run run_verification and inspect git diffs/errors without mutating files. Return exact exit codes and failing file:line evidence.",
      };
    case "reviewer":
      return {
        canWrite: false,
        canVerify: canUseLocalFs,
        systemGuidance:
          "Inspect git diffs and code for bugs, security issues, and regressions. Return severity-ranked findings citing exact path:line locations.",
      };
    case "coder":
      return {
        canWrite: Boolean(allowWrite && canUseLocalFs),
        canVerify: canUseLocalFs,
        systemGuidance:
          "Read target files before editing, apply minimal surgical edits, and verify changes with run_verification.",
      };
    case "researcher":
      return {
        canWrite: false,
        canVerify: false,
        systemGuidance:
          "Gather live web documentation or codebase facts and return a concise evidence pack with exact URL or file citations.",
      };
    case "custom":
    default:
      return {
        canWrite: Boolean(allowWrite && canUseLocalFs),
        canVerify: Boolean(allowWrite && canUseLocalFs),
        systemGuidance:
          "Complete your assigned subtask carefully using only verified tool outputs.",
      };
  }
}

function shouldSkipAutoSubagents(input: AutoSubagentPlanInput, trimmed: string): boolean {
  if (!input.enabled || !input.canUseLocalFs || !input.hasWorkspaceFiles) return true;
  if (input.isDesktopControlTurn || input.autoDeepResearch) return true;
  if (input.hasImageAttachment || input.hasSourceCodeFiles === false) return true;
  if (trimmed.length < 22) return true;
  if (/\b(audit\s+visual|screenshot|tangkapan\s+layar|gambar\s+ini|foto\s+ini|pdf\s+ini|slide\s+ini|pptx)\b/i.test(trimmed)) {
    return true;
  }
  if (/\b(?:https?:\/\/|www\.|(?:g?ithub|gitlab|bitbucket)\.com\/[\w.-]+\/[\w.-]+)/i.test(trimmed)) {
    return true;
  }
  if (
    /^(\/|halo|hai|hi|hello|oke|ok|lanjut|gas|siap|makasih|thanks|terima kasih)\b/.test(trimmed.toLowerCase()) &&
    trimmed.length < 48
  ) {
    return true;
  }
  if (/\b(sub-?agents?|paralel|parallel|spawn|bandingkan\s+modul|compare\s+(?:modules|files|implementations))\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

export function planAutoSubagents(input: AutoSubagentPlanInput): AutoSubagentPlan | null {
  const hadQuotedSnippet = /^\s*>/m.test(input.message);
  const trimmed = stripQuotedSegments(input.message);

  if (shouldSkipAutoSubagents(input, trimmed)) return null;

  const clippedRequest = trimmed.slice(0, 700);
  // Local fixes and acceptance checks alone do not justify two repo-wide scouts.
  const scopedAudit = /\baudit\b/i.test(trimmed) &&
    /\b(repo(?:sitory)?|repositori|proyek|project|codebase|sistem|system|aplikasi|app|modul|modules?|security|keamanan|arsitektur|architecture|performance|performa|menyeluruh|mendalam|lintas|seluruh|semua|pr)\b/i.test(trimmed);
  const hasExplicitActionAuditIntent =
    scopedAudit ||
    /\b(analisa\s+mendalam|analisis\s+mendalam|deep\s+(?:dive|analysis|audit)|investigate|investigasi|diagnos[ae]|root\s+cause|kenapa\s+(?:error|gagal|berat|lambat|lemot|crash|lag)|why\s+is\s+(?:it|this)\s+(?:slow|failing|crashing|heavy)|optimi[sz]e|optimasi|bottleneck|memory\s+leak|security\s+(?:audit|review)|review\s+(?:codebase|project|pr|diff)|cek\s+semua|fix\s+(?:perf|performance|leak))\b/i.test(trimmed);
  const isCasualStatusOrRatingQuestion =
    /\b(apakah\s+sudah|sudah\s+berjalan|gimana\s+(?:performa|hasil|status|menurutmu)|bagaimana\s+(?:performa|hasil|status)|rating|skor|kesimpulan|menurutmu|apakah\s+normal|sudah\s+normal|how\s+is\s+(?:the\s+)?performance|is\s+it\s+working)\b/i.test(trimmed);

  const isAuditOrInvestigate =
    hasExplicitActionAuditIntent ||
    (!isCasualStatusOrRatingQuestion &&
      !hadQuotedSnippet &&
      /\b(performa|performance|arsitektur|architecture)\b/i.test(trimmed) &&
      trimmed.length >= 45);

  if (isAuditOrInvestigate) {
    return {
      reason: "audit_investigate",
      tasks: [
        {
          role: "Codebase Explorer",
          preset: "researcher",
          allowWrite: false,
          prompt: `Map the exact files, key functions, and dependency hubs involved in:\n"${clippedRequest}"\nUse search_code, find_symbol, and get_dependency_graph. Return a tight path:line map (max 10 bullets).`,
        },
        {
          role: "Diagnostics & Hotspots Reviewer",
          preset: "reviewer",
          allowWrite: false,
          prompt: `Inspect git_inspect and relevant code paths for root causes, performance/CPU/RAM bottlenecks, bugs, or regressions related to:\n"${clippedRequest}"\nReturn ranked evidence with exact path:line references.`,
        },
      ],
    };
  }

  const isMultiModuleBuild =
    /\b(refactor|migra(?:si|te|tion)|redesign|rombak|full-?stack|end-to-end|seluruh\s+(?:project|proyek|aplikasi|app|codebase)|semua\s+(?:halaman|komponen|modul|file)|multi-?file|across\s+the\s+(?:codebase|project|app))\b/i.test(trimmed);

  if (isMultiModuleBuild) {
    return {
      reason: "multi_module_build",
      tasks: [
        {
          role: "Architecture Scout",
          preset: "planner",
          allowWrite: false,
          prompt: `Identify existing files, shared components, APIs, and project conventions relevant to:\n"${clippedRequest}"\nReturn exact file paths to reuse or update so edits stay consistent and minimal.`,
        },
        {
          role: "Impact & Regression Reviewer",
          preset: "reviewer",
          allowWrite: false,
          prompt: `Check callers, types, and verification scripts impacted by:\n"${clippedRequest}"\nReturn key risks, affected files, and the exact verification commands to run after edits.`,
        },
      ],
    };
  }

  if (
    typeof input.repoFileCount === "number" &&
    input.repoFileCount >= 500 &&
    trimmed.length >= 60 &&
    /\b(bug|fix|error|fail|failing|issue|exception|traceback|crash|patch|broken|incorrect|regression|implement|add\s+support|perbaiki|galat|rusak)\b/i.test(trimmed)
  ) {
    return {
      reason: "giant_repo_fast_scout",
      tasks: [
        {
          role: "Suspect File Locator",
          preset: "researcher",
          allowWrite: false,
          prompt: `Giant repo (${input.repoFileCount} files). Use search_code, find_symbol, and repo_map/get_dependency_graph to locate the exact suspect source files and stop early once confident for:\n"${clippedRequest}"\nReturn ONLY valid JSON: {"files":["path:line"],"symbols":["Name"],"entry_points":["path"],"test_cmd":""}`,
        },
        {
          role: "Test & Repro Scout",
          preset: "verifier",
          allowWrite: false,
          prompt: `Giant repo (${input.repoFileCount} files). Locate the exact existing test file(s) and targeted test command covering:\n"${clippedRequest}"\nUse search_code/list_files. Return ONLY valid JSON: {"files":["test_path"],"symbols":[],"entry_points":[],"test_cmd":"exact command"}`,
        },
      ],
    };
  }

  return null;
}
