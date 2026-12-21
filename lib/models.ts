export type ModelPresetKey = "smartest" | "balanced" | "custom";

export interface PresetDefinition {
  id: Exclude<ModelPresetKey, "custom">;
  label: string;
  summary: string;
  preferredAliases: string[];
}

export interface AvailableModel {
  id: string;
  name: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  supportsTools?: boolean;
  supportsReasoning?: boolean;
  available?: boolean;
  executionStatus?: "ready" | "exhausted" | "slot" | string | null;
  providerId?: string;
  providerName?: string;
  providerTier?: "local" | "free" | "paid" | "custom";
  autoOrderIndex?: number;
  excludeFromAutoPool?: boolean;
}

/**
 * Verified baseline models retrieved from FreeLLMAPI `/v1/models` catalog.
 */
export const VERIFIED_FALLBACK_MODELS: AvailableModel[] = [
  { id: "auto", name: "Auto", contextWindow: 102400, supportsTools: true, available: true, executionStatus: "slot" },
  { id: "qwen3.5-397b", name: "Qwen 3.5 397B", contextWindow: 209715, supportsTools: true, supportsReasoning: true, available: true, executionStatus: "ready" },
  { id: "nemotron-3-ultra-550b", name: "Nemotron 3 Ultra 550B", contextWindow: 800000, supportsTools: true, available: true, executionStatus: "ready" },
  { id: "qwen3.8-27b", name: "Qwen 3.8 27B", contextWindow: 209600, supportsTools: true, available: true, executionStatus: "ready" },
  { id: "gpt-oss-120b", name: "GPT OSS 120B", contextWindow: 104857, supportsTools: true, available: true, executionStatus: "ready" },
  { id: "qwen3.6-27b", name: "Qwen 3.6 27B", contextWindow: 104857, supportsTools: true, supportsReasoning: true, available: true, executionStatus: "ready" },
  { id: "llama-3.3-70b", name: "Llama 3.3 70B", contextWindow: 104857, supportsTools: true, supportsReasoning: true, available: true, executionStatus: "ready" },
  { id: "mistral-small-3.2-24b", name: "Mistral Small 3.2 24B", contextWindow: 102400, supportsTools: true, supportsReasoning: true, available: true, executionStatus: "ready" },
  { id: "nemotron-3.5-lightning", name: "Nemotron 3.5 Lightning", contextWindow: 838860, supportsTools: true, available: true, executionStatus: "ready" },
  { id: "gpt-oss-20b", name: "GPT OSS 20B", contextWindow: 104857, supportsTools: true, available: true, executionStatus: "ready" },
  { id: "qwen3.5-9b", name: "Qwen 3.5 9B", contextWindow: 209715, supportsTools: true, supportsReasoning: true, available: true, executionStatus: "ready" },
];

export const MODEL_PRESETS: Record<Exclude<ModelPresetKey, "custom">, PresetDefinition> = {
  smartest: {
    id: "smartest",
    label: "Smartest",
    summary: "Auto-switches to the smartest LLM",
    preferredAliases: [
      "qwen3.8-max",
      "qwen3.5-397b",
      "qwen3.8-27b",
      "gpt-oss-120b",
      "qwen3.6-27b",
      "llama-3.3-70b",
      "nemotron-3-ultra-550b",
      "mistral-small-3.2-24b",
      "nemotron-3.5-lightning",
      "auto",
    ],
  },
  balanced: {
    id: "balanced",
    label: "Balanced",
    summary: "Balanced default",
    preferredAliases: [
      "qwen3.8-27b",
      "qwen3.6-27b",
      "llama-3.3-70b",
      "mistral-small-3.2-24b",
      "gpt-oss-120b",
      "auto",
    ],
  },
};

export function parseModelSelection(value: string | null | undefined): {
  preset: ModelPresetKey;
  customModel: string | null;
} {
  if (!value) return { preset: "balanced", customModel: null };
  if (value === "smartest" || value === "balanced") {
    return { preset: value, customModel: null };
  }
  // Normalize legacy "fast" preset selections safely to "balanced"
  if (value === "fast") {
    return { preset: "balanced", customModel: null };
  }
  if (value.startsWith("custom:")) {
    const model = value.slice(7).trim();
    return model ? { preset: "custom", customModel: model } : { preset: "balanced", customModel: null };
  }
  return { preset: "custom", customModel: value };
}

export function formatModelSelection(preset: ModelPresetKey, customModel?: string | null): string {
  if (preset === "custom" && customModel) {
    return `custom:${customModel}`;
  }
  return preset === "custom" ? "balanced" : preset;
}

