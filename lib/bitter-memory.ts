import "server-only";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";

const ENTRY_DELIMITER = "\n---\n";
const MEMORY_MAX_CHARS = 3000;
const USER_MAX_CHARS = 2000;

export interface MemorySafetyResult {
  safe: boolean;
  reason?: string;
}

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\uFEFF]/;
const INJECTION_RE =
  /(?:ignore\s+(?:all\s+|any\s+)?previous\s+instructions|<\/?system>|\byou\s+are\s+now\b)/i;
const SECRET_EXFIL_RE =
  /(?:\bsk-[A-Za-z0-9_-]{16,}\b|\bghp_[A-Za-z0-9]{20,}\b|BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY|\bcurl\s+[^\r\n]*\$(?:\{)?[A-Z0-9_]*(?:KEY|TOKEN|SECRET))/i;

/**
 * Rejects invisible Unicode spoofing characters, prompt injection markers, and raw secret leaks
 * before persisting curated memories or procedural skills.
 */
export function scanMemorySafety(text: string): MemorySafetyResult {
  if (ZERO_WIDTH_RE.test(text)) {
    return {
      safe: false,
      reason: "Rejected: invisible/zero-width Unicode characters detected.",
    };
  }
  if (INJECTION_RE.test(text)) {
    return {
      safe: false,
      reason: "Rejected: prompt-injection pattern detected in memory/skill payload.",
    };
  }
  if (SECRET_EXFIL_RE.test(text)) {
    return {
      safe: false,
      reason: "Rejected: API key, private key, or secret exfiltration pattern detected.",
    };
  }
  return { safe: true };
}

function getBitterMemoryFilePath(target: "memory" | "user", baseDataDir?: string): string {
  const root = baseDataDir ?? getBitterDataDir();
  const fileName = target === "memory" ? "MEMORY.md" : "USER.md";
  const dir = path.join(root, "memory", "curated");
  const legacyPath = path.join(root, "memory", "hermes", fileName);
  const nextPath = path.join(dir, fileName);
  if (!fs.existsSync(nextPath) && fs.existsSync(legacyPath)) {
    return legacyPath;
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return nextPath;
}

function readEntries(filePath: string): string[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return [];
    return raw
      .split(/\r?\n---\r?\n/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  } catch {
    return [];
  }
}

function writeEntries(filePath: string, entries: string[]): number {
  const joined = entries.join(ENTRY_DELIMITER).trim();
  if (!joined) {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    return 0;
  }
  fs.writeFileSync(filePath, `${joined}\n`, "utf8");
  return joined.length;
}

export interface ManageMemoryResult {
  ok: boolean;
  target: "memory" | "user";
  entryCount: number;
  charCount: number;
  maxChars: number;
  error?: string;
}

/**
 * Bitter Memory bounded curated CRUD engine for MEMORY.md and USER.md persistent store.
 */
export function manageMemoryEntry(options: {
  action: "add" | "replace" | "remove";
  target: "memory" | "user";
  content?: string;
  oldText?: string;
  baseDataDir?: string;
}): ManageMemoryResult {
  const { action, target, content, oldText, baseDataDir } = options;
  const maxChars = target === "memory" ? MEMORY_MAX_CHARS : USER_MAX_CHARS;
  const filePath = getBitterMemoryFilePath(target, baseDataDir);
  const entries = readEntries(filePath);
  const currentChars = entries.join(ENTRY_DELIMITER).length;

  if (action === "add") {
    const clean = (content ?? "").trim();
    if (!clean) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: "Memory content cannot be empty.",
      };
    }
    const safety = scanMemorySafety(clean);
    if (!safety.safe) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: safety.reason,
      };
    }

    const existsDup = entries.some((e) => e.toLowerCase() === clean.toLowerCase());
    if (existsDup) {
      return {
        ok: true,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
      };
    }

    const nextEntries = [...entries, clean];
    const nextJoined = nextEntries.join(ENTRY_DELIMITER);
    if (nextJoined.length > maxChars) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: `${target.toUpperCase()} memory limit (${maxChars} chars) exceeded (${nextJoined.length}). Replace or remove stale entries first.`,
      };
    }

    const writtenChars = writeEntries(filePath, nextEntries);
    return {
      ok: true,
      target,
      entryCount: nextEntries.length,
      charCount: writtenChars,
      maxChars,
    };
  }

  if (action === "replace") {
    const cleanOld = (oldText ?? "").trim();
    const cleanNew = (content ?? "").trim();
    if (!cleanOld || !cleanNew) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: "Both oldText and new content are required for replace.",
      };
    }
    const safety = scanMemorySafety(cleanNew);
    if (!safety.safe) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: safety.reason,
      };
    }

    const matches: number[] = [];
    const oldLow = cleanOld.toLowerCase();
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].toLowerCase().includes(oldLow)) {
        matches.push(i);
      }
    }
    if (matches.length === 0) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: `No ${target} entry matched "${cleanOld}".`,
      };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: `Multiple (${matches.length}) entries matched "${cleanOld}". Provide a more specific oldText.`,
      };
    }

    const nextEntries = [...entries];
    nextEntries[matches[0]] = cleanNew;
    const nextJoined = nextEntries.join(ENTRY_DELIMITER);
    if (nextJoined.length > maxChars) {
      return {
        ok: false,
        target,
        entryCount: entries.length,
        charCount: currentChars,
        maxChars,
        error: `${target.toUpperCase()} memory limit (${maxChars} chars) exceeded (${nextJoined.length}).`,
      };
    }

    const writtenChars = writeEntries(filePath, nextEntries);
    return {
      ok: true,
      target,
      entryCount: nextEntries.length,
      charCount: writtenChars,
      maxChars,
    };
  }

  // action === "remove"
  const needle = (oldText ?? content ?? "").trim().toLowerCase();
  if (!needle) {
    return {
      ok: false,
      target,
      entryCount: entries.length,
      charCount: currentChars,
      maxChars,
      error: "Provide oldText or content to remove.",
    };
  }

  const nextEntries = entries.filter((e) => !e.toLowerCase().includes(needle));
  const writtenChars = writeEntries(filePath, nextEntries);
  return {
    ok: true,
    target,
    entryCount: nextEntries.length,
    charCount: writtenChars,
    maxChars,
  };
}

