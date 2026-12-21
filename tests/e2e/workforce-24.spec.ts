import { expect, test } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appOrigin } from "./fixtures/settings.mjs";

function makeSessionCookie() {
  const session = Buffer.from(
    JSON.stringify({
      access_token: "bitter-playwright-access-token",
      refresh_token: "bitter-playwright-refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString("base64url");
  return {
    name: "sb-127-auth-token",
    value: `base64-${session}`,
    url: appOrigin,
  };
}

test("WF24A–WF24C: Persistent cross-agent mailbox API preserves ordered correlated replies, blocks revoked members, and dedupes IDs", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf24-"));

  try {
    const createRes = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: {
        action: "create_thread",
        workspaceRoot: tmpBase,
        taskId: "task-e2e-24",
        members: [
          { agentId: "reader", role: "researcher" },
          { agentId: "checker", role: "verifier" },
          { agentId: "coder", role: "coder" },
        ],
      },
    });
    expect(createRes.status()).toBe(201);
    const { thread } = (await createRes.json()) as { thread: { threadId: string } };

    // WF24A + WF24C: send with stable messageId twice -> deduped
    const s1 = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: {
        action: "send",
        workspaceRoot: tmpBase,
        threadId: thread.threadId,
        messageId: "msg-e2e-1",
        senderId: "reader",
        recipientIds: ["checker", "coder"],
        correlationId: "corr-e2e-1",
        evidenceDigest: "sha-1",
        content: "Inspect parser evidence",
        artifactRefs: [{ artifactId: "art-1", label: "parser.diff", sha256: "abc" }],
      },
    });
    expect(s1.status()).toBe(200);
    const s1Json = (await s1.json()) as {
      deduplicated: boolean;
      message: { messageId: string };
      grantedPermissions: unknown[];
    };
    expect(s1Json.deduplicated).toBe(false);
    expect(s1Json.grantedPermissions).toEqual([]);

    const s1Dup = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: {
        action: "send",
        workspaceRoot: tmpBase,
        threadId: thread.threadId,
        messageId: "msg-e2e-1",
        senderId: "reader",
        recipientIds: ["checker", "coder"],
        correlationId: "corr-e2e-1",
        evidenceDigest: "sha-1",
        content: "Inspect parser evidence",
      },
    });
    expect((await s1Dup.json()).deduplicated).toBe(true);

    // WF24B: Revoke coder before delivery -> coder receives 0 and cannot open artifact
    await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: { action: "revoke_member", workspaceRoot: tmpBase, threadId: thread.threadId, agentId: "coder" },
    });
    const delivCoder = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: { action: "deliver", workspaceRoot: tmpBase, threadId: thread.threadId, recipientId: "coder" },
    });
    expect((await delivCoder.json()).delivered).toHaveLength(0);

    const openDenied = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: {
        action: "open_artifact",
        workspaceRoot: tmpBase,
        threadId: thread.threadId,
        agentId: "coder",
        artifactId: "art-1",
      },
    });
    expect(openDenied.status()).toBe(403);

    // Active checker receives message, opens artifact, and replies
    const delivChecker = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: { action: "deliver", workspaceRoot: tmpBase, threadId: thread.threadId, recipientId: "checker" },
    });
    expect((await delivChecker.json()).delivered).toHaveLength(1);

    const openOk = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: {
        action: "open_artifact",
        workspaceRoot: tmpBase,
        threadId: thread.threadId,
        agentId: "checker",
        artifactId: "art-1",
      },
    });
    expect(openOk.status()).toBe(200);

    const reply = await request.post(`${appOrigin}/api/workforce/messages`, {
      headers,
      data: {
        action: "send",
        workspaceRoot: tmpBase,
        threadId: thread.threadId,
        senderId: "checker",
        recipientIds: ["reader"],
        correlationId: "corr-e2e-1",
        replyTo: s1Json.message.messageId,
        evidenceDigest: "sha-2",
        content: "Evidence verified.",
      },
    });
    expect(reply.status()).toBe(200);

    const listRes = await request.get(
      `${appOrigin}/api/workforce/messages?workspaceRoot=${encodeURIComponent(tmpBase)}&threadId=${encodeURIComponent(thread.threadId)}&agentId=reader`,
      { headers }
    );
    expect(listRes.status()).toBe(200);
    const listJson = (await listRes.json()) as { messages: Array<{ seq: number }> };
    expect(listJson.messages.map((m) => m.seq)).toEqual([1, 2]);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
