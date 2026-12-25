import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  handoffBoardNode,
  projectInteractiveBoard,
  retryBoardNode,
  stopBoardSubtree,
  updateBoardNodeDependencies,
  upsertBoardNode,
  type InteractiveNodeStatus,
} from "@/lib/workforce/interactive-board";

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
  const blocked = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blocked) return blocked;
  return NextResponse.json({
    projection: projectInteractiveBoard({ ownerId: auth.userId, workspaceRoot }),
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

  if (body.action === "upsert_node") {
    const res = upsertBoardNode({
      ownerId: auth.userId,
      workspaceRoot,
      nodeId: String(body.nodeId ?? ""),
      title: String(body.title ?? ""),
      ownerAgentId: String(body.ownerAgentId ?? "agent"),
      status: (body.status as InteractiveNodeStatus) ?? "queued",
      dependsOn: Array.isArray(body.dependsOn) ? body.dependsOn.map(String) : [],
      artifacts: Array.isArray(body.artifacts) ? body.artifacts.map(String) : [],
      scopeFiles: Array.isArray(body.scopeFiles) ? body.scopeFiles.map(String) : [],
      inputs: Array.isArray(body.inputs) ? body.inputs.map(String) : [],
      decisionMessage: typeof body.decisionMessage === "string" ? body.decisionMessage : null,
      costUsd: typeof body.costUsd === "number" ? body.costUsd : 0,
      durationMs: typeof body.durationMs === "number" ? body.durationMs : 0,
    });
    return NextResponse.json(res, { status: res.ok ? 201 : 409 });
  }

  if (body.action === "update_deps") {
    const res = updateBoardNodeDependencies({
      ownerId: auth.userId,
      workspaceRoot,
      nodeId: String(body.nodeId ?? ""),
      dependsOn: Array.isArray(body.dependsOn) ? body.dependsOn.map(String) : [],
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 409 });
  }

  if (body.action === "handoff") {
    const res = handoffBoardNode({
      ownerId: auth.userId,
      workspaceRoot,
      nodeId: String(body.nodeId ?? ""),
      fromAgentId: String(body.fromAgentId ?? ""),
      toAgentId: String(body.toAgentId ?? ""),
      expectedRevision: Number(body.expectedRevision ?? 1),
    });
    return NextResponse.json(res, { status: res.status });
  }

  if (body.action === "retry") {
    const res = retryBoardNode({
      ownerId: auth.userId,
      workspaceRoot,
      nodeId: String(body.nodeId ?? ""),
      actorAgentId: String(body.actorAgentId ?? ""),
      expectedRevision: Number(body.expectedRevision ?? 1),
      expectedGeneration: Number(body.expectedGeneration ?? 1),
      idempotencyKey: String(body.idempotencyKey ?? ""),
    });
    return NextResponse.json(res, { status: res.status });
  }

  if (body.action === "stop_subtree") {
    const res = stopBoardSubtree({
      ownerId: auth.userId,
      workspaceRoot,
      rootNodeId: String(body.rootNodeId ?? ""),
    });
    return NextResponse.json(res);
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
