import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GET as getReview, POST as postReview } from "@/app/api/workforce/action-review/route";
import { GET as getInbox, POST as postInbox } from "@/app/api/workforce/inbox/route";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { computeFileByteHash } from "@/lib/workforce/action-executor";
import { listResidentQueueAndHistory } from "@/lib/workforce/resident-worker";

let activeUserId = "fk45-owner-a";
vi.mock("@/lib/auth", () => ({ resolveAuth: async () => ({ userId: activeUserId }) }));
vi.mock("@/lib/local-fs", async (original) => ({
  ...(await original<typeof import("@/lib/local-fs")>()),
  isLocalDesktopRuntime: () => true,
}));

describe("Card 45 · Two-tab user journeys to disk, 409 conflicts & reconnect recovery (FK45A–FK45C)", () => {
  let tmp: string;
  let dbDir: string;
  let wsA: string;
  let wsB: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });

  async function callReviewPost(body: Record<string, unknown>, ws = wsA) {
    const req = new Request("http://localhost/api/workforce/action-review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, workspaceRoot: ws }),
    });
    const res = await postReview(req);
    return { status: res.status, body: await res.json() };
  }

  async function callReviewGet(ws = wsA) {
    const req = new Request(
      `http://localhost/api/workforce/action-review?workspaceRoot=${encodeURIComponent(ws)}`,
      { method: "GET" }
    );
    const res = await getReview(req);
    return { status: res.status, body: await res.json() };
  }

  async function callInboxPost(body: Record<string, unknown>, ws = wsA) {
    const req = new Request("http://localhost/api/workforce/inbox", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, workspaceRoot: ws }),
    });
    const res = await postInbox(req);
    return { status: res.status, body: await res.json() };
  }

  async function callInboxGet(ws = wsA, extra = "") {
    const req = new Request(
      `http://localhost/api/workforce/inbox?workspaceRoot=${encodeURIComponent(ws)}&includeClosed=1${extra}`,
      { method: "GET" }
    );
    const res = await getInbox(req);
    return { status: res.status, body: await res.json() };
  }

  beforeEach(() => {
    activeUserId = "fk45-owner-a";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk45-"));
    dbDir = path.join(tmp, "profile");
    wsA = path.join(tmp, "ws-a");
    wsB = path.join(tmp, "ws-b");
    fs.mkdirSync(path.join(wsA, "src"), { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);

    git(wsA, "init", "-q");
    git(wsA, "config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(wsA, "src", "parser.ts"), "export const version = 1;\n", "utf8");
    git(wsA, "add", "src/parser.ts");
    git(
      wsA,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "init"
    );
  });

  afterEach(() => {
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("FK45A: approve produces v2 with identical receipt across two tabs, and Undo from tab B restores v1 in both tabs and on disk", async () => {
    const parserPath = path.join(wsA, "src", "parser.ts");
    const v1Hash = computeFileByteHash(parserPath);
    const args = { path: "src/parser.ts", target: "version = 1", replacement: "version = 2" };

    const prop = await callReviewPost({
      action: "propose",
      origin: "subagent",
      actorId: "coder",
      tool: "edit_file",
      capability: "write",
      targetPath: "src/parser.ts",
      args,
      targetSha: "sha-fk45",
      impactSummary: "Bump parser version v1 -> v2",
    });
    expect(prop.status).toBe(201);
    const proposalId = String(prop.body.proposal.proposalId);

    // Tab A approves and executes
    const appr = await callReviewPost({ action: "approve", proposalId });
    expect(appr.status).toBe(200);
    const exec = await callReviewPost({
      action: "execute",
      proposalId,
      grantId: appr.body.grant.grantId,
      workerId: "tab-a",
      args,
      targetSha: "sha-fk45",
    });
    expect(exec.status).toBe(200);
    const receiptId = String(exec.body.receipt.receiptId);
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const version = 2;");

    // Both Tab A and Tab B see the exact same receipt and afterHash
    const [tabAState, tabBState] = await Promise.all([callReviewGet(), callReviewGet()]);
    expect(tabAState.body.receipts[0].receiptId).toBe(receiptId);
    expect(tabBState.body.receipts[0].receiptId).toBe(receiptId);
    expect(tabAState.body.receipts[0].afterHash).toBe(tabBState.body.receipts[0].afterHash);
    expect(tabAState.body.receipts[0].undoneAt).toBeNull();

    // Tab B clicks Undo -> restores v1 on disk & persists undoneAt on receipt for both tabs
    const undo = await callReviewPost({ action: "undo", receiptId });
    expect(undo.status).toBe(200);
    expect(undo.body.afterUndoHash).toBe(v1Hash);
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const version = 1;");

    const [afterUndoA, afterUndoB] = await Promise.all([callReviewGet(), callReviewGet()]);
    expect(afterUndoA.body.receipts[0].undoneAt).toBeTypeOf("number");
    expect(afterUndoB.body.receipts[0].undoneAt).toBe(afterUndoA.body.receipts[0].undoneAt);
    expect(afterUndoA.body.receipts[0].afterUndoHash).toBe(v1Hash);
    expect(afterUndoB.body.receipts[0].afterUndoHash).toBe(v1Hash);
  });

  test("FK45B: two accept clicks yield exactly one job, second returns 409 with reason, and other owner/workspace scope is isolated", async () => {
    const seeded = await callInboxPost({
      action: "ingest_signal",
      signal: {
        signalKind: "ci_failed_active_sha",
        targetRef: "ci/fk45",
        activeSha: "sha-fk45",
        evidenceSummary: "Unit check failed",
        impactSummary: "Blocks merge",
        proposedAction: "Investigate fk45 failure",
        requiredPermission: "read",
      },
    });
    expect(seeded.status).toBe(200);
    const suggestionId = String(seeded.body.suggestion.suggestionId);

    // Other owner cannot see or accept suggestion
    activeUserId = "fk45-owner-b";
    const otherOwnerView = await callInboxGet(wsA);
    expect(otherOwnerView.body.suggestions).toHaveLength(0);
    const otherOwnerAccept = await callInboxPost({ action: "run", suggestionId }, wsA);
    expect(otherOwnerAccept.status).toBe(404);

    // Other workspace cannot see suggestion either
    activeUserId = "fk45-owner-a";
    const otherWsView = await callInboxGet(wsB);
    expect(otherWsView.body.suggestions).toHaveLength(0);

    // Tab A and Tab B both click Accept on the same suggestion
    const first = await callInboxPost({ action: "run", suggestionId });
    const second = await callInboxPost({ action: "run", suggestionId });
    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(String(second.body.error || second.body.reason || "")).not.toBe("");

    const q = listResidentQueueAndHistory({
      ownerId: "fk45-owner-a",
      workspaceRoot: wsA,
      baseDataDir: dbDir,
    });
    expect(q.queue).toHaveLength(1);
    expect(q.queue[0].jobId).toBe(first.body.job.enqueuedJobId);
  });

  test("FK45C: simulated disconnect after commit followed by reconnect and reopen finds the committed job without a second enqueue", async () => {
    const seeded = await callInboxPost({
      action: "ingest_signal",
      signal: {
        signalKind: "ci_failed_active_sha",
        targetRef: "ci/fk45c",
        activeSha: "sha-fk45c",
        evidenceSummary: "Browser check failed",
        impactSummary: "Blocks release",
        proposedAction: "Inspect fk45c failure",
        requiredPermission: "read",
      },
    });
    const suggestionId = String(seeded.body.suggestion.suggestionId);

    // Server commits enqueue before client drops connection
    const committed = await callInboxPost({ action: "run", suggestionId });
    expect(committed.status).toBe(200);
    const jobId = String(committed.body.job.enqueuedJobId);

    // Reopen SQLite after simulated disconnect/restart
    closeWorkforceDb(dbDir);

    const reopened = await callInboxGet(wsA, `&jobId=${encodeURIComponent(jobId)}`);
    expect(reopened.status).toBe(200);
    expect(reopened.body.suggestions).toHaveLength(1);
    expect(reopened.body.suggestions[0].state).toBe("accepted");
    expect(reopened.body.suggestions[0].enqueuedJobId).toBe(jobId);
    expect(reopened.body.jobLookup).toMatchObject({
      source: "queue",
      jobId,
      status: "queued",
    });

    // Attempting enqueue again is rejected (no second job created)
    const retry = await callInboxPost({ action: "run", suggestionId });
    expect(retry.status).toBe(409);
    const q = listResidentQueueAndHistory({
      ownerId: "fk45-owner-a",
      workspaceRoot: wsA,
      baseDataDir: dbDir,
    });
    expect(q.queue).toHaveLength(1);
  });
});
