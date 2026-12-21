import "server-only";

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EXT_TO_LANG, isIgnoredGeneratedPath, MAX_GIANT_REPO_FILES, SKIP_DIRS } from "./types";

function discoverViaGit(
  resolvedRoot: string,
  maxFiles: number
): { relFiles: string[]; truncated: boolean } | null {
  if (!fs.existsSync(path.join(resolvedRoot, ".git"))) return null;
  try {
    const raw = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd: resolvedRoot,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 4_000,
        windowsHide: true,
      }
    );
    const relFiles: string[] = [];
    let truncated = false;
    for (const p of raw.split("\0")) {
      if (!p) continue;
      const norm = p.replace(/\\/g, "/");
      if (isIgnoredGeneratedPath(norm)) continue;
      const ext = path.posix.extname(norm).toLowerCase();
      if (!EXT_TO_LANG[ext]) continue;
      relFiles.push(norm);
      if (relFiles.length >= maxFiles) {
        truncated = true;
        break;
      }
    }
    return relFiles.length > 0 ? { relFiles, truncated } : null;
  } catch {
    return null;
  }
}

/**
 * Discovers indexable source files across small and giant repos (up to 15,000 files).
 * Uses `git ls-files` fast-path when inside a Git repository; otherwise uses an iterative walker.
 */
export function discoverRepoCodeFiles(
  rootDir: string,
  maxFiles = MAX_GIANT_REPO_FILES
): { relFiles: string[]; usedGitDiscovery: boolean; truncated: boolean } {
  const resolvedRoot = path.resolve(rootDir);
  const gitRes = discoverViaGit(resolvedRoot, maxFiles);
  if (gitRes) {
    return { ...gitRes, usedGitDiscovery: true };
  }

  const relFiles: string[] = [];
  let truncated = false;
  const stack: Array<{ absDir: string; relDir: string; depth: number }> = [
    { absDir: resolvedRoot, relDir: "", depth: 0 },
  ];

  while (stack.length > 0 && !truncated) {
    const cur = stack.pop()!;
    if (cur.depth > 14) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (
          SKIP_DIRS.has(e.name) ||
          (e.name.startsWith(".") && e.name !== ".github" && e.name !== ".devcontainer")
        ) {
          continue;
        }
        stack.push({
          absDir: path.join(cur.absDir, e.name),
          relDir: cur.relDir ? `${cur.relDir}/${e.name}` : e.name,
          depth: cur.depth + 1,
        });
      } else if (e.isFile()) {
        const relPath = cur.relDir ? `${cur.relDir}/${e.name}` : e.name;
        if (isIgnoredGeneratedPath(relPath)) continue;
        const ext = path.extname(e.name).toLowerCase();
        if (!EXT_TO_LANG[ext]) continue;
        relFiles.push(relPath);
        if (relFiles.length >= maxFiles) {
          truncated = true;
          break;
        }
      }
    }
  }

  return { relFiles, usedGitDiscovery: false, truncated };
}

export function buildStemLookup(allRelFiles: Iterable<string>): {
  relSet: Set<string>;
  relByStem: Map<string, string>;
} {
  const relSet = new Set<string>();
  const relByStem = new Map<string, string>();
  for (const rel of allRelFiles) {
    relSet.add(rel);
    const noExt = rel.replace(/\.[^/.]+$/, "");
    if (!relByStem.has(noExt)) relByStem.set(noExt, rel);
    if (noExt.endsWith("/index")) {
      const dirStem = noExt.slice(0, -6);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
    if (noExt.endsWith("/__init__")) {
      const dirStem = noExt.slice(0, -9);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
    if (noExt.endsWith("/mod")) {
      const dirStem = noExt.slice(0, -4);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
  }
  return { relSet, relByStem };
}

export function resolveImportTarget(
  fromRel: string,
  spec: string,
  relSet: Set<string>,
  relByStem: Map<string, string>
): string | null {
  const clean = spec.trim();
  if (!clean) return null;
  if (clean.startsWith("@/")) {
    const stripped = clean.slice(2);
    return (
      relByStem.get(stripped) ||
      relByStem.get(`src/${stripped}`) ||
      (relSet.has(stripped) ? stripped : null)
    );
  }
  if (clean.startsWith(".")) {
    const baseDir = path.posix.dirname(fromRel);
    const joined = path.posix.normalize(path.posix.join(baseDir, clean));
    const noExt = joined.replace(/\.(?:js|mjs|cjs|ts|tsx|jsx)$/, "");
    return relByStem.get(noExt) || (relSet.has(joined) ? joined : null);
  }
  const slashForm = clean.replace(/::|\./g, "/");
  const pkgMatch = /^@[^/]+\/([^/]+)(?:\/(.*))?$/.exec(clean);
  if (pkgMatch) {
    const pkgName = pkgMatch[1];
    const subPath = pkgMatch[2]?.replace(/\.(?:js|mjs|cjs|ts|tsx|jsx)$/, "");
    const pkgCandidates = subPath
      ? [
          `packages/${pkgName}/src/${subPath}`,
          `packages/${pkgName}/${subPath}`,
          `apps/${pkgName}/src/${subPath}`,
          `apps/${pkgName}/${subPath}`,
        ]
      : [
          `packages/${pkgName}/src`,
          `packages/${pkgName}`,
          `apps/${pkgName}/src`,
          `apps/${pkgName}`,
        ];
    for (const candidate of pkgCandidates) {
      const hit = relByStem.get(candidate) || (relSet.has(candidate) ? candidate : null);
      if (hit) return hit;
    }
  }
  return (
    relByStem.get(slashForm) ||
    relByStem.get(`src/${slashForm}`) ||
    relByStem.get(`lib/${slashForm}`) ||
    relByStem.get(`packages/${slashForm}/src`) ||
    relByStem.get(`packages/${slashForm}`) ||
    null
  );
}