const VIRTUAL_SLOT_IDS = new Set([
  "auto",
  "auto:fast",
  "auto:reliable",
  "openrouter/free",
  "fusion",
  "claude-opus-4-5",
  "claude-sonnet-4-5",
  "claude-haiku-4-5",
  "kilo-auto",
  "free-router",
  "auto-route",
  "bazaarlink-auto",
  "logfare-auto",
]);

const NON_CHAT_UTILITY_RE =
  /(?:embed(?:ding)?|whisper|\btts\b|moderation|rerank|dall-e|imagen|flux|koboldcpp|scaledown|cerebras-gpt-111m)/i;

const NON_AGENT_OR_LOW_QUALITY_RE =
  /(?:guard|heretic|stheno|uncensored|hauhaucs|safeword|bloodmoon|behemoth|magidonia|cydonia|skyfall|eclipse|magnum|lotus|nymphaea|impish|super-nova|thea-rp|-rp-|pythia|cerebras-gpt-111m|scaledown|embed|whisper|tts|audio|moderation|koboldcpp|horde|roleplay|mythalion|noromaid|fimbulvetr|rocinante|lumimaid|wayfarer|mythomax|airoboros|euryale|midnight-miqu)/i;

export function stripProviderNamespace(id: string): string {
  return id.replace(
    /^(?:9router|ollama|lmstudio|openrouter|gemini|antigravity|gemini-cli|claude-cli|codex-cli|groq|cerebras|github|nvidia|mistral|cloudflare|deepseek|zai|mimo|minimax|local-[a-z0-9-]+|custom-[a-z0-9-]+)::/i,
    ""
  );
}

export function isNonAgentOrLowQualityModel(id: string): boolean {
  const clean = id.trim();
  if (!clean) return false;
  return (
    NON_AGENT_OR_LOW_QUALITY_RE.test(clean) ||
    NON_AGENT_OR_LOW_QUALITY_RE.test(stripProviderNamespace(clean))
  );
}

/**
 * Determines whether a model should be hidden from the manual Model Selector dropdown.
 * User-configured Custom Gateways (`custom-*::`), Local Engines (`local-*::`, `ollama::`, `lmstudio::`),
 * and Paid Providers are NEVER filtered out for labels like `uncensored` or `heretic` — only truly
 * non-chat utility models (embeddings, whisper, TTS, moderation) are hidden.
 */
export function shouldHideModelInPicker(model: AvailableModel): boolean {
  const rawId = stripProviderNamespace(model.id);
  const isUserManagedProvider =
    model.providerTier === "custom" ||
    model.providerTier === "local" ||
    model.providerTier === "paid" ||
    /^(?:custom-|local-|ollama::|lmstudio::|antigravity::|claude-cli::|codex-cli::|gemini-cli::)/i.test(
      model.id
    );
  if (isUserManagedProvider) {
    return NON_CHAT_UTILITY_RE.test(rawId);
  }
  return isNonAgentOrLowQualityModel(model.id);
}

/**
 * Scores a model purely for display sorting inside provider submenus in the Model Selector,
 * without penalizing `excludeFromAutoPool`, `paid`, or user-configured `uncensored` models.
 */
export function scoreModelForDisplay(model: AvailableModel, catalogIndex: number): number {
  const rawId = stripProviderNamespace(model.id);
  if (VIRTUAL_SLOT_IDS.has(model.id) || VIRTUAL_SLOT_IDS.has(rawId)) return -10_000;
  if (model.available === false) return -10_000;
  const paramsB = extractParamBillions(rawId);
  let score = getFamilyIntelligenceBonus(rawId);
  if (paramsB >= 300) score += 130;
  else if (paramsB >= 100) score += 105;
  else if (paramsB >= 60) score += 85;
  else if (paramsB >= 24) score += 55;
  else if (paramsB >= 9) score += 25;
  else if (
    /(?:max|ultra|pro|opus|sonnet|gpt-[56]|gpt-4\.1|\bo[34]|deepseek-r|deepseek-chat|deepseek-flash|deepseek-v[34]|glm-5|glm-4\.5|gemini-[34]|gemini-2\.5|kimi-k[23]|mimo-v2|minimax-m[23]|qwen4|qwen3)/i.test(
      rawId
    )
  ) {
    score += 140;
  }
  const ctx = model.contextWindow ?? 0;
  if (ctx >= 200_000) score += 35;
  else if (ctx >= 100_000) score += 22;
  else if (ctx >= 32_000) score += 10;
  if (model.supportsReasoning) score += 24;
  if (catalogIndex >= 0 && catalogIndex < 40) {
    score += Math.max(0, 40 - catalogIndex) * 0.4;
  }
  return score;
}

