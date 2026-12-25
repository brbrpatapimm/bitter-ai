import "server-only";
import { BUILTIN_BITTER_SKILLS } from "./builtins";
import { isReadmeInstallStubSkill } from "./parser";
import { hasDisableModelInvocationFrontmatter } from "./runtime-bridge";
import type { InstalledSkill } from "./types";

const SKILL_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "when", "where", "your", "user",
  "use", "using", "uses", "build", "create", "make", "code", "file", "files", "app",
  "apps", "project", "tool", "tools", "skill", "skills", "guide", "guidance", "expert",
  "dan", "yang", "untuk", "dari", "dengan", "buat", "buatkan", "saya", "aku", "tolong",
  "bisa", "ada", "atau", "jadi", "agar", "bagus", "dalam", "pada", "ini", "itu",
]);

const LONGFORM_CLARITY_PROMPT_RE =
  /\b(jelaskan secara detail|jelaskan lengkap|ajarkan|tutorial lengkap|buatkan artikel|tulis artikel|tulis email|buat email|tulis esai|ceritakan|explain in detail|teach me|write an article|write an email|write an essay|long explanation)\b/i;

const BILINGUAL_SKILL_SYNONYMS: Array<{ promptRe: RegExp; skillHints: string[] }> = [
  {
    promptRe: /\b(unslop|redesign|audit\s+(?:ui|ux|tampilan|desain)|polish|poles|rapikan\s+(?:ui|ux|tampilan)|perbaiki\s+(?:ui|ux|tampilan)|hilangkan\s+slop|anti[- ]?slop)\b/i,
    skillHints: ["unslop", "redesign", "web-design-guidelines"],
  },
  {
    promptRe: /\b(landing\s*page|website|web\s*app|webapp|halaman\s+web|desain|design|tampilan|ui|ux|css|tailwind|animasi|motion|komponen|component)\b/i,
    skillHints: ["hallmark", "frontend-design", "frontend", "apple-design", "wingo", "shadcn"],
  },
  {
    promptRe: /\b(database|sql|postgres|postgresql|supabase|rls|migration|migrasi|prisma|drizzle|sql table|tabel database)\b/i,
    skillHints: ["supabase", "postgres", "database"],
  },
  {
    promptRe: /\b(auth0|clerk|better auth|oauth|jwt|rbac|passkey|webauthn|sso|login flow|sign-?in flow)\b/i,
    skillHints: ["auth0", "auth"],
  },
  {
    promptRe: /\b(figma|mockup|wireframe|ui\s+prototype|interactive\s+prototype|flowchart|mermaid|architecture\s+diagram)\b/i,
    skillHints: ["figma", "diagram", "mobbin"],
  },
  {
    promptRe: /\b(vercel|vercel\.json|vercel cli|vercel firewall|vercel sandbox|vercel cron|vercel queue|vercel blob|vercel flags)\b/i,
    skillHints: ["vercel", "cdn-caching", "deployments-cicd"],
  },
  {
    promptRe: /\b(android|apk|kotlin|compose|emulator|adb)\b/i,
    skillHints: ["android", "compose"],
  },
  {
    promptRe: /\b(rust|cargo|crate|clippy|tdd)\b/i,
    skillHints: ["rust", "tdd", "rtk"],
  },
  {
    promptRe: /\b(react|next\.?js|hydration|rerender|lighthouse|bundle)\b/i,
    skillHints: ["react", "next", "vercel"],
  },
  {
    promptRe: /\b(animasi|animation|janky|choppy|stutter|60fps|will-change|keyframes|frame\s*budget)\b/i,
    skillHints: ["animation-performance", "animate", "review-animations"],
  },
  {
    promptRe: /\b(ai sdk|vercel ai|generateText|streamText|tool calling|mcp server)\b/i,
    skillHints: ["ai-sdk", "build-agents", "mcp-app"],
  },
  {
    promptRe: /\b(gemini|google-genai|google genai|veo|imagen|genie 4)\b/i,
    skillHints: ["gemini-api", "genie-4"],
  },
  {
    promptRe: /\b(graphify|knowledge graph|god node|arsitektur|architecture|dependensi|dependency|hubungan file|struktur repo|struktur codebase|peta kode|codebase map)\b/i,
    skillHints: ["graphify"],
  },
  {
    promptRe: /\b(bitter-cli|bitter cli|cli-anything|cli-hub|gimp|blender|obs studio|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis|rekam layar|edit gambar|edit foto|edit video|edit audio|konversi pdf|convert pdf|3d model|transcribe audio)\b/i,
    skillHints: ["bitter-cli", "cli-anything", "cli-hub"],
  },
];

const GENERIC_EXTERNAL_SKILL_SLUGS = new Set([
  "auth", "verification", "search", "ship", "performance", "migration", "workflow",
  "domains", "queues", "daemons", "bootstrap", "plugin", "design-patterns",
  "plain-writing", "best-practices", "code-simplifier", "security-guardian",
  "automation", "conversations", "cavecrew",
]);

const NON_RESEARCH_SKILL_SLUGS = new Set([
  "windows-desktop-automation", "animation-performance", "performance",
  "systematic-debugging", "verification-before-completion", "playwright",
  "agent-browser", "supabase",
]);

const EXTERNAL_VENDOR_GATES: Array<{ labelToken: string; msgRe: RegExp }> = [
  { labelToken: "vercel", msgRe: /\b(vercel|next\.?js|react|ai sdk|flags sdk)\b/i },
  { labelToken: "supabase", msgRe: /\b(supabase|postgres|postgresql|rls|edge function)\b/i },
  { labelToken: "figma", msgRe: /\b(figma|figjam)\b/i },
  { labelToken: "mobbin", msgRe: /\b(mobbin|redesign screen)\b/i },
  { labelToken: "auth0", msgRe: /\b(auth0)\b/i },
  { labelToken: "android", msgRe: /\b(android|adb|avd|kotlin|jetpack compose)\b/i },
  { labelToken: "wingo", msgRe: /\b(wingo)\b/i },
];

const BITTER_CLI_EXPLICIT_RE =
  /\b(bitter-cli|bitter cli|cli-anything|cli-hub|gimp|blender|obs|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis)\b/i;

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

const STRICT_TRIGGER_ONLY_SLUGS = new Set([
  "windows-desktop-automation",
  "bitter-cli",
  "animation-performance",
]);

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
