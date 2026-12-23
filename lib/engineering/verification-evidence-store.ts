import "server-only";

import { openEngineeringDb, safeParseJson } from "@/lib/engineering/db";
import type {
  EvidenceRequirementKind,
  TrustedVerificationEvidence,
} from "@/lib/testing/verification-gate";
import { inspectTeamArtifact } from "@/lib/workforce/team-board";
import { CURRENT_PATCH_FINGERPRINT_VERSION } from "@/lib/workflow/review-loop-guard";

export const CURRENT_EVIDENCE_POLICY_VERSION = "v2";

export interface PersistedEvidenceInput {
  ownerId: string;
  workspaceId: string;
  runId: string;
  taskId?: string | null;
  attempt?: number;
  policyVersion?: string;
  fingerprintVersion?: number;
  oracleHash?: string | null;
  environmentId?: string | null;
  evidence: TrustedVerificationEvidence;
  baseDataDir?: string;
}

export interface PersistedEvidenceRecord extends TrustedVerificationEvidence {
  ownerId: string;
  workspaceId: string;
  taskId: string | null;
  attempt: number;
  policyVersion: string;
  fingerprintVersion: number;
  oracleHash: string | null;
  environmentId: string | null;
  sequence: number;
  recordedAt: number;
}

export interface LoadedRunEvidenceSummary {
  fresh: PersistedEvidenceRecord[];
  stale: PersistedEvidenceRecord[];
  legacyFormatDetected: boolean;
  artifactErrors: string[];
  missingRequiredKinds: EvidenceRequirementKind[];
  maxGeneration: number;
}

/**
 * Append-only durable storage for trusted verification evidence.
 * Rejects late inserts from older generations once a newer generation exists for the run.
 */
