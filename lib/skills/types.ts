import "server-only";
import fs from "fs";
import path from "path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";

export type SkillSourceKind = "bitter" | "workspace" | "external";

export interface InstalledSkill {
  id: string;
  slug: string;
  name: string;
  description: string;
  sourceKind: SkillSourceKind;
  sourceLabel: string;
  sourceUrl?: string;
  avatarUrl?: string;
  installedAt?: string;
  filePath: string;
  enabled: boolean;
  removable: boolean;
  content: string;
}

export interface BuiltinSkillDef {
  slug: string;
  name: string;
  description: string;
  triggers: RegExp[];
  content: string;
}

export interface SkillsStateFile {
  disabledIds: string[];
}

export function getBitterSkillsDir(): string {
  const dir = path.join(getBitterDataDir(), "skills");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getSkillsStatePath(): string {
  return path.join(getBitterDataDir(), "skills-state.json");
}

export function readSkillsState(): SkillsStateFile {
  const p = getSkillsStatePath();
  if (!fs.existsSync(p)) return { disabledIds: [] };
  try {
    const parsed = readJsonFileSync<Partial<SkillsStateFile>>(p);
    return {
      disabledIds: Array.isArray(parsed.disabledIds) ? parsed.disabledIds.map((x) => String(x)) : [],
    };
  } catch {
    return { disabledIds: [] };
  }
}

export function writeSkillsState(state: SkillsStateFile): void {
  const target = getSkillsStatePath();
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const uniqueTmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(uniqueTmp, JSON.stringify(state, null, 2), "utf8");
  try {
    fs.renameSync(uniqueTmp, target);
  } catch {
    fs.copyFileSync(uniqueTmp, target);
    try {
      fs.unlinkSync(uniqueTmp);
    } catch {
      // ignore temp cleanup errors
    }
  }
}

export function setSkillsEnabledBatch(
  updates: ReadonlyArray<{ id: string; enabled: boolean }>
): string[] {
  const state = readSkillsState();
  const set = new Set(state.disabledIds);
  for (const u of updates) {
    if (!u.id) continue;
    if (u.enabled) set.delete(u.id);
    else set.add(u.id);
  }
  const disabledIds = Array.from(set);
  writeSkillsState({ disabledIds });
  return disabledIds;
}

export function setSkillEnabled(skillId: string, enabled: boolean): void {
  setSkillsEnabledBatch([{ id: skillId, enabled }]);
}

export function slugifySkill(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || `skill-${Date.now()}`;
}
