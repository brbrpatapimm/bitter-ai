import "server-only";
import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import { walkCodeFiles } from "./scanner";

function buildFileStemMaps(root: string, files: string[]) {
  const relSet = new Set<string>();
  const relByStem = new Map<string, string>();
  for (const abs of files) {
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    relSet.add(rel);
    const noExt = rel.replace(/\.[^/.]+$/, "");
    if (!relByStem.has(noExt)) relByStem.set(noExt, rel);
    if (noExt.endsWith("/index")) {
      const dirStem = noExt.slice(0, -6);
      if (!relByStem.has(dirStem)) relByStem.set(dirStem, rel);
    }
  }
  return { relSet, relByStem };
}

function resolveImportSpecifier(
  fromRel: string,
  spec: string,
  relSet: Set<string>,
  relByStem: Map<string, string>
): string | null {
  const clean = spec.trim();
  if (!clean) return null;
  if (clean.startsWith("@/")) {
    const stripped = clean.slice(2);
    return relByStem.get(stripped) || relByStem.get(`src/${stripped}`) || (relSet.has(stripped) ? stripped : null);
  }
  if (clean.startsWith(".")) {
    const joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), clean));
    const noJsExt = joined.replace(/\.(?:js|mjs|cjs|ts|tsx)$/, "");
    return relByStem.get(noJsExt) || (relSet.has(joined) ? joined : null);
  }
  const slashForm = clean.replace(/::|\./g, "/");
  return relByStem.get(slashForm) || relByStem.get(`src/${slashForm}`) || null;
}

function extractImportSpecs(content: string): string[] {
  const specs: string[] = [];
  for (const m of content.matchAll(/(?:from|import)\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g)) {
    specs.push(m[1] || m[2]);
  }
  for (const m of content.matchAll(/^\s*from\s+([a-zA-Z0-9_.]+)\s+import\b/gm)) specs.push(m[1]);
  for (const m of content.matchAll(/^\s*use\s+crate::([a-zA-Z0-9_:]+)/gm)) specs.push(m[1]);
  return specs;
}

function collectEdgesAndCycles(importsMap: Map<string, Set<string>>) {
  let totalEdges = 0;
  const circularDeps: Array<[string, string]> = [];
  const seenCycles = new Set<string>();
  for (const [src, targets] of importsMap.entries()) {
    totalEdges += targets.size;
    for (const tgt of targets) {
      if (!importsMap.get(tgt)?.has(src)) continue;
      const key = [src, tgt].sort().join("<>");
      if (!seenCycles.has(key) && circularDeps.length < 12) {
        seenCycles.add(key);
        circularDeps.push([src, tgt]);
      }
    }
  }
  return { totalEdges, circularDeps };
}

export function buildDependencyGraph(
  cwd: string,
  focusFile?: string
): {
  root: string;
  totalFiles: number;
  totalEdges: number;
  focus?: { file: string; imports: string[]; importedBy: string[] };
  topHubs: Array<{ file: string; importedByCount: number; importsCount: number }>;
  circularDeps: Array<[string, string]>;
} {
  const root = resolveLocalPath(".", cwd);
  const files = fs.existsSync(root) ? walkCodeFiles(root, 450) : [];
  const { relSet, relByStem } = buildFileStemMaps(root, files);
  const importsMap = new Map<string, Set<string>>();
  const importedByMap = new Map<string, Set<string>>();

  for (const abs of files) {
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    let content = "";
    try {
      if (fs.statSync(abs).size > 300_000) continue;
      content = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }

    const deps = new Set<string>();
    for (const sp of extractImportSpecs(content)) {
      const resolved = resolveImportSpecifier(rel, sp, relSet, relByStem);
      if (resolved && resolved !== rel) {
        deps.add(resolved);
        if (!importedByMap.has(resolved)) importedByMap.set(resolved, new Set());
        importedByMap.get(resolved)!.add(rel);
      }
    }
    importsMap.set(rel, deps);
  }

  const { totalEdges, circularDeps } = collectEdgesAndCycles(importsMap);
  const topHubs = Array.from(relSet)
    .map((file) => ({
      file,
      importedByCount: importedByMap.get(file)?.size ?? 0,
      importsCount: importsMap.get(file)?.size ?? 0,
    }))
    .filter((h) => h.importedByCount > 0 || h.importsCount > 0)
    .sort((a, b) => b.importedByCount - a.importedByCount || b.importsCount - a.importsCount)
    .slice(0, 15);

  let focus: { file: string; imports: string[]; importedBy: string[] } | undefined;
  if (focusFile?.trim()) {
    const normFocus = focusFile.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
    const matched =
      (relSet.has(normFocus) ? normFocus : null) ||
      relByStem.get(normFocus.replace(/\.[^/.]+$/, "")) ||
      Array.from(relSet).find((f) => f.toLowerCase().endsWith(normFocus.toLowerCase())) ||
      normFocus;
    focus = {
      file: matched,
      imports: Array.from(importsMap.get(matched) ?? []),
      importedBy: Array.from(importedByMap.get(matched) ?? []),
    };
  }

  return { root, totalFiles: relSet.size, totalEdges, ...(focus ? { focus } : {}), topHubs, circularDeps };
}
