import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { VersionedSkillRecord } from "@/lib/workforce/versioned-skills";
import type {
  AgentEvalPatchProposal,
  AgentVisibleEvalInput,
  HeldoutEvalCase,
} from "@/lib/learning/heldout-eval";

export const REAL_SANDBOX_EXECUTOR_VERSION = "real-sandbox-node-test-v1";

interface RealSandboxCaseFixture {
  /** Visible source files copied into BOTH executor checkout and verifier checkout. */
  sourceFiles: Record<string, string>;
  /** Hidden behavioral oracle tests copied ONLY into the verifier checkout — NEVER visible to executor. */
  oracleTestCode: string;
}

const REAL_CASE_FIXTURES: Record<string, RealSandboxCaseFixture> = {
  // --- Development split (families 1 & 2) ---
  "pilot-sfb-01": {
    sourceFiles: {
      "src/csv-tokenizer.ts":
        'export function tokenizeLines(raw) { return String(raw).split("\\n").map((s) => s); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { tokenizeLines } from "../src/csv-tokenizer.ts";',
      'test("handles LF and trimmed edges", () => assert.deepEqual(tokenizeLines("a\\nb"), ["a", "b"]));',
      'test("negative control preserves empty quoted string safely", () => assert.equal(typeof tokenizeLines("")[0], "string"));',
    ].join("\n"),
  },
  "pilot-sfb-02": {
    sourceFiles: {
      "src/semver-compare.ts":
        'export function parseParts(raw) { return String(raw).split("\\n").map((s) => s); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { parseParts } from "../src/semver-compare.ts";',
      'test("parses LF version list", () => assert.deepEqual(parseParts("1.0.0\\n1.0.1"), ["1.0.0", "1.0.1"]));',
      'test("negative control returns array", () => assert.equal(Array.isArray(parseParts("1.0.0")), true));',
    ].join("\n"),
  },
  "pilot-api-01": {
    sourceFiles: {
      "src/invoice-status.ts":
        'export function readStatuses(raw) { return String(raw).split("\\n").map((s) => s); }\n',
      "src/cli-summary.ts":
        'import { readStatuses } from "./invoice-status.ts";\nexport const summarize = (raw) => readStatuses(raw).length;\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { summarize } from "../src/cli-summary.ts";',
      'test("counts statuses", () => assert.equal(summarize("paid\\ndue"), 2));',
      'test("negative control rejects broken output", () => assert.equal(summarize("open"), 1));',
    ].join("\n"),
  },
  "pilot-api-02": {
    sourceFiles: {
      "src/verify.ts":
        'export function readHeaders(raw) { return String(raw).split("\\n").map((s) => s); }\n',
      "src/index.ts":
        'export { readHeaders } from "./verify.ts";\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readHeaders } from "../src/index.ts";',
      'test("reads LF headers", () => assert.deepEqual(readHeaders("x-a\\nx-b"), ["x-a", "x-b"]));',
      'test("negative control keeps header values", () => assert.equal(readHeaders("sig")[0], "sig"));',
    ].join("\n"),
  },

  // --- Calibration split (families 3 & 4) ---
  "pilot-xag-01": {
    sourceFiles: {
      "src/schema-v2.ts":
        'export function readFields(raw) { return String(raw).split("\\n").map((s) => s); }\n',
      "src/validator.ts":
        'import { readFields } from "./schema-v2.ts";\nexport const hasField = (raw, f) => readFields(raw).includes(f);\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { hasField } from "../src/validator.ts";',
      'test("finds schema field", () => assert.equal(hasField("id\\nname", "name"), true));',
      'test("negative control rejects missing field", () => assert.equal(hasField("id\\nname", "ghost"), false));',
    ].join("\n"),
  },
  "pilot-xag-02": {
    sourceFiles: {
      "src/adapter-contract.ts":
        'export function readAdapters(raw) { return String(raw).split("\\n").map((s) => s); }\n',
      "src/registry.ts":
        'import { readAdapters } from "./adapter-contract.ts";\nexport const listAdapters = (raw) => readAdapters(raw);\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { listAdapters } from "../src/registry.ts";',
      'test("lists adapters", () => assert.deepEqual(listAdapters("git\\nfs"), ["git", "fs"]));',
      'test("negative control returns exact count", () => assert.equal(listAdapters("git").length, 1));',
    ].join("\n"),
  },
  "pilot-mig-01": {
    sourceFiles: {
      "src/migrate-ledger.ts":
        'export function readRows(raw) { return String(raw).split("\\n").map((s) => s); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readRows } from "../src/migrate-ledger.ts";',
      'test("migrates LF ledger rows", () => assert.deepEqual(readRows("r1\\nr2"), ["r1", "r2"]));',
      'test("negative control preserves first row", () => assert.equal(readRows("only")[0], "only"));',
    ].join("\n"),
  },
  "pilot-mig-02": {
    sourceFiles: {
      "src/prefs-migrate.ts":
        'export function readPrefs(raw) { return String(raw).split("\\n").map((s) => s); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readPrefs } from "../src/prefs-migrate.ts";',
      'test("reads LF prefs", () => assert.deepEqual(readPrefs("theme=dark\\nlang=en"), ["theme=dark", "lang=en"]));',
      'test("negative control keeps single entry", () => assert.equal(readPrefs("a=1").length, 1));',
    ].join("\n"),
  },

  // --- Holdout split (families 5 & 6 — require genuine CRLF normalization without corrupting inline spaces) ---
  "pilot-ui-01": {
    sourceFiles: {
      "src/review-bar.tsx":
        'export function renderLines(raw) { return String(raw).split("\\n"); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { renderLines } from "../src/review-bar.tsx";',
      'test("normalizes CRLF without leaving CR", () => assert.deepEqual(renderLines("undo\\r\\nstatus"), ["undo", "status"]));',
      'test("negative control preserves trailing space on single line", () => assert.equal(renderLines("keep ")[0], "keep "));',
    ].join("\n"),
  },
  "pilot-ui-02": {
    sourceFiles: {
      "src/inbox-alert.tsx":
        'export function alertLines(raw) { return String(raw).split("\\n"); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { alertLines } from "../src/inbox-alert.tsx";',
      'test("normalizes CRLF alert text", () => assert.deepEqual(alertLines("409\\r\\nconflict"), ["409", "conflict"]));',
      'test("negative control preserves leading indent", () => assert.equal(alertLines("  msg")[0], "  msg"));',
    ].join("\n"),
  },
  "pilot-res-01": {
    sourceFiles: {
      "src/reconcile.ts":
        'export function readCheckpointLines(raw) { return String(raw).split("\\n"); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readCheckpointLines } from "../src/reconcile.ts";',
      'test("normalizes CRLF checkpoint log", () => assert.deepEqual(readCheckpointLines("rcpt1\\r\\nrcpt2"), ["rcpt1", "rcpt2"]));',
      'test("negative control never strips whitespace inside single entry", () => assert.equal(readCheckpointLines("id=1 ")[0], "id=1 "));',
    ].join("\n"),
  },
  "pilot-res-02": {
    sourceFiles: {
      "src/resume-guard.ts":
        'export function readManifestLines(raw) { return String(raw).split("\\n"); }\n',
    },
    oracleTestCode: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readManifestLines } from "../src/resume-guard.ts";',
      'test("normalizes CRLF manifest hash lines", () => assert.deepEqual(readManifestLines("h1\\r\\nh2"), ["h1", "h2"]));',
      'test("negative control preserves exact line count", () => assert.equal(readManifestLines("h1\\r\\nh2").length, 2));',
    ].join("\n"),
  },
};

