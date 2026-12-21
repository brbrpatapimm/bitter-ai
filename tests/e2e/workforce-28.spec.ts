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

test("WF28A–WF28C: Versioned skills HTTP API enforces 2-fixture replay, pinned routines, revocation hold, and rollback to v1", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf28-"));

  try {
    // Record a clean 3-step teach draft first
    await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "start", workspaceRoot: tmpBase },
    });
    await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "record_event", workspaceRoot: tmpBase, tool: "git_status", args: { branch: "main" } },
    });
    await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "record_event", workspaceRoot: tmpBase, tool: "run_verification", args: { kind: "test" } },
    });
    await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "record_event", workspaceRoot: tmpBase, tool: "draft_patch", args: { file: "src/a.ts" } },
    });
    const fin = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "finish", workspaceRoot: tmpBase, title: "E2E Versioned Skill" },
    });
    const { draft } = (await fin.json()) as { draft: { lessonId: string } };

    // Create v1 -> WF28B fail replay when tests fail
    const c1 = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "create_from_draft", workspaceRoot: tmpBase, lessonId: draft.lessonId },
    });
    expect(c1.status()).toBe(201);
    const { skill: v1 } = (await c1.json()) as { skill: { skillId: string } };

    const failReplay = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: {
        action: "replay",
        workspaceRoot: tmpBase,
        skillId: v1.skillId,
        version: 1,
        fixtures: [
          { fixtureId: "f1", repoName: "r/a", branch: "main", workspaceRoot: "/a", testsPass: false, allowedTools: ["git_status", "run_verification", "draft_patch"] },
          { fixtureId: "f2", repoName: "r/b", branch: "dev", workspaceRoot: "/b", testsPass: true, allowedTools: ["git_status", "run_verification", "draft_patch"] },
        ],
      },
    });
    expect((await failReplay.json()).report.passed).toBe(false);

    // WF28A pass 2-fixture replay -> approve v1
    const okFixtures = [
      { fixtureId: "f1", repoName: "r/a", branch: "main", workspaceRoot: "/a", testsPass: true, allowedTools: ["git_status", "run_verification", "draft_patch"] },
      { fixtureId: "f2", repoName: "r/b", branch: "dev", workspaceRoot: "/b", testsPass: true, allowedTools: ["git_status", "run_verification", "draft_patch"] },
    ];
    const passReplay = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "replay", workspaceRoot: tmpBase, skillId: v1.skillId, version: 1, fixtures: okFixtures },
    });
    expect((await passReplay.json()).report.passed).toBe(true);

    const app1 = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "approve", workspaceRoot: tmpBase, skillId: v1.skillId, version: 1 },
    });
    expect(app1.status()).toBe(200);

    // WF28C: Create v2, pin routine to v2, revoke v2 -> routine held, then explicitly select v1
    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "create_from_draft", workspaceRoot: tmpBase, lessonId: draft.lessonId, skillId: v1.skillId },
    });
    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "replay", workspaceRoot: tmpBase, skillId: v1.skillId, version: 2, fixtures: okFixtures },
    });
    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "approve", workspaceRoot: tmpBase, skillId: v1.skillId, version: 2 },
    });
    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "pin_routine", workspaceRoot: tmpBase, routineId: "r-28", skillId: v1.skillId, version: 2 },
    });
    const rev = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "revoke", workspaceRoot: tmpBase, skillId: v1.skillId, version: 2, reason: "bad v2" },
    });
    expect((await rev.json()).heldRoutineIds).toEqual(["r-28"]);

    const roll = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "pin_routine", workspaceRoot: tmpBase, routineId: "r-28", skillId: v1.skillId, version: 1 },
    });
    expect((await roll.json()).pin.status).toBe("active");
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
