import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import {
  bumpThreadPlanRevision,
  createTeamThread,
  deliverQueuedMessages,
  readThreadMessages,
  revokeThreadMember,
  sendAgentMessage,
  stopThreadQueue,
  verifyArtifactAccessForMember,
  type AgentArtifactRef,
} from "@/lib/workforce/agent-mailbox";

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
  const threadId = url.searchParams.get("threadId")?.trim() || "";
  if (!workspaceRoot || !threadId) {
    return NextResponse.json({ error: "workspaceRoot and threadId are required" }, { status: 400 });
  }
  const blockedGet = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedGet) return blockedGet;
  const afterSeq = Number(url.searchParams.get("afterSeq") ?? "0") || 0;
  const requesterAgentId = url.searchParams.get("agentId")?.trim() || undefined;
  const res = readThreadMessages({
    threadId,
    ownerId: auth.userId,
    workspaceRoot,
    requesterAgentId,
    afterSeq,
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 403 });
  return NextResponse.json({ messages: res.messages, receipts: res.receipts });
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

  if (body.action === "create_thread") {
    const members = Array.isArray(body.members)
      ? body.members.map((m) => {
          const rec = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
          return { agentId: String(rec.agentId ?? ""), role: String(rec.role ?? "member") };
        })
      : [];
    const thread = createTeamThread({
      ownerId: auth.userId,
      workspaceRoot,
      taskId: String(body.taskId ?? "task-1"),
      members,
    });
    return NextResponse.json({ ok: true, thread }, { status: 201 });
  }

  const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
  if (!threadId) return NextResponse.json({ error: "threadId is required" }, { status: 400 });

  if (body.action === "send") {
    const res = sendAgentMessage({
      threadId,
      ownerId: auth.userId,
      workspaceRoot,
      messageId: typeof body.messageId === "string" ? body.messageId : undefined,
      runtimeSenderId: String(body.senderId ?? ""),
      recipientIds: Array.isArray(body.recipientIds) ? body.recipientIds.map(String) : [],
      correlationId: typeof body.correlationId === "string" ? body.correlationId : undefined,
      replyTo: typeof body.replyTo === "string" ? body.replyTo : null,
      evidenceDigest: typeof body.evidenceDigest === "string" ? body.evidenceDigest : null,
      content: String(body.content ?? ""),
      artifactRefs: Array.isArray(body.artifactRefs)
        ? (body.artifactRefs as AgentArtifactRef[])
        : [],
      isAutomated: Boolean(body.isAutomated),
    });
    if (!res.ok) return NextResponse.json({ ok: false, code: res.code, error: res.error }, { status: 409 });
    return NextResponse.json(res);
  }

  if (body.action === "deliver") {
    const res = deliverQueuedMessages({
      threadId,
      ownerId: auth.userId,
      workspaceRoot,
      recipientId: String(body.recipientId ?? ""),
    });
    return NextResponse.json({ ok: true, ...res });
  }

  if (body.action === "revoke_member") {
    const revoked = revokeThreadMember({
      threadId,
      ownerId: auth.userId,
      workspaceRoot,
      agentId: String(body.agentId ?? ""),
    });
    return NextResponse.json({ ok: true, revoked });
  }

  if (body.action === "bump_revision") {
    const rev = bumpThreadPlanRevision({ threadId, ownerId: auth.userId, workspaceRoot });
    return NextResponse.json({ ok: true, planRevision: rev });
  }

  if (body.action === "stop") {
    const res = stopThreadQueue({ threadId, ownerId: auth.userId, workspaceRoot });
    return NextResponse.json({ ok: true, ...res });
  }

  if (body.action === "open_artifact") {
    const res = verifyArtifactAccessForMember({
      threadId,
      ownerId: auth.userId,
      workspaceRoot,
      requesterAgentId: String(body.agentId ?? ""),
      artifactId: String(body.artifactId ?? ""),
    });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 403 });
    return NextResponse.json({ ok: true, artifact: res.artifact });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
