import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildImpactPlan,
  checkImpactPlanFreshness,
  type ImpactPlan,
} from "@/lib/code-intel/impact-plan";

export interface ImpactVerificationSelection {
  planId: string;
  plan: ImpactPlan;
  runnerKind: "vitest" | "node_test" | "npm_test" | "none";
  command: string | null;
  selectedTests: string[];
  expanded: boolean;
  missingEvidence: boolean;
  selectionReason: string;
  skippedTests: string[];
}

function readPackageJson(cwd: string): Record<string, unknown> | null {
  const pkgPath = path.join(path.resolve(cwd), "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function detectTestRunnerKind(cwd: string): "vitest" | "node_test" | "npm_test" | "none" {
  const root = path.resolve(cwd);
  const pkg = readPackageJson(root);
  const scripts = (pkg?.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {}) as Record<string, unknown>;
  const deps = {
    ...((pkg?.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {}) as Record<string, unknown>),
    ...((pkg?.devDependencies && typeof pkg.devDependencies === "object" ? pkg.devDependencies : {}) as Record<string, unknown>),
  };
  const testScript = typeof scripts.test === "string" ? scripts.test : "";

  const hasLocalVitest =
    fs.existsSync(path.join(root, "node_modules", ".bin", "vitest")) ||
    fs.existsSync(path.join(root, "node_modules", ".bin", "vitest.cmd"));
  if (hasLocalVitest || ("vitest" in deps && /vitest/i.test(testScript))) {
    return "vitest";
  }
  if (/\bnode\s+--test\b/i.test(testScript)) {
    return "node_test";
  }
  if (testScript.trim().length > 0) {
    return "npm_test";
  }
  // Bare workspace with .test.mjs/.test.js files can still run via `node --test`
  return "none";
}

function quoteArg(rel: string): string {
  const norm = rel.replace(/\\/g, "/");
  return /[\s"'`]/.test(norm) ? `"${norm.replace(/"/g, '\\"')}"` : norm;
}

/**
 * Shared impact-driven verification selector used across chat, workflow, and subagent
 * verification entry points.
 * - Produces a deterministic `planId` bound to `plan.inputFingerprint`.
 * - Targets proven + transitive consumer tests; expands on dynamic imports, schema/config
 *   changes, or public contract uncertainty.
 * - Flags `missingEvidence: true` when code changed but zero matching tests exist.
 */
export function selectImpactVerificationPlan(params: {
  cwd: string;
  changedFiles: ReadonlyArray<string>;
  publicContractChanged?: boolean;
  explicitCommand?: string | null;
  requiredCiGates?: ReadonlyArray<string>;
}): ImpactVerificationSelection {
  const root = path.resolve(params.cwd);
  const plan = buildImpactPlan({
    cwd: root,
    changedFiles: params.changedFiles,
    publicContractChanged: params.publicContractChanged,
    requiredCiGates: params.requiredCiGates,
  });

  const planId = `imp_${crypto
    .createHash("sha256")
    .update(`${root}|${plan.inputFingerprint}|${plan.changedFiles.join(",")}|${plan.selectedTests.join(",")}`)
    .digest("hex")
    .slice(0, 14)}`;

  const runnerKind = detectTestRunnerKind(root);
  const effectiveRunner: ImpactVerificationSelection["runnerKind"] =
    runnerKind === "none" && plan.selectedTests.some((t) => /\.(?:mjs|cjs|js)$/i.test(t))
      ? "node_test"
      : runnerKind;

  const missingEvidence = plan.changedFiles.length > 0 && plan.selectedTests.length === 0;
  let command: string | null = params.explicitCommand?.trim() || null;

  if (!command && plan.selectedTests.length > 0) {
    const quoted = plan.selectedTests.slice(0, 40).map(quoteArg).join(" ");
    if (effectiveRunner === "vitest") {
      command = `npx --no-install vitest run ${quoted}`;
    } else if (effectiveRunner === "node_test") {
      command = `node --test ${quoted}`;
    } else if (effectiveRunner === "npm_test") {
      command = "npm run test";
    }
  } else if (!command && plan.expandVerification && effectiveRunner === "npm_test") {
    command = "npm run test";
  }

  const allTestsPlan = buildImpactPlan({ cwd: root, changedFiles: plan.changedFiles, publicContractChanged: true });
  const selectedSet = new Set(plan.selectedTests);
  const skippedTests = allTestsPlan.selectedTests.filter((t) => !selectedSet.has(t));

  const selectionReason = missingEvidence
    ? `Missing test coverage: 0 tests matched ${plan.changedFiles.length} changed file(s) (${plan.missingTestCoverage.join(", ") || "unmapped"}).`
    : plan.expandVerification
      ? `Expanded verification (${plan.selectedTests.length} test(s)) due to ${plan.unmappedRisks.join(", ") || "uncertainty"}.`
      : `Selected ${plan.selectedTests.length} targeted test(s) for ${plan.provenImpacted.length} impacted module(s); skipped ${skippedTests.length} unrelated test(s).`;

  return {
    planId,
    plan,
    runnerKind: effectiveRunner,
    command,
    selectedTests: plan.selectedTests,
    expanded: plan.expandVerification,
    missingEvidence,
    selectionReason,
    skippedTests,
  };
}

/**
 * Verifies an impact plan is still fresh before running or accepting verification evidence.
 * If any new file or content edit occurred since planning, returns `stale: true` with a
 * freshly computed selection containing the new files.
 */
export function verifyImpactPlanFreshness(params: {
  previous: ImpactVerificationSelection;
  cwd: string;
  currentChangedFiles: ReadonlyArray<string>;
  publicContractChanged?: boolean;
}): {
  stale: boolean;
  reason: string | null;
  refreshed?: ImpactVerificationSelection;
} {
  const prevChanged = [...params.previous.plan.changedFiles].sort();
  const nextChanged = Array.from(
    new Set(params.currentChangedFiles.map((f) => f.trim().replace(/\\/g, "/").replace(/^\.?\//, "")).filter(Boolean))
  ).sort();
  const fileListChanged = JSON.stringify(prevChanged) !== JSON.stringify(nextChanged);
  const check = checkImpactPlanFreshness(params.previous.plan, params.cwd, nextChanged);
  if (!fileListChanged && !check.stale) {
    return { stale: false, reason: null };
  }
  const refreshed = selectImpactVerificationPlan({
    cwd: params.cwd,
    changedFiles: nextChanged,
    publicContractChanged: params.publicContractChanged,
  });
  return {
    stale: true,
    reason: fileListChanged
      ? `Changed file list drifted after planning (${prevChanged.length} -> ${nextChanged.length} file(s)); old plan ${params.previous.planId} invalidated.`
      : `Input fingerprint changed after planning (${params.previous.plan.inputFingerprint} -> ${refreshed.plan.inputFingerprint}); old plan ${params.previous.planId} invalidated.`,
    refreshed,
  };
}
