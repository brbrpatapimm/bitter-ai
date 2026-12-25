import "server-only";
import { BUILTIN_BITTER_SKILLS } from "./builtins";
import { isReadmeInstallStubSkill } from "./parser";
import { hasDisableModelInvocationFrontmatter } from "./runtime-bridge";
import {
  BILINGUAL_SKILL_SYNONYMS,
  BITTER_CLI_EXPLICIT_RE,
  EXTERNAL_VENDOR_GATES,
  GENERIC_EXTERNAL_SKILL_SLUGS,
  LONGFORM_CLARITY_PROMPT_RE,
  NON_RESEARCH_SKILL_SLUGS,
  SKILL_STOPWORDS,
  STRICT_TRIGGER_ONLY_SLUGS,
} from "./matcher-rules";
import type { InstalledSkill } from "./types";

function hasWholeWord(haystack: string, needle: string): boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "i").test(haystack);
}

function isBlockedByVendorGate(skill: InstalledSkill, cleanMsg: string): boolean {
  if (skill.sourceKind !== "external") return false;
  const srcLabel = (skill.sourceLabel || "").toLowerCase();
  return EXTERNAL_VENDOR_GATES.some((gate) => srcLabel.includes(gate.labelToken) && !gate.msgRe.test(cleanMsg));
}

interface MatchContext {
  cleanMsg: string;
  cleanCtx: string;
  turnMode?: "plan" | "desktop" | "research" | "coding" | "general";
  explicitSlashSlug: string | null;
  pickedSlugs: Set<string>;
  isCodeOrArchitecturePrompt: boolean;
  hasExplicitDesktopAppControl: boolean;
  msgTokens: Set<string>;
  activeHints: Set<string>;
  builtinTriggerMap: Map<string, RegExp[]>;
}

function shouldSkipSkill(skill: InstalledSkill, ctx: MatchContext): boolean {
  const slugLower = skill.slug.toLowerCase();
  if (ctx.pickedSlugs.has(slugLower) || slugLower === "caveman" || slugLower === "bitter-concise") return true;
  if (isReadmeInstallStubSkill(skill)) return true;
  if (
    hasDisableModelInvocationFrontmatter(skill.content) &&
    ctx.explicitSlashSlug !== slugLower
  ) {
    return true;
  }
  if (
    ctx.explicitSlashSlug &&
    slugLower !== ctx.explicitSlashSlug &&
    /^(unslop|hallmark|impeccable|apple-design|ui-ux-pro-max|frontend-design)/.test(slugLower)
  ) {
    return true;
  }
  if (ctx.turnMode === "research" && NON_RESEARCH_SKILL_SLUGS.has(slugLower)) return true;
  if (slugLower.startsWith("learned-") && (ctx.turnMode === "research" || ctx.turnMode === "plan")) return true;
  if (slugLower === "windows-desktop-automation" && (!ctx.hasExplicitDesktopAppControl || ctx.isCodeOrArchitecturePrompt)) {
    return true;
  }
  if (isBlockedByVendorGate(skill, ctx.cleanMsg)) return true;
  if (slugLower === "bitter-cli" && ctx.isCodeOrArchitecturePrompt && !BITTER_CLI_EXPLICIT_RE.test(ctx.cleanMsg)) {
    return true;
  }
  return false;
}

function scoreBuiltinTriggers(slugLower: string, ctx: MatchContext): number {
  const triggers = ctx.builtinTriggerMap.get(slugLower);
  if (!triggers) return 0;
  if (triggers.some((rx) => rx.test(ctx.cleanMsg))) return 34;
  // Never false-trigger debugging skills from stale context words on QuestionDock replies or ask_user turns
  if (
    slugLower === "systematic-debugging" &&
    (/^\s*1\.\s+[\s\S]*?(?:→|->)/m.test(ctx.cleanMsg) || /\bask_user\b/i.test(ctx.cleanMsg))
  ) {
    return 0;
  }
  if (ctx.cleanCtx.length > 0 && ctx.cleanMsg.length <= 140 && triggers.some((rx) => rx.test(ctx.cleanCtx))) return 24;
  return 0;
}

