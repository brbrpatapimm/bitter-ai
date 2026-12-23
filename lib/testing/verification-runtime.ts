import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  evaluateCanonicalTurnOutcome,
  type UnifiedTurnOutcome,
} from "@/lib/chat/turn-outcome/decision";
import type { CanonicalVerificationDecisionRef } from "@/lib/chat/turn-outcome/types";
import {
  appendVerificationEvidenceRecord,
  CURRENT_EVIDENCE_POLICY_VERSION,
} from "@/lib/engineering/verification-evidence-store";
import {
  cleanupTestEnvironment,
  createIsolatedTestEnvironment,
  registerOwnedPid,
  verifyServerReadiness,
  type TestEnvironmentManifest,
} from "@/lib/testing/test-environment";
import {
  deriveVerificationPolicy,
  type EvidenceRequirementKind,
  type TrustedVerificationEvidence,
} from "@/lib/testing/verification-gate";
import {
  buildVisualEvidenceDecision,
  evaluateBaselineStability,
  type SemanticUiSnapshot,
  type VisualEnvironmentFingerprint,
} from "@/lib/testing/visual-evidence";
import {
  applyTeamBoardUpdate,
  recordTeamArtifact,
  upsertTeamBoardItem,
  type TeamBoardItem,
  type TeamDecisionStatus,
} from "@/lib/workforce/team-board";
import {
  classifyWorkflowChangeClasses,
  evaluateWorkflowMergeDecision,
  type WorkflowMergeDecision,
} from "@/lib/workflow/verification-decision";

export const PINNED_VISUAL_ENVIRONMENT: VisualEnvironmentFingerprint = {
  browserName: "chromium",
  browserVersion: "130.0",
  platform: process.platform,
  fontFamily: "monospace",
  deviceScaleFactor: 1,
  viewportWidth: 1280,
  viewportHeight: 800,
  locale: "en-US",
  timezone: "UTC",
  colorScheme: "dark",
  reducedMotion: "reduce",
};

export interface UnitRunnerCheckResult {
  runner: string;
  exitCode: number | null;
  assertionsExecuted: number;
  assertionsSkipped: number;
  status?: "passed" | "failed" | "skipped" | "blocked";
  logText?: string;
}

export interface NegativeControlCheckResult {
  runner: string;
  rejectionProven: boolean;
  exitCode: number | null;
  assertionsExecuted: number;
  assertionsSkipped: number;
  logText?: string;
}

export interface BrowserDomVisualCheckResult {
  runner: string;
  exitCode: number;
  assertionsExecuted: number;
  assertionsSkipped: number;
  consoleErrors: number;
  pageErrors: number;
  baselineEnv: VisualEnvironmentFingerprint;
  currentEnv: VisualEnvironmentFingerprint;
  baselineSamples: ReadonlyArray<Buffer | Uint8Array>;
  beforeRgba: Uint8Array;
  afterRgba: Uint8Array;
  width: number;
  height: number;
  snapshot: SemanticUiSnapshot;
  expectedStatuses: Record<string, string>;
  screenshotBytes?: Buffer | Uint8Array;
  domReportJson?: string;
}

export interface NativeRunnerCheckResult {
  runner: string;
  available: boolean;
  buildExitCode: number | null;
  smokeExitCode: number | null;
  assertionsExecuted: number;
  assertionsSkipped: number;
  logText?: string;
}

