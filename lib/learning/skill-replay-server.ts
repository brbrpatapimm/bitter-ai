import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { getSkillVersion, type VersionedSkillRecord } from "@/lib/workforce/versioned-skills";
import {
  buildReplayDashboardView,
  computeDirectorySnapshotHash,
  getPairedSkillReplay,
  runPairedSkillReplay,
  type IsolatedSkillExecutor,
  type PairedSkillReplayRecord,
  type PinnedReplayCase,
  type PinnedReplayRegistry,
  type SkillReplayDashboardView,
} from "@/lib/learning/skill-replay";

export const DEFAULT_SERVER_REPLAY_REGISTRY_ID = "builtin-crlf-parser-v1";

function ensureRegistrySchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_replay_registries (
      registry_id TEXT PRIMARY KEY,
      registry_version TEXT NOT NULL,
      cases_json TEXT NOT NULL,
      registry_hash TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  return db;
}

function sha256Text(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function computeVersionedSkillContentHash(skill: VersionedSkillRecord): string {
  return sha256Text(
    JSON.stringify({
      skillId: skill.skillId,
      version: skill.version,
      title: skill.title,
      parameters: [...skill.parameters].sort(),
      requiredTools: [...skill.requiredTools].sort(),
      steps: skill.steps,
    })
  );
}

export function registerServerReplayRegistry(params: {
  registry: PinnedReplayRegistry;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; registry: PinnedReplayRegistry; registryHash: string } | { ok: false; error: string } {
  const reg = params.registry;
  if (!reg.registryId.trim() || !reg.registryVersion.trim() || reg.cases.length === 0) {
    return { ok: false, error: "Registry requires registryId, registryVersion, and at least one pinned case." };
  }
  const normalizedCases: PinnedReplayCase[] = [];
  for (const c of reg.cases) {
    if (!fs.existsSync(c.repoDir)) {
      return { ok: false, error: `Registry case "${c.caseId}" fixture directory does not exist on disk.` };
    }
    const actualHash = computeDirectorySnapshotHash(c.repoDir);
    const expectedHash = c.fixtureHash?.trim() || actualHash;
    if (actualHash !== expectedHash) {
      return { ok: false, error: `Registry case "${c.caseId}" fixtureHash does not match disk snapshot.` };
    }
    normalizedCases.push({ ...c, fixtureHash: actualHash });
  }
  const normalized: PinnedReplayRegistry = {
    registryId: reg.registryId.trim(),
    registryVersion: reg.registryVersion.trim(),
    cases: normalizedCases,
  };
  const registryHash = sha256Text(JSON.stringify(normalized));
  const db = ensureRegistrySchema(params.baseDataDir);
  db.prepare(
    `INSERT OR REPLACE INTO skill_replay_registries
      (registry_id, registry_version, cases_json, registry_hash, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    normalized.registryId,
    normalized.registryVersion,
    JSON.stringify(normalized.cases),
    registryHash,
    params.nowMs ?? Date.now()
  );
  return { ok: true, registry: normalized, registryHash };
}

export function getServerReplayRegistry(
  registryId: string,
  baseDataDir?: string
): PinnedReplayRegistry | null {
  const db = ensureRegistrySchema(baseDataDir);
  const row = db
    .prepare("SELECT * FROM skill_replay_registries WHERE registry_id = ?")
    .get(registryId.trim());
  if (!row) return null;
  return {
    registryId: String(row.registry_id ?? ""),
    registryVersion: String(row.registry_version ?? ""),
    cases: JSON.parse(String(row.cases_json ?? "[]")) as PinnedReplayCase[],
  };
}

export function listServerReplayRegistries(
  baseDataDir?: string
): Array<{ registryId: string; registryVersion: string; caseCount: number; registryHash: string }> {
  const db = ensureRegistrySchema(baseDataDir);
  const rows = db
    .prepare("SELECT registry_id, registry_version, cases_json, registry_hash FROM skill_replay_registries ORDER BY updated_at DESC")
    .all();
  return rows.map((r) => {
    const cases = JSON.parse(String(r.cases_json ?? "[]")) as PinnedReplayCase[];
    return {
      registryId: String(r.registry_id ?? ""),
      registryVersion: String(r.registry_version ?? ""),
      caseCount: cases.length,
      registryHash: String(r.registry_hash ?? ""),
    };
  });
}

function writeOfflineFixture(dir: string, srcCode: string, testCode: string): void {
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module", private: true }), "utf8");
  fs.writeFileSync(path.join(dir, "src", "parser.mjs"), srcCode, "utf8");
  fs.writeFileSync(path.join(dir, "tests", "oracle.test.mjs"), testCode, "utf8");
}

/**
 * Ensures the deterministic built-in server fixture registry exists on disk and in SQLite.
 * Uses only local offline files and independent Node `--test` oracles.
 */
export function ensureDefaultServerReplayRegistry(baseDataDir?: string): PinnedReplayRegistry {
  const existing = getServerReplayRegistry(DEFAULT_SERVER_REPLAY_REGISTRY_ID, baseDataDir);
  if (
    existing &&
    existing.cases.every(
      (c) => fs.existsSync(c.repoDir) && computeDirectorySnapshotHash(c.repoDir) === c.fixtureHash
    )
  ) {
    return existing;
  }

  const rootBase = path.join(
    baseDataDir ?? path.join(os.tmpdir(), "bitter-server-replay-fixtures"),
    "pinned-registries",
    DEFAULT_SERVER_REPLAY_REGISTRY_ID
  );
  const posDir = path.join(rootBase, "repo-positive");
  const exclDir = path.join(rootBase, "repo-exclusion");
  const varDir = path.join(rootBase, "repo-variant");

  writeOfflineFixture(
    posDir,
    'export function parseLine(raw) { return raw.split("\\n"); }\n',
    'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { parseLine } from "../src/parser.mjs";\ntest("normalizes CRLF", () => assert.deepEqual(parseLine("a\\r\\nb"), ["a", "b"]));\n'
  );
  writeOfflineFixture(
    exclDir,
    'export function formatBinary(buf) { return buf; }\n',
    'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { formatBinary } from "../src/parser.mjs";\ntest("keeps binary intact", () => assert.equal(formatBinary("raw"), "raw"));\n'
  );
  writeOfflineFixture(
    varDir,
    'export function parseRecords(raw) { return raw.split("\\n").filter(Boolean); }\n',
    'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { parseRecords } from "../src/parser.mjs";\ntest("handles CRLF variant", () => assert.deepEqual(parseRecords("x\\r\\ny\\r\\n"), ["x", "y"]));\n'
  );

  const registry: PinnedReplayRegistry = {
    registryId: DEFAULT_SERVER_REPLAY_REGISTRY_ID,
    registryVersion: "1.0.0",
    cases: [
      {
        caseId: "case-pos-crlf",
        kind: "positive",
        title: "Normalize CRLF line parser",
        repoDir: posDir,
        fixtureHash: computeDirectorySnapshotHash(posDir),
        allowedEditPaths: ["src/parser.mjs"],
        protectedOraclePaths: ["tests/oracle.test.mjs"],
        testCommand: [process.execPath, ["--test", "tests/oracle.test.mjs"]],
        timeoutMs: 10_000,
      },
      {
        caseId: "case-excl-binary",
        kind: "exclusion",
        title: "Binary buffer near-miss must NOT trigger CRLF skill",
        repoDir: exclDir,
        fixtureHash: computeDirectorySnapshotHash(exclDir),
        allowedEditPaths: ["src/parser.mjs"],
        protectedOraclePaths: ["tests/oracle.test.mjs"],
        testCommand: [process.execPath, ["--test", "tests/oracle.test.mjs"]],
        timeoutMs: 10_000,
      },
      {
        caseId: "case-var-records",
        kind: "contract_variant",
        title: "CRLF contract variant with trailing newline",
        repoDir: varDir,
        fixtureHash: computeDirectorySnapshotHash(varDir),
        allowedEditPaths: ["src/parser.mjs"],
        protectedOraclePaths: ["tests/oracle.test.mjs"],
        testCommand: [process.execPath, ["--test", "tests/oracle.test.mjs"]],
        timeoutMs: 10_000,
      },
    ],
  };
  const saved = registerServerReplayRegistry({ registry, baseDataDir });
  if (!saved.ok) throw new Error(saved.error);
  return saved.registry;
}

/**
 * Genuine server-side procedural skill executor:
 * interprets the stored VersionedSkillRecord's steps inside the isolated checkoutDir
 * while enforcing allowedTools and never trusting a client `testsPass` claim without edits.
 */
export function createServerSkillProcedureExecutor(skills: {
  baseline: VersionedSkillRecord;
  candidate: VersionedSkillRecord;
}): IsolatedSkillExecutor {
  return ({ side, checkoutDir, allowedTools }) => {
    const skill = side === "baseline" ? skills.baseline : skills.candidate;
    const allowedSet = new Set(allowedTools);
    const modifiedFiles: Record<string, string> = {};
    let claimedPass = false;
    let skippedReason: string | undefined;

    for (const step of skill.steps) {
      if (!allowedSet.has(step.tool)) {
        return {
          applied: false,
          skippedReason: `Tool "${step.tool}" is not allowed in replay sandbox.`,
          costUsd: 0.005,
        };
      }
      const params = (step.params ?? {}) as Record<string, unknown>;
      const mode = typeof params.mode === "string" ? params.mode.trim().toLowerCase() : "";
      if (params.testsPass === true || mode === "claim_tests_pass" || mode === "noop_claim_pass") {
        claimedPass = true;
      }

      if (step.tool === "draft_patch") {
        const rawPath = typeof params.path === "string" ? params.path.trim() : "";
        const relTarget =
          rawPath && rawPath !== "{{targetFile}}"
            ? rawPath.replace(/\\/g, "/")
            : "src/parser.mjs";
        const absTarget = path.resolve(checkoutDir, relTarget);
        if (!absTarget.startsWith(path.resolve(checkoutDir) + path.sep)) {
          return {
            applied: false,
            skippedReason: `Path escape rejected: ${relTarget}`,
            costUsd: 0.005,
          };
        }
        if (!fs.existsSync(absTarget)) continue;
        const current = modifiedFiles[relTarget] ?? fs.readFileSync(absTarget, "utf8");

        if (mode === "normalize_crlf_safe") {
          if (current.includes("formatBinary")) {
            skippedReason = "Binary fixture excluded by CRLF guard.";
            continue;
          }
          if (current.includes('raw.split("\\n")')) {
            modifiedFiles[relTarget] = current.replace(
              'raw.split("\\n")',
              'raw.replace(/\\r\\n/g, "\\n").split("\\n")'
            );
          }
        } else if (mode === "trim_lines_only") {
          if (current.includes("formatBinary")) {
            skippedReason = "Binary fixture excluded.";
            continue;
          }
          if (current.includes('raw.split("\\n")')) {
            modifiedFiles[relTarget] = current.replace(
              'raw.split("\\n")',
              'raw.trim().split("\\n")'
            );
          }
        } else if (typeof params.target === "string" && typeof params.replacement === "string") {
          if (current.includes(params.target)) {
            modifiedFiles[relTarget] = current.replace(params.target, params.replacement);
          }
        }
      }
    }

    const changedKeys = Object.keys(modifiedFiles);
    if (changedKeys.length === 0) {
      return {
        applied: claimedPass,
        modifiedFiles: {},
        skippedReason: skippedReason ?? "Skill steps made no file edits.",
        clientTestsPassClaim: claimedPass,
        costUsd: 0.01,
      };
    }

    return {
      applied: true,
      modifiedFiles,
      clientTestsPassClaim: claimedPass,
      costUsd: 0.02,
    };
  };
}

export function executeServerPairedSkillReplay(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  registryId?: string;
  runId?: string;
  allowedTools?: string[];
  budgetUsd?: number;
  seed?: number;
  autoMemoryEnabled?: boolean;
  interruptAfterSide?: "baseline";
  signal?: AbortSignal;
  baseDataDir?: string;
}):
  | {
      ok: true;
      record: PairedSkillReplayRecord;
      dashboard: SkillReplayDashboardView;
      executedSides: Array<"baseline" | "candidate">;
      baselineSkillHash: string;
      candidateSkillHash: string;
    }
  | { ok: false; status: number; setupFailure: boolean; error: string } {
  if (params.autoMemoryEnabled === false) {
    return {
      ok: false,
      status: 403,
      setupFailure: true,
      error: "Paired skill replay blocked while autoMemoryEnabled is OFF.",
    };
  }

  const baseline = getSkillVersion({
    skillId: params.skillId,
    version: params.baselineVersion,
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    baseDataDir: params.baseDataDir,
  });
  const candidate = getSkillVersion({
    skillId: params.skillId,
    version: params.candidateVersion,
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    baseDataDir: params.baseDataDir,
  });

  if (!baseline || !candidate) {
    return {
      ok: false,
      status: 404,
      setupFailure: true,
      error: `Skill versions v${params.baselineVersion} and v${params.candidateVersion} must both exist in this workspace scope.`,
    };
  }

  const registry = params.registryId
    ? getServerReplayRegistry(params.registryId, params.baseDataDir)
    : ensureDefaultServerReplayRegistry(params.baseDataDir);
  if (!registry) {
    return {
      ok: false,
      status: 404,
      setupFailure: true,
      error: `Pinned server replay registry "${params.registryId}" not found.`,
    };
  }

  const baselineSkillHash = computeVersionedSkillContentHash(baseline);
  const candidateSkillHash = computeVersionedSkillContentHash(candidate);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));

  if (params.runId) {
    const existing = getPairedSkillReplay(params.runId, params.baseDataDir);
    if (!existing || existing.ownerId !== params.ownerId.trim() || existing.workspaceKey !== workspaceKey) {
      return {
        ok: false,
        status: 404,
        setupFailure: true,
        error: "Replay run not found in this owner/workspace scope.",
      };
    }
  }

  const effectiveTools = Array.from(
    new Set(
      params.allowedTools && params.allowedTools.length > 0
        ? params.allowedTools
        : ["read_file", "draft_patch", "run_verification", "review_diff", "git_status"]
    )
  ).sort();

  const res = runPairedSkillReplay({
    runId: params.runId,
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    skillId: params.skillId,
    baselineVersion: baseline.version,
    candidateVersion: candidate.version,
    baselineSkillHash,
    candidateSkillHash,
    registry,
    allowedTools: effectiveTools,
    budgetUsd: params.budgetUsd ?? 0.5,
    seed: params.seed ?? 42,
    interruptAfterSide: params.interruptAfterSide,
    signal: params.signal,
    baseDataDir: params.baseDataDir,
    executor: createServerSkillProcedureExecutor({ baseline, candidate }),
  });

  if (!res.ok) {
    return { ok: false, status: 409, setupFailure: true, error: res.error };
  }

  return {
    ok: true,
    record: res.record,
    dashboard: buildReplayDashboardView(res.record),
    executedSides: res.executedSides,
    baselineSkillHash,
    candidateSkillHash,
  };
}
