import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  exportSanitizedTimeline,
  type TimelineEventKind,
  type TimelineEvidenceRef,
} from "@/lib/workflow/decision-timeline";
import {
  appendDecisionTimelineEvent,
  getDecisionTimelineSnapshot,
  listTimelineRunIds,
} from "@/lib/workflow/decision-timeline-store";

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
  const runId = url.searchParams.get("runId")?.trim() || "";
  if (!runId) {
    return NextResponse.json({
      runIds: listTimelineRunIds({ ownerId: auth.userId, workspaceRoot }),
    });
  }
  const afterSeq = Number(url.searchParams.get("afterSeq") ?? 0);
  const snapshot = getDecisionTimelineSnapshot({
    ownerId: auth.userId,
    workspaceRoot,
    runId,
    afterSeq: Number.isFinite(afterSeq) ? afterSeq : 0,
  });
  const wantExport = url.searchParams.get("export") === "1";
  return NextResponse.json({
    snapshot,
    ...(wantExport
      ? {
          exportPreview: exportSanitizedTimeline(snapshot, {
            includeCommands: url.searchParams.get("includeCommands") !== "0",
            includeFiles: url.searchParams.get("includeFiles") !== "0",
          }),
        }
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
  const runId = typeof body.runId === "string" ? body.runId.trim() : "";
  if (!workspaceRoot || !runId) {
    return NextResponse.json({ error: "workspaceRoot and runId are required" }, { status: 400 });
  }
  const blockedPost = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedPost) return blockedPost;

  if (body.action === "append") {
    const res = appendDecisionTimelineEvent({
      ownerId: auth.userId,
      workspaceRoot,
      runId,
      eventId: typeof body.eventId === "string" ? body.eventId : undefined,
      taskId: typeof body.taskId === "string" ? body.taskId : null,
      attempt: typeof body.attempt === "number" ? body.attempt : 1,
      causeId: typeof body.causeId === "string" ? body.causeId : null,
      kind: String(body.kind ?? "progress") as TimelineEventKind,
      stage: String(body.stage ?? "general"),
      reasonCode: String(body.reasonCode ?? "event"),
      timestampMs: typeof body.timestampMs === "number" ? body.timestampMs : undefined,
      modelActual: typeof body.modelActual === "string" ? body.modelActual : null,
      summary: String(body.summary ?? ""),
      commandRaw: typeof body.commandRaw === "string" ? body.commandRaw : null,
      changedFiles: Array.isArray(body.changedFiles) ? body.changedFiles.map(String) : undefined,
      evidenceRefs: Array.isArray(body.evidenceRefs)
        ? (body.evidenceRefs as Array<Omit<TimelineEvidenceRef, "workspaceId" | "runId">>)
        : undefined,
      source: "api_ingestion",
    });
    if (!res.ok) {
      return NextResponse.json(res, { status: 409 });
    }
    return NextResponse.json(res, { status: res.duplicate ? 200 : 201 });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
