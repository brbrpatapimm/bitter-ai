import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  createAutomation,
  deleteAutomation,
  executeAutomationById,
  listAutomations,
  pauseAutomation,
  previewAutomationRuns,
  resumeAutomation,
  stopAutomation,
  tickDueAutomations,
  updateAutomation,
} from "@/lib/automations-store";
import { SCHEDULE_RUNTIME_SCOPE } from "@/lib/automations/scheduler-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Strictly read-only listing endpoint. Never triggers due automation execution. */
export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  return NextResponse.json({
    automations: listAutomations(),
    ranIds: [],
    runtimeScope: SCHEDULE_RUNTIME_SCOPE,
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

  if (body.action === "tick") {
    const nowMs =
      typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    const tickRes = await tickDueAutomations({
      ownerId: auth.userId,
      nowMs,
      dryRun: Boolean(body.dryRun),
    });
    return NextResponse.json({
      automations: listAutomations(),
      ranIds: tickRes.ranIds,
      awaitingApprovalIds: tickRes.awaitingApprovalIds,
      skippedDuplicateIds: tickRes.skippedDuplicateIds,
      runtimeScope: SCHEDULE_RUNTIME_SCOPE,
    });
  }

  if (body.action === "create") {
    const name = String(body.name ?? "").trim();
    const prompt = String(body.prompt ?? "").trim();
    const intervalMinutes = Number(body.intervalMinutes ?? 60);
    const workspaceCwd =
      typeof body.workspaceCwd === "string" ? body.workspaceCwd.trim() : undefined;
    const timezone = typeof body.timezone === "string" ? body.timezone.trim() : undefined;
    const missedRunPolicy =
      body.missedRunPolicy === "catch_up_one" ? "catch_up_one" : "skip";
    const requiresApproval = Boolean(body.requiresApproval);

    if (!prompt) {
      return NextResponse.json({ error: "Prompt is required" }, { status: 400 });
    }
    const created = createAutomation({
      name: name || prompt.slice(0, 42),
      prompt,
      intervalMinutes,
      workspaceCwd,
      timezone,
      missedRunPolicy,
      requiresApproval,
    });
    return NextResponse.json({ automation: created, automations: listAutomations() });
  }

  if (body.action === "toggle") {
    const id = String(body.id ?? "");
    const enabled = Boolean(body.enabled);
    const updated = updateAutomation(id, { enabled });
    return NextResponse.json({ automation: updated, automations: listAutomations() });
  }

  if (body.action === "pause") {
    const id = String(body.id ?? "");
    const updated = pauseAutomation(id);
    return NextResponse.json({ automation: updated, automations: listAutomations() });
  }

  if (body.action === "resume") {
    const id = String(body.id ?? "");
    const updated = resumeAutomation(id);
    return NextResponse.json({ automation: updated, automations: listAutomations() });
  }

  if (body.action === "stop") {
    const id = String(body.id ?? "");
    const updated = stopAutomation(id);
    return NextResponse.json({ automation: updated, automations: listAutomations() });
  }

  if (body.action === "preview") {
    const id = String(body.id ?? "");
    const count = typeof body.count === "number" ? body.count : 3;
    const previews = previewAutomationRuns(id, count);
    return NextResponse.json({ id, previews, runtimeScope: SCHEDULE_RUNTIME_SCOPE });
  }

  if (body.action === "delete") {
    const id = String(body.id ?? "");
    deleteAutomation(id);
    return NextResponse.json({ automations: listAutomations() });
  }

  if (body.action === "run_now") {
    const id = String(body.id ?? "");
    const ran = await executeAutomationById(id);
    return NextResponse.json({ automation: ran, automations: listAutomations() });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
