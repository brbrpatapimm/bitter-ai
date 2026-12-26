import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getMemoryAndSkillStats } from "@/lib/memory/telemetry";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { isValidCandidateSlug } from "./candidates";
import { getBitterSkillsDir, setSkillEnabled } from "./types";

const ARCHIVE_DIR_NAME = ".archived";
const ARCHIVE_META_FILE = ".archive-meta.json";
const DEFAULT_MAX_IDLE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ArchivedSkillEntry {
  slug: string;
  reason: string;
  archivedAt: string;
  archivePath: string;
}

export interface SkillMaintenanceItem {
  slug: string;
  isLearned: boolean;
  runs: number;
  successes: number;
  failures: number;
  corrections: number;
  successRate: number;
  lastUsedAt: number | null;
  autoDisabled: boolean;
  archiveCandidate: boolean;
  archiveReason: string | null;
}

function getArchiveRoot(baseSkillsDir?: string): string {
  return path.join(baseSkillsDir ?? getBitterSkillsDir(), ARCHIVE_DIR_NAME);
}

function isContainedWithin(parentDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Merges installed learned skills with SQLite telemetry to flag failing or stale skills
 * without ever touching built-in or manually installed user skills.
 */
export function getSkillHealthMaintenanceReport(params?: {
  baseDataDir?: string;
  baseSkillsDir?: string;
  maxIdleDays?: number;
  nowMs?: number;
}): {
  items: SkillMaintenanceItem[];
  archiveCandidates: SkillMaintenanceItem[];
} {
  const skillsDir = params?.baseSkillsDir ?? getBitterSkillsDir();
  const maxIdleDays = Math.max(1, params?.maxIdleDays ?? DEFAULT_MAX_IDLE_DAYS);
  const now = params?.nowMs ?? Date.now();
  const staleCutoff = now - maxIdleDays * DAY_MS;

  const stats = getMemoryAndSkillStats(params?.baseDataDir);
  const telemetryByName = new Map(stats.skillTelemetry.map((t) => [t.skillName, t]));

  const slugs = new Set<string>();
  if (fs.existsSync(skillsDir)) {
    try {
      for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        if (!isValidCandidateSlug(entry.name)) continue;
        slugs.add(entry.name);
      }
    } catch {
      // Ignore unreadable dir
    }
  }
  for (const t of stats.skillTelemetry) {
    if (isValidCandidateSlug(t.skillName)) slugs.add(t.skillName);
  }

  const items: SkillMaintenanceItem[] = [];
  for (const slug of Array.from(slugs).sort()) {
    const isLearned = slug.startsWith("learned-");
    const t = telemetryByName.get(slug);
    const runs = t?.runs ?? 0;
    const successes = t?.successes ?? 0;
    const failures = t?.failures ?? 0;
    const corrections = t?.corrections ?? 0;
    const successRate = t?.successRate ?? 1;
    const autoDisabled = Boolean(t?.autoDisabled);
    const lastUsedAt = t?.lastUsedAt && t.lastUsedAt > 0 ? t.lastUsedAt : null;

    let archiveReason: string | null = null;
    if (isLearned) {
      if (autoDisabled) {
        archiveReason = "Auto-disabled after repeated failures/corrections";
      } else if (runs >= 5 && successRate < 0.25) {
        archiveReason = `Low success rate (${Math.round(successRate * 100)}% across ${runs} runs)`;
      } else {
        const skillFile = path.join(skillsDir, slug, "SKILL.md");
        const mtimeMs = fs.existsSync(skillFile) ? fs.statSync(skillFile).mtimeMs : null;
        const lastActivity = lastUsedAt ?? mtimeMs;
        if (lastActivity !== null && lastActivity < staleCutoff && successes === 0) {
          archiveReason = `Unused learned skill for over ${maxIdleDays} days`;
        }
      }
    }

    items.push({
      slug,
      isLearned,
      runs,
      successes,
      failures,
      corrections,
      successRate,
      lastUsedAt,
      autoDisabled,
      archiveCandidate: Boolean(archiveReason),
      archiveReason,
    });
  }

  return {
    items,
    archiveCandidates: items.filter((i) => i.archiveCandidate),
  };
}

/**
 * Safely archives unuseful `learned-*` skills into `.archived/<slug>` with restore metadata.
 */
