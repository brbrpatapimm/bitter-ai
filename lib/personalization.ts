import type {
  LiveUpdateVerbosity,
  OutputStyle,
  PersonalizationConfig,
  PersonalizationTraitId,
  ResponseLanguage,
  ResponseLength,
} from "@/lib/types";

export interface PersonalizationTraitDef {
  id: PersonalizationTraitId;
  label: string;
  description: string;
  exclusiveGroup?: "register";
  /** Minimal wireframe line widths (%) rendered inside Style Swatch Cards */
  wireWidths: readonly number[];
  /** Compact, unambiguous prompt directive injected when active */
  directive: string;
}

export const PERSONALIZATION_TRAITS: readonly PersonalizationTraitDef[] = [
  {
    id: "direct",
    label: "To the point",
    description: "Lead directly with the answer and next action.",
    wireWidths: [72, 46],
    directive:
      "Lead directly with the answer in one natural, human sentence (e.g. 'Yes, I'll audit that further.' or 'Ada, saya akan audit lebih lanjut.') before tool work or concise details, with no robotic preamble.",
  },
  {
    id: "adaptive_stance",
    label: "Adaptive stance",
    description: "Decisive on clear facts; neutral on opinions and trade-offs.",
    wireWidths: [76, 54],
    directive:
      "Adapt your stance to evidence like a skilled human communicator: be clear and decisive when facts are certain (bugs, errors, security risks), and stay neutral and balanced on opinions, preferences, or architectural trade-offs.",
  },
  {
    id: "critical",
    label: "Critical partner",
    description: "Call out flaws, risks, and trade-offs honestly.",
    wireWidths: [84, 62],
    directive: "Be candid and objective: flag flaws, edge cases, and trade-offs instead of blindly agreeing.",
  },
  {
    id: "mentor",
    label: "Explanatory",
    description: "Explain root causes and reasoning behind choices.",
    wireWidths: [92, 80, 56],
    directive: "Explain the root cause and why a design or fix is chosen.",
  },
  {
    id: "casual",
    label: "Casual",
    description: "Relaxed, natural engineering teammate tone.",
    exclusiveGroup: "register",
    wireWidths: [68, 50],
    directive: "Use a relaxed, natural engineering teammate tone while remaining technically precise.",
  },
  {
    id: "formal",
    label: "Formal",
    description: "Structured, objective tone for technical specs.",
    exclusiveGroup: "register",
    wireWidths: [88, 76],
    directive: "Use a formal, objective technical writing register suitable for specifications.",
  },
  {
    id: "code_first",
    label: "Code-first",
    description: "Show code, diffs, or commands before commentary.",
    wireWidths: [94, 42],
    directive: "Put code snippets, patches, or commands first and keep commentary brief underneath.",
  },
  {
    id: "no_tables",
    label: "Avoid reflexive tables",
    description: "Use tables only for numeric/data comparisons (>= 3 rows).",
    wireWidths: [78, 64],
    directive:
      "TABLE RULE: Do NOT use Markdown tables (| col | ... |) for summaries, status recaps, audits, evaluations, or checklists — use short natural prose or crisp bullets instead. Only use a table for numeric/data comparisons with at least 3 rows, or when the user explicitly asks for one.",
  },
  {
    id: "no_filler",
    label: "No filler",
    description: "Skip clichés, greetings, and closing pleasantries.",
    wireWidths: [56, 36],
    directive: "Omit filler openings ('Sure!', 'Happy to help') and closing pleasantries.",
  },
  {
    id: "no_emoji",
    label: "Clean monochrome",
    description: "Plain text without decorative emojis.",
    wireWidths: [70, 48],
    directive: "Do not use decorative emojis in replies.",
  },
] as const;

const VALID_TRAIT_IDS = new Set<PersonalizationTraitId>(
  PERSONALIZATION_TRAITS.map((t) => t.id)
);

const TRAIT_BY_ID = new Map<PersonalizationTraitId, PersonalizationTraitDef>(
  PERSONALIZATION_TRAITS.map((t) => [t.id, t])
);

export const DEFAULT_PERSONALIZATION: PersonalizationConfig = {
  traits: ["direct", "adaptive_stance", "no_tables", "no_filler", "no_emoji"],
  responseLength: "balanced",
  language: "auto",
  liveUpdate: "brief",
  customInstructions: "",
};

