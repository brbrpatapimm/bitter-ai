import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  applyRefactorGroupUndo,
  listRefactorGroupsForWorkspace,
  previewRefactorGroupUndo,
  recordRefactorGroupCheckpoint,
  type RefactorGroupFileSpec,
} from "@/lib/checkpoints/review-undo";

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
  const groupId = url.searchParams.get("groupId")?.trim() || "";
  const taskId = url.searchParams.get("taskId")?.trim() || null;
  if (!workspaceRoot) {
    return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  }
  const blockedGet = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedGet) return blockedGet;
  if (!groupId) {
    const listing = listRefactorGroupsForWorkspace({
      ownerId: auth.userId,
      workspaceRoot,
      taskId,
    });
    return NextResponse.json({ workspaceRoot, ...listing });
  }
  const preview = previewRefactorGroupUndo({ ownerId: auth.userId, workspaceRoot, groupId });
  if (!preview) return NextResponse.json({ error: "Refactor group not found" }, { status: 404 });
  return NextResponse.json({ preview });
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
  const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
  if (!workspaceRoot || !groupId) {
    return NextResponse.json({ error: "workspaceRoot and groupId are required" }, { status: 400 });
  }
  const blockedPost = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedPost) return blockedPost;

  if (body.action === "record") {
    const res = recordRefactorGroupCheckpoint({
      ownerId: auth.userId,
      workspaceRoot,
      groupId,
      taskId: String(body.taskId ?? groupId),
      files: Array.isArray(body.files) ? (body.files as RefactorGroupFileSpec[]) : [],
      protectingTests: Array.isArray(body.protectingTests) ? body.protectingTests.map(String) : [],
    });
    return NextResponse.json(res, { status: 201 });
  }

  if (body.action === "apply_undo") {
    const res = applyRefactorGroupUndo({
      ownerId: auth.userId,
      workspaceRoot,
      groupId,
      previewFingerprint: String(body.previewFingerprint ?? ""),
      receiptKey: String(body.receiptKey ?? ""),
      expectedGroupVersion:
        typeof body.expectedGroupVersion === "number" ? body.expectedGroupVersion : undefined,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : res.status });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
