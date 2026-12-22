import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GET as getReview, POST as postReview } from "@/app/api/workforce/action-review/route";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  approveActionProposal,
  executeApprovedAction,
  listActionReceipts,
  proposeAndReviewAction,
} from "@/lib/workforce/action-reviewer";
import {
  computeFileByteHash,
  executeTypedActionAdapter,
  reconcilePendingActionReceipts,
  validateActionBeforeConsume,
} from "@/lib/workforce/action-executor";

vi.mock("@/lib/auth", () => ({ resolveAuth: async () => ({ userId: "fk33-owner" }) }));
vi.mock("@/lib/local-fs", async (original) => ({
  ...(await original<typeof import("@/lib/local-fs")>()),
  isLocalDesktopRuntime: () => true,
}));

describe("Card 33 · Real action execution with verified disk evidence & Undo (FK33A–FK33C)", () => {
  let tmp: string;
  let dbDir: string;
  let ws: string;

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: ws, encoding: "utf8", windowsHide: true });

  async function callPost(body: Record<string, unknown>) {
    const req = new Request("http://localhost/api/workforce/action-review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, workspaceRoot: ws }),
    });
    const res = await postReview(req);
    return { status: res.status, body: await res.json() };
  }

  async function callGet() {
    const req = new Request(
      `http://localhost/api/workforce/action-review?workspaceRoot=${encodeURIComponent(ws)}`,
      { method: "GET" }
    );
    const res = await getReview(req);
    return { status: res.status, body: await res.json() };
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk33-"));
    dbDir = path.join(tmp, "profile");
    ws = path.join(tmp, "repo");
    fs.mkdirSync(ws, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);

    git("init", "-q");
    git("config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(ws, "parser.ts"), "export const v = 1;\n", "utf8");
    fs.writeFileSync(path.join(ws, "staged.txt"), "initial-staged\n", "utf8");
    git("add", "parser.ts", "staged.txt");
    git(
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
    // Keep a user staged edit intact throughout apply + Undo
    fs.writeFileSync(path.join(ws, "staged.txt"), "user-staged-change\n", "utf8");
    git("add", "staged.txt");
  });

  afterEach(() => {
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("FK33A: T2 approved edit mutates parser v1 -> v2 once, persists verified receipt hashes across reopen, and Undo restores v1 without touching Git staging", async () => {
    const parserPath = path.join(ws, "parser.ts");
    const v1Hash = computeFileByteHash(parserPath);
    const stagedBefore = git("diff", "--cached", "--binary");
    const args = { path: "parser.ts", target: "v = 1", replacement: "v = 2" };

    const prop = await callPost({
      action: "propose",
      origin: "subagent",
      actorId: "coder",
      tool: "edit_file",
      capability: "write",
      targetPath: "parser.ts",
      args,
      targetSha: "sha-100",
      impactSummary: "Bump parser version v1 -> v2",
    });
    expect(prop.status).toBe(201);
    expect(prop.body.proposal.finalDecision).toBe("ask");
    expect(prop.body.proposal.baseFileHash).toBe(v1Hash);
    const proposalId = String(prop.body.proposal.proposalId);

    // Separate preview does NOT mutate disk
    const prev = await callPost({ action: "preview", proposalId, args });
    expect(prev.status).toBe(200);
    expect(prev.body.preview.previewOnly).toBe(true);
    expect(prev.body.preview.wouldApply).toBe(true);
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const v = 1;");

    const appr = await callPost({ action: "approve", proposalId });
    expect(appr.status).toBe(200);
    const grantId = String(appr.body.grant.grantId);

    const exec1 = await callPost({
      action: "execute",
      proposalId,
      grantId,
      workerId: "w-fk33",
      args,
      targetSha: "sha-100",
    });
    expect(exec1.status).toBe(200);
    expect(exec1.body.result.applied).toBe(true);
    expect(exec1.body.result.effectStatus).toBe("applied");
    expect(exec1.body.result.beforeHash).toBe(v1Hash);
    expect(exec1.body.result.afterHash).toBe(computeFileByteHash(parserPath));
    expect(exec1.body.result.afterHash).not.toBe(v1Hash);
    expect(exec1.body.result.checkpointId).toBeTruthy();
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const v = 2;");

    // Second execute returns 409 and does NOT write again
    const exec2 = await callPost({
      action: "execute",
      proposalId,
      grantId,
      workerId: "w-fk33-dup",
      args,
      targetSha: "sha-100",
    });
    expect(exec2.status).toBe(409);

    // Reopen SQLite and read receipt back via GET
    closeWorkforceDb(dbDir);
    const listed = await callGet();
    expect(listed.status).toBe(200);
    const rcpt = listed.body.receipts.find(
      (r: { proposalId: string }) => r.proposalId === proposalId
    );
    expect(rcpt).toBeDefined();
    expect(rcpt.effectStatus).toBe("applied");
    expect(rcpt.beforeHash).toBe(v1Hash);
    expect(rcpt.afterHash).toBe(computeFileByteHash(parserPath));
    expect(rcpt.checkpointId).toBeTruthy();

    // Undo restores v1 cleanly while preserving Git staging untouched
    const undo = await callPost({ action: "undo", receiptId: rcpt.receiptId });
    expect(undo.status).toBe(200);
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const v = 1;");
    expect(computeFileByteHash(parserPath)).toBe(v1Hash);
    expect(git("diff", "--cached", "--binary")).toBe(stagedBefore);
  });

  test("FK33B: External target modification after approval or unsupported tool is blocked and never reports applied", async () => {
    const parserPath = path.join(ws, "parser.ts");
    const args = { path: "parser.ts", target: "v = 1", replacement: "v = 2" };

    // Case 1: Target file modified externally after approval -> blocked/conflict
    const prop = await callPost({
      action: "propose",
      origin: "subagent",
      actorId: "coder",
      tool: "edit_file",
      capability: "write",
      targetPath: "parser.ts",
      args,
      targetSha: "sha-100",
      impactSummary: "Edit parser",
    });
    const proposalId = String(prop.body.proposal.proposalId);
    const appr = await callPost({ action: "approve", proposalId });
    const grantId = String(appr.body.grant.grantId);

    // External editor changes parser.ts on disk before execute
    fs.writeFileSync(parserPath, "export const v = 1; // manual edit\n", "utf8");
    const execDrift = await callPost({
      action: "execute",
      proposalId,
      grantId,
      workerId: "w-drift",
      args,
      targetSha: "sha-100",
    });
    expect(execDrift.status).toBe(409);
    expect(execDrift.body.ok).toBe(false);
    expect(execDrift.body.code).toBe("target_file_drifted");
    expect(fs.readFileSync(parserPath, "utf8")).toBe("export const v = 1; // manual edit\n");

    // Case 2: Tool without registered typed adapter -> 422 unsupported_tool, never applied
    const unsupArgs = { command: "echo hi" };
    const unsupProp = await callPost({
      action: "propose",
      origin: "subagent",
      actorId: "coder",
      tool: "unregistered_custom_mutator",
      capability: "write",
      targetPath: "parser.ts",
      args: unsupArgs,
      targetSha: "sha-100",
      impactSummary: "Run unsupported tool",
    });
    const unsupId = String(unsupProp.body.proposal.proposalId);
    const unsupAppr = await callPost({ action: "approve", proposalId: unsupId });
    const unsupExec = await callPost({
      action: "execute",
      proposalId: unsupId,
      grantId: unsupAppr.body.grant.grantId,
      workerId: "w-unsup",
      args: unsupArgs,
      targetSha: "sha-100",
    });
    expect(unsupExec.status).toBe(422);
    expect(unsupExec.body.ok).toBe(false);
    expect(unsupExec.body.code).toBe("unsupported_tool");
    expect(unsupExec.body.result?.applied).not.toBe(true);
  });

  test("FK33C: Crash after disk write before SQLite ack reconciles on DB reopen to one applied receipt and one checkpoint with zero second write", async () => {
    const parserPath = path.join(ws, "parser.ts");
    const args = { path: "parser.ts", target: "v = 1", replacement: "v = 2" };
    const proposal = await proposeAndReviewAction({
      input: {
        ownerId: "fk33-owner",
        workspaceRoot: ws,
        origin: "subagent",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "parser.ts",
        args,
        targetSha: "sha-crash",
        impactSummary: "Crash test edit",
        baseDataDir: dbDir,
      },
      reviewer: null,
    });
    const appr = approveActionProposal({
      proposalId: proposal.proposalId,
      ownerId: "fk33-owner",
      workspaceRoot: ws,
      approvedBy: "fk33-owner",
      decisionSource: "user",
      baseDataDir: dbDir,
    });
    expect(appr.ok).toBe(true);
    if (!appr.ok) return;

    let writeExecutions = 0;
    await expect(
      executeApprovedAction({
        proposalId: proposal.proposalId,
        grantId: appr.grant.grantId,
        ownerId: "fk33-owner",
        workspaceRoot: ws,
        workerId: "w-crash",
        liveArgs: args,
        liveTargetSha: "sha-crash",
        baseDataDir: dbDir,
        validateBeforeConsume: (p) =>
          validateActionBeforeConsume({ proposal: p, workspaceRoot: ws, liveArgs: args }),
        onAfterEffectBeforeAck: () => {
          throw new Error("SIMULATED_CRASH_AFTER_WRITE_BEFORE_ACK");
        },
        effectFn: async (p) => {
          writeExecutions++;
          return executeTypedActionAdapter({
            proposal: p,
            ownerId: "fk33-owner",
            workspaceRoot: ws,
            liveArgs: args,
            baseDataDir: dbDir,
          });
        },
      })
    ).rejects.toThrow("SIMULATED_CRASH_AFTER_WRITE_BEFORE_ACK");

    expect(writeExecutions).toBe(1);
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const v = 2;");

    // Simulate process restart / DB reopen
    closeWorkforceDb(dbDir);
    const beforeReconcile = listActionReceipts({
      proposalId: proposal.proposalId,
      ownerId: "fk33-owner",
      workspaceRoot: ws,
      baseDataDir: dbDir,
    });
    expect(beforeReconcile).toHaveLength(1);
    expect(beforeReconcile[0].status).toBe("intent");
    expect(beforeReconcile[0].checkpointId).toBeTruthy();

    // Reconcile verifies actual disk bytes without writing again
    const rec = reconcilePendingActionReceipts({
      ownerId: "fk33-owner",
      workspaceRoot: ws,
      proposalId: proposal.proposalId,
      baseDataDir: dbDir,
    });
    expect(rec.reconciledApplied).toHaveLength(1);
    expect(rec.needsRecovery).toHaveLength(0);
    expect(rec.reconciledApplied[0].effectStatus).toBe("applied");
    expect(rec.reconciledApplied[0].checkpointId).toBeTruthy();
    expect(writeExecutions).toBe(1);

    // Retry with same grant still fails 409 (already consumed)
    const retry = await callPost({
      action: "execute",
      proposalId: proposal.proposalId,
      grantId: appr.grant.grantId,
      workerId: "w-retry",
      args,
      targetSha: "sha-crash",
    });
    expect(retry.status).toBe(409);
  });
});
