import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  createEventRoutine,
  ingestRoutineEvent,
  listEventRoutines,
  listRoutineRuns,
  pollLocalReadOnlyPrAdapter,
  simulateRoutinePreEnable,
  type IncomingRoutineEvent,
  type MissedRunPolicy,
  type RoutineTriggerKind,
} from "@/lib/workforce/event-routines";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Strictly read-only: listing routines NEVER enqueues or ticks jobs. */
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
  const routineId = url.searchParams.get("routineId")?.trim() || undefined;
  return NextResponse.json({
    routines: listEventRoutines({ ownerId: auth.userId, workspaceRoot }),
    runs: listRoutineRuns({ ownerId: auth.userId, workspaceRoot, routineId }),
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

  if (body.action === "create") {
    const routine = createEventRoutine({
      ownerId: auth.userId,
      workspaceRoot,
      name: String(body.name ?? "PR Review Routine"),
      triggerKind: String(body.triggerKind ?? "github_pr") as RoutineTriggerKind,
      repoFilter: String(body.repoFilter ?? "fixture-org/parser"),
      baseBranchFilter: typeof body.baseBranchFilter === "string" ? body.baseBranchFilter : "main",
      eventTypes: Array.isArray(body.eventTypes) ? body.eventTypes.map(String) : ["pr.opened", "pr.synchronize"],
      skillId: typeof body.skillId === "string" ? body.skillId : null,
      skillVersion: typeof body.skillVersion === "number" ? body.skillVersion : null,
      timezone: typeof body.timezone === "string" ? body.timezone : "Asia/Jakarta",
      missedRunPolicy: (body.missedRunPolicy === "catch_up_one" ? "catch_up_one" : "skip") as MissedRunPolicy,
      enabled: body.enabled !== false,
    });
    return NextResponse.json({ ok: true, routine }, { status: 201 });
  }

  if (body.action === "simulate") {
    const routines = listEventRoutines({ ownerId: auth.userId, workspaceRoot });
    const routine = routines.find((r) => r.routineId === String(body.routineId ?? ""));
    if (!routine) return NextResponse.json({ error: "Routine not found" }, { status: 404 });
    const events = Array.isArray(body.events) ? (body.events as IncomingRoutineEvent[]) : [];
    return NextResponse.json({ ok: true, ...simulateRoutinePreEnable(routine, events) });
  }

  if (body.action === "ingest_event") {
    const res = ingestRoutineEvent({
      routineId: String(body.routineId ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
      event: body.event as IncomingRoutineEvent,
    });
    return NextResponse.json(res);
  }

  if (body.action === "poll_adapter") {
    const res = await pollLocalReadOnlyPrAdapter({
      endpointUrl: String(body.endpointUrl ?? ""),
      ownerId: auth.userId,
      workspaceRoot,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : res.rateLimited ? 429 : 400 });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