/**
 * Formats curated Bitter Memory (MEMORY.md and USER.md) blocks for system prompt injection.
 */
export function buildBitterMemoryPromptBlock(baseDataDir?: string): string {
  const memoryEntries = readEntries(getBitterMemoryFilePath("memory", baseDataDir));
  const userEntries = readEntries(getBitterMemoryFilePath("user", baseDataDir));

  const sections: string[] = [];
  if (memoryEntries.length > 0) {
    sections.push(
      `<bitter_curated_memory>\n${memoryEntries.map((e) => `- ${e}`).join("\n")}\n</bitter_curated_memory>`
    );
  }
  if (userEntries.length > 0) {
    sections.push(
      `<bitter_user_profile>\n${userEntries.map((e) => `- ${e}`).join("\n")}\n</bitter_user_profile>`
    );
  }
  return sections.join("\n\n");
}

export const buildHermesMemoryPromptBlock = buildBitterMemoryPromptBlock;

const RAW_SENTENCE_SLUG_RE =
  /^learned-(?:coding|general|research|desktop)-(?:batas|tolong|bagaimana|kenapa|apakah|selalu|jangan|saya|aku|anda|buatkan|perbaiki)/i;

export function validateSemanticSkillSlug(rawName: string): { ok: boolean; slug: string; reason?: string } {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!slug || slug.length < 3) {
    return { ok: false, slug, reason: "Skill name must be a concise semantic slug (min 3 chars)." };
  }
  const parts = slug.split("-").filter(Boolean);
  if (parts.length > 6 || RAW_SENTENCE_SLUG_RE.test(slug)) {
    return {
      ok: false,
      slug,
      reason: "Skill slug must use a concise semantic domain-pattern name (<= 6 words), not a raw sentence.",
    };
  }
  return { ok: true, slug };
}

function sanitizeSkillSlug(rawName: string): string {
  const clean = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return clean || `learned-skill-${Date.now()}`;
}

export interface DistillSkillResult {
  ok: boolean;
  slug: string;
  status?: "active" | "candidate";
  filePath?: string;
  error?: string;
}

/**
 * Distills a reusable verified procedure into a persistent SKILL.md artifact.
 */
