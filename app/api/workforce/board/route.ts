import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  applyTeamBoardUpdate,
  getTeamBoardSnapshot,
  inspectTeamArtifact,
  recordTeamArtifact,
  upsertTeamBoardItem,
  type TeamApplyStatus,
  type TeamChildOutcome,
  type TeamDecisionStatus,
  type TeamExecutionStage,
  type TeamVerificationStatus,
} from "@/lib/workforce/team-board";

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
  if (!workspaceRoot) {
    return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  }
  const blockedGet = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedGet) return blockedGet;
  const artifactId = url.searchParams.get("artifactId")?.trim();
  if (artifactId) {
    const res = inspectTeamArtifact({ artifactId, ownerId: auth.userId, workspaceRoot });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 });
    return NextResponse.json(res);
  }
  const rawCursor = url.searchParams.get("cursor");
  const parsedCursor = rawCursor !== null ? Number(rawCursor) : undefined;
  const cursorUpdatedAt =
    parsedCursor !== undefined && Number.isFinite(parsedCursor) && parsedCursor >= 0
      ? parsedCursor
      : undefined;
  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit !== null ? Number(rawLimit) : undefined;
  const limit =
    parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(200, Math.floor(parsedLimit))
      : undefined;
  const snap = getTeamBoardSnapshot({
    ownerId: auth.userId,
    workspaceRoot,
    filterAgentId: url.searchParams.get("agentId")?.trim() || undefined,
    filterStage: (url.searchParams.get("stage")?.trim() || undefined) as TeamExecutionStage | undefined,
    cursorUpdatedAt,
    limit,
  });
  return NextResponse.json(snap);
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
  if (!workspaceRoot) {
    return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  }
  const blockedPost = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedPost) return blockedPost;

  if (body.action === "upsert_task") {
    const res = upsertTeamBoardItem({
      taskId: String(body.taskId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      title: String(body.title ?? "Team task"),
      assigneeAgentId: String(body.assigneeAgentId ?? "lead"),
      threadId: typeof body.threadId === "string" ? body.threadId : null,
    });
    return NextResponse.json({ ok: true, ...res }, { status: 201 });
  }

  if (body.action === "record_artifact") {
    const rawRev = Number(body.revision ?? 1);
    const revision = Number.isFinite(rawRev) && rawRev >= 1 ? Math.floor(rawRev) : 1;
    const artifact = recordTeamArtifact({
      taskId: String(body.taskId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      revision,
      kind: String(body.kind ?? "report") as "diff" | "test" | "report",
      baselineSha: typeof body.baselineSha === "string" ? body.baselineSha : null,
      targetSha: typeof body.targetSha === "string" ? body.targetSha : null,
      locatorPath: typeof body.locatorPath === "string" ? body.locatorPath : null,
      command: typeof body.command === "string" ? body.command : null,
      exitCode: typeof body.exitCode === "number" ? body.exitCode : null,
      passedCount: typeof body.passedCount === "number" ? body.passedCount : null,
      failedCount: typeof body.failedCount === "number" ? body.failedCount : null,
      skippedCount: typeof body.skippedCount === "number" ? body.skippedCount : null,
      skippedReason: typeof body.skippedReason === "string" ? body.skippedReason : null,
      durationMs: typeof body.durationMs === "number" ? body.durationMs : null,
      preview: String(body.preview ?? ""),
    });
    return NextResponse.json({ ok: true, artifact }, { status: 201 });
  }

  if (body.action === "update_task") {
    const rawRev = Number(body.revision ?? 1);
    const rawAttempt = Number(body.attempt ?? 1);
    const res = applyTeamBoardUpdate({
      taskId: String(body.taskId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      revision: Number.isFinite(rawRev) && rawRev >= 1 ? Math.floor(rawRev) : 1,
      attempt: Number.isFinite(rawAttempt) && rawAttempt >= 1 ? Math.floor(rawAttempt) : 1,
      childOutcomes: Array.isArray(body.childOutcomes)
        ? (body.childOutcomes as TeamChildOutcome[])
        : undefined,
      verificationStatus: typeof body.verificationStatus === "string"
        ? (body.verificationStatus as TeamVerificationStatus)
        : undefined,
      requestedApplyStatus: typeof body.requestedApplyStatus === "string"
        ? (body.requestedApplyStatus as TeamApplyStatus)
        : undefined,
      pendingDecisionId:
        typeof body.pendingDecisionId === "string" ? body.pendingDecisionId : undefined,
      patchFingerprint:
        typeof body.patchFingerprint === "string" ? body.patchFingerprint : undefined,
      decisionStatus:
        typeof body.decisionStatus === "string"
          ? (body.decisionStatus as TeamDecisionStatus)
          : undefined,
      decisionReasons: Array.isArray(body.decisionReasons)
        ? body.decisionReasons.map(String)
        : undefined,
    });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 });
    return NextResponse.json(res);
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
