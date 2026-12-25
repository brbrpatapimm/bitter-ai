import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  attachUiWindowWithoutInterruptingLiveJobs,
  claimNextResidentJobs,
  claimResidentDispatcherLease,
  completeResidentJobWithAck,
  enqueueResidentJob,
  fullExitResidentWorker,
  getResidentWorkerConfig,
  listResidentQueueAndHistory,
  recordResidentEffectIntent,
  setWindowClosedToTray,
  updateResidentWorkerConfig,
} from "@/lib/workforce/resident-worker";
import {
  acquireNativeInstanceLock,
  evaluateWindowCloseTransition,
  executeNativeFullExit,
  reconcileNativeResume,
  releaseNativeInstanceLock,
  restoreFromResidentTray,
} from "@/lib/workforce/native-resident-lifecycle";
import { computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import path from "node:path";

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
  const blockedGet = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedGet) return blockedGet;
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
  const blockedPost = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedPost) return blockedPost;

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
  if (body.action === "acquire_instance") {
    return NextResponse.json({
      ok: true,
      ...acquireNativeInstanceLock({
        instanceId: String(body.instanceId ?? "inst-1"),
        ownerId: auth.userId,
        workspaceRoot,
        pid: typeof body.pid === "number" ? body.pid : process.pid,
      }),
    });
  }
  if (body.action === "release_instance") {
    return NextResponse.json({
      ok: true,
      released: releaseNativeInstanceLock({ instanceId: String(body.instanceId ?? "inst-1") }),
    });
  }
  if (body.action === "native_close") {
    return NextResponse.json({
      ok: true,
      ...evaluateWindowCloseTransition({
        ownerId: auth.userId,
        workspaceRoot,
        restorePathVerified: body.restorePathVerified !== false,
      }),
    });
  }
  if (body.action === "native_restore") {
    return NextResponse.json({
      ok: true,
      ...restoreFromResidentTray({ ownerId: auth.userId, workspaceRoot }),
    });
  }
  if (body.action === "record_effect_intent") {
    return NextResponse.json({
      ok: recordResidentEffectIntent({
        jobId: String(body.jobId ?? ""),
        workerId: String(body.workerId ?? "worker-1"),
        expectedGeneration: Number(body.generation ?? 1),
      }),
    });
  }
  if (body.action === "native_resume_check") {
    const receiptMap = (body.receiptStates as Record<string, "effect_proven" | "ambiguous" | "not_executed"> | undefined) ?? {};
    const expectedScopeKey =
      typeof body.expectedScopeKey === "string"
        ? body.expectedScopeKey
        : computeCanonicalWorkspaceKey(path.resolve(workspaceRoot));
    return NextResponse.json({
      ok: true,
      ...reconcileNativeResume({
        ownerId: auth.userId,
        workspaceRoot,
        expectedScopeKey,
        loggedIn: body.loggedIn !== false,
        stopRequested: body.stopRequested === true,
        ttlValid: body.ttlValid !== false,
        approvalValid: body.approvalValid !== false,
        verifyReceiptState: (job) => receiptMap[job.effectKey] ?? "ambiguous",
      }),
    });
  }
  if (body.action === "native_full_exit") {
    return NextResponse.json({
      ok: true,
      ...(await executeNativeFullExit({
        instanceId: String(body.instanceId ?? "inst-1"),
        ownerId: auth.userId,
        workspaceRoot,
        workerId: String(body.workerId ?? "worker-1"),
      })),
    });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
