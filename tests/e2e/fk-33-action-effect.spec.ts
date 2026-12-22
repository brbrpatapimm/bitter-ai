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

test("FK33A–FK33B: Action review API executes real edit_file, verifies disk bytes, supports Undo, and rejects unsupported tools", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-fk33-"));
  const parserFile = path.join(tmpBase, "parser.ts");
  fs.writeFileSync(parserFile, "export const v = 1;\n", "utf8");

  try {
    const args = { path: "parser.ts", target: "v = 1", replacement: "v = 2" };
    const propRes = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "propose",
        workspaceRoot: tmpBase,
        origin: "subagent",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "parser.ts",
        args,
        targetSha: "sha-e2e-33",
        impactSummary: "Update parser to v2",
      },
    });
    expect(propRes.status()).toBe(201);
    const { proposal } = (await propRes.json()) as { proposal: { proposalId: string } };

    const apprRes = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: { action: "approve", workspaceRoot: tmpBase, proposalId: proposal.proposalId },
    });
    expect(apprRes.status()).toBe(200);
    const { grant } = (await apprRes.json()) as { grant: { grantId: string } };

    const execRes = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "execute",
        workspaceRoot: tmpBase,
        proposalId: proposal.proposalId,
        grantId: grant.grantId,
        workerId: "e2e-w1",
        args,
        targetSha: "sha-e2e-33",
      },
    });
    expect(execRes.status()).toBe(200);
    const execJson = (await execRes.json()) as {
      receipt: { receiptId: string; checkpointId: string; effectStatus: string };
      result: { applied: boolean };
    };
    expect(execJson.result.applied).toBe(true);
    expect(execJson.receipt.effectStatus).toBe("applied");
    expect(execJson.receipt.checkpointId).toBeTruthy();
    expect(fs.readFileSync(parserFile, "utf8").trim()).toBe("export const v = 2;");

    // Undo restores v1 on disk
    const undoRes = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "undo",
        workspaceRoot: tmpBase,
        receiptId: execJson.receipt.receiptId,
      },
    });
    expect(undoRes.status()).toBe(200);
    expect(fs.readFileSync(parserFile, "utf8").trim()).toBe("export const v = 1;");

    // Unsupported tool rejected 422 without reporting applied
    const unsupProp = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "propose",
        workspaceRoot: tmpBase,
        origin: "subagent",
        actorId: "coder",
        tool: "arbitrary_tool_without_adapter",
        capability: "write",
        targetPath: "parser.ts",
        args: { foo: "bar" },
        targetSha: "sha-e2e-33",
        impactSummary: "Unsupported",
      },
    });
    const { proposal: uProp } = (await unsupProp.json()) as { proposal: { proposalId: string } };
    const uAppr = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: { action: "approve", workspaceRoot: tmpBase, proposalId: uProp.proposalId },
    });
    const { grant: uGrant } = (await uAppr.json()) as { grant: { grantId: string } };
    const uExec = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "execute",
        workspaceRoot: tmpBase,
        proposalId: uProp.proposalId,
        grantId: uGrant.grantId,
        workerId: "e2e-w2",
        args: { foo: "bar" },
        targetSha: "sha-e2e-33",
      },
    });
    expect(uExec.status()).toBe(422);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
