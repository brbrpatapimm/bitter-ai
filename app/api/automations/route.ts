import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  createAutomation,
  deleteAutomation,
  executeAutomationById,
  getDueAutomations,
  listAutomations,
  updateAutomation,
} from "@/lib/automations-store";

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

  const url = new URL(request.url);
  const shouldTick = url.searchParams.get("tick") === "1";
  const ranIds: string[] = [];

  if (shouldTick) {
    const due = getDueAutomations().slice(0, 2);
    for (const item of due) {
      await executeAutomationById(item.id);
      ranIds.push(item.id);
    }
  }

  return NextResponse.json({
    automations: listAutomations(),
    ranIds,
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

  if (body.action === "create") {
    const name = String(body.name ?? "").trim();
    const prompt = String(body.prompt ?? "").trim();
    const intervalMinutes = Number(body.intervalMinutes ?? 60);
    const workspaceCwd =
      typeof body.workspaceCwd === "string" ? body.workspaceCwd.trim() : undefined;

    if (!prompt) {
      return NextResponse.json({ error: "Prompt is required" }, { status: 400 });
    }
    const created = createAutomation({
      name: name || prompt.slice(0, 42),
      prompt,
      intervalMinutes,
      workspaceCwd,
    });
    return NextResponse.json({ automation: created, automations: listAutomations() });
  }

  if (body.action === "toggle") {
    const id = String(body.id ?? "");
    const enabled = Boolean(body.enabled);
    const updated = updateAutomation(id, { enabled });
    return NextResponse.json({ automation: updated, automations: listAutomations() });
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