function extractParamBillions(id: string): number {
  const clean = stripProviderNamespace(id).toLowerCase();
  const matches = [...clean.matchAll(/(?:^|[-_./:])(\d+(?:\.\d+)?)b(?:$|[-_./:])/g)];
  let maxB = 0;
  for (const m of matches) {
    const val = Number.parseFloat(m[1]);
    if (Number.isFinite(val) && val > maxB) {
      maxB = val;
    }
  }
  return maxB;
}

function getFamilyIntelligenceBonus(id: string): number {
  const lower = stripProviderNamespace(id).toLowerCase();
  // Frontier / flagship reasoning & coding LLMs
  if (/claude-(?:opus|sonnet)-[45]|gpt-[56]|\bo[34](?:-|$)|gemini-[34](?:\.\d|-)|gemini-2\.5-pro|gpt-4\.1(?!-mini)/.test(lower)) return 420;
  if (/qwen3\.8-max|deepseek-v4|deepseek-r[12]|deepseek-reasoner|glm-5\.3|glm-5\b/.test(lower)) return 400;
  if (/qwen3\.5-397b|qwen3-coder-480b|nemotron-ultra-253b|qwen3-235b|qwen-3-235b|deepseek-v3\.2|deepseek-chat|deepseek-flash|mimo-v2\.6-pro|mimo-v2\.5-pro|minimax-m3(?!\.1-flash)|glm-5\.1/.test(lower)) return 380;
  if (/hermes-3-llama-3\.1-405b|llama-4-maverick|command-a-reasoning|kimi-k2/.test(lower)) return 340;
  if (/qwen3\.8-27b|gpt-oss-120b|nemotron-3-super-120b|gemini-2\.5-flash|mimo-v2\.6-flash|minimax-m3\.1-flash|glm-5\.3-flash|glm-4\.5/.test(lower)) return 320;
  if (/qwen3\.6-27b|qwen3?-32b|qwen3-coder:free|llama-3\.3-70b|llama-4-scout|qwen3-next-80b|gpt-4\.1-mini|gemma-3-27b/.test(lower)) return 295;
  if (/nemotron-3-ultra-550b/.test(lower)) return 290;
  if (/mistral-small-3\.2-24b|nemotron-3\.5-lightning|gemini-2\.0-flash/.test(lower)) return 245;
  if (/gpt-oss-20b|qwen3\.5-9b|llama-3\.1-8b|llama3\.1-8b/.test(lower)) return 210;
  if (/qwen3|deepseek|glm-|mimo-|minimax|nemotron-3|llama-3\.3|mistral-small-3|gemini|claude|gpt-4o/.test(lower)) return 185;
  return 80;
}

/**
 * Dynamically scores a live LLM across all gateways to rank from smartest
 * down to lightweight fallback models.
 */
export function scoreSmartestModel(model: AvailableModel, catalogIndex: number): number {
  if (model.excludeFromAutoPool === true || model.providerTier === "paid") return -10_000;
  const id = model.id;
  const rawId = stripProviderNamespace(id);
  if (VIRTUAL_SLOT_IDS.has(id) || VIRTUAL_SLOT_IDS.has(rawId)) return -10_000;
  if (model.available === false) return -10_000;
  if (NON_AGENT_OR_LOW_QUALITY_RE.test(rawId)) return -5_000;

  // Exclude pure-vision models that lack tool calling (handled by VISION_MODEL_FALLBACK_CHAIN)
  if (model.supportsTools === false) return -1_000;

  // Tiny models (<7B) stay valid as bottom-of-chain fallbacks after all >=7B models
  const paramsB = extractParamBillions(rawId);
  if (paramsB > 0 && paramsB < 7) {
    return Math.max(15, Math.min(35, Math.round(paramsB * 8)));
  }

  let score = getFamilyIntelligenceBonus(rawId);

  // Parameter scale signal (automatically rewards newly added larger flagship LLMs)
  if (paramsB >= 300) score += 130;
  else if (paramsB >= 100) score += 105;
  else if (paramsB >= 60) score += 85;
  else if (paramsB >= 24) score += 55;
  else if (paramsB >= 9) score += 25;
  else if (/(?:max|ultra|pro|opus|sonnet|gpt-[56]|gpt-4\.1|\bo[34]|deepseek-r|deepseek-chat|deepseek-flash|deepseek-v[34]|glm-5|glm-4\.5|gemini-[34]|gemini-2\.5|kimi-k2|mimo-v2|minimax-m[23])/i.test(rawId)) {
    // Flagship frontier models often omit parameter count in their ID
    score += 140;
  }

  // Context window & reasoning capabilities
  const ctx = model.contextWindow ?? 0;
  if (ctx >= 200_000) score += 35;
  else if (ctx >= 100_000) score += 22;
  else if (ctx >= 32_000) score += 10;

  if (model.supportsReasoning) score += 24;

  // FreeLLMAPI's /v1/models ordering reflects live benchmark quality
  if (catalogIndex >= 0 && catalogIndex < 40) {
    score += Math.max(0, 40 - catalogIndex) * 0.4;
  }

  return score;
}

