import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  attachUiWindowWithoutInterruptingLiveJobs,
  claimNextResidentJobs,
  claimResidentDispatcherLease,
  completeResidentJobWithAck,
  enqueueResidentJob,
  fullExitResidentWorker,
  getResidentWorkerConfig,
  listResidentQueueAndHistory,
  setWindowClosedToTray,
  updateResidentWorkerConfig,
} from "@/lib/workforce/resident-worker";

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
  return NextResponse.json({
    config: getResidentWorkerConfig({ ownerId: auth.userId, workspaceRoot }),
    ...listResidentQueueAndHistory({ ownerId: auth.userId, workspaceRoot }),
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

  if (body.action === "update_config") {
    return NextResponse.json({
      ok: true,
      ...updateResidentWorkerConfig({
        ownerId: auth.userId,
        workspaceRoot,
        patch: {
          ...(typeof body.trayResidentEnabled === "boolean"
            ? { trayResidentEnabled: body.trayResidentEnabled }
            : {}),
          ...(typeof body.trayAvailable === "boolean" ? { trayAvailable: body.trayAvailable } : {}),
          ...(typeof body.paused === "boolean" ? { paused: body.paused } : {}),
          ...(typeof body.maxConcurrency === "number" ? { maxConcurrency: body.maxConcurrency } : {}),
        },
      }),
    });
  }
  if (body.action === "claim_lease") {
    return NextResponse.json({
      ok: true,
      ...claimResidentDispatcherLease({
        ownerId: auth.userId,
        workspaceRoot,
        workerId: String(body.workerId ?? "worker-1"),
      }),
    });
  }
  if (body.action === "close_to_tray") {
    return NextResponse.json({
      ok: true,
      ...setWindowClosedToTray({ ownerId: auth.userId, workspaceRoot }),
    });
  }
  if (body.action === "attach_ui") {
    return NextResponse.json({
      ok: true,
      ...attachUiWindowWithoutInterruptingLiveJobs({ ownerId: auth.userId, workspaceRoot }),
    });
  }
  if (body.action === "enqueue") {
    const job = enqueueResidentJob({
      ownerId: auth.userId,
      workspaceRoot,
      title: String(body.title ?? "Background job"),
      effectKey: typeof body.effectKey === "string" ? body.effectKey : undefined,
    });
    return NextResponse.json({ ok: true, job }, { status: 201 });
  }
  if (body.action === "claim_jobs") {
    return NextResponse.json(
      claimNextResidentJobs({
        ownerId: auth.userId,
        workspaceRoot,
        workerId: String(body.workerId ?? "worker-1"),
        expectedGeneration: Number(body.generation ?? 1),
      })
    );
  }
  if (body.action === "complete_job") {
    return NextResponse.json({
      ok: completeResidentJobWithAck({
        jobId: String(body.jobId ?? ""),
        ownerId: auth.userId,
        workspaceRoot,
        workerId: String(body.workerId ?? "worker-1"),
        expectedGeneration: Number(body.generation ?? 1),
        summary: String(body.summary ?? "Completed"),
      }),
    });
  }
  if (body.action === "full_exit") {
    return NextResponse.json({
      ok: true,
      ...fullExitResidentWorker({
        ownerId: auth.userId,
        workspaceRoot,
        workerId: String(body.workerId ?? "worker-1"),
      }),
    });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
