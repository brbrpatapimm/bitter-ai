import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  acceptTaskHandoff,
  assertTaskWriteOwnership,
  createTaskAssignment,
  expirePendingHandoffs,
  getTaskAssignment,
  offerTaskHandoff,
  stopTaskAndCancelHandoffs,
  type HandoffArtifactLink,
} from "@/lib/workforce/task-handoff";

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
  const taskId = url.searchParams.get("taskId")?.trim() || "";
  if (!workspaceRoot || !taskId) {
    return NextResponse.json({ error: "workspaceRoot and taskId are required" }, { status: 400 });
  }
  const blockedGet = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedGet) return blockedGet;
  const assignment = getTaskAssignment({ taskId, ownerId: auth.userId, workspaceRoot });
  if (!assignment) return NextResponse.json({ error: "Task not found" }, { status: 404 });
  return NextResponse.json({ assignment });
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

  if (body.action === "create") {
    const res = createTaskAssignment({
      taskId: String(body.taskId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      assigneeAgentId: String(body.assigneeAgentId ?? "reader"),
      dependsOn: Array.isArray(body.dependsOn) ? body.dependsOn.map(String) : [],
    });
    if (!res.ok) return NextResponse.json(res, { status: 409 });
    return NextResponse.json(res, { status: 201 });
  }

  if (body.action === "offer") {
    const res = offerTaskHandoff({
      taskId: String(body.taskId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      fromAgentId: String(body.fromAgentId ?? ""),
      toAgentId: String(body.toAgentId ?? ""),
      goal: String(body.goal ?? ""),
      acceptanceCriteria: String(body.acceptanceCriteria ?? ""),
      artifactLinks: Array.isArray(body.artifactLinks)
        ? (body.artifactLinks as HandoffArtifactLink[])
        : [],
      ttlMs: typeof body.ttlMs === "number" ? body.ttlMs : undefined,
    });
    if (!res.ok) return NextResponse.json(res, { status: 409 });
    return NextResponse.json(res, { status: 201 });
  }

  if (body.action === "accept") {
    const res = acceptTaskHandoff({
      offerId: String(body.offerId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      acceptingAgentId: String(body.acceptingAgentId ?? ""),
      expectedRevision: Number(body.expectedRevision ?? 1),
    });
    if (!res.ok) return NextResponse.json(res, { status: res.status });
    return NextResponse.json(res);
  }

  if (body.action === "assert_write") {
    const res = assertTaskWriteOwnership({
      taskId: String(body.taskId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      agentId: String(body.agentId ?? ""),
      expectedGeneration: Number(body.expectedGeneration ?? 1),
    });
    if (!res.ok) return NextResponse.json(res, { status: 409 });
    return NextResponse.json(res);
  }

  if (body.action === "expire") {
    const res = expirePendingHandoffs({
      ownerId: auth.userId,
      workspaceRoot,
      nowMs: typeof body.nowMs === "number" ? body.nowMs : Date.now(),
    });
    return NextResponse.json({ ok: true, ...res });
  }

  if (body.action === "stop") {
    const res = stopTaskAndCancelHandoffs({
      taskId: String(body.taskId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
    });
    return NextResponse.json({ ok: true, ...res });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
