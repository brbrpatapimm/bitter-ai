import "server-only";
import fs from "fs";
import os from "os";
import path from "path";
import { resolveGitHubAvatarUrl } from "@/lib/marketplace";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { BUILTIN_BITTER_SKILLS } from "./builtins";
import { parseSkillMarkdown } from "./parser";
import {
  getBitterSkillsDir,
  readSkillsState,
  slugifySkill,
  type InstalledSkill,
  type SkillSourceKind,
} from "./types";

interface ScanDirectoryParams {
  baseDir: string;
  sourceKind: SkillSourceKind;
  sourceLabel: string;
  removable: boolean;
  disabledSet: Set<string>;
  out: InstalledSkill[];
  seenPaths: Set<string>;
}

function readSkillSidecar(skillDir: string): { sourceUrl?: string; installedAt?: string } {
  const metaPath = path.join(skillDir, ".bitter-skill.json");
  if (!fs.existsSync(metaPath)) return {};
  try {
    const meta = readJsonFileSync<{ sourceUrl?: string; installedAt?: string }>(metaPath);
    return { sourceUrl: meta.sourceUrl, installedAt: meta.installedAt };
  } catch {
    return {};
  }
}

function loadDirectSkillFile(params: ScanDirectoryParams): void {
  const directSkillFile = path.join(params.baseDir, "SKILL.md");
  if (!fs.existsSync(directSkillFile) || params.seenPaths.has(directSkillFile)) return;
  params.seenPaths.add(directSkillFile);
  try {
    const raw = fs.readFileSync(directSkillFile, "utf8");
    const folderSlug = path.basename(params.baseDir);
    const parsed = parseSkillMarkdown(raw, folderSlug);
    const slug = slugifySkill(parsed.name || folderSlug);
    const id = `${params.sourceKind}:${slugifySkill(params.sourceLabel)}:${slug}`;
    params.out.push({
      id,
      slug,
      name: parsed.name,
      description: parsed.description,
      sourceKind: params.sourceKind,
      sourceLabel: params.sourceLabel,
      avatarUrl: resolveGitHubAvatarUrl([params.sourceLabel, parsed.name, folderSlug, directSkillFile]),
      filePath: directSkillFile,
      enabled: !params.disabledSet.has(id),
      removable: params.removable,
      content: parsed.body,
    });
  } catch {
    // Skip unreadable file
  }
}

function loadSubfolderSkill(params: ScanDirectoryParams, entryName: string): void {
  const skillDir = path.join(params.baseDir, entryName);
  const skillMd = path.join(skillDir, "SKILL.md");
  if (!fs.existsSync(skillMd) || params.seenPaths.has(skillMd)) return;
  params.seenPaths.add(skillMd);
  try {
    const raw = fs.readFileSync(skillMd, "utf8");
    const parsed = parseSkillMarkdown(raw, entryName);
    const { sourceUrl, installedAt } = readSkillSidecar(skillDir);
    const slug = slugifySkill(entryName);
    const id = `${params.sourceKind}:${slugifySkill(params.sourceLabel)}:${slug}`;
    params.out.push({
      id,
      slug,
      name: parsed.name,
      description: parsed.description,
      sourceKind: params.sourceKind,
      sourceLabel: params.sourceLabel,
      sourceUrl,
      avatarUrl: resolveGitHubAvatarUrl([sourceUrl, params.sourceLabel, parsed.name, entryName, skillMd]),
      installedAt,
      filePath: skillMd,
      enabled: !params.disabledSet.has(id),
      removable: params.removable,
      content: parsed.body,
    });
  } catch {
    // Skip unreadable skill
  }
}

function scanSkillsInDirectory(params: ScanDirectoryParams): void {
  if (!fs.existsSync(params.baseDir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(params.baseDir, { withFileTypes: true });
  } catch {
    return;
  }

  loadDirectSkillFile(params);
  for (const entry of entries) {
    if (entry.isDirectory()) loadSubfolderSkill(params, entry.name);
  }
}

function scanExternalPluginSkills(home: string, disabledSet: Set<string>, out: InstalledSkill[], seenPaths: Set<string>): void {
  const pluginsRoot = path.join(home, ".gemini", "config", "plugins");
  if (!fs.existsSync(pluginsRoot)) return;
  try {
    for (const pDir of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (!pDir.isDirectory()) continue;
      const pSkills = path.join(pluginsRoot, pDir.name, "skills");
      if (fs.existsSync(pSkills)) {
        scanSkillsInDirectory({
          baseDir: pSkills,
          sourceKind: "external",
          sourceLabel: `Plugin: ${pDir.name}`,
          removable: false,
          disabledSet,
          out,
          seenPaths,
        });
      }
    }
  } catch {
    // Ignore permission errors
  }
}

export function listAllSkills(workspaceCwd?: string): InstalledSkill[] {
  const { disabledIds } = readSkillsState();
  const disabledSet = new Set(disabledIds);
  const out: InstalledSkill[] = [];
  const seenPaths = new Set<string>();
  const home = os.homedir();

  for (const b of BUILTIN_BITTER_SKILLS) {
    const id = `bitter:built-in:${b.slug}`;
    out.push({
      id,
      slug: b.slug,
      name: b.name,
      description: b.description,
      sourceKind: "bitter",
      sourceLabel: "Bitter Built-in",
      filePath: `builtin://${b.slug}/SKILL.md`,
      enabled: !disabledSet.has(id),
      removable: false,
      content: b.content,
    });
  }

  scanSkillsInDirectory({
    baseDir: getBitterSkillsDir(),
    sourceKind: "bitter",
    sourceLabel: "Bitter AI",
    removable: true,
    disabledSet,
    out,
    seenPaths,
  });

  if (workspaceCwd && fs.existsSync(workspaceCwd)) {
    const wsDirs: Array<{ rel: string[]; label: string; removable: boolean }> = [
      { rel: [".bitter", "skills"], label: "Workspace (.bitter)", removable: true },
      { rel: [".agents", "skills"], label: "Workspace (.agents)", removable: false },
      { rel: [".claude", "skills"], label: "Workspace (.claude)", removable: false },
    ];
    for (const ws of wsDirs) {
      scanSkillsInDirectory({
        baseDir: path.join(workspaceCwd, ...ws.rel),
        sourceKind: "workspace",
        sourceLabel: ws.label,
        removable: ws.removable,
        disabledSet,
        out,
        seenPaths,
      });
    }
  }

  const externalRoots: Array<{ dir: string; label: string }> = [
    { dir: path.join(home, ".gemini", "config", "skills"), label: "Gemini / Antigravity" },
    { dir: path.join(home, ".claude", "skills"), label: "Claude" },
    { dir: path.join(home, ".cursor", "skills"), label: "Cursor" },
    { dir: path.join(home, ".agents", "skills"), label: "Agents" },
  ];
  for (const root of externalRoots) {
    scanSkillsInDirectory({
      baseDir: root.dir,
      sourceKind: "external",
      sourceLabel: root.label,
      removable: false,
      disabledSet,
      out,
      seenPaths,
    });
  }

  scanExternalPluginSkills(home, disabledSet, out, seenPaths);
  return out;
}
