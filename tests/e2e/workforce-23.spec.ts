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

test("WF23A–WF23C: Action review HTTP API enforces deterministic deny, single-use grant, and SHA drift protection", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf23-"));
  const wsA = path.join(tmpBase, "proj-a");
  const wsB = path.join(tmpBase, "proj-b");
  fs.mkdirSync(path.join(wsA, "src"), { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });
  fs.writeFileSync(path.join(wsA, "src", "parser.ts"), "export const v = 1;\n", "utf8");
  fs.writeFileSync(path.join(wsB, "outside.txt"), "secret\n", "utf8");

  try {
    // WF23A: Allowed read passes fast; isolated edit requires explicit approval & executes once
    const readProp = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "propose",
        workspaceRoot: wsA,
        origin: "subagent",
        actorId: "reader",
        tool: "read_file",
        capability: "read",
        targetPath: "src/parser.ts",
        args: { path: "src/parser.ts" },
        targetSha: "sha-100",
        impactSummary: "Read parser.ts",
      },
    });
    expect(readProp.status()).toBe(201);
    const { proposal: rProp } = (await readProp.json()) as {
      proposal: { proposalId: string; finalDecision: string };
    };
    expect(rProp.finalDecision).toBe("allow");

    const editPropRes = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "propose",
        workspaceRoot: wsA,
        origin: "subagent",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args: { path: "src/parser.ts", target: "v = 1", replacement: "v = 2" },
        targetSha: "sha-100",
        impactSummary: "Edit parser.ts",
      },
    });
    expect(editPropRes.status()).toBe(201);
    const { proposal: editProp } = (await editPropRes.json()) as {
      proposal: { proposalId: string; finalDecision: string };
    };
    expect(editProp.finalDecision).toBe("ask");

    // WF23B: Out-of-scope target is deterministically denied & cannot be approved
    const outRes = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "propose",
        workspaceRoot: wsA,
        origin: "subagent",
        actorId: "coder",
        tool: "write_file",
        capability: "write",
        targetPath: path.join(wsB, "outside.txt"),
        args: { path: path.join(wsB, "outside.txt") },
        targetSha: "sha-100",
        impactSummary: "Escape workspace",
      },
    });
    const { proposal: outProp } = (await outRes.json()) as {
      proposal: { proposalId: string; finalDecision: string };
    };
    expect(outProp.finalDecision).toBe("deny");
    const approveDenied = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: { action: "approve", workspaceRoot: wsA, proposalId: outProp.proposalId },
    });
    expect(approveDenied.status()).toBe(403);

    // WF23C: Single-use grant succeeds once, second worker fails 409, new SHA fails 409
    const approveEdit = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: { action: "approve", workspaceRoot: wsA, proposalId: editProp.proposalId },
    });
    expect(approveEdit.status()).toBe(200);
    const { grant } = (await approveEdit.json()) as { grant: { grantId: string } };

    const exec1 = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "execute",
        workspaceRoot: wsA,
        proposalId: editProp.proposalId,
        grantId: grant.grantId,
        workerId: "w1",
        args: { path: "src/parser.ts", target: "v = 1", replacement: "v = 2" },
        targetSha: "sha-100",
      },
    });
    expect(exec1.status()).toBe(200);
    expect(fs.readFileSync(path.join(wsA, "src", "parser.ts"), "utf8").trim()).toBe("export const v = 2;");

    const exec2 = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "execute",
        workspaceRoot: wsA,
        proposalId: editProp.proposalId,
        grantId: grant.grantId,
        workerId: "w2",
        args: { path: "src/parser.ts", target: "v = 1", replacement: "v = 2" },
        targetSha: "sha-100",
      },
    });
    expect(exec2.status()).toBe(409);

    const execDrifted = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "execute",
        workspaceRoot: wsA,
        proposalId: editProp.proposalId,
        grantId: grant.grantId,
        workerId: "w3",
        args: { path: "src/parser.ts", target: "v = 1", replacement: "v = 2" },
        targetSha: "sha-200-changed",
      },
    });
    expect(execDrifted.status()).toBe(409);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