export interface IsolatedVerificationRuntimeInput {
  ownerId: string;
  workspaceId: string;
  workspaceRoot: string;
  taskId: string;
  taskTitle?: string;
  runId: string;
  revision: number;
  attempt: number;
  generation: number;
  changedFiles: ReadonlyArray<string>;
  patchFingerprint: string;
  reviewSucceeded: boolean;
  reviewIncomplete?: boolean;
  hasBlockingFindings?: boolean;
  reviewedPatchFingerprint?: string | null;
  baseDataDir?: string;
  preferredAppPort?: number;
  requireSandbox?: boolean;
  sandboxAvailableOverride?: boolean;
  retainArtifactsOnFailure?: boolean;
  /** Optional custom readiness probe URL (e.g. to verify foreign port rejection). */
  startFixtureServer?: (manifest: TestEnvironmentManifest) => Promise<{
    healthUrl: string;
    pid?: number;
    stop: () => Promise<void> | void;
  }>;
  runUnit?: (manifest: TestEnvironmentManifest) => Promise<UnitRunnerCheckResult | null>;
  runNegativeControl?: (
    manifest: TestEnvironmentManifest
  ) => Promise<NegativeControlCheckResult | null>;
  runBrowserUi?: (
    manifest: TestEnvironmentManifest
  ) => Promise<BrowserDomVisualCheckResult | null>;
  runNative?: (manifest: TestEnvironmentManifest) => Promise<NativeRunnerCheckResult | null>;
  signal?: AbortSignal;
}

export interface IsolatedVerificationRuntimeResult {
  decision: WorkflowMergeDecision;
  decisionRef: CanonicalVerificationDecisionRef;
  chatOutcome: UnifiedTurnOutcome;
  boardItem: TeamBoardItem;
  evidence: TrustedVerificationEvidence[];
  artifactIds: string[];
  manifest: TestEnvironmentManifest | null;
  cleanup: { killedPids: number[]; removedRoot: boolean; retainedRoot: string | null };
  setupBlockedReason: string | null;
}

function makeEvidenceId(runId: string, kind: EvidenceRequirementKind, gen: number): string {
  return `ev_${kind}_${crypto
    .createHash("sha256")
    .update(`${runId}|${kind}|${gen}|${Date.now()}|${Math.random()}`)
    .digest("hex")
    .slice(0, 12)}`;
}

function writeArtifactFile(params: {
  dir: string;
  fileName: string;
  content: Buffer | Uint8Array | string;
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  revision: number;
  kind: "diff" | "test" | "report";
  preview: string;
  baseDataDir?: string;
}): string {
  fs.mkdirSync(params.dir, { recursive: true });
  const filePath = path.join(params.dir, params.fileName);
  fs.writeFileSync(filePath, params.content);
  const art = recordTeamArtifact({
    taskId: params.taskId,
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    revision: params.revision,
    kind: params.kind,
    locatorPath: filePath,
    preview: params.preview,
    baseDataDir: params.baseDataDir,
  });
  return art.artifactId;
}

/**
 * Projects a canonical WorkflowMergeDecision into Chat turn outcome using
 * structured runner evidence (never assistant prose strings).
 */
export function projectDecisionToChatOutcome(params: {
  decision: WorkflowMergeDecision;
  appliedCount: number;
  cancelled?: boolean;
}): { outcome: UnifiedTurnOutcome; decisionRef: CanonicalVerificationDecisionRef } {
  const status: CanonicalVerificationDecisionRef["status"] = params.cancelled
    ? "cancelled"
    : params.decision.status;
  const decisionRef: CanonicalVerificationDecisionRef = {
    decisionId: params.decision.decisionId,
    patchFingerprint: params.decision.patchFingerprint,
    generation: params.decision.generation,
    status,
    allowMerge: !params.cancelled && params.decision.allowMerge,
    reasons: params.decision.reasons,
  };
  const outcome = evaluateCanonicalTurnOutcome({
    taskKind: "edit",
    aborted: Boolean(params.cancelled),
    effectiveAppliedCount: params.appliedCount,
    verificationFailed: status === "failed",
    blockedReason: status === "blocked" || status === "stale" ? params.decision.reasons[0] || "Blocked" : null,
    verification: {
      status:
        status === "verified"
          ? "passed"
          : status === "failed"
            ? "failed"
            : status === "cancelled"
              ? "skipped"
              : "pending",
      command: "isolated-verification-runtime",
      exitCode: status === "verified" ? 0 : status === "failed" ? 1 : null,
      ranAt: new Date().toISOString(),
      kind: "auto",
      stale: status === "stale",
      reason: params.decision.reasons[0] ?? null,
    },
    verificationDecision: decisionRef,
  });
  return { outcome, decisionRef };
}