export function appendVerificationEvidenceRecord(
  input: PersistedEvidenceInput
): { ok: true; record: PersistedEvidenceRecord } | { ok: false; reason: string } {
  const db = openEngineeringDb(input.baseDataDir);
  if (!db) return { ok: false, reason: "Engineering SQLite store unavailable." };

  const ownerId = input.ownerId.trim();
  const workspaceId = input.workspaceId.trim();
  const runId = input.runId.trim();
  if (!ownerId || !workspaceId || !runId) {
    return { ok: false, reason: "ownerId, workspaceId, and runId are required." };
  }

  const maxRow = db
    .prepare(
      `SELECT COALESCE(MAX(generation), 0) AS max_gen, COALESCE(MAX(sequence), 0) AS max_seq
       FROM workflow_verification_evidence
       WHERE owner_id = ? AND workspace_id = ? AND run_id = ?`
    )
    .get(ownerId, workspaceId, runId);
  const maxGen = Number(maxRow?.max_gen ?? 0);
  const nextSeq = Number(maxRow?.max_seq ?? 0) + 1;

  if (input.evidence.generation < maxGen) {
    return {
      ok: false,
      reason: `Rejected older-generation evidence (gen ${input.evidence.generation} < active gen ${maxGen}).`,
    };
  }

  const policyVersion = input.policyVersion?.trim() || CURRENT_EVIDENCE_POLICY_VERSION;
  const fingerprintVersion = input.fingerprintVersion ?? CURRENT_PATCH_FINGERPRINT_VERSION;
  const recordedAt = Date.now();

  db.prepare(
    `INSERT OR IGNORE INTO workflow_verification_evidence (
      evidence_id, owner_id, workspace_id, run_id, task_id, attempt, generation,
      policy_version, fingerprint_version, patch_fingerprint, oracle_hash, environment_id,
      kind, runner, status, exit_code, assertions_executed, assertions_skipped,
      console_errors, artifact_ids_json, sequence, finished_at, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.evidence.evidenceId,
    ownerId,
    workspaceId,
    runId,
    input.taskId ?? null,
    input.attempt ?? 1,
    input.evidence.generation,
    policyVersion,
    fingerprintVersion,
    input.evidence.patchFingerprint,
    input.oracleHash ?? null,
    input.environmentId ?? null,
    input.evidence.kind,
    input.evidence.runner,
    input.evidence.status,
    input.evidence.exitCode,
    input.evidence.assertionsExecuted,
    input.evidence.assertionsSkipped,
    input.evidence.consoleErrors ?? 0,
    JSON.stringify(input.evidence.artifactIds ?? []),
    nextSeq,
    input.evidence.finishedAt,
    recordedAt
  );

  return {
    ok: true,
    record: {
      ...input.evidence,
      ownerId,
      workspaceId,
      taskId: input.taskId ?? null,
      attempt: input.attempt ?? 1,
      policyVersion,
      fingerprintVersion,
      oracleHash: input.oracleHash ?? null,
      environmentId: input.environmentId ?? null,
      sequence: nextSeq,
      recordedAt,
    },
  };
}

function rowToRecord(row: Record<string, unknown>): PersistedEvidenceRecord {
  return {
    evidenceId: String(row.evidence_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceId: String(row.workspace_id ?? ""),
    runId: String(row.run_id ?? ""),
    taskId: row.task_id ? String(row.task_id) : null,
    attempt: Number(row.attempt ?? 1),
    generation: Number(row.generation ?? 1),
    policyVersion: String(row.policy_version ?? "v1"),
    fingerprintVersion: Number(row.fingerprint_version ?? 1),
    patchFingerprint: String(row.patch_fingerprint ?? ""),
    oracleHash: row.oracle_hash ? String(row.oracle_hash) : null,
    environmentId: row.environment_id ? String(row.environment_id) : null,
    kind: String(row.kind ?? "unit") as EvidenceRequirementKind,
    runner: String(row.runner ?? ""),
    status: String(row.status ?? "blocked") as TrustedVerificationEvidence["status"],
    exitCode: typeof row.exit_code === "number" ? row.exit_code : null,
    assertionsExecuted: Number(row.assertions_executed ?? 0),
    assertionsSkipped: Number(row.assertions_skipped ?? 0),
    consoleErrors: Number(row.console_errors ?? 0),
    artifactIds: safeParseJson<string[]>(row.artifact_ids_json, []),
    sequence: Number(row.sequence ?? 0),
    finishedAt: String(row.finished_at ?? ""),
    recordedAt: Number(row.recorded_at ?? 0),
  };
}

/**
 * Loads durable verification evidence after restart/reopen, partitioning fresh vs stale
 * (including legacy fingerprintVersion < 2 or policyVersion mismatch), verifying artifact
 * integrity on disk, and reporting only the still-missing required kinds for resume.
 */
export function loadVerificationEvidenceForRun(params: {
  ownerId: string;
  workspaceId: string;
  runId: string;
  activePatchFingerprint: string;
  activeGeneration: number;
  expectedPolicyVersion?: string;
  expectedOracleHash?: string | null;
  requiredKinds?: ReadonlyArray<EvidenceRequirementKind>;
  artifactScope?: { ownerId: string; workspaceRoot: string; baseDataDir?: string };
  baseDataDir?: string;
}): LoadedRunEvidenceSummary {
  const db = openEngineeringDb(params.baseDataDir);
  if (!db) {
    return {
      fresh: [],
      stale: [],
      legacyFormatDetected: false,
      artifactErrors: [],
      missingRequiredKinds: [...(params.requiredKinds ?? [])],
      maxGeneration: 0,
    };
  }

  const rows = db
    .prepare(
      `SELECT * FROM workflow_verification_evidence
       WHERE owner_id = ? AND workspace_id = ? AND run_id = ?
       ORDER BY sequence ASC`
    )
    .all(params.ownerId.trim(), params.workspaceId.trim(), params.runId.trim());

  const expectedPolicy = params.expectedPolicyVersion?.trim() || CURRENT_EVIDENCE_POLICY_VERSION;
  const fresh: PersistedEvidenceRecord[] = [];
  const stale: PersistedEvidenceRecord[] = [];
  const artifactErrors: string[] = [];
  let legacyFormatDetected = false;
  let maxGeneration = 0;

  for (const raw of rows) {
    const rec = rowToRecord(raw);
    if (rec.generation > maxGeneration) maxGeneration = rec.generation;
    const isLegacy = rec.fingerprintVersion < CURRENT_PATCH_FINGERPRINT_VERSION;
    if (isLegacy) legacyFormatDetected = true;

    const oracleMismatch =
      Boolean(params.expectedOracleHash) && rec.oracleHash !== params.expectedOracleHash;
    const isFresh =
      !isLegacy &&
      rec.policyVersion === expectedPolicy &&
      rec.generation === params.activeGeneration &&
      rec.patchFingerprint === params.activePatchFingerprint &&
      !oracleMismatch;

    if (!isFresh) {
      stale.push(rec);
      continue;
    }

    let artifactOk = true;
    if (params.artifactScope && (rec.artifactIds?.length ?? 0) > 0) {
      for (const artId of rec.artifactIds ?? []) {
        const check = inspectTeamArtifact({
          artifactId: artId,
          ownerId: params.artifactScope.ownerId,
          workspaceRoot: params.artifactScope.workspaceRoot,
          baseDataDir: params.artifactScope.baseDataDir,
        });
        if (!check.ok) {
          artifactErrors.push(`${artId}: ${check.error}`);
          artifactOk = false;
        } else if (!check.available) {
          artifactErrors.push(`${artId}: ${check.reason}`);
          artifactOk = false;
        }
      }
    }
    if (artifactOk) {
      fresh.push(rec);
    } else {
      stale.push(rec);
    }
  }

  const satisfiedKinds = new Set(
    fresh.filter((r) => r.status === "passed").map((r) => r.kind)
  );
  const missingRequiredKinds = (params.requiredKinds ?? []).filter(
    (k) => !satisfiedKinds.has(k)
  );

  return {
    fresh,
    stale,
    legacyFormatDetected,
    artifactErrors,
    missingRequiredKinds,
    maxGeneration,
  };
}