function getTierPriority(model: AvailableModel): number {
  if (model.providerTier === "local") return 0;
  if (model.providerTier === "free" || model.providerTier === "custom") return 1;
  return 2;
}

/**
 * Returns real LLMs ranked for Auto mode: local gateways first, then user-ordered free routers,
 * then built-in gateway models, placing ready models ahead of temporarily exhausted ones.
 */
export function rankSmartestModels(models: AvailableModel[]): {
  ready: AvailableModel[];
  exhausted: AvailableModel[];
} {
  const scored = models
    .map((model, idx) => ({
      model,
      tier: getTierPriority(model),
      order: typeof model.autoOrderIndex === "number" ? model.autoOrderIndex : 999,
      score: scoreSmartestModel(model, idx),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.tier <= 1 && a.order !== b.order) return a.order - b.order;
      return b.score - a.score;
    });

  const ready: AvailableModel[] = [];
  const exhausted: AvailableModel[] = [];

  for (const entry of scored) {
    if (entry.model.executionStatus === "exhausted") {
      exhausted.push(entry.model);
    } else {
      ready.push(entry.model);
    }
  }

  return { ready, exhausted };
}

/**
 * Picks the single smartest currently-ready LLM from the live catalog.
 * Automatically updates whenever FreeLLMAPI adds a smarter model or quota shifts.
 */
export function pickSmartestModel(models: AvailableModel[]): AvailableModel | null {
  const { ready, exhausted } = rankSmartestModels(models);
  return ready[0] ?? exhausted[0] ?? models.find((m) => m.id === "auto") ?? null;
}

/**
 * Vision-capable models verified against the user's FreeLLMAPI catalog.
 * Used automatically whenever the user attaches images or inspects an image on disk.
 */
export const VISION_MODEL_FALLBACK_CHAIN = [
  "auto",
  "qwen2.5-vl-72b",
  "nemotron-3.5-super-vl",
  "gemini-flash",
  "gpt-4o",
  "llama-4-scout",
];

export function resolveVisionModelChain(
  selection: string | null | undefined,
  liveModelIds: string[]
): string[] {
  const { preset, customModel } = parseModelSelection(selection);
  const liveSet = new Set(liveModelIds);
  const ordered: string[] = [];

  // If the user explicitly selected a known vision model, try it first
  if (
    preset === "custom" &&
    customModel &&
    /(?:vl|vision|omni|gemini|gpt-4o|claude|4-scout|pixtral|llava)/i.test(customModel)
  ) {
    ordered.push(customModel);
  }

  for (const id of VISION_MODEL_FALLBACK_CHAIN) {
    if (liveSet.size === 0 || liveSet.has(id) || id === "auto") {
      ordered.push(id);
    }
  }

  if (!ordered.includes("auto")) ordered.push("auto");
  return Array.from(new Set(ordered));
}

