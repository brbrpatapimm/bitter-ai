import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GET as getInbox, POST as postInbox } from "@/app/api/workforce/inbox/route";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  confirmAndRunSuggestion,
  listProactiveSuggestions,
  reconcilePendingSuggestionDispatches,
} from "@/lib/workforce/proactive-inbox";
import {
  claimNextResidentJobs,
  claimResidentDispatcherLease,
  completeResidentJobWithAck,
  enqueueResidentJob,
  listResidentQueueAndHistory,
} from "@/lib/workforce/resident-worker";

vi.mock("@/lib/auth", () => ({ resolveAuth: async () => ({ userId: "fk34-owner" }) }));
vi.mock("@/lib/local-fs", async (original) => ({
  ...(await original<typeof import("@/lib/local-fs")>()),
  isLocalDesktopRuntime: () => true,
}));

describe("Card 34 · Durable proactive inbox queue & crash recovery (FK34A–FK34C)", () => {
  let tmp: string;
  let dbDir: string;
  let ws: string;

  const scope = () => ({ ownerId: "fk34-owner", workspaceRoot: ws, baseDataDir: dbDir });

  async function post(body: Record<string, unknown>) {
    const req = new Request("http://localhost/api/workforce/inbox", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, workspaceRoot: ws }),
    });
    const res = await postInbox(req);
    return { status: res.status, body: await res.json() };
  }

  async function seedSuggestion(): Promise<string> {
    const res = await post({
      action: "ingest_signal",
      signal: {
        signalKind: "ci_failed_active_sha",
        targetRef: "ci/unit",
        activeSha: "sha-fk34",
        evidenceSummary: "Unit suite failed",
        impactSummary: "Blocks merge",
        proposedAction: "Investigate unit failure",
        requiredPermission: "read",
      },
    });
    expect(res.status).toBe(200);
    return String(res.body.suggestion.suggestionId);
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk34-"));
    dbDir = path.join(tmp, "profile");
    ws = path.join(tmp, "repo");
    fs.mkdirSync(ws, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("FK34A: T1 & T3 durable enqueue survives reopen, double-click from two tabs produces 1 job, and worker completion appears in history", async () => {
    const suggestionId = await seedSuggestion();

    // Two tabs clicking Run on the same suggestion
    const tab1 = await post({
      action: "run",
      suggestionId,
      liveEvidenceValid: true,
      hasRequiredPermission: true,
    });
    const tab2 = await post({
      action: "run",
      suggestionId,
      liveEvidenceValid: true,
      hasRequiredPermission: true,
    });
    expect(tab1.status).toBe(200);
    expect(tab2.status).toBe(409);
    expect(tab1.body.suggestion.state).toBe("accepted");
    const jobId = String(tab1.body.job.enqueuedJobId);
    expect(jobId).toMatch(/^rjob_/);

    // Reopen SQLite -> durable job is present in resident_job_queue
    closeWorkforceDb(dbDir);
    const afterReopen = listResidentQueueAndHistory(scope());
    expect(afterReopen.queue.map((j) => j.jobId)).toEqual([jobId]);

    // Worker claims and finishes the job -> lookup finds it in history
    const lease = claimResidentDispatcherLease({ ...scope(), workerId: "w-34" });
    expect(lease.acquired).toBe(true);
    const claimed = claimNextResidentJobs({
      ...scope(),
      workerId: "w-34",
      expectedGeneration: lease.lease.generation,
    });
    expect(claimed.claimed.map((j) => j.jobId)).toEqual([jobId]);

    const completed = completeResidentJobWithAck({
      ...scope(),
      jobId,
      workerId: "w-34",
      expectedGeneration: lease.lease.generation,
      summary: "Investigated CI failure on sha-fk34",
    });
    expect(completed).toBe(true);

    // GET /api/workforce/inbox?jobId=... resolves completed history entry
    closeWorkforceDb(dbDir);
    const getReq = new Request(
      `http://localhost/api/workforce/inbox?workspaceRoot=${encodeURIComponent(ws)}&jobId=${encodeURIComponent(jobId)}`
    );
    const getRes = await getInbox(getReq);
    const getJson = await getRes.json();
    expect(getJson.jobLookup).toMatchObject({
      source: "history",
      jobId,
      status: "completed",
    });
  });

  test("FK34B: T4 enqueue failure before insert leaves suggestion recoverable and retryable; T5 stale suggestion remains rejected", async () => {
    const suggestionId = await seedSuggestion();
    let attempts = 0;

    expect(() =>
      confirmAndRunSuggestion({
        ...scope(),
        suggestionId,
        hasRequiredPermission: true,
        liveVerifyEvidenceStillValid: () => ({ valid: true }),
        enqueueJobFn: () => {
          attempts++;
          throw new Error("simulated queue unavailable before insert");
        },
      })
    ).toThrow("simulated queue unavailable");
    expect(attempts).toBe(1);

    closeWorkforceDb(dbDir);
    const afterFail = listProactiveSuggestions({ ...scope(), includeClosed: true }).find(
      (s) => s.suggestionId === suggestionId
    );
    expect(afterFail).toBeDefined();
    expect(afterFail?.state).toBe("active");
    expect(afterFail?.dispatchError).toContain("simulated queue unavailable");
    expect(listResidentQueueAndHistory(scope()).queue).toHaveLength(0);

    // Recovery retry now succeeds and inserts exactly 1 durable job
    const recovered = await post({
      action: "run",
      suggestionId,
      liveEvidenceValid: true,
      hasRequiredPermission: true,
    });
    expect(recovered.status).toBe(200);
    expect(recovered.body.suggestion.state).toBe("accepted");
    expect(listResidentQueueAndHistory(scope()).queue).toHaveLength(1);

    // T5: stale suggestion stays blocked (409) with 0 new jobs
    const staleSugg = await post({
      action: "ingest_signal",
      signal: {
        signalKind: "ci_failed_active_sha",
        targetRef: "ci/lint",
        activeSha: "sha-stale",
        evidenceSummary: "Lint failed",
        impactSummary: "Blocks merge",
        proposedAction: "Fix lint",
        requiredPermission: "read",
      },
    });
    const staleRun = await post({
      action: "run",
      suggestionId: staleSugg.body.suggestion.suggestionId,
      liveEvidenceValid: false,
      hasRequiredPermission: true,
    });
    expect(staleRun.status).toBe(409);
    expect(listResidentQueueAndHistory(scope()).queue).toHaveLength(1);
  });

  test("FK34C: Crash after durable insert before SQLite ack reconciles on reopen to exactly 1 job and 0 orphans", async () => {
    const suggestionId = await seedSuggestion();
    let insertedJobId = "";

    expect(() =>
      confirmAndRunSuggestion({
        ...scope(),
        suggestionId,
        hasRequiredPermission: true,
        liveVerifyEvidenceStillValid: () => ({ valid: true }),
        enqueueJobFn: (s, { effectKey }) => {
          const job = enqueueResidentJob({
            ...scope(),
            title: s.proposedAction,
            effectKey,
          });
          insertedJobId = job.jobId;
          return { enqueuedJobId: job.jobId };
        },
        onAfterInsertBeforeAck: () => {
          throw new Error("SIMULATED_CRASH_AFTER_INSERT_BEFORE_ACK");
        },
      })
    ).toThrow("SIMULATED_CRASH_AFTER_INSERT_BEFORE_ACK");

    expect(insertedJobId).toMatch(/^rjob_/);

    // Reopen DB: suggestion is in pending_dispatch, durable job is already in queue
    closeWorkforceDb(dbDir);
    const pending = listProactiveSuggestions({ ...scope(), includeClosed: true }).find(
      (s) => s.suggestionId === suggestionId
    );
    expect(pending?.state).toBe("pending_dispatch");

    // Reconcile promotes pending_dispatch -> accepted bound to the exact existing jobId without duplicate enqueue
    const rec = reconcilePendingSuggestionDispatches(scope());
    expect(rec.promotedAccepted).toHaveLength(1);
    expect(rec.revertedActionable).toHaveLength(0);
    expect(rec.promotedAccepted[0].state).toBe("accepted");
    expect(rec.promotedAccepted[0].enqueuedJobId).toBe(insertedJobId);

    const rows = listResidentQueueAndHistory(scope());
    expect(rows.queue).toHaveLength(1);
    expect(rows.queue[0].jobId).toBe(insertedJobId);
  });
});
