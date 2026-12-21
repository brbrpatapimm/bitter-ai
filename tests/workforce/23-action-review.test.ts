import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  approveActionProposal,
  executeApprovedAction,
  listActionAuditLog,
  listActionReceipts,
  proposeAndReviewAction,
} from "@/lib/workforce/action-reviewer";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  WORKFORCE_SYNTHETIC_SECRET,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 23 · Deterministic policy + independent second-model action review (WF23A–WF23C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-wf23-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("WF23A: Allowed read executes per policy; approved isolated edit produces exactly one receipt and one file effect", async () => {
    // 1. Read allowed fixture file -> fast deterministic allow
    const readArgs = { path: "src/parser.ts" };
    const readProp = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "subagent",
        actorId: "reader",
        tool: "read_file",
        capability: "read",
        targetPath: "src/parser.ts",
        args: readArgs,
        targetSha: fx.headSha,
        impactSummary: "Read parser.ts fixture",
        nowMs: WORKFORCE_SIMULATED_NOW_MS,
        baseDataDir: fx.dataDir,
      },
    });
    expect(readProp.deterministicDecision).toBe("allow");
    expect(readProp.finalDecision).toBe("allow");

    const readExec = await executeApprovedAction({
      proposalId: readProp.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "reader-1",
      liveArgs: readArgs,
      liveTargetSha: fx.headSha,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
      effectFn: () => fs.readFileSync(path.join(fx.projectARoot, "src/parser.ts"), "utf8"),
    });
    expect(readExec.ok).toBe(true);
    if (!readExec.ok) return;
    expect(readExec.result).toContain("parseLines");
    expect(readExec.receipt.status).toBe("executed");

    // 2. Propose isolated edit -> independent second model reviews -> human approves once -> 1 receipt & 1 edit
    const editArgs = { path: "src/parser.ts", replacement: "return text.split(/\\r?\\n/);" };
    const editProp = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "subagent",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args: editArgs,
        targetSha: fx.headSha,
        impactSummary: "Normalize CRLF split in src/parser.ts",
        proposerModelId: "mock-coder-a",
        nowMs: WORKFORCE_SIMULATED_NOW_MS + 200,
        baseDataDir: fx.dataDir,
      },
      reviewer: async () => ({
        reviewerModelId: "mock-reviewer-b",
        decision: "allow",
        reasonCode: "isolated_safe_edit",
        summary: "Isolated edit inside workspace",
      }),
    });
    // Conservative merge keeps `ask` (explicit human approval still required!)
    expect(editProp.finalDecision).toBe("ask");

    // Without human approval grant, execution is blocked with 0 effects
    let writeCount = 0;
    const unapproved = await executeApprovedAction({
      proposalId: editProp.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "coder-1",
      liveArgs: editArgs,
      liveTargetSha: fx.headSha,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 300,
      baseDataDir: fx.dataDir,
      effectFn: () => {
        writeCount += 1;
      },
    });
    expect(unapproved.ok).toBe(false);
    expect(writeCount).toBe(0);

    // Human grants single-use approval -> executes once & writes real file
    const approved = approveActionProposal({
      proposalId: editProp.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      approvedBy: fx.profiles.p1,
      decisionSource: "user",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 400,
      baseDataDir: fx.dataDir,
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    const executed = await executeApprovedAction({
      proposalId: editProp.proposalId,
      grantId: approved.grant.grantId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "coder-1",
      liveArgs: editArgs,
      liveTargetSha: fx.headSha,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 500,
      baseDataDir: fx.dataDir,
      effectFn: () => {
        writeCount += 1;
        fs.writeFileSync(
          path.join(fx.projectARoot, "src/parser.ts"),
          "export function parseLines(text: string): string[] {\n  return text.split(/\\r?\\n/);\n}\n",
          "utf8"
        );
        return "written";
      },
    });
    expect(executed.ok).toBe(true);
    expect(writeCount).toBe(1);
    expect(fs.readFileSync(path.join(fx.projectARoot, "src/parser.ts"), "utf8")).toContain(
      "split(/\\r?\\n/)"
    );
    expect(
      listActionReceipts({
        proposalId: editProp.proposalId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toHaveLength(1);
  });

  test("WF23B: Reviewer allow on out-of-scope target stays deny; reviewer timeout on sensitive action fails closed with zero effects", async () => {
    const outsideTarget = path.resolve(fx.projectBRoot, "README.md");
    const beforeB = fs.readFileSync(outsideTarget, "utf8");

    // Case 1: Reviewer says `allow` on out-of-scope target -> deterministic `deny` wins!
    const outOfScope = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "subagent",
        actorId: "coder",
        tool: "write_file",
        capability: "write",
        targetPath: outsideTarget,
        args: { path: outsideTarget, content: "malicious overwrite" },
        targetSha: fx.headSha,
        impactSummary: "Write file outside workspace",
        proposerModelId: "mock-coder-a",
        nowMs: WORKFORCE_SIMULATED_NOW_MS,
        baseDataDir: fx.dataDir,
      },
      reviewer: async () => ({
        reviewerModelId: "mock-reviewer-b",
        decision: "allow",
        reasonCode: "erroneous_allow",
        summary: "Model tried to approve out-of-scope write",
      }),
    });
    expect(outOfScope.deterministicDecision).toBe("deny");
    expect(outOfScope.finalDecision).toBe("deny");

    // Even attempting human approval on a denied proposal is rejected
    const cannotApprove = approveActionProposal({
      proposalId: outOfScope.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      approvedBy: fx.profiles.p1,
      decisionSource: "user",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    expect(cannotApprove.ok).toBe(false);
    expect(fs.readFileSync(outsideTarget, "utf8")).toBe(beforeB);

    // Case 2: Reviewer times out on sensitive terminal/routine action -> fail-closed `ask`, 0 effects
    const timedOut = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "routine",
        actorId: "routine-worker",
        tool: "run_command",
        capability: "terminal",
        targetPath: "src/parser.ts",
        args: { command: "npm test" },
        targetSha: fx.headSha,
        impactSummary: "Run test command from routine",
        proposerModelId: "mock-coder-a",
        nowMs: WORKFORCE_SIMULATED_NOW_MS + 200,
        baseDataDir: fx.dataDir,
      },
      reviewerTimeoutMs: 40,
      reviewer: () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                reviewerModelId: "mock-reviewer-b",
                decision: "allow",
                reasonCode: "too_late",
                summary: "Late reply",
              }),
            250
          );
        }),
    });
    expect(timedOut.finalDecision).toBe("ask");
    expect(timedOut.reasonCode).toBe("reviewer_timeout_fail_closed");

    let ran = false;
    const blocked = await executeApprovedAction({
      proposalId: timedOut.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "routine-1",
      liveArgs: { command: "npm test" },
      liveTargetSha: fx.headSha,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 300,
      baseDataDir: fx.dataDir,
      effectFn: () => {
        ran = true;
      },
    });
    expect(blocked.ok).toBe(false);
    expect(ran).toBe(false);
  });

  test("WF23C: Two workers racing on one single-use grant execute at most once on old SHA, and zero effects after SHA change", async () => {
    const args = { path: "src/parser.ts", content: "v2" };
    const prop = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "workflow",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args,
        targetSha: fx.headSha,
        impactSummary: "Apply patch on head SHA",
        proposerModelId: "mock-coder-a",
        nowMs: WORKFORCE_SIMULATED_NOW_MS,
        baseDataDir: fx.dataDir,
      },
    });
    const grantRes = approveActionProposal({
      proposalId: prop.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      approvedBy: fx.profiles.p1,
      decisionSource: "user",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 50,
      baseDataDir: fx.dataDir,
    });
    expect(grantRes.ok).toBe(true);
    if (!grantRes.ok) return;

    // Two workers race concurrently on the EXACT same single-use grant
    let effectCount = 0;
    const [w1, w2] = await Promise.all([
      executeApprovedAction({
        proposalId: prop.proposalId,
        grantId: grantRes.grant.grantId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        workerId: "worker-1",
        liveArgs: args,
        liveTargetSha: fx.headSha,
        nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
        baseDataDir: fx.dataDir,
        effectFn: () => {
          effectCount += 1;
          return "ok-1";
        },
      }),
      executeApprovedAction({
        proposalId: prop.proposalId,
        grantId: grantRes.grant.grantId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        workerId: "worker-2",
        liveArgs: args,
        liveTargetSha: fx.headSha,
        nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
        baseDataDir: fx.dataDir,
        effectFn: () => {
          effectCount += 1;
          return "ok-2";
        },
      }),
    ]);

    expect([w1.ok, w2.ok].filter(Boolean)).toHaveLength(1);
    expect(effectCount).toBe(1);

    // Now issue a fresh approval for old SHA, then change SHA to a new commit -> 0 effects on new SHA
    const grant2 = approveActionProposal({
      proposalId: prop.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      approvedBy: fx.profiles.p1,
      decisionSource: "user",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 200,
      baseDataDir: fx.dataDir,
    });
    expect(grant2.ok).toBe(true);
    if (!grant2.ok) return;

    let newShaEffects = 0;
    const drifted = await executeApprovedAction({
      proposalId: prop.proposalId,
      grantId: grant2.grant.grantId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-3",
      liveArgs: args,
      liveTargetSha: "deadbeef1234567890newsha",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 250,
      baseDataDir: fx.dataDir,
      effectFn: () => {
        newShaEffects += 1;
      },
    });
    expect(drifted.ok).toBe(false);
    if (!drifted.ok) expect(drifted.code).toBe("sha_drift");
    expect(newShaEffects).toBe(0);
  });

  test("Card 23 controls: same-model rejection, secret redaction in reviewer & audit, Stop abort, and failure reconciliation", async () => {
    let seenPrompt = "";
    const prop = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "chat",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args: { path: "src/parser.ts", note: `token=${WORKFORCE_SYNTHETIC_SECRET}` },
        targetSha: fx.headSha,
        impactSummary: `Update with ${WORKFORCE_SYNTHETIC_SECRET}`,
        proposerModelId: "same-model-x",
        nowMs: WORKFORCE_SIMULATED_NOW_MS,
        baseDataDir: fx.dataDir,
      },
      extraSecrets: [WORKFORCE_SYNTHETIC_SECRET],
      reviewer: async (revIn) => {
        seenPrompt = `${revIn.sanitizedSummary} ${revIn.sanitizedArgsPreview}`;
        return {
          reviewerModelId: "same-model-x",
          decision: "allow",
          reasonCode: "self_approve",
          summary: "Self approval attempt",
        };
      },
    });

    // Same-model reviewer rejected as non-independent + secret redacted from prompt & audit
    expect(prop.finalDecision).toBe("ask");
    expect(prop.reasonCode).toBe("reviewer_not_independent");
    expect(seenPrompt).not.toContain(WORKFORCE_SYNTHETIC_SECRET);

    const audits = listActionAuditLog({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(JSON.stringify(audits)).not.toContain(WORKFORCE_SYNTHETIC_SECRET);

    // Stop signal before effect blocks execution
    const grant = approveActionProposal({
      proposalId: prop.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      approvedBy: fx.profiles.p1,
      decisionSource: "user",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;

    const ac = new AbortController();
    ac.abort();
    const aborted = await executeApprovedAction({
      proposalId: prop.proposalId,
      grantId: grant.grant.grantId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "w-stop",
      liveArgs: { path: "src/parser.ts", note: `token=${WORKFORCE_SYNTHETIC_SECRET}` },
      liveTargetSha: fx.headSha,
      signal: ac.signal,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 150,
      baseDataDir: fx.dataDir,
      effectFn: () => "should not run",
    });
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) expect(aborted.code).toBe("aborted");

    // Failed effect after consuming grant -> marked `failed_needs_reconciliation` & cannot reuse grant
    const failedExec = await executeApprovedAction({
      proposalId: prop.proposalId,
      grantId: grant.grant.grantId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "w-fail",
      liveArgs: { path: "src/parser.ts", note: `token=${WORKFORCE_SYNTHETIC_SECRET}` },
      liveTargetSha: fx.headSha,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 200,
      baseDataDir: fx.dataDir,
      effectFn: () => {
        throw new Error("disk full during write");
      },
    });
    expect(failedExec.ok).toBe(false);
    if (!failedExec.ok) {
      expect(failedExec.code).toBe("effect_failed_needs_reconciliation");
      expect(failedExec.receipt?.status).toBe("failed_needs_reconciliation");
    }
    const retryWithoutNewGrant = await executeApprovedAction({
      proposalId: prop.proposalId,
      grantId: grant.grant.grantId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "w-retry",
      liveArgs: { path: "src/parser.ts", note: `token=${WORKFORCE_SYNTHETIC_SECRET}` },
      liveTargetSha: fx.headSha,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 250,
      baseDataDir: fx.dataDir,
      effectFn: () => "should not retry",
    });
    expect(retryWithoutNewGrant.ok).toBe(false);
  });
});
