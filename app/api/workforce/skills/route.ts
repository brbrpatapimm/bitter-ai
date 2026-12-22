import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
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
import { buildReplayDashboardView, getPairedSkillReplay } from "@/lib/learning/skill-replay";
import {
  getWorkspaceSkillRolloutSnapshot,
  pauseOrQuarantineSkillVersion,
  promoteSkillRolloutVersion,
  recordShadowDecision,
  registerSkillRolloutVersion,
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
  const routineId = url.searchParams.get("routineId")?.trim();
  const replayRunId = url.searchParams.get("replayRunId")?.trim();
  const replayRecord = replayRunId ? getPairedSkillReplay(replayRunId) : null;
  return NextResponse.json({
    matches: matchApprovedSkillsWithReason({ ownerId: auth.userId, workspaceRoot }),
    rollout: getWorkspaceSkillRolloutSnapshot({ ownerId: auth.userId, workspaceRoot }),
    ...(routineId ? { pin: getRoutineSkillPin({ routineId, ownerId: auth.userId, workspaceRoot }) } : {}),
    ...(replayRecord && replayRecord.ownerId === auth.userId
      ? { replayDashboard: buildReplayDashboardView(replayRecord) }
      : {}),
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
    return NextResponse.json(res);
  }

  if (body.action === "approve") {
    const res = approveSkillVersion({
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
      ownerId: auth.userId,
      workspaceRoot,
      decisionSource: "user",
    });
    if (!res.ok) return NextResponse.json(res, { status: 409 });
    return NextResponse.json(res);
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
    const res = registerSkillRolloutVersion({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      version: Number(body.version ?? 1),
      parentVersion: body.parentVersion == null ? null : Number(body.parentVersion),
      contentHash: String(body.contentHash ?? "hash-v1"),
      status: String(body.status ?? "candidate") as SkillRolloutStatus,
      allowedTools: Array.isArray(body.allowedTools) ? body.allowedTools.map(String) : ["read_file"],
      permissionWidened: Boolean(body.permissionWidened),
      evidence: (body.evidence ?? {}) as Omit<SkillRolloutEvidence, "modelWeightsAdapted">,
      optInWorkspace: Boolean(body.optInWorkspace),
    });
    return NextResponse.json({ ok: true, ...res }, { status: 201 });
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
    const res = promoteSkillRolloutVersion({
      ownerId: auth.userId,
      workspaceRoot,
      skillId: String(body.skillId ?? ""),
      targetVersion: Number(body.targetVersion ?? 1),
      expectedActiveVersion: body.expectedActiveVersion == null ? null : Number(body.expectedActiveVersion),
      expectedRevision: Number(body.expectedRevision ?? 1),
      decisionSource: "user",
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
