import path from "node:path";
import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import { computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import { getTeachDraft } from "@/lib/workforce/teach-recorder";
import {
  approveSkillVersion,
  createSkillVersionFromDraft,
  diffSkillVersions,
  getRoutineSkillPin,
  getSkillVersion,
  matchApprovedSkillsWithReason,
  pinRoutineToSkillVersion,
  replaySkillVersionOffline,
  revokeSkillVersion,
  type SkillReplayFixture,
} from "@/lib/workforce/versioned-skills";
import {
  buildReplayDashboardView,
  getPairedSkillReplay,
  listPairedSkillReplays,
  wipePairedSkillReplaysForScope,
  type PinnedReplayRegistry,
} from "@/lib/learning/skill-replay";
import {
  computeVersionedSkillContentHash,
  executeServerPairedSkillReplay,
  listServerReplayRegistries,
  registerServerReplayRegistry,
} from "@/lib/learning/skill-replay-server";
import {
  getSkillHeldoutEvaluation,
  listSkillHeldoutEvaluations,
  runSkillVersionHeldoutEvaluation,
  wipeSkillHeldoutEvaluationsForScope,
} from "@/lib/learning/heldout-service";
import { getSkillHealthStatus, recordSkillInvocationOutcome } from "@/lib/learning/skill-health";
import { getLearningPolicy } from "@/lib/learning/lesson-candidates";
import {
  getWorkspaceSkillRolloutSnapshot,
  pauseOrQuarantineSkillVersion,
  promoteSkillRolloutVersion,
  recordShadowDecision,
  registerSkillRolloutVersion,
  setWorkspaceSkillRolloutOptIn,
  wipeSkillRolloutAndLearningScope,
  type SkillRolloutEvidence,
  type SkillRolloutStatus,
} from "@/lib/learning/skill-rollout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const url = new URL(request.url);
  const workspaceRoot = url.searchParams.get("workspaceRoot")?.trim() || "";
  if (!workspaceRoot) return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  const blocked = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blocked) return blocked;
  const routineId = url.searchParams.get("routineId")?.trim();
  const replayRunId = url.searchParams.get("replayRunId")?.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(workspaceRoot));
  const replayRecord = replayRunId ? getPairedSkillReplay(replayRunId) : null;
  const scopedReplayRecord =
    replayRecord && replayRecord.ownerId === auth.userId && replayRecord.workspaceKey === workspaceKey
      ? replayRecord
      : null;
  const replayRuns = listPairedSkillReplays({
    ownerId: auth.userId,
    workspaceRoot,
    skillId: url.searchParams.get("skillId")?.trim() || undefined,
    limit: 12,
  }).map(buildReplayDashboardView);
  const heldoutEvalId = url.searchParams.get("heldoutEvalId")?.trim();
  const heldoutRecord = heldoutEvalId ? getSkillHeldoutEvaluation(heldoutEvalId) : null;
  const scopedHeldoutRecord =
    heldoutRecord &&
    heldoutRecord.ownerId === auth.userId &&
    heldoutRecord.workspaceKey === workspaceKey
      ? heldoutRecord
      : null;
  const heldoutRuns = listSkillHeldoutEvaluations({
    ownerId: auth.userId,
    workspaceRoot,
    skillId: url.searchParams.get("skillId")?.trim() || undefined,
    limit: 12,
  });
  return NextResponse.json({
    matches: matchApprovedSkillsWithReason({ ownerId: auth.userId, workspaceRoot }),
    rollout: getWorkspaceSkillRolloutSnapshot({ ownerId: auth.userId, workspaceRoot }),
    replayRuns,
    heldoutRuns,
    registries: listServerReplayRegistries(),
    ...(routineId ? { pin: getRoutineSkillPin({ routineId, ownerId: auth.userId, workspaceRoot }) } : {}),
    ...(scopedReplayRecord
      ? { replayDashboard: buildReplayDashboardView(scopedReplayRecord) }
      : {}),
    ...(scopedHeldoutRecord ? { heldoutEvaluation: scopedHeldoutRecord } : {}),
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const workspaceRoot = typeof body.workspaceRoot === "string" ? body.workspaceRoot.trim() : "";
  if (!workspaceRoot) return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  const blocked = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blocked) return blocked;

  if (body.action === "create_from_draft") {
    const draft = getTeachDraft({
      lessonId: String(body.lessonId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
    });
    if (!draft) return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    const skill = createSkillVersionFromDraft({
      skillId: typeof body.skillId === "string" ? body.skillId : undefined,
      draft,
      workspaceRoot,
      extraTools: Array.isArray(body.extraTools) ? body.extraTools.map(String) : undefined,
    });
    return NextResponse.json({ ok: true, skill }, { status: 201 });
  }

  if (body.action === "replay") {
    const res = replaySkillVersionOffline({
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
      ownerId: auth.userId,
      workspaceRoot,
      fixtures: Array.isArray(body.fixtures) ? (body.fixtures as SkillReplayFixture[]) : [],
    });
    if (!res.ok) return NextResponse.json(res, { status: 404 });
    return NextResponse.json({ ...res, mode: "simulated", promotionEligible: false });
  }

  if (body.action === "register_replay_registry") {
    const reg = body.registry as PinnedReplayRegistry | undefined;
    if (!reg || typeof reg !== "object") {
      return NextResponse.json({ error: "registry payload is required" }, { status: 400 });
    }
    const res = registerServerReplayRegistry({ registry: reg });
    if (!res.ok) return NextResponse.json(res, { status: 400 });
    return NextResponse.json(res, { status: 201 });
  }

  if (body.action === "paired_replay" || body.action === "paired_replay_resume") {
    const res = executeServerPairedSkillReplay({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      baselineVersion: Number(body.baselineVersion ?? 1),
      candidateVersion: Number(body.candidateVersion ?? 2),
      registryId: typeof body.registryId === "string" && body.registryId.trim() ? body.registryId.trim() : undefined,
      runId:
        body.action === "paired_replay_resume" && typeof body.runId === "string" && body.runId.trim()
          ? body.runId.trim()
          : undefined,
      allowedTools: Array.isArray(body.allowedTools) ? body.allowedTools.map(String) : undefined,
      budgetUsd: typeof body.budgetUsd === "number" ? body.budgetUsd : undefined,
      seed: typeof body.seed === "number" ? body.seed : undefined,
      autoMemoryEnabled:
        typeof body.autoMemoryEnabled === "boolean" ? body.autoMemoryEnabled : undefined,
      interruptAfterSide: body.interruptAfterSide === "baseline" ? "baseline" : undefined,
    });
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, setupFailure: res.setupFailure, error: res.error },
        { status: res.status }
      );
    }
    return NextResponse.json(res, { status: 200 });
  }

  if (body.action === "replay_wipe") {
    const deletedReplays = wipePairedSkillReplaysForScope({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: typeof body.skillId === "string" && body.skillId.trim() ? body.skillId.trim() : undefined,
    });
    const deletedHeldout = wipeSkillHeldoutEvaluationsForScope({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: typeof body.skillId === "string" && body.skillId.trim() ? body.skillId.trim() : undefined,
    });
    return NextResponse.json({ ok: true, deleted: deletedReplays, deletedHeldout });
  }

  if (body.action === "record_outcome") {
    const outcomeRaw = String(body.outcome ?? "success");
    const outcome: "success" | "failure" | "user_correction" =
      outcomeRaw === "failure"
        ? "failure"
        : outcomeRaw === "user_correction"
          ? "user_correction"
          : "success";
    const result = recordSkillInvocationOutcome({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
      outcome,
      errorMessage: typeof body.errorMessage === "string" ? body.errorMessage : undefined,
      eventKey: typeof body.eventKey === "string" ? body.eventKey : undefined,
    });
    return NextResponse.json({ ok: true, ...result });
  }

  if (body.action === "health_status") {
    const items = getSkillHealthStatus({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: typeof body.skillId === "string" && body.skillId.trim() ? body.skillId.trim() : undefined,
    });
    return NextResponse.json({ ok: true, items });
  }

  if (body.action === "heldout_eval" || body.action === "heldout_resume") {
    const res = runSkillVersionHeldoutEvaluation({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      baselineVersion: Number(body.baselineVersion ?? 1),
      candidateVersion: Number(body.candidateVersion ?? 2),
      evalId:
        body.action === "heldout_resume" && typeof body.evalId === "string" && body.evalId.trim()
          ? body.evalId.trim()
          : undefined,
      interruptAfterCases:
        typeof body.interruptAfterCases === "number" ? body.interruptAfterCases : undefined,
      autoMemoryEnabled:
        typeof body.autoMemoryEnabled === "boolean" ? body.autoMemoryEnabled : undefined,
    });
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, eligibleForPromotion: false, reasons: res.reasons },
        { status: res.status }
      );
    }
    return NextResponse.json(res, { status: 200 });
  }

  if (body.action === "approve") {
    const skillId = String(body.skillId ?? "");
    const version = Number(body.version ?? 1);
    const skill = getSkillVersion({ skillId, version, ownerId: auth.userId, workspaceRoot });
    if (!skill) return NextResponse.json({ ok: false, error: "Skill version not found." }, { status: 404 });
    const rolloutSnap = getWorkspaceSkillRolloutSnapshot({ ownerId: auth.userId, workspaceRoot });
    const managedByRollout = rolloutSnap.authorities.some((a) => a.skillId === skillId);
    if (
      (managedByRollout || body.evidence !== undefined || body.promoteToRollout === true) &&
      skill.evaluationReport?.mode === "simulated" &&
      !body.replayRunId
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Simulated-only replay cannot promote a rollout-managed skill; run server paired replay and holdout evaluation.",
        },
        { status: 409 }
      );
    }
    const res = approveSkillVersion({
      skillId,
      version,
      ownerId: auth.userId,
      workspaceRoot,
      decisionSource: "user",
    });
    if (!res.ok) return NextResponse.json(res, { status: 409 });
    return NextResponse.json({ ...res, rolloutPromoted: false });
  }

  if (body.action === "pin_routine") {
    const res = pinRoutineToSkillVersion({
      routineId: String(body.routineId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
    });
    if (!res.ok) return NextResponse.json(res, { status: 409 });
    return NextResponse.json(res);
  }

  if (body.action === "revoke") {
    const res = revokeSkillVersion({
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
      ownerId: auth.userId,
      workspaceRoot,
      reason: String(body.reason ?? "Faulty version"),
    });
    if (!res.ok) return NextResponse.json(res, { status: 404 });
    return NextResponse.json(res);
  }

  if (body.action === "diff") {
    const v1 = getSkillVersion({
      skillId: String(body.skillId ?? ""),
      version: Number(body.v1 ?? 1),
      ownerId: auth.userId,
      workspaceRoot,
    });
    const v2 = getSkillVersion({
      skillId: String(body.skillId ?? ""),
      version: Number(body.v2 ?? 2),
      ownerId: auth.userId,
      workspaceRoot,
    });
    if (!v1 || !v2) return NextResponse.json({ error: "Versions not found" }, { status: 404 });
    return NextResponse.json({ ok: true, diff: diffSkillVersions(v1, v2) });
  }

  if (body.action === "rollout_register") {
    const skillId = String(body.skillId ?? "");
    const version = Number(body.version ?? 1);
    const storedSkill = getSkillVersion({ skillId, version, ownerId: auth.userId, workspaceRoot });
    const authoritativeHash = storedSkill
      ? computeVersionedSkillContentHash(storedSkill)
      : String(body.contentHash ?? "hash-v1");
    const status = String(body.status ?? "candidate") as SkillRolloutStatus;
    // Candidate registration NEVER trusts client-forged isolated_replay/holdoutVerified claims
    // and NEVER silently turns workspace opt-in ON (opt-in defaults to OFF!).
    const sanitizedEvidence: Omit<SkillRolloutEvidence, "modelWeightsAdapted"> = {
      replayMode: "simulated",
      replayRunId: null,
      heldoutEvalId: null,
      holdoutVerified: false,
      holdoutComparable: false,
      holdoutWinDelta: 0,
      requiredControlsPassed: false,
      policyViolations: 0,
      sampleSize: 0,
      worsenedCases: 0,
      comparisonSummary:
        status === "active" ? "Initial active baseline version" : "Awaiting server replay & holdout",
    };
    const res = registerSkillRolloutVersion({
      ownerId: auth.userId,
      workspaceRoot,
      skillId,
      version,
      parentVersion: body.parentVersion == null ? null : Number(body.parentVersion),
      contentHash: authoritativeHash,
      status,
      allowedTools: storedSkill
        ? storedSkill.requiredTools
        : Array.isArray(body.allowedTools)
          ? body.allowedTools.map(String)
          : ["read_file"],
      permissionWidened: Boolean(body.permissionWidened),
      evidence: sanitizedEvidence,
      optInWorkspace: false,
    });
    return NextResponse.json({ ok: true, ...res }, { status: 201 });
  }

  if (body.action === "rollout_opt_in") {
    const authority = setWorkspaceSkillRolloutOptIn({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      optInWorkspace: Boolean(body.optInWorkspace),
    });
    return NextResponse.json({ ok: true, authority });
  }

  if (body.action === "rollout_wipe") {
    const wiped = wipeSkillRolloutAndLearningScope({
      ownerId: auth.userId,
      workspaceRoot,
    });
    return NextResponse.json({ ok: true, ...wiped });
  }

  if (body.action === "rollout_shadow") {
    const res = recordShadowDecision({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
      prompt: String(body.prompt ?? ""),
      candidateMatched: Boolean(body.candidateMatched),
      stableMatched: Boolean(body.stableMatched),
      regressed: Boolean(body.regressed),
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 404 });
  }

  if (body.action === "rollout_promote") {
    const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(workspaceRoot));
    const learningPolicy = getLearningPolicy({ ownerId: auth.userId, workspaceScope: workspaceKey });
    const res = promoteSkillRolloutVersion({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      targetVersion: Number(body.targetVersion ?? 1),
      expectedActiveVersion: body.expectedActiveVersion == null ? null : Number(body.expectedActiveVersion),
      expectedRevision: Number(body.expectedRevision ?? 1),
      decisionSource: "user",
      replayRunId: typeof body.replayRunId === "string" ? body.replayRunId : null,
      heldoutEvalId: typeof body.heldoutEvalId === "string" ? body.heldoutEvalId : null,
      requireServerEvidence: true,
      autoMemoryEnabled:
        typeof body.autoMemoryEnabled === "boolean"
          ? body.autoMemoryEnabled && learningPolicy.autoMemoryEnabled
          : learningPolicy.autoMemoryEnabled,
      approvePolicyChange: Boolean(body.approvePolicyChange),
      reason: typeof body.reason === "string" ? body.reason : undefined,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 409 });
  }

  if (body.action === "rollout_pause" || body.action === "rollout_revert") {
    const res = pauseOrQuarantineSkillVersion({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
      quarantine: Boolean(body.quarantine),
      revertToPrevious: body.action === "rollout_revert" || Boolean(body.revertToPrevious),
      reason: String(body.reason ?? "Paused by user"),
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 404 });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