/**
 * End-to-end production verification runtime:
 * 1. Allocates an isolated test environment (sandbox check, allowlisted env, ports, nonce).
 * 2. Verifies server readiness against exact runId/revision/nonce without touching foreign servers.
 * 3. Collects all required evidence kinds for the union of changed file classes (backend/ui/native).
 * 4. Persists SHA-256 artifacts and append-only SQLite evidence records.
 * 5. Evaluates the single canonical WorkflowMergeDecision and projects it identically to
 *    chat, board, workflow approval, and merge gate surfaces.
 */
export async function runIsolatedVerificationRuntime(
  input: IsolatedVerificationRuntimeInput
): Promise<IsolatedVerificationRuntimeResult> {
  const classes = classifyWorkflowChangeClasses(input.changedFiles);
  const policy = deriveVerificationPolicy(classes);
  const evidence: TrustedVerificationEvidence[] = [];
  const artifactIds: string[] = [];
  const artifactDir = path.join(
    input.baseDataDir ?? path.join(input.workspaceRoot, ".bitter-evidence"),
    "runtime-artifacts",
    input.runId,
    `gen-${input.generation}`
  );

  upsertTeamBoardItem({
    taskId: input.taskId,
    ownerId: input.ownerId,
    workspaceRoot: input.workspaceRoot,
    title: input.taskTitle ?? `Verification ${input.runId}`,
    assigneeAgentId: "verifier",
    baseDataDir: input.baseDataDir,
  });

  const envRes = await createIsolatedTestEnvironment({
    revision: input.patchFingerprint,
    preferredAppPort: input.preferredAppPort,
    requireSandbox: input.requireSandbox,
    sandboxAvailableOverride: input.sandboxAvailableOverride,
  });

  let manifest: TestEnvironmentManifest | null = null;
  let stopServer: (() => Promise<void> | void) | null = null;
  let setupBlockedReason: string | null = null;
  let cleanup = { killedPids: [] as number[], removedRoot: true, retainedRoot: null as string | null };

  try {
    if (!envRes.ok) {
      setupBlockedReason = envRes.reason;
    } else {
      manifest = envRes.manifest;
      if (input.startFixtureServer) {
        const srv = await input.startFixtureServer(manifest);
        stopServer = srv.stop;
        registerOwnedPid(manifest, srv.pid);
        const ready = await verifyServerReadiness({
          url: srv.healthUrl,
          expectedRunId: manifest.runId,
          expectedRevision: manifest.revision,
          expectedNonce: manifest.nonce,
          timeoutMs: 3_000,
          signal: input.signal,
        });
        if (!ready.ready) {
          setupBlockedReason = ready.reason || "Server readiness check failed.";
        }
      }

      if (!setupBlockedReason) {
        const finishedAt = new Date().toISOString();

        // 1. Unit evidence
        if (policy.required.includes("unit")) {
          const unitRes = input.runUnit ? await input.runUnit(manifest) : null;
          if (!unitRes) {
            evidence.push({
              evidenceId: makeEvidenceId(input.runId, "unit", input.generation),
              runner: "vitest",
              kind: "unit",
              status: "blocked",
              exitCode: null,
              assertionsExecuted: 0,
              assertionsSkipped: 0,
              consoleErrors: 0,
              patchFingerprint: input.patchFingerprint,
              generation: input.generation,
              runId: input.runId,
              artifactIds: [],
              finishedAt,
            });
          } else {
            const unitArtId = writeArtifactFile({
              dir: artifactDir,
              fileName: `unit-g${input.generation}.log`,
              content: unitRes.logText ?? `exitCode=${unitRes.exitCode}\nexecuted=${unitRes.assertionsExecuted}\nskipped=${unitRes.assertionsSkipped}\n`,
              taskId: input.taskId,
              ownerId: input.ownerId,
              workspaceRoot: input.workspaceRoot,
              revision: input.revision,
              kind: "test",
              preview: `unit: ${unitRes.assertionsExecuted} executed, ${unitRes.assertionsSkipped} skipped`,
              baseDataDir: input.baseDataDir,
            });
            artifactIds.push(unitArtId);
            const effectiveStatus: TrustedVerificationEvidence["status"] =
              unitRes.status ?? (unitRes.exitCode === 0 ? "passed" : "failed");
            evidence.push({
              evidenceId: makeEvidenceId(input.runId, "unit", input.generation),
              runner: unitRes.runner,
              kind: "unit",
              status: effectiveStatus,
              exitCode: unitRes.exitCode,
              assertionsExecuted: unitRes.assertionsExecuted,
              assertionsSkipped: unitRes.assertionsSkipped,
              consoleErrors: 0,
              patchFingerprint: input.patchFingerprint,
              generation: input.generation,
              runId: input.runId,
              artifactIds: [unitArtId],
              finishedAt,
            });
          }
        }

        // 2. Negative control evidence (must genuinely assert rejection behavior)
        if (policy.required.includes("negative_control")) {
          const negRes = input.runNegativeControl ? await input.runNegativeControl(manifest) : null;
          if (!negRes) {
            evidence.push({
              evidenceId: makeEvidenceId(input.runId, "negative_control", input.generation),
              runner: "vitest",
              kind: "negative_control",
              status: "blocked",
              exitCode: null,
              assertionsExecuted: 0,
              assertionsSkipped: 0,
              consoleErrors: 0,
              patchFingerprint: input.patchFingerprint,
              generation: input.generation,
              runId: input.runId,
              artifactIds: [],
              finishedAt,
            });
          } else {
            const negArtId = writeArtifactFile({
              dir: artifactDir,
              fileName: `negative-control-g${input.generation}.log`,
              content: negRes.logText ?? `rejectionProven=${negRes.rejectionProven}\n`,
              taskId: input.taskId,
              ownerId: input.ownerId,
              workspaceRoot: input.workspaceRoot,
              revision: input.revision,
              kind: "test",
              preview: `negative_control: rejectionProven=${negRes.rejectionProven}`,
              baseDataDir: input.baseDataDir,
            });
            artifactIds.push(negArtId);
            const passed =
              negRes.rejectionProven &&
              negRes.exitCode === 0 &&
              negRes.assertionsExecuted > 0 &&
              negRes.assertionsSkipped < negRes.assertionsExecuted;
            evidence.push({
              evidenceId: makeEvidenceId(input.runId, "negative_control", input.generation),
              runner: negRes.runner,
              kind: "negative_control",
              status: passed ? "passed" : "failed",
              exitCode: negRes.exitCode,
              assertionsExecuted: negRes.assertionsExecuted,
              assertionsSkipped: negRes.assertionsSkipped,
              consoleErrors: 0,
              patchFingerprint: input.patchFingerprint,
              generation: input.generation,
              runId: input.runId,
              artifactIds: [negArtId],
              finishedAt,
            });
          }
        }

        // 3. UI browser + DOM + visual evidence (only when UI class is present)
        if (policy.required.includes("browser") || policy.required.includes("dom") || policy.required.includes("visual")) {
          const uiRes = input.runBrowserUi ? await input.runBrowserUi(manifest) : null;
          if (!uiRes) {
            for (const kind of ["browser", "dom", "visual"] as const) {
              evidence.push({
                evidenceId: makeEvidenceId(input.runId, kind, input.generation),
                runner: "playwright",
                kind,
                status: "blocked",
                exitCode: null,
                assertionsExecuted: 0,
                assertionsSkipped: 0,
                consoleErrors: 0,
                patchFingerprint: input.patchFingerprint,
                generation: input.generation,
                runId: input.runId,
                artifactIds: [],
                finishedAt,
              });
            }
          } else {
            const stability = evaluateBaselineStability(uiRes.baselineSamples, 5);
            const visualCheck = buildVisualEvidenceDecision({
              baselineEnv: uiRes.baselineEnv,
              currentEnv: uiRes.currentEnv,
              beforeRgba: uiRes.beforeRgba,
              afterRgba: uiRes.afterRgba,
              width: uiRes.width,
              height: uiRes.height,
              snapshot: uiRes.snapshot,
              expectedStatuses: uiRes.expectedStatuses,
            });
            const domArtId = writeArtifactFile({
              dir: artifactDir,
              fileName: `dom-g${input.generation}.json`,
              content:
                uiRes.domReportJson ??
                JSON.stringify(
                  {
                    snapshot: uiRes.snapshot,
                    semanticOk: visualCheck.record.semanticOk,
                    violations: visualCheck.record.violations,
                    consoleErrors: uiRes.consoleErrors,
                    pageErrors: uiRes.pageErrors,
                  },
                  null,
                  2
                ),
              taskId: input.taskId,
              ownerId: input.ownerId,
              workspaceRoot: input.workspaceRoot,
              revision: input.revision,
              kind: "report",
              preview: `dom semanticOk=${visualCheck.record.semanticOk}`,
              baseDataDir: input.baseDataDir,
            });
            const shotArtId = writeArtifactFile({
              dir: artifactDir,
              fileName: `visual-g${input.generation}.bin`,
              content: uiRes.screenshotBytes ?? Buffer.from(uiRes.afterRgba),
              taskId: input.taskId,
              ownerId: input.ownerId,
              workspaceRoot: input.workspaceRoot,
              revision: input.revision,
              kind: "report",
              preview: `visual diffPct=${visualCheck.record.diffPct}% status=${visualCheck.status}`,
              baseDataDir: input.baseDataDir,
            });
            artifactIds.push(domArtId, shotArtId);

            const totalErrors = uiRes.consoleErrors + uiRes.pageErrors;
            const browserPassed =
              uiRes.exitCode === 0 &&
              totalErrors === 0 &&
              uiRes.assertionsExecuted > 0 &&
              uiRes.assertionsSkipped < uiRes.assertionsExecuted;
            const domPassed = visualCheck.record.semanticOk && totalErrors === 0;
            const visualStatus: TrustedVerificationEvidence["status"] =
              visualCheck.status === "environment_mismatch"
                ? "blocked"
                : stability.stable && visualCheck.status === "passed" && totalErrors === 0
                  ? "passed"
                  : "failed";

            evidence.push(
              {
                evidenceId: makeEvidenceId(input.runId, "browser", input.generation),
                runner: uiRes.runner,
                kind: "browser",
                status: browserPassed ? "passed" : "failed",
                exitCode: browserPassed ? 0 : Math.max(1, uiRes.exitCode),
                assertionsExecuted: uiRes.assertionsExecuted,
                assertionsSkipped: uiRes.assertionsSkipped,
                consoleErrors: totalErrors,
                patchFingerprint: input.patchFingerprint,
                generation: input.generation,
                runId: input.runId,
                artifactIds: [domArtId],
                finishedAt,
              },
              {
                evidenceId: makeEvidenceId(input.runId, "dom", input.generation),
                runner: uiRes.runner,
                kind: "dom",
                status: domPassed ? "passed" : "failed",
                exitCode: domPassed ? 0 : 1,
                assertionsExecuted: Math.max(1, uiRes.snapshot.requiredButtons.length),
                assertionsSkipped: 0,
                consoleErrors: totalErrors,
                patchFingerprint: input.patchFingerprint,
                generation: input.generation,
                runId: input.runId,
                artifactIds: [domArtId],
                finishedAt,
              },
              {
                evidenceId: makeEvidenceId(input.runId, "visual", input.generation),
                runner: uiRes.runner,
                kind: "visual",
                status: visualStatus,
                exitCode: visualStatus === "passed" ? 0 : visualStatus === "blocked" ? null : 1,
                assertionsExecuted: Math.max(1, uiRes.baselineSamples.length),
                assertionsSkipped: 0,
                consoleErrors: totalErrors,
                patchFingerprint: input.patchFingerprint,
                generation: input.generation,
                runId: input.runId,
                artifactIds: [shotArtId],
                finishedAt,
              }
            );
          }
        }

        // 4. Native build + smoke evidence (when native class is present)
        if (policy.required.includes("native_build") || policy.required.includes("native_smoke")) {
          const natRes = input.runNative ? await input.runNative(manifest) : null;
          if (!natRes || !natRes.available) {
            for (const kind of ["native_build", "native_smoke"] as const) {
              evidence.push({
                evidenceId: makeEvidenceId(input.runId, kind, input.generation),
                runner: natRes?.runner ?? "cargo",
                kind,
                status: "blocked",
                exitCode: null,
                assertionsExecuted: 0,
                assertionsSkipped: 0,
                consoleErrors: 0,
                patchFingerprint: input.patchFingerprint,
                generation: input.generation,
                runId: input.runId,
                artifactIds: [],
                finishedAt,
              });
            }
          } else {
            const natArtId = writeArtifactFile({
              dir: artifactDir,
              fileName: `native-g${input.generation}.log`,
              content: natRes.logText ?? `build=${natRes.buildExitCode} smoke=${natRes.smokeExitCode}\n`,
              taskId: input.taskId,
              ownerId: input.ownerId,
              workspaceRoot: input.workspaceRoot,
              revision: input.revision,
              kind: "test",
              preview: `native build=${natRes.buildExitCode} smoke=${natRes.smokeExitCode}`,
              baseDataDir: input.baseDataDir,
            });
            artifactIds.push(natArtId);
            evidence.push(
              {
                evidenceId: makeEvidenceId(input.runId, "native_build", input.generation),
                runner: natRes.runner,
                kind: "native_build",
                status: natRes.buildExitCode === 0 ? "passed" : "failed",
                exitCode: natRes.buildExitCode,
                assertionsExecuted: Math.max(1, natRes.assertionsExecuted),
                assertionsSkipped: natRes.assertionsSkipped,
                consoleErrors: 0,
                patchFingerprint: input.patchFingerprint,
                generation: input.generation,
                runId: input.runId,
                artifactIds: [natArtId],
                finishedAt,
              },
              {
                evidenceId: makeEvidenceId(input.runId, "native_smoke", input.generation),
                runner: natRes.runner,
                kind: "native_smoke",
                status: natRes.smokeExitCode === 0 ? "passed" : "failed",
                exitCode: natRes.smokeExitCode,
                assertionsExecuted: Math.max(1, natRes.assertionsExecuted),
                assertionsSkipped: natRes.assertionsSkipped,
                consoleErrors: 0,
                patchFingerprint: input.patchFingerprint,
                generation: input.generation,
                runId: input.runId,
                artifactIds: [natArtId],
                finishedAt,
              }
            );
          }
        }
      }
    }

    // Persist all collected evidence into SQLite durable evidence store
    for (const ev of evidence) {
      appendVerificationEvidenceRecord({
        ownerId: input.ownerId,
        workspaceId: input.workspaceId,
        runId: input.runId,
        policyVersion: CURRENT_EVIDENCE_POLICY_VERSION,
        fingerprintVersion: input.patchFingerprint.startsWith("v2:") ? 2 : 1,
        evidence: ev,
        baseDataDir: input.baseDataDir,
      });
    }

    const decision = evaluateWorkflowMergeDecision({
      runId: input.runId,
      changedFiles: input.changedFiles,
      currentPatchFingerprint: input.patchFingerprint,
      currentGeneration: input.generation,
      evidence,
      reviewSucceeded: input.reviewSucceeded && !setupBlockedReason,
      reviewIncomplete: input.reviewIncomplete,
      hasBlockingFindings: Boolean(input.hasBlockingFindings),
      reviewedPatchFingerprint: input.reviewedPatchFingerprint ?? input.patchFingerprint,
      verifiedPatchFingerprint: input.patchFingerprint,
      artifactScope: {
        ownerId: input.ownerId,
        workspaceRoot: input.workspaceRoot,
        baseDataDir: input.baseDataDir,
      },
    });

    if (setupBlockedReason && !decision.reasons.includes(setupBlockedReason)) {
      decision.reasons.unshift(setupBlockedReason);
      decision.verdict.reasons.unshift(setupBlockedReason);
      decision.allowMerge = false;
      decision.verdict.allowMerge = false;
      decision.status = "blocked";
      decision.verdict.status = "blocked";
      for (const s of Object.values(decision.verdict.surfaces)) {
        s.status = "blocked";
        s.allowMerge = false;
        s.label = "Blocked";
        if (!s.reasons.includes(setupBlockedReason)) s.reasons.unshift(setupBlockedReason);
      }
    }

    const { outcome: chatOutcome, decisionRef } = projectDecisionToChatOutcome({
      decision,
      appliedCount: input.changedFiles.length,
      cancelled: Boolean(input.signal?.aborted),
    });

    const boardUpdate = applyTeamBoardUpdate({
      taskId: input.taskId,
      ownerId: input.ownerId,
      workspaceRoot: input.workspaceRoot,
      revision: input.revision,
      attempt: input.attempt,
      verificationStatus:
        decisionRef.status === "verified"
          ? "passed"
          : decisionRef.status === "failed"
            ? "failed"
            : decisionRef.status === "cancelled"
              ? "skipped"
              : "pending",
      requestedApplyStatus: decision.allowMerge ? "awaiting_approval" : "not_ready",
      pendingDecisionId: decision.decisionId,
      patchFingerprint: decision.patchFingerprint,
      decisionStatus: decisionRef.status as TeamDecisionStatus,
      decisionReasons: decision.reasons,
      baseDataDir: input.baseDataDir,
    });

    const boardItem = boardUpdate.ok
      ? boardUpdate.item
      : upsertTeamBoardItem({
          taskId: input.taskId,
          ownerId: input.ownerId,
          workspaceRoot: input.workspaceRoot,
          title: input.taskTitle ?? input.runId,
          assigneeAgentId: "verifier",
          baseDataDir: input.baseDataDir,
        }).item;

    if (stopServer) {
      try {
        await stopServer();
      } catch {
        // ignore server shutdown error
      }
      stopServer = null;
    }
    if (manifest) {
      cleanup = cleanupTestEnvironment(manifest, {
        finalStatus: setupBlockedReason
          ? "setup_failed"
          : input.signal?.aborted
            ? "cancelled"
            : decision.status === "failed"
              ? "product_failed"
              : "passed",
        firstFailureReason: setupBlockedReason ?? decision.reasons[0] ?? null,
        retainArtifactsOnFailure: input.retainArtifactsOnFailure,
      });
      manifest = null;
    }

    return {
      decision,
      decisionRef,
      chatOutcome,
      boardItem,
      evidence,
      artifactIds,
      manifest: envRes.ok ? envRes.manifest : null,
      cleanup,
      setupBlockedReason,
    };
  } finally {
    if (stopServer) {
      try {
        await stopServer();
      } catch {
        // ignore server shutdown error
      }
    }
    if (manifest) {
      cleanupTestEnvironment(manifest, {
        finalStatus: "setup_failed",
        firstFailureReason: setupBlockedReason,
        retainArtifactsOnFailure: input.retainArtifactsOnFailure,
      });
    }
  }
}