export function archiveUnusefulSkills(params?: {
  baseDataDir?: string;
  baseSkillsDir?: string;
  maxIdleDays?: number;
  dryRun?: boolean;
  nowMs?: number;
}): { archived: ArchivedSkillEntry[]; dryRun: boolean } {
  const skillsDir = params?.baseSkillsDir ?? getBitterSkillsDir();
  const archiveRoot = getArchiveRoot(skillsDir);
  const dryRun = Boolean(params?.dryRun);
  const report = getSkillHealthMaintenanceReport(params);
  const archived: ArchivedSkillEntry[] = [];
  const nowIso = new Date(params?.nowMs ?? Date.now()).toISOString();

  for (const cand of report.archiveCandidates) {
    if (!cand.isLearned || !isValidCandidateSlug(cand.slug)) continue;
    const srcDir = path.join(skillsDir, cand.slug);
    const dstDir = path.join(archiveRoot, cand.slug);
    if (!isContainedWithin(skillsDir, srcDir) || !fs.existsSync(srcDir)) continue;
    const entry: ArchivedSkillEntry = {
      slug: cand.slug,
      reason: cand.archiveReason || "Archived by skill maintenance",
      archivedAt: nowIso,
      archivePath: dstDir,
    };
    if (!dryRun) {
      fs.mkdirSync(archiveRoot, { recursive: true });
      if (fs.existsSync(dstDir)) {
        fs.rmSync(dstDir, { recursive: true, force: true });
      }
      fs.renameSync(srcDir, dstDir);
      writeFileAtomicSync(path.join(dstDir, ARCHIVE_META_FILE), JSON.stringify(entry, null, 2));
      try {
        setSkillEnabled(`bitter:bitter-ai:${cand.slug}`, false);
      } catch {
        // Non-fatal if skills-state isn't initialized in isolated unit test
      }
    }
    archived.push(entry);
  }

  return { archived, dryRun };
}

export function listArchivedSkills(baseSkillsDir?: string): ArchivedSkillEntry[] {
  const archiveRoot = getArchiveRoot(baseSkillsDir);
  if (!fs.existsSync(archiveRoot)) return [];
  const out: ArchivedSkillEntry[] = [];
  try {
    for (const entry of fs.readdirSync(archiveRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isValidCandidateSlug(entry.name)) continue;
      const dir = path.join(archiveRoot, entry.name);
      const metaPath = path.join(dir, ARCHIVE_META_FILE);
      if (fs.existsSync(metaPath)) {
        try {
          const meta = readJsonFileSync<Partial<ArchivedSkillEntry>>(metaPath);
          out.push({
            slug: entry.name,
            reason: meta.reason || "Archived skill",
            archivedAt: meta.archivedAt || "",
            archivePath: dir,
          });
          continue;
        } catch {
          // Fallback below
        }
      }
      out.push({ slug: entry.name, reason: "Archived skill", archivedAt: "", archivePath: dir });
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
}

export function restoreArchivedSkill(
  slug: string,
  baseSkillsDir?: string
): { ok: boolean; error?: string; slug?: string } {
  const cleanSlug = (slug || "").trim();
  if (!isValidCandidateSlug(cleanSlug)) {
    return { ok: false, error: "Invalid skill slug." };
  }
  const skillsDir = baseSkillsDir ?? getBitterSkillsDir();
  const archiveRoot = getArchiveRoot(skillsDir);
  const srcDir = path.join(archiveRoot, cleanSlug);
  const dstDir = path.join(skillsDir, cleanSlug);
  if (!isContainedWithin(archiveRoot, srcDir) || !isContainedWithin(skillsDir, dstDir)) {
    return { ok: false, error: "Invalid archive path." };
  }
  if (!fs.existsSync(srcDir)) {
    return { ok: false, error: "Archived skill not found." };
  }
  fs.mkdirSync(skillsDir, { recursive: true });
  if (fs.existsSync(dstDir)) {
    return { ok: false, error: "A skill with this slug already exists." };
  }
  fs.renameSync(srcDir, dstDir);
  const metaPath = path.join(dstDir, ARCHIVE_META_FILE);
  if (fs.existsSync(metaPath)) fs.rmSync(metaPath, { force: true });
  try {
    setSkillEnabled(`bitter:bitter-ai:${cleanSlug}`, true);
  } catch {
    // Non-fatal in isolated test
  }
  return { ok: true, slug: cleanSlug };
}
