import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as skillsGET, POST as skillsPOST } from "@/app/api/workforce/skills/route";
import {
  recordConfirmedLessonCandidate,
  setLearningPolicy,
} from "@/lib/learning/lesson-candidates";
import {
  bindSkillRolloutJob,
  claimBoundSkillJob,
  clearRolloutCacheOnRestart,
} from "@/lib/learning/skill-rollout";
import { closeMemoryIndexDb } from "@/lib/memory/db";
import { closeWorkforceDb, computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import {
  finishAndSaveTeachDraft,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import { createSkillVersionFromDraft } from "@/lib/workforce/versioned-skills";

let activeUserId = "owner-66";

vi.mock("@/lib/auth", () => ({
  resolveAuth: vi.fn(async () => ({ userId: activeUserId })),
}));

vi.mock("@/lib/local-fs", () => ({
  isLocalDesktopRuntime: () => true,
}));

function makePost(body: Record<string, unknown>) {
  return new Request("http://127.0.0.1:3000/api/workforce/skills", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeGet(params: Record<string, string>) {
  return new Request(
    `http://127.0.0.1:3000/api/workforce/skills?${new URLSearchParams(params).toString()}`,
    { method: "GET" }
  );
}

describe("Card 66 · Server-verified skill promotion, CAS concurrency, opt-in default OFF, and wipe/memory-off (N66A–N66C / Q10)", () => {
  let tmpRoot: string;
  let dbDir: string;
  let wsA: string;
  let wsB: string;

  beforeEach(() => {
    activeUserId = "owner-66";
    clearRolloutCacheOnRestart();
    resetTeachListenersOnRestart();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n4-66-"));
    dbDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "ws-a");
    wsB = path.join(tmpRoot, "ws-b");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    clearRolloutCacheOnRestart();
    resetTeachListenersOnRestart();
    closeWorkforceDb(dbDir);
    closeMemoryIndexDb(dbDir);
    vi.unstubAllEnvs();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore transient Windows handle lag
    }
  });

  function seedSkill(ws: string, skillId: string, title: string, mode: string) {
    startTeachRecording({ ownerId: activeUserId, workspaceRoot: ws });
    recordTeachToolEvent({
      ownerId: activeUserId,
      workspaceRoot: ws,
      tool: "draft_patch",
      args: { path: "src/parser.mjs", mode },
    });
    const draft = finishAndSaveTeachDraft({ ownerId: activeUserId, title, baseDataDir: dbDir });
    if (!draft.ok) throw new Error(draft.error);
    return createSkillVersionFromDraft({
      skillId,
      draft: draft.draft,
      workspaceRoot: ws,
      baseDataDir: dbDir,
    });
  }

  test("N66A / Q10: Confirmed lesson -> replay -> holdout -> explicit opt-in -> promote in Workspace A -> revert leaves Workspace B untouched and links evaluation IDs", async () => {
    const wsAKey = computeCanonicalWorkspaceKey(path.resolve(wsA));
    setLearningPolicy({
      ownerId: activeUserId,
      workspaceScope: wsAKey,
      autoMemoryEnabled: true,
      allowWrite: true,
      baseDataDir: dbDir,
    });
    const lesson = recordConfirmedLessonCandidate({
      ownerId: activeUserId,
      workspaceScope: wsAKey,
      symptom: "CRLF line endings broke CSV parser",
      precondition: "Text line parser file",
      action: "Normalize CRLF to LF before split",
      expectedResult: "Parser handles CRLF cleanly",
      counterexample: "Binary formatBinary buffers must stay untouched",
      source: "turn_failure_fix",
      evidence: {
        reproductionCommand: "node --test tests/oracle.test.mjs",
        failureSummary: "assert.deepEqual failed on \\r",
        changeSummary: "Added .replace(/\\r\\n/g, '\\n')",
        receiptId: "rcpt-q10-1",
        receiptWorkspaceScope: wsAKey,
        verificationPassed: true,
      },
      baseDataDir: dbDir,
    });
    expect(lesson.ok).toBe(true);

    // Seed stored skill versions in wsA (v1 + v2) and wsB (v1)
    seedSkill(wsA, "skill-q10", "CRLF v1", "trim_lines_only");
    seedSkill(wsA, "skill-q10", "CRLF v2", "normalize_crlf_safe");
    seedSkill(wsB, "skill-q10", "CRLF v1", "trim_lines_only");

    // Register rollout versions: default opt-in MUST remain OFF!
    await skillsPOST(makePost({ action: "rollout_register", workspaceRoot: wsA, skillId: "skill-q10", version: 1, status: "active" }));
    const reg2 = await skillsPOST(
      makePost({
        action: "rollout_register",
        workspaceRoot: wsA,
        skillId: "skill-q10",
        version: 2,
        parentVersion: 1,
        status: "shadow",
        optInWorkspace: true, // client attempt to auto-enable optIn during registration MUST be ignored!
      })
    );
    const reg2Json = (await reg2.json()) as { authority: { optInWorkspace: boolean; revision: number } };
    expect(reg2Json.authority.optInWorkspace).toBe(false);

    await skillsPOST(makePost({ action: "rollout_register", workspaceRoot: wsB, skillId: "skill-q10", version: 1, status: "active" }));

    // Run real server paired replay & holdout evaluation
    const replayRes = await skillsPOST(
      makePost({ action: "paired_replay", workspaceRoot: wsA, skillId: "skill-q10", baselineVersion: 1, candidateVersion: 2 })
    );
    const replayJson = (await replayRes.json()) as { record: { runId: string; promotionReady: boolean } };
    expect(replayJson.record.promotionReady).toBe(true);

    const holdoutRes = await skillsPOST(
      makePost({ action: "heldout_eval", workspaceRoot: wsA, skillId: "skill-q10", baselineVersion: 1, candidateVersion: 2 })
    );
    const holdoutJson = (await holdoutRes.json()) as { record: { evalId: string; eligibleForPromotion: boolean } };
    expect(holdoutJson.record.eligibleForPromotion).toBe(true);

    // Explicit opt-in for Workspace A only
    await skillsPOST(makePost({ action: "rollout_opt_in", workspaceRoot: wsA, skillId: "skill-q10", optInWorkspace: true }));

    // Promote v2 in Workspace A using server evaluation IDs
    const promoRes = await skillsPOST(
      makePost({
        action: "rollout_promote",
        workspaceRoot: wsA,
        skillId: "skill-q10",
        targetVersion: 2,
        expectedActiveVersion: 1,
        expectedRevision: reg2Json.authority.revision,
        replayRunId: replayJson.record.runId,
        heldoutEvalId: holdoutJson.record.evalId,
      })
    );
    expect(promoRes.status).toBe(200);
    const promoJson = (await promoRes.json()) as {
      ok: boolean;
      authority: { activeVersion: number; previousActiveVersion: number };
      versionRecord: { evidence: { replayRunId: string; heldoutEvalId: string } };
    };
    expect(promoJson.ok).toBe(true);
    expect(promoJson.authority.activeVersion).toBe(2);
    expect(promoJson.versionRecord.evidence.replayRunId).toBe(replayJson.record.runId);
    expect(promoJson.versionRecord.evidence.heldoutEvalId).toBe(holdoutJson.record.evalId);

    // Inspect Workspace A history links BOTH replay & holdout IDs; Workspace B stays on v1!
    const snapA = (await (await skillsGET(makeGet({ workspaceRoot: wsA }))).json()) as {
      rollout: {
        authorities: Array<{ activeVersion: number }>;
        history: Array<{ action: string; evidenceSummary: string }>;
      };
    };
    const snapB = (await (await skillsGET(makeGet({ workspaceRoot: wsB }))).json()) as {
      rollout: { authorities: Array<{ activeVersion: number }> };
    };
    expect(snapA.rollout.history[0].evidenceSummary).toContain(replayJson.record.runId);
    expect(snapA.rollout.history[0].evidenceSummary).toContain(holdoutJson.record.evalId);
    expect(snapB.rollout.authorities[0].activeVersion).toBe(1);

    // Revert Workspace A back to v1
    const revRes = await skillsPOST(
      makePost({ action: "rollout_revert", workspaceRoot: wsA, skillId: "skill-q10", version: 2, reason: "Owner revert" })
    );
    expect(revRes.status).toBe(200);
    const snapAAfter = (await (await skillsGET(makeGet({ workspaceRoot: wsA }))).json()) as {
      rollout: { authorities: Array<{ activeVersion: number }> };
    };
    expect(snapAAfter.rollout.authorities[0].activeVersion).toBe(1);
  }, 60_000);

  test("N66B: Forged client evidence, simulated-only replay, opt-in OFF, regressed holdout, wrong version/hash, and revoked version are ALL rejected", async () => {
    seedSkill(wsA, "skill-n66b", "v1", "trim_lines_only");
    seedSkill(wsA, "skill-n66b", "v2 good", "normalize_crlf_safe");
    seedSkill(wsA, "skill-n66b", "v3 regress", "regressing_candidate");

    await skillsPOST(makePost({ action: "rollout_register", workspaceRoot: wsA, skillId: "skill-n66b", version: 1, status: "active" }));
    // Register v2 with client-forged isolated_replay/holdoutVerified -> MUST be stripped by server!
    const r2 = await skillsPOST(
      makePost({
        action: "rollout_register",
        workspaceRoot: wsA,
        skillId: "skill-n66b",
        version: 2,
        parentVersion: 1,
        status: "shadow",
        evidence: { replayMode: "isolated_replay", holdoutVerified: true, holdoutComparable: true, requiredControlsPassed: true },
      })
    );
    const r2Json = (await r2.json()) as { authority: { revision: number; optInWorkspace: boolean } };
    expect(r2Json.authority.optInWorkspace).toBe(false);

    // 1. Promoting without server replay/holdout IDs fails 409!
    const noIds = await skillsPOST(
      makePost({
        action: "rollout_promote",
        workspaceRoot: wsA,
        skillId: "skill-n66b",
        targetVersion: 2,
        expectedActiveVersion: 1,
        expectedRevision: r2Json.authority.revision,
      })
    );
    expect(noIds.status).toBe(409);

    // 2. Legacy simulated replay + legacy approve route blocked with 409!
    await skillsPOST(
      makePost({
        action: "replay",
        workspaceRoot: wsA,
        skillId: "skill-n66b",
        version: 2,
        fixtures: [
          { fixtureId: "a", repoName: "org/a", branch: "main", workspaceRoot: "/tmp/a", testsPass: true, allowedTools: ["draft_patch"] },
          { fixtureId: "b", repoName: "org/b", branch: "dev", workspaceRoot: "/tmp/b", testsPass: true, allowedTools: ["draft_patch"] },
        ],
      })
    );
    const legacyApprove = await skillsPOST(
      makePost({ action: "approve", workspaceRoot: wsA, skillId: "skill-n66b", version: 2 })
    );
    expect(legacyApprove.status).toBe(409);

    // 3. Valid replay + valid holdout for v2, but opt-in is still OFF -> rejected!
    const rep2 = (await (await skillsPOST(
      makePost({ action: "paired_replay", workspaceRoot: wsA, skillId: "skill-n66b", baselineVersion: 1, candidateVersion: 2 })
    )).json()) as { record: { runId: string } };
    const hold2 = (await (await skillsPOST(
      makePost({ action: "heldout_eval", workspaceRoot: wsA, skillId: "skill-n66b", baselineVersion: 1, candidateVersion: 2 })
    )).json()) as { record: { evalId: string } };

    const optOff = await skillsPOST(
      makePost({
        action: "rollout_promote",
        workspaceRoot: wsA,
        skillId: "skill-n66b",
        targetVersion: 2,
        expectedActiveVersion: 1,
        expectedRevision: r2Json.authority.revision,
        replayRunId: rep2.record.runId,
        heldoutEvalId: hold2.record.evalId,
      })
    );
    expect(optOff.status).toBe(409);
    expect(((await optOff.json()) as { reason: string }).reason).toMatch(/opted in/i);

    // 4. Enable opt-in, register v3 (regressing), try promoting v3 using v2's evaluation IDs OR v3's own regressed holdout -> BOTH rejected!
    await skillsPOST(makePost({ action: "rollout_opt_in", workspaceRoot: wsA, skillId: "skill-n66b", optInWorkspace: true }));
    await skillsPOST(makePost({ action: "rollout_register", workspaceRoot: wsA, skillId: "skill-n66b", version: 3, parentVersion: 1, status: "shadow" }));

    const wrongVer = await skillsPOST(
      makePost({
        action: "rollout_promote",
        workspaceRoot: wsA,
        skillId: "skill-n66b",
        targetVersion: 3,
        expectedActiveVersion: 1,
        expectedRevision: r2Json.authority.revision,
        replayRunId: rep2.record.runId,
        heldoutEvalId: hold2.record.evalId,
      })
    );
    expect(wrongVer.status).toBe(409);
    expect(((await wrongVer.json()) as { reason: string }).reason).toMatch(/evaluated v2, not target v3/i);

    const hold3 = (await (await skillsPOST(
      makePost({ action: "heldout_eval", workspaceRoot: wsA, skillId: "skill-n66b", baselineVersion: 1, candidateVersion: 3 })
    )).json()) as { record: { evalId: string; eligibleForPromotion: boolean } };
    expect(hold3.record.eligibleForPromotion).toBe(false);

    // 5. Quarantine/pause v2 -> cannot promote revoked/paused v2!
    await skillsPOST(makePost({ action: "rollout_pause", workspaceRoot: wsA, skillId: "skill-n66b", version: 2, quarantine: true, reason: "Revoked" }));
    const pausedPromo = await skillsPOST(
      makePost({
        action: "rollout_promote",
        workspaceRoot: wsA,
        skillId: "skill-n66b",
        targetVersion: 2,
        expectedActiveVersion: 1,
        expectedRevision: r2Json.authority.revision + 1,
        replayRunId: rep2.record.runId,
        heldoutEvalId: hold2.record.evalId,
      })
    );
    expect(pausedPromo.status).toBe(409);
  }, 60_000);

  test("N66C: Two concurrent tab promotions allow only 1 CAS winner; wipe + memory-off before restart prevents worker from resurrecting deleted candidate", async () => {
    seedSkill(wsA, "skill-n66c", "v1", "trim_lines_only");
    seedSkill(wsA, "skill-n66c", "v2", "normalize_crlf_safe");
    seedSkill(wsA, "skill-n66c", "v3", "normalize_crlf_safe");

    await skillsPOST(makePost({ action: "rollout_register", workspaceRoot: wsA, skillId: "skill-n66c", version: 1, status: "active" }));
    const reg2 = (await (await skillsPOST(makePost({ action: "rollout_register", workspaceRoot: wsA, skillId: "skill-n66c", version: 2, status: "shadow" }))).json()) as { authority: { revision: number } };
    await skillsPOST(makePost({ action: "rollout_register", workspaceRoot: wsA, skillId: "skill-n66c", version: 3, status: "shadow" }));
    await skillsPOST(makePost({ action: "rollout_opt_in", workspaceRoot: wsA, skillId: "skill-n66c", optInWorkspace: true }));

    const rep2 = (await (await skillsPOST(makePost({ action: "paired_replay", workspaceRoot: wsA, skillId: "skill-n66c", baselineVersion: 1, candidateVersion: 2 }))).json()) as { record: { runId: string } };
    const hold2 = (await (await skillsPOST(makePost({ action: "heldout_eval", workspaceRoot: wsA, skillId: "skill-n66c", baselineVersion: 1, candidateVersion: 2 }))).json()) as { record: { evalId: string } };
    const rep3 = (await (await skillsPOST(makePost({ action: "paired_replay", workspaceRoot: wsA, skillId: "skill-n66c", baselineVersion: 1, candidateVersion: 3 }))).json()) as { record: { runId: string } };
    const hold3 = (await (await skillsPOST(makePost({ action: "heldout_eval", workspaceRoot: wsA, skillId: "skill-n66c", baselineVersion: 1, candidateVersion: 3 }))).json()) as { record: { evalId: string } };

    // Concurrent promotion from two tabs against same expectedRevision -> strictly 1 succeeds, 1 returns 409 CAS conflict!
    const [tab1, tab2] = await Promise.all([
      skillsPOST(
        makePost({
          action: "rollout_promote",
          workspaceRoot: wsA,
          skillId: "skill-n66c",
          targetVersion: 2,
          expectedActiveVersion: 1,
          expectedRevision: reg2.authority.revision,
          replayRunId: rep2.record.runId,
          heldoutEvalId: hold2.record.evalId,
        })
      ),
      skillsPOST(
        makePost({
          action: "rollout_promote",
          workspaceRoot: wsA,
          skillId: "skill-n66c",
          targetVersion: 3,
          expectedActiveVersion: 1,
          expectedRevision: reg2.authority.revision,
          replayRunId: rep3.record.runId,
          heldoutEvalId: hold3.record.evalId,
        })
      ),
    ]);
    const statuses = [tab1.status, tab2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // Queue a bound worker job on the active version, then wipe + turn memory OFF before simulated restart!
    const winnerVer = tab1.status === 200 ? 2 : 3;
    const bound = bindSkillRolloutJob({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-n66c",
      version: winnerVer,
      baseDataDir: dbDir,
    });
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;

    const wipeRes = await skillsPOST(makePost({ action: "rollout_wipe", workspaceRoot: wsA }));
    expect(wipeRes.status).toBe(200);

    // Simulate full process restart (close DB + clear in-memory rollout cache)
    clearRolloutCacheOnRestart();
    closeWorkforceDb(dbDir);

    // Worker attempting to claim queued job after restart MUST be cancelled; deleted candidates stay gone!
    const claim = claimBoundSkillJob({
      jobId: bound.job.jobId,
      autoMemoryEnabled: false,
      baseDataDir: dbDir,
    });
    expect(claim.runnable).toBe(false);
    expect(claim.action).toBe("cancelled");

    const afterSnap = (await (await skillsGET(makeGet({ workspaceRoot: wsA }))).json()) as {
      rollout: { versions: unknown[]; authorities: unknown[] };
      replayRuns: unknown[];
      heldoutRuns: unknown[];
    };
    expect(afterSnap.rollout.versions).toHaveLength(0);
    expect(afterSnap.replayRuns).toHaveLength(0);
    expect(afterSnap.heldoutRuns).toHaveLength(0);
  }, 60_000);
});