export type PersonalizationPresetId = "default" | "terse" | "review" | "mentor";

export interface PersonalizationPreset {
  id: PersonalizationPresetId;
  label: string;
  traits: PersonalizationTraitId[];
  responseLength: ResponseLength;
  liveUpdate: LiveUpdateVerbosity;
}

export const PERSONALIZATION_PRESETS: readonly PersonalizationPreset[] = [
  {
    id: "default",
    label: "Default",
    traits: ["direct", "adaptive_stance", "no_tables", "no_filler", "no_emoji"],
    responseLength: "balanced",
    liveUpdate: "brief",
  },
  {
    id: "terse",
    label: "Terse",
    traits: ["direct", "code_first", "no_tables", "no_filler", "no_emoji"],
    responseLength: "short",
    liveUpdate: "off",
  },
  {
    id: "review",
    label: "Review",
    traits: ["direct", "critical", "formal", "no_filler", "no_emoji"],
    responseLength: "balanced",
    liveUpdate: "brief",
  },
  {
    id: "mentor",
    label: "Mentor",
    traits: ["mentor", "casual"],
    responseLength: "detailed",
    liveUpdate: "detailed",
  },
] as const;

export function sanitizeTraits(rawTraits: unknown): PersonalizationTraitId[] {
  if (!Array.isArray(rawTraits)) return [...DEFAULT_PERSONALIZATION.traits];
  const seen = new Set<PersonalizationTraitId>();
  const usedExclusive = new Map<string, PersonalizationTraitId>();
  const ordered: PersonalizationTraitId[] = [];

  for (const item of rawTraits) {
    if (typeof item !== "string") continue;
    const id = item as PersonalizationTraitId;
    if (!VALID_TRAIT_IDS.has(id) || seen.has(id)) continue;
    const def = TRAIT_BY_ID.get(id);
    if (def?.exclusiveGroup) {
      const prev = usedExclusive.get(def.exclusiveGroup);
      if (prev) {
        const prevIdx = ordered.indexOf(prev);
        if (prevIdx !== -1) ordered.splice(prevIdx, 1);
        seen.delete(prev);
      }
      usedExclusive.set(def.exclusiveGroup, id);
    }
    seen.add(id);
    ordered.push(id);
  }
  return ordered;
}

/**
 * Multi-select toggle with automatic conflict guard for mutually exclusive traits
 * (e.g. selecting "formal" swaps out "casual").
 */
export function togglePersonalizationTrait(
  current: readonly PersonalizationTraitId[],
  traitId: PersonalizationTraitId
): PersonalizationTraitId[] {
  const def = TRAIT_BY_ID.get(traitId);
  if (!def) return [...current];

  if (current.includes(traitId)) {
    return current.filter((id) => id !== traitId);
  }

  const next = current.filter((id) => {
    if (!def.exclusiveGroup) return true;
    const other = TRAIT_BY_ID.get(id);
    return other?.exclusiveGroup !== def.exclusiveGroup;
  });
  next.push(traitId);
  return sanitizeTraits(next);
}

export function applyPersonalizationPreset(
  current: PersonalizationConfig,
  presetId: PersonalizationPresetId
): PersonalizationConfig {
  const preset = PERSONALIZATION_PRESETS.find((p) => p.id === presetId);
  if (!preset) return current;
  return {
    ...current,
    traits: [...preset.traits],
    responseLength: preset.responseLength,
    liveUpdate: preset.liveUpdate,
  };
}

export function detectMatchingPresetId(
  config: PersonalizationConfig
): PersonalizationPresetId | null {
  const currentSet = new Set(config.traits);
  for (const preset of PERSONALIZATION_PRESETS) {
    if (
      preset.responseLength === config.responseLength &&
      preset.liveUpdate === config.liveUpdate &&
      preset.traits.length === currentSet.size &&
      preset.traits.every((t) => currentSet.has(t))
    ) {
      return preset.id;
    }
  }
  return null;
}

