import "server-only";

import fs from "node:fs";
import path from "node:path";
import { parseSkillMarkdown } from "./parser";
import { getBitterSkillsDir, setSkillEnabled } from "./types";

const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/i;

export interface SkillCandidateEntry {
  slug: string;
  name: string;
  description: string;
  triggers: string[];
  status: string;
  updatedAt: string;
  filePath: string;
  content: string;
}

function getCandidatesDir(baseSkillsDir?: string): string {
  return path.join(baseSkillsDir ?? getBitterSkillsDir(), ".candidates");
}

function isContainedWithin(parentDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function isValidCandidateSlug(slug: string): boolean {
  return SAFE_SLUG_RE.test((slug || "").trim());
}

function parseTriggersFromFrontmatter(raw: string): string[] {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!fmMatch) return [];
  const lineMatch = /^\s*triggers\s*:\s*\[([^\]]*)\]/mi.exec(fmMatch[1] ?? "");
  if (lineMatch) {
    return (lineMatch[1] ?? "")
      .split(",")
      .map((s) => s.replace(/^["'\s]+|["'\s]+$/g, ""))
      .filter(Boolean)
      .slice(0, 8);
  }
  const blockMatch = /^\s*triggers\s*:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/mi.exec(fmMatch[1] ?? "");
  if (!blockMatch) return [];
  return (blockMatch[1] ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*-\s*/, "").replace(/^["'\s]+|["'\s]+$/g, ""))
    .filter(Boolean)
    .slice(0, 8);
}

export function listSkillCandidates(baseSkillsDir?: string): SkillCandidateEntry[] {
  const dir = getCandidatesDir(baseSkillsDir);
  if (!fs.existsSync(dir)) return [];

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: SkillCandidateEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidCandidateSlug(entry.name)) continue;
    const skillPath = path.join(dir, entry.name, "SKILL.md");
    if (!isContainedWithin(dir, skillPath) || !fs.existsSync(skillPath)) continue;
    try {
      const raw = fs.readFileSync(skillPath, "utf8").replace(/^\uFEFF/, "");
      const stat = fs.statSync(skillPath);
      const parsed = parseSkillMarkdown(raw, entry.name);
      const statusMatch = /^\s*status\s*:\s*([a-z_-]+)/mi.exec(raw);
      results.push({
        slug: entry.name,
        name: parsed.name || entry.name,
        description: parsed.description || "Auto-distilled skill candidate",
        triggers: parseTriggersFromFrontmatter(raw),
        status: statusMatch?.[1]?.toLowerCase() || "candidate",
        updatedAt: stat.mtime.toISOString(),
        filePath: skillPath,
        content: raw.slice(0, 12_000),
      });
    } catch {
      // Skip unreadable candidate files
    }
  }

  return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function promoteSkillCandidateDir(
  slug: string,
  baseSkillsDir?: string
): { ok: boolean; error?: string; slug?: string; targetPath?: string } {
  const cleanSlug = (slug || "").trim();
  if (!isValidCandidateSlug(cleanSlug)) {
    return { ok: false, error: "Invalid candidate slug." };
  }
  const skillsRoot = baseSkillsDir ?? getBitterSkillsDir();
  const candidatesDir = getCandidatesDir(skillsRoot);
  const sourceDir = path.join(candidatesDir, cleanSlug);
  const sourceSkill = path.join(sourceDir, "SKILL.md");
  const targetDir = path.join(skillsRoot, cleanSlug);
  const targetSkill = path.join(targetDir, "SKILL.md");

  if (!isContainedWithin(candidatesDir, sourceDir) || !isContainedWithin(skillsRoot, targetDir)) {
    return { ok: false, error: "Candidate path escapes skills directory." };
  }
  if (!fs.existsSync(sourceSkill)) {
    return { ok: false, error: "Candidate SKILL.md not found." };
  }
  if (fs.existsSync(targetDir)) {
    return { ok: false, error: `Active skill "${cleanSlug}" already exists.` };
  }

  const raw = fs.readFileSync(sourceSkill, "utf8").replace(/^\uFEFF/, "");
  const promotedContent = raw.replace(
    /^(\s*status\s*:\s*)candidate\b/mi,
    "$1active"
  );

  fs.mkdirSync(skillsRoot, { recursive: true });
  fs.cpSync(sourceDir, targetDir, { recursive: true });
  fs.writeFileSync(targetSkill, promotedContent, "utf8");
  fs.rmSync(sourceDir, { recursive: true, force: true });

  if (!baseSkillsDir) {
    try {
      setSkillEnabled(`bitter:${cleanSlug}`, true);
    } catch {
      // Non-fatal toggle sync
    }
  }

  return { ok: true, slug: cleanSlug, targetPath: targetSkill };
}

export function deleteSkillCandidateDir(
  slug: string,
  baseSkillsDir?: string
): { ok: boolean; error?: string } {
  const cleanSlug = (slug || "").trim();
  if (!isValidCandidateSlug(cleanSlug)) {
    return { ok: false, error: "Invalid candidate slug." };
  }
  const candidatesDir = getCandidatesDir(baseSkillsDir);
  const targetDir = path.join(candidatesDir, cleanSlug);
  if (!isContainedWithin(candidatesDir, targetDir)) {
    return { ok: false, error: "Candidate path escapes candidates directory." };
  }
  if (!fs.existsSync(targetDir)) {
    return { ok: false, error: "Candidate not found." };
  }
  fs.rmSync(targetDir, { recursive: true, force: true });
  return { ok: true };
}
