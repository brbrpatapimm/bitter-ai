import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  closeStaleSuggestions,
  confirmAndRunSuggestion,
  dismissSuggestion,
  getProactivePreferences,
  ingestProactiveSignal,
  listProactiveSuggestions,
  reconcilePendingSuggestionDispatches,
  snoozeSuggestion,
  updateProactivePreferences,
  type ProactiveSignalInput,
  type ProactiveSignalKind,
} from "@/lib/workforce/proactive-inbox";
import {
  enqueueResidentJob,
  findResidentJobById,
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
  const blockedGet = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedGet) return blockedGet;
  const jobId = url.searchParams.get("jobId")?.trim() || "";
  const jobLookup = jobId
    ? findResidentJobById({ ownerId: auth.userId, workspaceRoot, jobId })
    : null;
  return NextResponse.json({
    preferences: getProactivePreferences({ ownerId: auth.userId, workspaceRoot }),
    suggestions: listProactiveSuggestions({
      ownerId: auth.userId,
      workspaceRoot,
      includeClosed: url.searchParams.get("includeClosed") === "1",
    }),
    ...(jobId ? { jobLookup } : {}),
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

  if (body.action === "ingest_signal") {
    const res = ingestProactiveSignal({
      ownerId: auth.userId,
      workspaceRoot,
      signal: body.signal as ProactiveSignalInput,
    });
    return NextResponse.json(res);
  }
  if (body.action === "update_prefs") {
    const prefs = updateProactivePreferences({
      ownerId: auth.userId,
      workspaceRoot,
      patch: {
        ...(typeof body.enabledAll === "boolean" ? { enabledAll: body.enabledAll } : {}),
        ...(typeof body.osNotificationsEnabled === "boolean"
          ? { osNotificationsEnabled: body.osNotificationsEnabled }
          : {}),
        ...(Array.isArray(body.disabledCategories)
          ? { disabledCategories: body.disabledCategories as ProactiveSignalKind[] }
          : {}),
        ...(typeof body.quietHoursStartHour === "number"
          ? { quietHoursStartHour: body.quietHoursStartHour }
          : {}),
        ...(typeof body.quietHoursEndHour === "number"
          ? { quietHoursEndHour: body.quietHoursEndHour }
          : {}),
      },
    });
    return NextResponse.json({ ok: true, preferences: prefs });
  }
  if (body.action === "snooze") {
    const updated = snoozeSuggestion({
      suggestionId: String(body.suggestionId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      snoozeUntilMs: Number(body.snoozeUntilMs ?? Date.now() + 86_400_000),
    });
    if (!updated) return NextResponse.json({ error: "Suggestion not found" }, { status: 404 });
    return NextResponse.json({ ok: true, suggestion: updated });
  }
  if (body.action === "dismiss") {
    const updated = dismissSuggestion({
      suggestionId: String(body.suggestionId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
    });
    if (!updated) return NextResponse.json({ error: "Suggestion not found" }, { status: 404 });
    return NextResponse.json({ ok: true, suggestion: updated });
  }
  if (body.action === "close_stale") {
    const closed = closeStaleSuggestions({
      ownerId: auth.userId,
      workspaceRoot,
      targetRef: String(body.targetRef ?? ""),
      resolvedReason: String(body.resolvedReason ?? "CI recovered"),
    });
    return NextResponse.json({ ok: true, closed });
  }
  if (body.action === "reconcile") {
    const reconciled = reconcilePendingSuggestionDispatches({
      ownerId: auth.userId,
      workspaceRoot,
    });
    return NextResponse.json({ ok: true, ...reconciled });
  }
  if (body.action === "run") {
    const res = confirmAndRunSuggestion({
      suggestionId: String(body.suggestionId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      liveVerifyEvidenceStillValid: () => ({
        valid: body.liveEvidenceValid !== false,
        reason: "Evidence resolved before confirmation",
      }),
      hasRequiredPermission: body.hasRequiredPermission !== false,
      enqueueJobFn: (s, { effectKey }) => {
        const queued = enqueueResidentJob({
          ownerId: auth.userId,
          workspaceRoot,
          title: `${s.proposedAction} (${s.targetRef})`,
          effectKey,
        });
        return {
          enqueuedJobId: queued.jobId,
          jobId: queued.jobId,
          effectKey: queued.effectKey,
          targetRef: s.targetRef,
          status: queued.status,
          lookupSource: queued.status === "completed" ? "resident_job_history" : "resident_job_queue",
        };
      },
    });
    if (!res.ok) return NextResponse.json(res, { status: res.status });
    return NextResponse.json(res);
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
