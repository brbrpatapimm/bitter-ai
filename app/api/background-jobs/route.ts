import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  deleteBackgroundJob,
  discardBackgroundJobWorktree,
  enqueueBackgroundJob,
  getBackgroundResourceSnapshot,
  listBackgroundJobs,
  markAllBackgroundJobsRead,
  mergeBackgroundJobWorktree,
  stopBackgroundJob,
} from "@/lib/background-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  return NextResponse.json({
    jobs: listBackgroundJobs(),
    resourceSnapshot: getBackgroundResourceSnapshot(),
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  if (body.action === "launch") {
    const prompt = String(body.prompt ?? "").trim();
    if (!prompt) {
      return NextResponse.json({ error: "Prompt is required" }, { status: 400 });
    }
    if (prompt.length > 16_000) {
      return NextResponse.json({ error: "Prompt exceeds maximum length (16,000 chars)" }, { status: 400 });
    }
    const job = enqueueBackgroundJob({
      workspaceId: String(body.workspaceId ?? "default"),
      workspaceName: String(body.workspaceName ?? "Workspace"),
      prompt,
      localCwd: typeof body.localCwd === "string" ? body.localCwd : null,
      modelPreset: typeof body.modelPreset === "string" ? body.modelPreset : "balanced",
      useWorktree: body.useWorktree !== false,
      conversationId: typeof body.conversationId === "string" ? body.conversationId : null,
    });
    return NextResponse.json({ job, jobs: listBackgroundJobs() });
  }

  if (body.action === "stop") {
    const id = String(body.id ?? "");
    const job = stopBackgroundJob(id);
    return NextResponse.json({ job, jobs: listBackgroundJobs() });
  }

  if (body.action === "delete") {
    const id = String(body.id ?? "");
    await deleteBackgroundJob(id);
    return NextResponse.json({
    jobs: listBackgroundJobs(),
    resourceSnapshot: getBackgroundResourceSnapshot(),
  });
  }

  if (body.action === "mark_read") {
    markAllBackgroundJobsRead();
    return NextResponse.json({
    jobs: listBackgroundJobs(),
    resourceSnapshot: getBackgroundResourceSnapshot(),
  });
  }

  if (body.action === "merge") {
    const id = String(body.id ?? "");
    const res = await mergeBackgroundJobWorktree(id);
    return NextResponse.json({ ...res, jobs: listBackgroundJobs() }, { status: res.ok ? 200 : 409 });
  }

  if (body.action === "discard") {
    const id = String(body.id ?? "");
    const res = await discardBackgroundJobWorktree(id);
    return NextResponse.json({ ...res, jobs: listBackgroundJobs() });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