function scoreLexicalParts(
  slugLower: string,
  nameLower: string,
  isAutoLearned: boolean,
  allowPartsAndDesc: boolean,
  ctx: MatchContext
): { score: number; distinctMatches: number } {
  let score = 0;
  let distinctMatches = 0;
  if (slugLower.length >= 4 && hasWholeWord(ctx.cleanMsg, slugLower)) {
    score += 40;
    distinctMatches += /[-_\s]/.test(slugLower) ? 2 : 1;
  } else if (nameLower.length >= 4 && hasWholeWord(ctx.cleanMsg, nameLower)) {
    score += 36;
    distinctMatches += /[-_\s]/.test(nameLower) ? 2 : 1;
  }
  if (!allowPartsAndDesc) return { score, distinctMatches };
  const ignoredAutoParts = new Set(["learned", "general", "coding"]);
  const slugParts = Array.from(
    new Set(
      slugLower
        .split(/[-_]+/)
        .filter((p) => p.length >= 4 && !SKILL_STOPWORDS.has(p) && (!isAutoLearned || !ignoredAutoParts.has(p)))
    )
  );
  const matchedParts = new Set<string>();
  for (const part of slugParts) {
    if (ctx.msgTokens.has(part) && !matchedParts.has(part)) {
      matchedParts.add(part);
      // Avoid double-counting a single-word slug that already matched as a whole word
      if (slugParts.length === 1 && slugLower === part && distinctMatches >= 1) continue;
      score += 16;
      distinctMatches += 1;
    }
  }
  return { score, distinctMatches };
}