export function resolveModelChain(
  selection: string | null | undefined,
  liveCatalogOrIds: AvailableModel[] | string[]
): string[] {
  const { preset, customModel } = parseModelSelection(selection);

  const liveModels: AvailableModel[] =
    liveCatalogOrIds.length > 0 && typeof liveCatalogOrIds[0] === "string"
      ? (liveCatalogOrIds as string[]).map((id) => ({
          id,
          name: id,
          available: true,
          supportsTools: true,
        }))
      : (liveCatalogOrIds as AvailableModel[]);

  const liveById = new Map(liveModels.map((m) => [m.id, m]));
  const { ready: smartReady, exhausted: smartExhausted } = rankSmartestModels(liveModels);
  const hasFreeLlmGateway =
    liveModels.length === 0 ||
    liveModels.some((m) => !m.providerId || m.providerId === "freellmapi");

  const routerFallbacks = hasFreeLlmGateway
    ? [
        "auto",
        ...(liveById.has("kilo-auto") ? ["kilo-auto"] : []),
        ...(liveById.has("free-router") ? ["free-router"] : []),
        "auto:reliable",
      ]
    : [];

  const buildRankedChain = (primary: string[], maxLen = 36, includeRouters = true): string[] => {
    const combined = [
      ...primary,
      ...smartReady.map((m) => m.id),
      ...(includeRouters ? routerFallbacks : []),
      ...smartExhausted.map((m) => m.id),
    ];
    return Array.from(new Set(combined)).slice(0, maxLen);
  };

  if (preset === "custom" && customModel) {
    return buildRankedChain([customModel], 36, true);
  }

  // SMARTEST: rank ALL tool-capable models across all gateways strictly from smartest down to bottom fallback
  if (preset === "smartest") {
    const primary =
      smartReady.length > 0
        ? smartReady.map((m) => m.id)
        : MODEL_PRESETS.smartest.preferredAliases.filter((a) => !a.startsWith("auto:"));
    const combined = [
      ...primary,
      ...routerFallbacks,
      ...smartExhausted.map((m) => m.id),
    ];
    return Array.from(new Set(combined)).slice(0, 48);
  }

  const presetDef = MODEL_PRESETS[preset === "custom" ? "balanced" : preset];
  const readyOrdered: string[] = [];
  const otherOrdered: string[] = [];

  for (const alias of presetDef.preferredAliases) {
    if (alias === "auto" || alias.startsWith("auto:")) {
      if (hasFreeLlmGateway) readyOrdered.push(alias);
      continue;
    }
    const meta = liveById.get(alias);
    if (!meta) {
      if (liveModels.length === 0) readyOrdered.push(alias);
      continue;
    }
    if (meta.available === false) continue;
    if (meta.executionStatus === "exhausted") {
      otherOrdered.push(alias);
    } else {
      readyOrdered.push(alias);
    }
  }

  return buildRankedChain([...readyOrdered, ...otherOrdered], 36, true);
}

const DESKTOP_FAST_ALIASES = [
  "nemotron-3.5-lightning",
  "llama-3.3-70b",
  "mistral-small-3.2-24b",
  "gpt-oss-20b",
  "qwen3.8-27b",
  "qwen3.6-27b",
  "gemini-2.5-flash",
  "qwen3.5-9b",
];

const DESKTOP_FAST_MODEL_RE = /(?:lightning|flash|mini|turbo|24b|27b|20b|70b)/i;
const DESKTOP_SLOW_HEAVY_RE = /(?:ultra|550b|480b|405b|397b|300b|253b|235b|-max\b)/i;

/**
 * Prioritizes verified low-latency tool-capable models for `/control-device`
 * and pure desktop automation turns while preserving `fallbackChain` at the tail.
 */
export function resolveDesktopFastModelChain(
  liveModels: AvailableModel[],
  fallbackChain: string[]
): string[] {
  const excluded = new Set(["openrouter/free", "auto:fast"]);
  const liveById = new Map(liveModels.map((m) => [m.id, m]));
  const fastFront: string[] = [];

  for (const alias of DESKTOP_FAST_ALIASES) {
    const meta = liveById.get(alias);
    if (meta) {
      if (meta.available === false || meta.supportsTools === false) continue;
      if (meta.executionStatus === "exhausted") continue;
      fastFront.push(alias);
    } else if (liveModels.length === 0) {
      fastFront.push(alias);
    }
  }

  for (const m of liveModels) {
    const rawId = stripProviderNamespace(m.id);
    if (excluded.has(m.id) || VIRTUAL_SLOT_IDS.has(m.id) || VIRTUAL_SLOT_IDS.has(rawId)) continue;
    if (m.available === false || m.supportsTools === false) continue;
    if (m.excludeFromAutoPool) continue;
    if (m.executionStatus === "exhausted") continue;
    if (NON_AGENT_OR_LOW_QUALITY_RE.test(rawId)) continue;
    if (DESKTOP_SLOW_HEAVY_RE.test(rawId)) continue;
    if (DESKTOP_FAST_MODEL_RE.test(rawId)) {
      fastFront.push(m.id);
    }
  }

  const tail = fallbackChain.filter((id) => !excluded.has(id));
  return Array.from(new Set([...fastFront, ...tail])).slice(0, 36);
}
