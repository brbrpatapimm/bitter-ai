import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  cancelTeachRecording,
  finishAndSaveTeachDraft,
  getTeachRecordingStatus,
  listTeachDrafts,
  notifyTeachWorkspaceSwitch,
  pauseTeachRecording,
  recordTeachToolEvent,
  resumeTeachRecording,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";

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
  const blocked = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blocked) return blocked;
  return NextResponse.json({
    status: getTeachRecordingStatus(auth.userId),
    drafts: listTeachDrafts({ ownerId: auth.userId, workspaceRoot }),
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

  if (body.action === "start") {
    if (!workspaceRoot) return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
    const blockedStart = rejectSensitiveWorkspaceRoot(workspaceRoot);
    if (blockedStart) return blockedStart;
    return NextResponse.json(
      {
        ok: true,
        session: startTeachRecording({
          ownerId: auth.userId,
          workspaceRoot,
          extraSecrets: Array.isArray(body.extraSecrets) ? body.extraSecrets.map(String) : undefined,
        }),
      },
      { status: 201 }
    );
  }
  if (body.action === "pause") {
    return NextResponse.json({ ok: pauseTeachRecording(auth.userId) });
  }
  if (body.action === "resume") {
    return NextResponse.json({ ok: resumeTeachRecording(auth.userId) });
  }
  if (body.action === "cancel") {
    return NextResponse.json({ ok: true, cancelled: cancelTeachRecording(auth.userId) });
  }
  if (body.action === "switch_workspace") {
    return NextResponse.json({
      ok: true,
      ...notifyTeachWorkspaceSwitch({ ownerId: auth.userId, nextWorkspaceRoot: workspaceRoot }),
    });
  }
  if (body.action === "record_event") {
    const res = recordTeachToolEvent({
      ownerId: auth.userId,
      workspaceRoot,
      tool: String(body.tool ?? ""),
      title: typeof body.title === "string" ? body.title : undefined,
      args: (body.args && typeof body.args === "object" ? body.args : {}) as Record<string, unknown>,
      outputPreview: typeof body.outputPreview === "string" ? body.outputPreview : undefined,
      passCondition: typeof body.passCondition === "string" ? body.passCondition : undefined,
      requiresApproval: Boolean(body.requiresApproval),
    });
    return NextResponse.json({ ok: true, ...res });
  }
  if (body.action === "finish") {
    const res = finishAndSaveTeachDraft({
      ownerId: auth.userId,
      title: String(body.title ?? "Recorded workflow"),
      orderedStepIds: Array.isArray(body.orderedStepIds) ? body.orderedStepIds.map(String) : undefined,
    });
    if (!res.ok) return NextResponse.json(res, { status: 400 });
    return NextResponse.json(res, { status: 201 });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
