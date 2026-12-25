import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import type { SubagentPreset } from "@/lib/subagents/types";
import {
  archiveAgentProfile,
  correctAgentMemory,
  createAgentProfile,
  deleteAgentMemory,
  deleteAgentProfile,
  exportScopedAgentData,
  listAgentMemories,
  listAgentProfiles,
  resetAgentChatSession,
  resolveAgentSpawnContext,
  restoreAgentProfile,
  saveAgentMemory,
  updateAgentProfile,
  wipeAgentMemories,
  type AgentMemoryKind,
  type AgentMemorySource,
} from "@/lib/workforce/agent-profiles";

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
  const includeArchived = url.searchParams.get("includeArchived") === "1";
  const action = url.searchParams.get("action") || "list";

  if (action === "export") {
    return NextResponse.json(exportScopedAgentData({ ownerId: auth.userId, workspaceRoot }));
  }

  const profiles = listAgentProfiles({
    ownerId: auth.userId,
    workspaceRoot,
    includeArchived,
  });
  const agentId = url.searchParams.get("agentId")?.trim();
  const memories = agentId
    ? listAgentMemories({ agentId, ownerId: auth.userId, workspaceRoot })
    : [];

  return NextResponse.json({ profiles, memories });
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
  if (!workspaceRoot) {
    return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  }
  const blockedPost = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedPost) return blockedPost;

  if (body.action === "create") {
    const profile = createAgentProfile({
      ownerId: auth.userId,
      workspaceRoot,
      displayName: String(body.displayName ?? "Agent"),
      preset: String(body.preset ?? "researcher") as SubagentPreset,
      autoMemoryEnabled: body.autoMemoryEnabled !== false,
    });
    return NextResponse.json({ ok: true, profile }, { status: 201 });
  }

  const agentId = typeof body.agentId === "string" ? body.agentId.trim() : "";
  if (!agentId) {
    return NextResponse.json({ error: "agentId is required" }, { status: 400 });
  }

  if (body.action === "update") {
    const res = updateAgentProfile({
      agentId,
      ownerId: auth.userId,
      workspaceRoot,
      expectedRevision: typeof body.expectedRevision === "number" ? body.expectedRevision : undefined,
      patch: {
        ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
        ...(typeof body.preset === "string" ? { preset: body.preset as SubagentPreset } : {}),
        ...(typeof body.autoMemoryEnabled === "boolean"
          ? { autoMemoryEnabled: body.autoMemoryEnabled }
          : {}),
      },
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.error, current: res.current }, { status: res.status });
    }
    return NextResponse.json({ ok: true, profile: res.profile });
  }

  if (body.action === "archive") {
    const profile = archiveAgentProfile({ agentId, ownerId: auth.userId, workspaceRoot });
    if (!profile) return NextResponse.json({ error: "Agent not found" }, { status: 404 });
    return NextResponse.json({ ok: true, profile });
  }

  if (body.action === "restore") {
    const profile = restoreAgentProfile({ agentId, ownerId: auth.userId, workspaceRoot });
    if (!profile) return NextResponse.json({ error: "Agent not found" }, { status: 404 });
    return NextResponse.json({ ok: true, profile });
  }

  if (body.action === "delete") {
    const deleted = deleteAgentProfile({ agentId, ownerId: auth.userId, workspaceRoot });
    if (!deleted) return NextResponse.json({ error: "Agent not found" }, { status: 404 });
    return NextResponse.json({ ok: true, deleted: true });
  }

  if (body.action === "save_memory") {
    const res = saveAgentMemory({
      agentId,
      ownerId: auth.userId,
      workspaceRoot,
      kind: (String(body.kind ?? "confirmed_preference") as AgentMemoryKind),
      source: (String(body.source ?? "manual") as AgentMemorySource),
      topicKey: String(body.topicKey ?? "preference"),
      content: String(body.content ?? ""),
      filePath: typeof body.filePath === "string" ? body.filePath : null,
      confirmed: Boolean(body.confirmed),
    });
    if (!res.ok) return NextResponse.json({ error: res.reason }, { status: 400 });
    return NextResponse.json({ ok: true, memory: res.memory });
  }

  if (body.action === "correct_memory") {
    const memoryId = typeof body.memoryId === "string" ? body.memoryId.trim() : "";
    if (!memoryId) return NextResponse.json({ error: "memoryId is required" }, { status: 400 });
    const res = correctAgentMemory({
      memoryId,
      agentId,
      ownerId: auth.userId,
      workspaceRoot,
      newContent: String(body.newContent ?? ""),
    });
    if (!res.ok) return NextResponse.json({ error: res.reason }, { status: 404 });
    return NextResponse.json({ ok: true, memory: res.memory });
  }

  if (body.action === "delete_memory") {
    const memoryId = typeof body.memoryId === "string" ? body.memoryId.trim() : "";
    if (!memoryId) return NextResponse.json({ error: "memoryId is required" }, { status: 400 });
    const deleted = deleteAgentMemory({
      memoryId,
      agentId,
      ownerId: auth.userId,
      workspaceRoot,
    });
    if (!deleted) return NextResponse.json({ error: "Memory not found" }, { status: 404 });
    return NextResponse.json({ ok: true, deleted: true });
  }

  if (body.action === "reset_chat") {
    const clearedTurns = resetAgentChatSession({ agentId, ownerId: auth.userId, workspaceRoot });
    return NextResponse.json({ ok: true, clearedTurns });
  }

  if (body.action === "wipe_memory") {
    const wipedCount = wipeAgentMemories({ agentId, ownerId: auth.userId, workspaceRoot });
    return NextResponse.json({ ok: true, wipedCount });
  }

  if (body.action === "dispatch") {
    const res = resolveAgentSpawnContext({
      agentId,
      ownerId: auth.userId,
      workspaceRoot,
      activeUserInstruction: String(body.instruction ?? ""),
      parentPolicy: {
        allowWrite: Boolean(body.allowWrite),
        allowVerify: Boolean(body.allowVerify),
        allowShell: Boolean(body.allowShell),
        isPlanOnly: Boolean(body.isPlanOnly),
      },
    });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 409 });
    return NextResponse.json({ ok: true, bundle: res.bundle });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