export function normalizePersonalizationConfig(
  raw?: Partial<PersonalizationConfig> | null,
  legacy?: { outputStyle?: OutputStyle; customStylePrompt?: string }
): PersonalizationConfig {
  if (!raw || typeof raw !== "object") {
    // Seamless migration from legacy outputStyle + customStylePrompt
    const base: PersonalizationConfig = {
      ...DEFAULT_PERSONALIZATION,
      traits: [...DEFAULT_PERSONALIZATION.traits],
    };
    if (legacy?.outputStyle === "detailed") {
      base.responseLength = "detailed";
    } else if (legacy?.outputStyle === "explanatory") {
      base.responseLength = "detailed";
      base.traits = togglePersonalizationTrait(base.traits, "mentor");
    }
    if (typeof legacy?.customStylePrompt === "string" && legacy.customStylePrompt.trim()) {
      base.customInstructions = legacy.customStylePrompt.trim().slice(0, 4000);
    }
    return base;
  }

  const responseLength: ResponseLength =
    raw.responseLength === "short" ||
    raw.responseLength === "balanced" ||
    raw.responseLength === "detailed"
      ? raw.responseLength
      : DEFAULT_PERSONALIZATION.responseLength;

  const language: ResponseLanguage =
    raw.language === "auto" ||
    raw.language === "indotech" ||
    raw.language === "id" ||
    raw.language === "en"
      ? raw.language
      : DEFAULT_PERSONALIZATION.language;

  const liveUpdate: LiveUpdateVerbosity =
    raw.liveUpdate === "off" ||
    raw.liveUpdate === "brief" ||
    raw.liveUpdate === "detailed"
      ? raw.liveUpdate
      : DEFAULT_PERSONALIZATION.liveUpdate;

  const customInstructions =
    typeof raw.customInstructions === "string"
      ? raw.customInstructions.slice(0, 4000)
      : typeof legacy?.customStylePrompt === "string"
        ? legacy.customStylePrompt.slice(0, 4000)
        : "";

  return {
    traits: Array.isArray(raw.traits)
      ? sanitizeTraits(raw.traits)
      : [...DEFAULT_PERSONALIZATION.traits],
    responseLength,
    language,
    liveUpdate,
    customInstructions,
  };
}

export function deriveLegacyOutputStyle(config: PersonalizationConfig): OutputStyle {
  if (config.customInstructions.trim().length > 0 && config.traits.length === 0) {
    return "custom";
  }
  if (config.traits.includes("mentor") && config.responseLength === "detailed") {
    return "explanatory";
  }
  if (config.responseLength === "detailed") {
    return "detailed";
  }
  return "concise";
}

/**
 * Compiles combined personalization traits & delivery settings into a compact,
 * contradiction-free prompt block for `<response_controls>`.
 */
export function compilePersonalizationPrompt(config: PersonalizationConfig): string {
  const lines: string[] = [];

  const lengthRule =
    config.responseLength === "short"
      ? "Response length: SHORT — keep final prose strictly concise (<=120 words outside code blocks). Give the direct answer, tight bullets, and verified status; skip essays and multi-section recaps."
      : config.responseLength === "detailed"
        ? "Response length: DETAILED — provide thorough technical breakdowns, clear structure, and relevant context."
        : "Response length: BALANCED — concise and scannable (<=160 words for summaries, <=220 words for plans) while keeping every critical technical fact.";
  lines.push(lengthRule);

  const traitDirectives = config.traits
    .map((id) => TRAIT_BY_ID.get(id)?.directive)
    .filter((d): d is string => Boolean(d));

  if (traitDirectives.length > 0) {
    lines.push(`Combined communication traits (${config.traits.join(", ")}):`);
    for (const d of traitDirectives) {
      lines.push(`- ${d}`);
    }
  }

  if (config.language === "auto") {
    lines.push("Language: Match the user's prompt language naturally.");
  } else if (config.language === "indotech") {
    lines.push("Language: Respond in natural Indonesian while keeping technical software terms in English.");
  } else if (config.language === "id") {
    lines.push("Language: Respond in clear Indonesian.");
  } else if (config.language === "en") {
    lines.push("Language: Respond in clear English.");
  }

  if (config.liveUpdate === "off") {
    lines.push("Live updates: OFF — do not emit interim progress commentary before tool calls; go straight to tools and deliver the final answer.");
  } else if (config.liveUpdate === "detailed") {
    lines.push("Live updates: DETAILED — share concise progress context between major investigation/implementation phases.");
  } else {
    lines.push("Live updates: BRIEF — at most 1 short sentence when transitioning phases or confirming before tools.");
  }

  const custom = config.customInstructions.trim();
  if (custom) {
    lines.push(`Custom style instructions: ${custom}`);
  }

  return lines.join("\n");
}
