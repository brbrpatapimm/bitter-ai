import { afterAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  closeMemoryIndexDb,
  computeMemoryVersionHash,
  correctEpisodicMemory,
  deleteMemoriesByWorkspaceScopeConfirmed,
  deleteScopedMemoryById,
  exportScopedMemories,
  getMemoryScopeGeneration,
  listScopedEpisodicMemories,
  MEMORY_TTL_MS,
  recallRelevantMemories,
  rebuildMemoryFtsIndex,
  upsertEpisodicMemory,
} from "@/lib/memory-index";
import { openMemoryIndexDb } from "@/lib/memory/db";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { learnFromChatTurn } from "@/lib/chat/turn-learning";

const rootDir = mkdtempSync(join(tmpdir(), "bitter-ad14-lifecycle-"));
afterAll(() => {
  closeMemoryIndexDb();
  try {
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Ignore transient Windows WAL handle release delay
  }
});

describe("Card 14 — Memory provenance, TTL boundaries, optimistic conflicts, tombstones, and auto-memory OFF", () => {
  it("enforces exact TTL boundaries (before/equal/after), preserves confirmedAt on recall hits, and blocks stale/out-of-scope file claims", () => {
    const dataDir = mkdtempSync(join(rootDir, "ttl-"));
    const workDir = mkdtempSync(join(rootDir, "ws-"));
    const scope = "workspace:ws-ttl";
    const t0 = 1_750_000_000_000;

    // File-backed code-verified fact
    const codeFile = join(workDir, "src-auth.ts");
    const v1Text = "export const AUTH_V1 = true;\n";
    writeFileSync(codeFile, v1Text, "utf8");
    const v1Hash = crypto.createHash("sha256").update(Buffer.from(v1Text, "utf8")).digest("hex");

    const hyp = upsertEpisodicMemory({
      scope,
      category: "episode",
      memoryKind: "hypothesis",
      sourceKind: "inferred",
      title: "Hypothesis retry jitter",
      content: "Hypothesis retry jitter timeout threshold is 5 seconds.",
      nowMs: t0,
      baseDataDir: dataDir,
    });
    expect(hyp.ok).toBe(true);
    const expiry = t0 + MEMORY_TTL_MS.hypothesis!;

    // Strictly BEFORE expiry -> recalled
    expect(recallRelevantMemories("retry jitter timeout", { workspaceScope: scope, nowMs: expiry - 1, baseDataDir: dataDir })).toHaveLength(1);
    // EXACTLY EQUAL to expiry -> expired!
    expect(recallRelevantMemories("retry jitter timeout", { workspaceScope: scope, nowMs: expiry, baseDataDir: dataDir })).toHaveLength(0);
    // AFTER expiry -> expired!
    expect(recallRelevantMemories("retry jitter timeout", { workspaceScope: scope, nowMs: expiry + 1000, baseDataDir: dataDir })).toHaveLength(0);

    // Re-upserting with identical text after expiry must NOT revive the expired row's ID
    const reAdded = upsertEpisodicMemory({
      scope,
      category: "episode",
      memoryKind: "hypothesis",
      sourceKind: "inferred",
      title: "Hypothesis retry jitter",
      content: "Hypothesis retry jitter timeout threshold is 5 seconds.",
      nowMs: expiry + 5000,
      baseDataDir: dataDir,
    });
    expect(reAdded.ok).toBe(true);
    expect(reAdded.action).toBe("inserted");
    expect(reAdded.id).not.toBe(hyp.id);

    // Recall hits never mutate confirmedAt
    const pref = upsertEpisodicMemory({
      scope,
      category: "preference",
      memoryKind: "preference",
      sourceKind: "user_confirmed",
      title: "Concise replies",
      content: "Always keep release notes concise and factual.",
      nowMs: t0,
      baseDataDir: dataDir,
    });
    expect(pref.ok).toBe(true);
    const beforeHit = listScopedEpisodicMemories(scope, { baseDataDir: dataDir, nowMs: t0 + 1000 })
      .find((m) => m.id === pref.id);
    const recalled = recallRelevantMemories("release notes concise", {
      workspaceScope: scope,
      nowMs: t0 + 10_000,
      baseDataDir: dataDir,
    });
    expect(recalled).toHaveLength(1);
    const afterHit = listScopedEpisodicMemories(scope, { baseDataDir: dataDir, nowMs: t0 + 10_000 })
      .find((m) => m.id === pref.id);
    expect(afterHit?.confirmedAt).toBe(beforeHit?.confirmedAt);
    expect(afterHit?.hitCount).toBe(beforeHit!.hitCount + 1);

    // Code-verified fact withheld if workspaceRoot is missing, out-of-scope, or file mutated
    const codeMem = upsertEpisodicMemory({
      scope,
      category: "fact",
      memoryKind: "fact",
      sourceKind: "code_verified",
      title: "Auth constant version",
      content: "AUTH_V1 flag controls legacy auth path in src-auth.ts.",
      filePath: "src-auth.ts",
      fileHash: v1Hash,
      nowMs: t0,
      baseDataDir: dataDir,
    });
    expect(codeMem.ok).toBe(true);
    // Without workspaceRoot -> cannot verify code claim -> withheld
    expect(recallRelevantMemories("AUTH_V1 legacy auth", { workspaceScope: scope, nowMs: t0 + 10, baseDataDir: dataDir })).toHaveLength(0);
    // With matching workspaceRoot & unchanged disk file -> recalled!
    expect(recallRelevantMemories("AUTH_V1 legacy auth", { workspaceScope: scope, workspaceRoot: workDir, nowMs: t0 + 10, baseDataDir: dataDir })).toHaveLength(1);
    // Mutate file on disk -> immediately withheld & superseded
    writeFileSync(codeFile, "export const AUTH_V2 = true;\n", "utf8");
    expect(recallRelevantMemories("AUTH_V1 legacy auth", { workspaceScope: scope, workspaceRoot: workDir, nowMs: t0 + 20, baseDataDir: dataDir })).toHaveLength(0);
  });

  it("handles Tab A/B optimistic revision conflicts, hash-only tombstones against delayed writes, and wipe count mismatch", () => {
    const dataDir = mkdtempSync(join(rootDir, "conflict-"));
    const scopeA = "workspace:ws-a";
    const scopeB = "workspace:ws-b";

    // Seed global + workspace A + workspace B
    upsertEpisodicMemory({
      scope: "global",
      category: "preference",
      memoryKind: "preference",
      sourceKind: "user_confirmed",
      title: "Global style",
      content: "Use plain English in GitHub PR titles.",
      baseDataDir: dataDir,
    });
    upsertEpisodicMemory({
      scope: scopeB,
      category: "fact",
      memoryKind: "fact",
      sourceKind: "user_confirmed",
      title: "Project B port",
      content: "Project B listens on port 4100.",
      baseDataDir: dataDir,
    });
    const initial = upsertEpisodicMemory({
      scope: scopeA,
      category: "decision",
      memoryKind: "fact",
      sourceKind: "user_confirmed",
      title: "Cache backend",
      content: "Use in-memory LRU cache for session lookups.",
      baseDataDir: dataDir,
    });
    expect(initial.ok).toBe(true);

    // Both Tab A and Tab B open the same revision
    const listBefore = listScopedEpisodicMemories(scopeA, { baseDataDir: dataDir });
    const tabItem = listBefore.find((m) => m.id === initial.id)!;
    expect(tabItem.versionHash).toBe(computeMemoryVersionHash(tabItem));

    // Tab A commits correction first -> succeeds
    const tabACorrect = correctEpisodicMemory({
      id: tabItem.id,
      scope: scopeA,
      newContent: "Use SQLite WAL cache for durable session lookups.",
      expectedVersionHash: tabItem.versionHash,
      baseDataDir: dataDir,
    });
    expect(tabACorrect.ok).toBe(true);
    expect(tabACorrect.action).toBe("superseded");

    // Tab B attempts to save against stale revision -> rejected with explicit conflict=true!
    const tabBConflict = correctEpisodicMemory({
      id: tabItem.id,
      scope: scopeA,
      newContent: "Use Redis cluster instead.",
      expectedVersionHash: tabItem.versionHash,
      baseDataDir: dataDir,
    });
    expect(tabBConflict.ok).toBe(false);
    expect(tabBConflict.conflict).toBe(true);
    expect(tabBConflict.reason).toMatch(/conflict/i);

    // Latest correction wins and list + export remain strictly consistent
    const listedAfter = listScopedEpisodicMemories(scopeA, { baseDataDir: dataDir });
    const exportedAfter = exportScopedMemories(scopeA, dataDir);
    expect(listedAfter.map((m) => m.id)).toEqual(exportedAfter.map((m) => m.id));
    expect(listedAfter[0].content).toContain("SQLite WAL cache");

    // Capture scope generation BEFORE deletion (simulating an in-flight delayed reflection write)
    const genBeforeDelete = getMemoryScopeGeneration(scopeA, dataDir);
    const deletedOk = deleteScopedMemoryById(tabACorrect.id!, scopeA, dataDir);
    expect(deletedOk).toBe(true);
    rebuildMemoryFtsIndex(dataDir);

    // Verify tombstone stores ONLY hashes, NEVER raw deleted text!
    const db = openMemoryIndexDb(dataDir)!;
    const tombstones = db.prepare(`SELECT * FROM episodic_deletion_tombstones WHERE scope = ?`).all(scopeA);
    expect(tombstones.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(tombstones)).not.toContain("SQLite WAL cache");

    // Delayed automatic write with stale generation OR matching tombstone MUST be blocked!
    const delayedStaleGen = upsertEpisodicMemory({
      scope: scopeA,
      category: "decision",
      memoryKind: "fact",
      sourceKind: "inferred",
      title: "Brand new delayed note",
      content: "Delayed background reflection from before delete.",
      expectedScopeGeneration: genBeforeDelete,
      baseDataDir: dataDir,
    });
    expect(delayedStaleGen.ok).toBe(false);
    expect(delayedStaleGen.reason).toMatch(/stale scope generation/i);

    const delayedTombstoned = upsertEpisodicMemory({
      scope: scopeA,
      category: "decision",
      memoryKind: "fact",
      sourceKind: "inferred",
      title: "Cache backend",
      content: "Use SQLite WAL cache for durable session lookups.",
      baseDataDir: dataDir,
    });
    expect(delayedTombstoned.ok).toBe(false);
    expect(delayedTombstoned.reason).toMatch(/tombstone/i);

    // Restart + reindex: deleted memory never returns!
    closeMemoryIndexDb();
    rebuildMemoryFtsIndex(dataDir);
    expect(recallRelevantMemories("SQLite WAL cache", { workspaceScope: scopeA, baseDataDir: dataDir })).toHaveLength(0);

    // Wipe recount guard when an item is added between confirmation dialog and execution
    upsertEpisodicMemory({
      scope: scopeA,
      category: "fact",
      memoryKind: "fact",
      sourceKind: "user_confirmed",
      title: "Database pool sizing",
      content: "Workspace A uses a max database pool size of 16.",
      baseDataDir: dataDir,
    });
    upsertEpisodicMemory({
      scope: scopeA,
      category: "fact",
      memoryKind: "fact",
      sourceKind: "user_confirmed",
      title: "Webhook retry limit",
      content: "Workspace A retries payment webhooks up to 3 times.",
      baseDataDir: dataDir,
    });
    // Dialog saw 1 item, then Item 2 arrived -> mismatch blocks wipe!
    const mismatchWipe = deleteMemoriesByWorkspaceScopeConfirmed({
      scope: scopeA,
      expectedActiveCount: 1,
      baseDataDir: dataDir,
    });
    expect(mismatchWipe.ok).toBe(false);
    expect(mismatchWipe.mismatch).toBe(true);
    expect(mismatchWipe.actualActiveCount).toBe(2);

    // Confirmed count=2 succeeds and leaves global + project B intact with remainingSummary
    const cleanWipe = deleteMemoriesByWorkspaceScopeConfirmed({
      scope: scopeA,
      expectedActiveCount: 2,
      baseDataDir: dataDir,
    });
    expect(cleanWipe.ok).toBe(true);
    expect(cleanWipe.deletedActiveCount).toBe(2);
    expect(cleanWipe.remainingSummary?.globalActiveCount).toBe(1);
    expect(cleanWipe.remainingSummary?.otherWorkspacesActiveCount).toBe(1);
    expect(cleanWipe.remainingSummary?.historyPreserved).toBe(true);
    expect(listScopedEpisodicMemories("global", { baseDataDir: dataDir })).toHaveLength(1);
    expect(listScopedEpisodicMemories(scopeB, { baseDataDir: dataDir })).toHaveLength(1);
  });

  it("blocks ALL automatic writes when autoMemoryEnabled is OFF or turn was aborted/Stopped", () => {
    const dataDir = mkdtempSync(join(rootDir, "autoff-"));
    const traceBase = {
      turnId: "turn-off-1",
      conversationId: "conv-off-1",
      workspaceScope: "workspace:ws-off-1",
      turnMode: "coding" as const,
      userPrompt: "Selalu pakai Vitest dengan maxWorkers 2 untuk unit test.",
      modelPrimary: "mock",
      modelUsed: "mock",
      startedAt: new Date(Date.now() - 1200).toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 1200,
      outcome: "success" as const,
      tools: [],
      recoveredErrors: 0,
      unrecoveredErrors: 0,
      assistantChars: 200,
      guards: [],
      failovers: [],
      skillsUsed: [],
      transitions: [],
      phaseReached: "done" as const,
      stepsCount: 1,
      skillsActivated: [],
      memoriesRecalled: 0,
      guardsTriggered: [],
      errorSummary: undefined,
    };

    // 1) autoMemoryEnabled=false on normal turn -> zero writes
    const offRes = reflectAndLearnFromTurn(traceBase, {
      userMessage: "Selalu pakai Vitest dengan maxWorkers 2 untuk unit test.",
      assistantReply: "Siap, saya akan selalu pakai Vitest maxWorkers 2.",
      baseDataDir: dataDir,
      autoMemoryEnabled: false,
    });
    expect(offRes.correctionSaved).toBe(false);
    expect(offRes.episodeIndexed).toBe(false);
    expect(offRes.lessonRecorded).toBe(false);
    expect(offRes.distilledSkillName).toBeNull();
    expect(offRes.repoRulesSaved).toBe(0);
    expect(offRes.habitPromoted).toBeNull();

    // 2) After Stop (outcome: "aborted") even when autoMemoryEnabled=true -> zero automatic writes!
    const abortedRes = reflectAndLearnFromTurn(
      { ...traceBase, turnId: "turn-aborted-2", outcome: "aborted" },
      {
        userMessage: "Selalu pakai Vitest dengan maxWorkers 2 untuk unit test.",
        assistantReply: "Stopped partial reply.",
        baseDataDir: dataDir,
        autoMemoryEnabled: true,
      }
    );
    expect(abortedRes.correctionSaved).toBe(false);
    expect(abortedRes.episodeIndexed).toBe(false);
    expect(abortedRes.lessonRecorded).toBe(false);

    // 3) learnFromChatTurn with autoMemoryEnabled=false skips learning cleanly
    learnFromChatTurn({
      turnProgress: { fallbackFrom: null } as never,
      toolTurn: { modelUsed: "mock" } as never,
      traceRecorder: {
        recordFailover: () => undefined,
        transition: () => undefined,
        finalize: () => traceBase,
      } as never,
      finalContentText: "Done",
      agentPrefs: { autoMemoryEnabled: false } as never,
      message: "Selalu pakai pnpm bukan npm.",
      historyRows: [],
      isLocalMode: true,
      localCwd: dataDir,
    });

    expect(listScopedEpisodicMemories("workspace:ws-off-1", { baseDataDir: dataDir })).toHaveLength(0);
    expect(listScopedEpisodicMemories("global", { baseDataDir: dataDir })).toHaveLength(0);
  });
});
