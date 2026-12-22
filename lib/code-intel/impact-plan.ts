import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildDependencyGraph } from "@/lib/code-intel/dep-graph";

export interface ImpactPlan {
  root: string;
  inputFingerprint: string;
  changedFiles: string[];
  provenImpacted: string[];
  possibleImpacted: string[];
  unmappedRisks: string[];
  dynamicImportsDetected: Array<{ file: string; expression: string }>;
  selectedTests: string[];
  missingTestCoverage: string[];
  expandVerification: boolean;
  requiredCiGatesPreserved: string[];
  summary: string;
}

const DYNAMIC_IMPORT_RE =
  /\bimport\(\s*(?!["'][^"']+["']\s*\))([^)]+)\)|\brequire\(\s*(?!["'][^"']+["']\s*\))([^)]+)\)/g;
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/.*\.(?:test|spec)\.[cm]?[jt]sx?$|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const CONFIG_OR_SCHEMA_RE =
  /(?:^|\/)(?:package\.json|tsconfig(?:\.[^.]+)?\.json|schema\.(?:ts|sql|prisma|json)|next\.config\.[^.]+|vitest\.config\.[^.]+)$/i;

function normRel(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
}

function hashInputFiles(root: string, files: ReadonlyArray<string>): string {
  const h = crypto.createHash("sha256");
  for (const rel of [...files].sort()) {
    const abs = path.join(root, rel);
    h.update(`${rel}:`);
    if (fs.existsSync(abs) && !fs.statSync(abs).isDirectory()) {
      h.update(fs.readFileSync(abs));
    } else {
      h.update("<missing>");
    }
    h.update("\n");
  }
  return h.digest("hex").slice(0, 20);
}

function findTestFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === "node_modules" || ent.name === ".git" || ent.name === ".next" || ent.name === "dist") {
        continue;
      }
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else {
        const rel = path.relative(root, abs).replace(/\\/g, "/");
        if (TEST_FILE_RE.test(rel)) out.push(rel);
      }
    }
  };
  walk(root);
  return out.sort();
}

/**
 * Computes transitive impact set (`proven`, `possible`, `unmapped`), detects
 * dynamic imports / schema changes that require expanded verification, maps
 * impacted modules to targeted tests, and binds the plan to `inputFingerprint`.
 */
export function buildImpactPlan(params: {
  cwd: string;
  changedFiles: ReadonlyArray<string>;
  publicContractChanged?: boolean;
  requiredCiGates?: ReadonlyArray<string>;
}): ImpactPlan {
  const root = path.resolve(params.cwd);
  const changedFiles = Array.from(new Set(params.changedFiles.map(normRel).filter(Boolean))).sort();
  const provenSet = new Set<string>(changedFiles);
  const possibleSet = new Set<string>();
  const unmappedRisks: string[] = [];
  const dynamicImportsDetected: Array<{ file: string; expression: string }> = [];
  const queue = [...changedFiles];
  const visited = new Set<string>(changedFiles);
  const directGraph = buildDependencyGraph(root);
  const allTestFiles = findTestFiles(root);
  const reverseDeps = new Map<string, Set<string>>();

  // Walk direct importers using dep-graph per file (small/medium repos)
  for (const rel of [...changedFiles, ...allTestFiles]) {
    const info = buildDependencyGraph(root, rel);
    if (info.focus) {
      for (const imp of info.focus.importedBy) {
        const list = reverseDeps.get(info.focus.file) ?? new Set<string>();
        list.add(imp);
        reverseDeps.set(info.focus.file, list);
      }
    }
  }

  let expandVerification = false;
  while (queue.length > 0) {
    const current = queue.shift()!;
    const abs = path.join(root, current);
    if (CONFIG_OR_SCHEMA_RE.test(current)) {
      expandVerification = true;
      unmappedRisks.push(`config_or_schema_changed:${current}`);
    }
    if (fs.existsSync(abs) && !fs.statSync(abs).isDirectory()) {
      const content = fs.readFileSync(abs, "utf8");
      DYNAMIC_IMPORT_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = DYNAMIC_IMPORT_RE.exec(content)) !== null) {
        const expr = (match[1] || match[2] || "").trim().slice(0, 80);
        dynamicImportsDetected.push({ file: current, expression: expr });
        expandVerification = true;
        unmappedRisks.push(`dynamic_import:${current}`);
      }
    }

    const focusInfo = buildDependencyGraph(root, current).focus;
    for (const importer of focusInfo?.importedBy ?? []) {
      const norm = normRel(importer);
      if (TEST_FILE_RE.test(norm)) {
        provenSet.add(norm);
        continue;
      }
      if (!provenSet.has(norm)) {
        provenSet.add(norm);
      }
      if (!visited.has(norm)) {
        visited.add(norm);
        queue.push(norm);
      }
    }
  }

  if (params.publicContractChanged) {
    unmappedRisks.push("external_consumers_unobservable");
    expandVerification = true;
  }

  // Pick targeted tests that directly import any impacted file OR match its stem name
  const selectedTests = new Set<string>();
  const missingTestCoverage: string[] = [];
  for (const tf of allTestFiles) {
    if (expandVerification) {
      selectedTests.add(tf);
      continue;
    }
    const deps = buildDependencyGraph(root, tf).focus?.imports ?? [];
    if (deps.some((d) => provenSet.has(normRel(d)))) {
      selectedTests.add(tf);
    }
  }

  for (const target of provenSet) {
    if (TEST_FILE_RE.test(target)) continue;
    const stem = path.basename(target).replace(/\.[^.]+$/, "").toLowerCase();
    const matchedByStem = allTestFiles.filter((tf) => tf.toLowerCase().includes(stem));
    if (matchedByStem.length > 0) {
      for (const tf of matchedByStem) selectedTests.add(tf);
    } else if (!Array.from(selectedTests).some((tf) => (buildDependencyGraph(root, tf).focus?.imports ?? []).includes(target))) {
      missingTestCoverage.push(target);
      possibleSet.add(target);
    }
  }

  const fingerprintScope = Array.from(
    new Set([...provenSet, ...selectedTests, ...directGraph.topHubs.slice(0, 3).map((h) => h.file)])
  );
  const inputFingerprint = hashInputFiles(root, fingerprintScope);
  const requiredCiGatesPreserved = Array.from(
    new Set(params.requiredCiGates && params.requiredCiGates.length > 0 ? params.requiredCiGates : ["lint", "typecheck", "unit_tests"])
  );

  return {
    root,
    inputFingerprint,
    changedFiles,
    provenImpacted: Array.from(provenSet).sort(),
    possibleImpacted: Array.from(possibleSet).sort(),
    unmappedRisks: Array.from(new Set(unmappedRisks)).sort(),
    dynamicImportsDetected,
    selectedTests: Array.from(selectedTests).sort(),
    missingTestCoverage: Array.from(new Set(missingTestCoverage)).sort(),
    expandVerification,
    requiredCiGatesPreserved,
    summary: expandVerification
      ? `Expanded verification (${selectedTests.size} test(s)) due to dynamic/contract/config uncertainty.`
      : `Targeted ${selectedTests.size} test(s) covering ${provenSet.size} impacted file(s).`,
  };
}

export function checkImpactPlanFreshness(
  previous: ImpactPlan,
  cwd: string,
  changedFiles: ReadonlyArray<string>
): { stale: boolean; refreshed?: ImpactPlan } {
  const latest = buildImpactPlan({ cwd, changedFiles });
  if (latest.inputFingerprint === previous.inputFingerprint) {
    return { stale: false };
  }
  return { stale: true, refreshed: latest };
}