export function distillProceduralSkill(options: {
  name: string;
  description: string;
  triggers?: string[];
  procedure: string[];
  pitfalls?: string[];
  verification?: string;
  status?: "active" | "candidate";
  autoDistilled?: boolean;
  baseSkillsDir?: string;
}): DistillSkillResult {
  const slug = sanitizeSkillSlug(options.name);
  const effectiveStatus: "active" | "candidate" = options.autoDistilled
    ? "candidate"
    : options.status ?? "active";
  const cleanDesc = options.description.replace(/\r?\n+/g, " ").trim();
  const cleanTriggers = (options.triggers ?? [])
    .map((t) => t.replace(/\r?\n+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 12);
  const cleanProc = options.procedure.map((p) => p.trim()).filter(Boolean);
  const cleanPitfalls = (options.pitfalls ?? []).map((p) => p.trim()).filter(Boolean);
  const cleanVerification = (options.verification ?? "").trim();

  if (options.autoDistilled) {
    const slugCheck = validateSemanticSkillSlug(options.name);
    if (!slugCheck.ok) {
      return { ok: false, slug: slugCheck.slug, error: slugCheck.reason };
    }
    if (!cleanVerification) {
      return {
        ok: false,
        slug: slugCheck.slug,
        error: "Auto-distilled skills require verified evidence before creating a candidate.",
      };
    }
  }

  if (!cleanDesc || cleanProc.length === 0) {
    return {
      ok: false,
      slug,
      error: "Both description and at least one procedure step are required.",
    };
  }

  const combinedText = [
    options.name,
    cleanDesc,
    ...cleanTriggers,
    ...cleanProc,
    ...cleanPitfalls,
    cleanVerification,
  ].join("\n");

  const safety = scanMemorySafety(combinedText);
  if (!safety.safe) {
    return {
      ok: false,
      slug,
      error: safety.reason,
    };
  }

  const rootSkillsDir = options.baseSkillsDir ?? path.join(os.homedir(), ".bitter-ai", "skills");
  const skillDir =
    effectiveStatus === "candidate"
      ? path.join(rootSkillsDir, ".candidates", slug)
      : path.join(rootSkillsDir, slug);
  fs.mkdirSync(skillDir, { recursive: true });
  const filePath = path.join(skillDir, "SKILL.md");

  const frontmatter = [
    "---",
    `name: ${slug}`,
    `description: ${JSON.stringify(cleanDesc)}`,
    ...(effectiveStatus === "candidate" ? ["status: candidate"] : []),
    ...(cleanTriggers.length > 0
      ? ["triggers:", ...cleanTriggers.map((t) => `  - ${JSON.stringify(t)}`)]
      : []),
    "---",
  ];

  const bodyLines: string[] = [
    ...frontmatter,
    "",
    `# ${options.name.trim() || slug}`,
    "",
    "## Procedure",
    ...cleanProc.map((step, idx) => `${idx + 1}. ${step}`),
  ];

  if (cleanPitfalls.length > 0) {
    bodyLines.push("", "## Pitfalls", ...cleanPitfalls.map((pit) => `- ${pit}`));
  }

  if (cleanVerification) {
    bodyLines.push("", "## Verification", cleanVerification);
  }

  fs.writeFileSync(filePath, `${bodyLines.join("\n")}\n`, "utf8");
  return {
    ok: true,
    slug,
    status: effectiveStatus,
    filePath,
  };
}

export interface SessionSnippetInputRow {
  conversationId: string;
  title?: string;
  role: string;
  content: string;
  createdAt: string;
}

export interface RankedSessionSnippet {
  conversationId: string;
  title: string;
  role: string;
  snippet: string;
  createdAt: string;
  score: number;
}

/**
 * Ranks prior session messages by token overlap + exact phrase match for cross-session recall.
 */
export function rankSessionSnippets(
  query: string,
  rows: SessionSnippetInputRow[],
  limit = 6
): RankedSessionSnippet[] {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery || rows.length === 0) return [];

  const tokens = Array.from(
    new Set(
      cleanQuery
        .split(/[^a-z0-9_./-]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
    )
  );
  if (tokens.length === 0) return [];

  const scored: RankedSessionSnippet[] = [];

  for (const row of rows) {
    const content = (row.content || "").trim();
    if (!content) continue;
    const title = (row.title || "Untitled session").trim();
    const haystack = `${title}\n${content}`.toLowerCase();

    let score = 0;
    let firstIdx = -1;
    for (const tok of tokens) {
      const idx = haystack.indexOf(tok);
      if (idx !== -1) {
        score += 1;
        const bodyIdx = content.toLowerCase().indexOf(tok);
        if (bodyIdx !== -1 && (firstIdx === -1 || bodyIdx < firstIdx)) {
          firstIdx = bodyIdx;
        }
      }
    }

    if (score === 0) continue;
    if (haystack.includes(cleanQuery)) {
      score += 3;
      const phraseIdx = content.toLowerCase().indexOf(cleanQuery);
      if (phraseIdx !== -1) {
        firstIdx = phraseIdx;
      }
    }

    const start = Math.max(0, (firstIdx === -1 ? 0 : firstIdx) - 80);
    const end = Math.min(content.length, start + 240);
    const prefix = start > 0 ? "..." : "";
    const suffix = end < content.length ? "..." : "";
    const snippet = `${prefix}${content.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`;

    scored.push({
      conversationId: row.conversationId,
      title,
      role: row.role,
      snippet,
      createdAt: row.createdAt,
      score,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.createdAt.localeCompare(a.createdAt);
  });

  return scored.slice(0, Math.max(1, limit));
}