function scoreDescriptionOverlap(descLower: string, msgTokens: Set<string>): number {
  const descTokens = new Set(descLower.split(/[^a-z0-9_+#.-]+/i).filter((t) => t.length >= 4 && !SKILL_STOPWORDS.has(t)));
  let overlap = 0;
  for (const tok of msgTokens) {
    if (descTokens.has(tok)) overlap++;
  }
  return overlap >= 2 ? overlap : 0;
}

function scoreSkillMatch(skill: InstalledSkill, ctx: MatchContext): number | null {
  const slugLower = skill.slug.toLowerCase();
  const nameLower = skill.name.toLowerCase();
  const isAutoLearned = slugLower.startsWith("learned-");
  const isGenericExternal = skill.sourceKind === "external" && GENERIC_EXTERNAL_SKILL_SLUGS.has(slugLower);
  const allowPartsAndDesc = !STRICT_TRIGGER_ONLY_SLUGS.has(slugLower);

  const builtinScore = scoreBuiltinTriggers(slugLower, ctx);
  let score = builtinScore;
  let hintMatched = false;
  for (const hint of ctx.activeHints) {
    if (slugLower.includes(hint) || nameLower.includes(hint)) {
      score += 24;
      hintMatched = true;
      break;
    }
  }

  let distinctMatches = 0;
  if (!isGenericExternal) {
    const lex = scoreLexicalParts(slugLower, nameLower, isAutoLearned, allowPartsAndDesc, ctx);
    score += lex.score;
    distinctMatches += lex.distinctMatches;
  }

  if (skill.sourceKind !== "external" && allowPartsAndDesc) {
    const overlap = scoreDescriptionOverlap((skill.description || "").toLowerCase(), ctx.msgTokens);
    score += overlap * 6;
    distinctMatches += overlap;
  }

  // Language-agnostic skill precision gate:
  // Prevent single ambiguous technical/common words (e.g. "type", "prototype", "index") from
  // hijacking unrelated coding prompts unless explicitly invoked or matched by >=2 terms.
  const isExternal = skill.sourceKind === "external";
  const isSingleWordSlug = !/[-_\s]/.test(slugLower);
  const isAmbiguousSingleWordSkill =
    !isAutoLearned &&
    isSingleWordSlug &&
    ctx.explicitSlashSlug !== slugLower &&
    builtinScore === 0 &&
    !hintMatched;
  const isCuratedMatch = builtinScore > 0 || hintMatched;
  const minThreshold = isAutoLearned
    ? 32
    : isExternal && !isCuratedMatch
      ? 30
      : isAmbiguousSingleWordSkill
        ? 44
        : 22;
  const minDistinct = isAutoLearned
    ? 2
    : isCuratedMatch
      ? 0
      : isExternal || isAmbiguousSingleWordSkill
        ? 2
        : 1;
  return score >= minThreshold && distinctMatches >= minDistinct ? score : null;
}

function collectActiveHints(cleanMsg: string): Set<string> {
  const activeHints = new Set<string>();
  for (const rule of BILINGUAL_SKILL_SYNONYMS) {
    if (!rule.promptRe.test(cleanMsg)) continue;
    for (const h of rule.skillHints) activeHints.add(h);
  }
  return activeHints;
}

function pickDefaultBehavioralSkill(cleanMsg: string, enabledSkills: InstalledSkill[]): InstalledSkill | null {
  if (LONGFORM_CLARITY_PROMPT_RE.test(cleanMsg)) return null;
  return (
    enabledSkills.find((s) => s.slug.toLowerCase() === "bitter-concise") ??
    enabledSkills.find((s) => s.slug.toLowerCase() === "caveman") ??
    null
  );
}

export function matchAutoTriggeredSkills(
  userMessage: string,
  enabledSkills: InstalledSkill[],
  maxMatches = 3,
  recentContextText = "",
  options?: {
    turnMode?: "plan" | "desktop" | "research" | "coding" | "general";
    suppressedSlugs?: ReadonlySet<string>;
  }
): InstalledSkill[] {
  const cleanMsg = userMessage.trim().toLowerCase();
  const cleanCtx = recentContextText.trim().toLowerCase();
  if (cleanMsg.length < 2 || enabledSkills.length === 0) return [];

  const suppressed = options?.suppressedSlugs;
  const dedupedEligible: InstalledSkill[] = [];
  const seenInputSlugs = new Set<string>();
  for (const s of enabledSkills) {
    const slugLower = s.slug.toLowerCase();
    if (seenInputSlugs.has(slugLower)) continue;
    if (suppressed && suppressed.has(slugLower)) continue;
    seenInputSlugs.add(slugLower);
    dedupedEligible.push(s);
  }
  if (dedupedEligible.length === 0) return [];

  const picked: InstalledSkill[] = [];
  const pickedSlugs = new Set<string>();
  const behavioral = pickDefaultBehavioralSkill(cleanMsg, dedupedEligible);
  if (behavioral) {
    picked.push(behavioral);
    pickedSlugs.add(behavioral.slug.toLowerCase());
  }

  const remainingSlots = Math.max(0, maxMatches - picked.length);
  if (remainingSlots === 0 || (cleanMsg.length < 4 && cleanCtx.length < 4)) return picked;

  const explicitSlashMatch = /^\/([a-z0-9_-]{2,40})\b/i.exec(cleanMsg);
  const ctx: MatchContext = {
    cleanMsg,
    cleanCtx,
    turnMode: options?.turnMode,
    explicitSlashSlug: explicitSlashMatch ? explicitSlashMatch[1].toLowerCase() : null,
    pickedSlugs,
    isCodeOrArchitecturePrompt:
      /\b(components\/|lib\/|app\/api\/|\.tsx?|\.mjs\b|\.py\b|\.rs\b|route\.ts|circular dependency|dead export|modularisasi|refactor|impact analysis|worktreeState|server-only|trace alur|preview_web)\b/i.test(userMessage) &&
      !/\b(brave|chrome|youtube|spotify|whatsapp|discord|google form)\b/i.test(cleanMsg),
    hasExplicitDesktopAppControl:
      options?.turnMode === "desktop" ||
      /\b(brave|chrome|edge|cdp|youtube|spotify|discord|whatsapp|wa\s+web|telegram|notepad|vlc|google\s+forms?|isi\s+form|buka\s+app|buka\s+aplikasi|tutup\s+app|close\s+app)\b/i.test(cleanMsg),
    msgTokens: new Set(cleanMsg.split(/[^a-z0-9_+#.-]+/i).filter((t) => t.length >= 3 && !SKILL_STOPWORDS.has(t))),
    activeHints: collectActiveHints(cleanMsg),
    builtinTriggerMap: new Map(BUILTIN_BITTER_SKILLS.map((b) => [b.slug, b.triggers])),
  };

  const scored: Array<{ skill: InstalledSkill; score: number }> = [];
  for (const skill of dedupedEligible) {
    if (shouldSkipSkill(skill, ctx)) continue;
    const score = scoreSkillMatch(skill, ctx);
    if (score !== null) scored.push({ skill, score });
  }

  for (const entry of scored.sort((a, b) => b.score - a.score)) {
    if (picked.length >= maxMatches) break;
    const slugLower = entry.skill.slug.toLowerCase();
    if (pickedSlugs.has(slugLower)) continue;
    pickedSlugs.add(slugLower);
    picked.push(entry.skill);
  }
  return picked;
}