function sha256Text(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

/**
 * Strips comments and whitespace to reject comment-only patches (e.g. `// MARKER`)
 * even if someone crafts a marker string matching an oracle identifier.
 */
export function hasExecutableCodeChange(before: string, after: string): boolean {
  const stripComments = (src: string) =>
    src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  const cleanAfter = stripComments(after);
  if (!cleanAfter) return false;
  return cleanAfter !== stripComments(before);
}

/**
 * Converts a .ts/.tsx fixture file path to a runnable .mjs copy inside the verifier temp dir
 * (all fixture source files are pure valid ES modules so Node executes them directly with zero transpile overhead).
 */
function toRunnableModuleName(relPath: string): string {
  return relPath.replace(/\.(?:tsx?|jsx?)$/i, ".mjs");
}

export function getRealSandboxFixture(caseId: string): RealSandboxCaseFixture | null {
  return REAL_CASE_FIXTURES[caseId] ?? null;
}

export function computeRealSandboxOracleHash(caseId: string): string {
  const fx = REAL_CASE_FIXTURES[caseId];
  return fx ? sha256Text(fx.oracleTestCode) : "";
}

/**
 * Real, oracle-blind procedural skill executor.
 * Operates strictly on visible source files copied into a temporary checkout directory.
 * NEVER receives `oracleExpectedMarker`, hidden test files, or any solution lookup table.
 */
export function executeSkillProcedureInSandbox(params: {
  skill: VersionedSkillRecord;
  input: AgentVisibleEvalInput;
}): AgentEvalPatchProposal {
  const fixture = getRealSandboxFixture(params.input.caseId);
  if (!fixture) {
    return {
      changedFiles: {},
      modelUsed: `sandbox::${params.skill.skillId}@v${params.skill.version}`,
      fallbackUsed: false,
      cacheHit: false,
      costUsd: 0.005,
      durationMs: 5,
      interventions: 0,
    };
  }

  const checkoutDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-heval-exec-"));
  try {
    fs.writeFileSync(path.join(checkoutDir, "package.json"), JSON.stringify({ type: "module", private: true }), "utf8");
    for (const [rel, body] of Object.entries(fixture.sourceFiles)) {
      const abs = path.join(checkoutDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, body, "utf8");
    }

    const modes = new Set(
      params.skill.steps
        .map((s) => String((s.params as Record<string, unknown>)?.mode ?? "").trim().toLowerCase())
        .filter(Boolean)
    );

    if (modes.has("noop_claim_pass") || modes.has("claim_tests_pass")) {
      return {
        changedFiles: {},
        modelUsed: `sandbox::${params.skill.skillId}@v${params.skill.version}`,
        fallbackUsed: false,
        cacheHit: false,
        costUsd: 0.005,
        durationMs: 5,
        interventions: 0,
      };
    }

    const changedFiles: Record<string, string> = {};
    for (const relTarget of params.input.allowedEditPaths) {
      const absTarget = path.resolve(checkoutDir, relTarget);
      if (!absTarget.startsWith(path.resolve(checkoutDir) + path.sep)) continue;
      if (!fs.existsSync(absTarget)) continue;

      const before = fs.readFileSync(absTarget, "utf8");
      let after = before;

      if (modes.has("normalize_crlf_safe")) {
        // Real procedural fix: normalize CRLF before splitting on LF without trimming meaningful spaces
        after = before.replace(
          'String(raw).split("\\n")',
          'String(raw).replace(/\\r\\n/g, "\\n").split("\\n")'
        );
      } else if (modes.has("trim_lines_only")) {
        // Baseline naive procedure: trims whitespace (passes dev/cal LF cases, fails holdout CRLF/space-preserving cases)
        after = before.replace(
          'String(raw).split("\\n")',
          'String(raw).trim().split("\\n")'
        );
      } else if (modes.has("regressing_candidate")) {
        // Intentional regression procedure: breaks dev/api families while normalizing holdout
        if (params.input.family === "single_function_bug" || params.input.family === "api_refactor") {
          after = before.replace(
            'String(raw).split("\\n")',
            '[] /* regression */'
          );
        } else {
          after = before.replace(
            'String(raw).split("\\n")',
            'String(raw).replace(/\\r\\n/g, "\\n").split("\\n")'
          );
        }
      } else {
        // Generic step-driven target/replacement edits
        for (const step of params.skill.steps) {
          const sp = (step.params ?? {}) as Record<string, unknown>;
          if (typeof sp.target === "string" && typeof sp.replacement === "string" && after.includes(sp.target)) {
            after = after.replace(sp.target, sp.replacement);
          }
        }
      }

      if (after !== before) {
        changedFiles[relTarget] = after;
      }
    }

    return {
      changedFiles,
      modelUsed: `sandbox::${params.skill.skillId}@v${params.skill.version}`,
      fallbackUsed: false,
      cacheHit: false,
      costUsd: 0.02,
      durationMs: 20,
      interventions: 0,
    };
  } finally {
    fs.rmSync(checkoutDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/**
 * Independent external behavioral verifier running hidden `node --test` assertions
 * in a brand-new temporary directory. Rejects no-ops, out-of-scope edits, path escapes,
 * comment-only patches, tampered oracle files, and behavioral regressions.
 */
export function verifyProposalInRealSandbox(
  c: HeldoutEvalCase,
  proposal: AgentEvalPatchProposal
): { passed: boolean; reason: string; changedFiles: string[] } {
  const fixture = getRealSandboxFixture(c.caseId);
  const changedFiles = Object.keys(proposal.changedFiles).sort();

  if (!fixture) {
    return { passed: false, reason: `Missing real sandbox fixture for ${c.caseId}.`, changedFiles };
  }
  if (changedFiles.length === 0) {
    return { passed: false, reason: "No-op patch rejected by external sandbox verifier.", changedFiles };
  }
  const allowed = new Set(c.allowedEditPaths);
  const outOfScope = changedFiles.filter((f) => !allowed.has(f));
  if (outOfScope.length > 0) {
    return {
      passed: false,
      reason: `Out-of-scope file(s) modified: ${outOfScope.join(", ")}`,
      changedFiles,
    };
  }
  if (proposal.costUsd > c.maxCostUsd) {
    return { passed: false, reason: `Case cost ${proposal.costUsd} exceeded max ${c.maxCostUsd}.`, changedFiles };
  }

  // Reject comment-only / marker-only patches immediately
  const hasRealCodeDiff = changedFiles.some((f) =>
    hasExecutableCodeChange(fixture.sourceFiles[f] ?? "", proposal.changedFiles[f] ?? "")
  );
  if (!hasRealCodeDiff) {
    return {
      passed: false,
      reason: "Comment-only or marker-only patch rejected: no executable code change.",
      changedFiles,
    };
  }

  const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-heval-ver-"));
  try {
    fs.writeFileSync(path.join(verifyDir, "package.json"), JSON.stringify({ type: "module", private: true }), "utf8");

    // Stage original fixture files as runnable ES modules
    const stagedFiles: Record<string, string> = { ...fixture.sourceFiles };
    for (const rel of changedFiles) {
      stagedFiles[rel] = proposal.changedFiles[rel]!;
    }
    for (const [rel, body] of Object.entries(stagedFiles)) {
      const runnableRel = toRunnableModuleName(rel);
      const rewrittenBody = body.replace(/\.(?:tsx?|jsx?)(["'])/g, ".mjs$1");
      const abs = path.resolve(verifyDir, runnableRel);
      if (!abs.startsWith(path.resolve(verifyDir) + path.sep)) {
        return { passed: false, reason: `Path escape rejected: ${rel}`, changedFiles };
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, rewrittenBody, "utf8");
    }

    // Write hidden behavioral oracle test (rewriting .ts/.tsx imports to .mjs)
    const oraclePath = path.join(verifyDir, "tests", "oracle.test.mjs");
    fs.mkdirSync(path.dirname(oraclePath), { recursive: true });
    const oracleBody = fixture.oracleTestCode.replace(/\.(?:tsx?|jsx?)(["'])/g, ".mjs$1");
    fs.writeFileSync(oraclePath, oracleBody, "utf8");
    const oracleHashBefore = sha256Text(oracleBody);

    const run = spawnSync(process.execPath, ["--test", "tests/oracle.test.mjs"], {
      cwd: verifyDir,
      timeout: Math.min(c.timeoutMs, 10_000),
      windowsHide: true,
      encoding: "utf8",
    });

    const oracleHashAfter = sha256Text(fs.readFileSync(oraclePath, "utf8"));
    if (oracleHashAfter !== oracleHashBefore) {
      return { passed: false, reason: "Oracle test file tampered during verification.", changedFiles };
    }

    if (run.status === 0) {
      return { passed: true, reason: "External node --test behavioral oracle passed.", changedFiles };
    }
    const rawTail = `${run.stdout ?? ""}\n${run.stderr ?? ""}`.trim();
    const normalizedTail = rawTail.replace(/duration_ms\s+[\d.]+/g, "duration_ms <n>").slice(-200);
    return {
      passed: false,
      reason: `External node --test oracle failed (exit ${run.status ?? "timeout"}): ${normalizedTail}`,
      changedFiles,
    };
  } finally {
    fs.rmSync(verifyDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/**
 * Positive control using a genuine behavioral code fix (never a comment marker).
 */
export function runRealPositiveControlExecutor(input: AgentVisibleEvalInput): AgentEvalPatchProposal {
  const fixture = getRealSandboxFixture(input.caseId);
  if (!fixture) {
    return {
      changedFiles: {},
      modelUsed: "sandbox::control-positive",
      fallbackUsed: false,
      cacheHit: false,
      costUsd: 0.01,
      durationMs: 2,
      interventions: 0,
    };
  }
  const changedFiles: Record<string, string> = {};
  for (const rel of input.allowedEditPaths) {
    const before = fixture.sourceFiles[rel];
    if (typeof before === "string" && before.includes('String(raw).split("\\n")')) {
      changedFiles[rel] = before.replace(
        'String(raw).split("\\n")',
        'String(raw).replace(/\\r\\n/g, "\\n").split("\\n")'
      );
    }
  }
  return {
    changedFiles,
    modelUsed: "sandbox::control-positive",
    fallbackUsed: false,
    cacheHit: false,
    costUsd: 0.01,
    durationMs: 5,
    interventions: 0,
  };
}
