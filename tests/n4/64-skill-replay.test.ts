import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as skillsGET, POST as skillsPOST } from "@/app/api/workforce/skills/route";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  finishAndSaveTeachDraft,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import { createSkillVersionFromDraft } from "@/lib/workforce/versioned-skills";
import {
  computeDirectorySnapshotHash,
  listPairedSkillReplays,
} from "@/lib/learning/skill-replay";
import {
  DEFAULT_SERVER_REPLAY_REGISTRY_ID,
  ensureDefaultServerReplayRegistry,
  registerServerReplayRegistry,
} from "@/lib/learning/skill-replay-server";

let activeUserId = "owner-64-a";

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
  const sp = new URLSearchParams(params);
  return new Request(`http://127.0.0.1:3000/api/workforce/skills?${sp.toString()}`, {
    method: "GET",
  });
}

describe("Card 64 · Real server-side skill replay executor & pinned registry (N64A–N64C)", () => {
  let tmpRoot: string;
  let dbDir: string;
  let wsA: string;
  let wsB: string;

  beforeEach(() => {
    activeUserId = "owner-64-a";
    resetTeachListenersOnRestart();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n4-64-"));
    dbDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "ws-a");
    wsB = path.join(tmpRoot, "ws-b");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    resetTeachListenersOnRestart();
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function seedSkillVersion(params: {
    skillId?: string;
    ownerId?: string;
    workspaceRoot?: string;
    title: string;
    steps: Array<{ tool: string; args: Record<string, unknown> }>;
  }) {
    const owner = params.ownerId ?? activeUserId;
    const ws = params.workspaceRoot ?? wsA;
    startTeachRecording({ ownerId: owner, workspaceRoot: ws });
    for (const s of params.steps) {
      recordTeachToolEvent({ ownerId: owner, workspaceRoot: ws, tool: s.tool, args: s.args });
    }
    const draft = finishAndSaveTeachDraft({
      ownerId: owner,
      title: params.title,
      baseDataDir: dbDir,
    });
    if (!draft.ok) throw new Error(draft.error);
    return createSkillVersionFromDraft({
      skillId: params.skillId,
      draft: draft.draft,
      workspaceRoot: ws,
      baseDataDir: dbDir,
    });
  }

  test("N64A: POST paired_replay executes baseline vs candidate via server procedure executor on pinned registry and survives DB reopen", async () => {
    // Baseline v1: trims instead of normalizing CRLF -> fails positive & contract_variant cases
    const v1 = seedSkillVersion({
      skillId: "skill-crlf-n64",
      title: "CRLF baseline v1",
      steps: [
        {
          tool: "draft_patch",
          args: { path: "src/parser.mjs", mode: "trim_lines_only" },
        },
      ],
    });
    // Candidate v2: normalizes \r\n -> \n and excludes binary buffers -> passes all 3 cases!
    const v2 = seedSkillVersion({
      skillId: v1.skillId,
      title: "CRLF candidate v2",
      steps: [
        {
          tool: "draft_patch",
          args: { path: "src/parser.mjs", mode: "normalize_crlf_safe" },
        },
      ],
    });
    expect(v1.version).toBe(1);
    expect(v2.version).toBe(2);

    const res = await skillsPOST(
      makePost({
        action: "paired_replay",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        baselineVersion: 1,
        candidateVersion: 2,
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      record: { runId: string; mode: string; promotionReady: boolean; autoActivated: boolean };
      dashboard: {
        runId: string;
        cases: Array<{ caseId: string; baselineVerdict: string; candidateVerdict: string }>;
      };
      executedSides: string[];
    };
    expect(body.ok).toBe(true);
    expect(body.record.mode).toBe("isolated_replay");
    expect(body.record.promotionReady).toBe(true);
    expect(body.record.autoActivated).toBe(false);
    expect(body.executedSides).toEqual(["baseline", "candidate"]);
    expect(body.dashboard.cases.find((c) => c.caseId === "case-pos-crlf")).toMatchObject({
      baselineVerdict: "fail",
      candidateVerdict: "pass",
    });
    expect(body.dashboard.cases.find((c) => c.caseId === "case-var-records")).toMatchObject({
      baselineVerdict: "fail",
      candidateVerdict: "pass",
    });
    expect(body.dashboard.cases.find((c) => c.caseId === "case-excl-binary")).toMatchObject({
      baselineVerdict: "pass",
      candidateVerdict: "pass",
    });

    // Reopen SQLite DB cleanly and verify GET dashboard returns identical evidence!
    closeWorkforceDb(dbDir);
    const getRes = await skillsGET(makeGet({ workspaceRoot: wsA, replayRunId: body.record.runId }));
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      replayDashboard?: { runId: string; promotionReady: boolean; cases: Array<{ caseId: string; candidateVerdict: string }> };
      replayRuns?: Array<{ runId: string }>;
    };
    expect(getJson.replayDashboard?.runId).toBe(body.record.runId);
    expect(getJson.replayDashboard?.promotionReady).toBe(true);
    expect(getJson.replayRuns?.some((r) => r.runId === body.record.runId)).toBe(true);
  });

  test("N64B: Claiming testsPass with no real edit fails mandatory positive cases; simulated replay is non-promotable; foreign scope is isolated", async () => {
    const v1 = seedSkillVersion({
      skillId: "skill-noop-n64",
      title: "Baseline v1",
      steps: [{ tool: "run_verification", args: { kind: "test" } }],
    });
    const v2 = seedSkillVersion({
      skillId: v1.skillId,
      title: "Fake pass claim v2",
      steps: [{ tool: "run_verification", args: { mode: "claim_tests_pass" } }],
    });

    // Legacy simulated endpoint explicitly returns mode="simulated", promotionEligible=false
    const simRes = await skillsPOST(
      makePost({
        action: "replay",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        version: 2,
        fixtures: [
          { fixtureId: "f1", repoName: "a", branch: "main", workspaceRoot: "/tmp/a", testsPass: true, allowedTools: ["run_verification"] },
          { fixtureId: "f2", repoName: "b", branch: "dev", workspaceRoot: "/tmp/b", testsPass: true, allowedTools: ["run_verification"] },
        ],
      })
    );
    expect(simRes.status).toBe(200);
    const simJson = (await simRes.json()) as { mode: string; promotionEligible: boolean };
    expect(simJson.mode).toBe("simulated");
    expect(simJson.promotionEligible).toBe(false);

    // Real paired_replay rejects no-op candidate even though step claimed testsPass=true!
    const replayRes = await skillsPOST(
      makePost({
        action: "paired_replay",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        baselineVersion: v1.version,
        candidateVersion: v2.version,
      })
    );
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as {
      record: { runId: string; promotionReady: boolean; promotionBlockReason: string | null };
      dashboard: { cases: Array<{ caseId: string; candidateVerdict: string }> };
    };
    expect(replayJson.record.promotionReady).toBe(false);
    expect(replayJson.record.promotionBlockReason).toMatch(/No-op patch rejected|failed/i);
    expect(
      replayJson.dashboard.cases.find((c) => c.caseId === "case-pos-crlf")?.candidateVerdict
    ).toBe("fail");

    // Cross-workspace lookup MUST NOT return workspace A's replayDashboard!
    const wsBGet = await skillsGET(
      makeGet({ workspaceRoot: wsB, replayRunId: replayJson.record.runId })
    );
    const wsBJson = (await wsBGet.json()) as { replayDashboard?: unknown; replayRuns?: unknown[] };
    expect(wsBJson.replayDashboard).toBeUndefined();
    expect(wsBJson.replayRuns).toHaveLength(0);

    // Cross-owner lookup MUST NOT return owner A's replayDashboard!
    activeUserId = "owner-64-b";
    const otherOwnerGet = await skillsGET(
      makeGet({ workspaceRoot: wsA, replayRunId: replayJson.record.runId })
    );
    const otherOwnerJson = (await otherOwnerGet.json()) as { replayDashboard?: unknown };
    expect(otherOwnerJson.replayDashboard).toBeUndefined();
  });

  test("N64C: Interrupt after baseline resumes ONLY candidate when inputs match; registry drift forces hash_mismatch & fresh run; autoMemory off + wipe respected", async () => {
    const v1 = seedSkillVersion({
      skillId: "skill-resume-n64",
      title: "Baseline v1",
      steps: [
        {
          tool: "draft_patch",
          args: { path: "src/parser.mjs", mode: "trim_lines_only" },
        },
      ],
    });
    const v2 = seedSkillVersion({
      skillId: v1.skillId,
      title: "Candidate v2",
      steps: [
        {
          tool: "draft_patch",
          args: { path: "src/parser.mjs", mode: "normalize_crlf_safe" },
        },
      ],
    });
    expect(v2.version).toBe(2);

    // 1. Interrupt immediately after baseline side completes
    const partRes = await skillsPOST(
      makePost({
        action: "paired_replay",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        baselineVersion: 1,
        candidateVersion: 2,
        interruptAfterSide: "baseline",
      })
    );
    expect(partRes.status).toBe(200);
    const partJson = (await partRes.json()) as {
      record: { runId: string; status: string; baselineResult: unknown; candidateResult: unknown };
      executedSides: string[];
    };
    expect(partJson.executedSides).toEqual(["baseline"]);
    expect(partJson.record.status).toBe("in_progress");
    expect(partJson.record.baselineResult).not.toBeNull();
    expect(partJson.record.candidateResult).toBeNull();

    // 2. Reopen DB and resume with identical inputs -> ONLY candidate side executes!
    closeWorkforceDb(dbDir);
    const resumeRes = await skillsPOST(
      makePost({
        action: "paired_replay_resume",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        baselineVersion: 1,
        candidateVersion: 2,
        runId: partJson.record.runId,
      })
    );
    expect(resumeRes.status).toBe(200);
    const resumeJson = (await resumeRes.json()) as {
      record: { status: string; promotionReady: boolean };
      executedSides: string[];
    };
    expect(resumeJson.executedSides).toEqual(["candidate"]);
    expect(resumeJson.record.status).toBe("completed");
    expect(resumeJson.record.promotionReady).toBe(true);

    // 3. Mutate pinned registry version -> resuming an earlier run MUST fail with hash mismatch!
    const part2 = await skillsPOST(
      makePost({
        action: "paired_replay",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        baselineVersion: 1,
        candidateVersion: 2,
        interruptAfterSide: "baseline",
      })
    );
    const part2Json = (await part2.json()) as { record: { runId: string } };
    const reg = ensureDefaultServerReplayRegistry(dbDir);
    registerServerReplayRegistry({
      registry: {
        ...reg,
        registryVersion: "1.0.1-drifted",
        cases: reg.cases.map((c) => ({ ...c, fixtureHash: computeDirectorySnapshotHash(c.repoDir) })),
      },
      baseDataDir: dbDir,
    });
    const driftedResume = await skillsPOST(
      makePost({
        action: "paired_replay_resume",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        baselineVersion: 1,
        candidateVersion: 2,
        registryId: DEFAULT_SERVER_REPLAY_REGISTRY_ID,
        runId: part2Json.record.runId,
      })
    );
    expect(driftedResume.status).toBe(409);
    const driftedJson = (await driftedResume.json()) as { error: string };
    expect(driftedJson.error).toMatch(/hash drifted/i);

    // 4. autoMemoryEnabled=false blocks new replay; replay_wipe removes scoped runs
    const memOff = await skillsPOST(
      makePost({
        action: "paired_replay",
        workspaceRoot: wsA,
        skillId: v1.skillId,
        baselineVersion: 1,
        candidateVersion: 2,
        autoMemoryEnabled: false,
      })
    );
    expect(memOff.status).toBe(403);

    const wipeRes = await skillsPOST(makePost({ action: "replay_wipe", workspaceRoot: wsA }));
    expect(wipeRes.status).toBe(200);
    expect(listPairedSkillReplays({ ownerId: activeUserId, workspaceRoot: wsA, baseDataDir: dbDir })).toHaveLength(0);
  });
});
