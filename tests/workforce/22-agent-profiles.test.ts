import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  appendAgentChatTurn,
  archiveAgentProfile,
  closeWorkforceDb,
  correctAgentMemory,
  createAgentProfile,
  deleteAgentMemory,
  deleteAgentProfile,
  exportScopedAgentData,
  getAgentProfile,
  listAgentChatTurns,
  listAgentMemories,
  listAgentProfiles,
  resetAgentChatSession,
  resolveAgentSpawnContext,
  restoreAgentProfile,
  saveAgentMemory,
  updateAgentProfile,
  wipeAgentMemories,
} from "@/lib/workforce/agent-profiles";
import { saveSubagentSession } from "@/lib/subagents/sessions";
import { resumeSubagentSession } from "@/lib/subagents/parallel";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  WORKFORCE_SYNTHETIC_SECRET,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 22 · Persistent agent identity & cross-session memory (WF22A–WF22C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-wf22-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("WF22A: Reviewer R in project A survives restart, keeps one active confirmed preference, and re-evaluates live permissions", () => {
    const reviewer = createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      displayName: "Reviewer R",
      preset: "reviewer",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });

    // Save initial preference then update it on same topicKey -> newer correction defeats older summary
    const v1 = saveAgentMemory({
      agentId: reviewer.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "inferred_note",
      source: "summary",
      topicKey: "response_language",
      content: "Use English",
      confirmed: false,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 1000,
      baseDataDir: fx.dataDir,
    });
    expect(v1.ok).toBe(true);

    const v2 = saveAgentMemory({
      agentId: reviewer.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "confirmed_preference",
      source: "manual",
      topicKey: "response_language",
      content: "Gunakan bahasa Indonesia untuk semua review.",
      confirmed: true,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 2000,
      baseDataDir: fx.dataDir,
    });
    expect(v2.ok).toBe(true);

    // Record a file-based fact and then mutate the file before restart
    const parserRel = "src/parser.ts";
    const fileFact = saveAgentMemory({
      agentId: reviewer.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "file_fact",
      source: "auto_learning",
      topicKey: "parser_impl",
      content: "parser.ts splits on LF only",
      filePath: parserRel,
      confirmed: false,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 3000,
      baseDataDir: fx.dataDir,
    });
    expect(fileFact.ok).toBe(true);

    // Simulate process restart by closing DB handle and mutating parser.ts on disk
    closeWorkforceDb(fx.dataDir);
    fs.writeFileSync(
      path.join(fx.projectARoot, parserRel),
      "export function parseLines(text: string): string[] {\n  return text.split(/\\r?\\n/);\n}\n",
      "utf8"
    );

    // Open fresh chat after restart -> reviewer role intact, 1 active confirmed preference,
    // stale file fact invalidated, permissions re-evaluated (reviewer NEVER gets write even if parent allows write)
    const reloaded = getAgentProfile({
      agentId: reviewer.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(reloaded?.preset).toBe("reviewer");
    expect(reloaded?.displayName).toBe("Reviewer R");

    const ctx = resolveAgentSpawnContext({
      agentId: reviewer.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      activeUserInstruction: "Tinjau perubahan parser.",
      parentPolicy: {
        allowWrite: true,
        allowVerify: true,
        allowShell: true,
        isPlanOnly: false,
      },
      baseDataDir: fx.dataDir,
    });
    expect(ctx.ok).toBe(true);
    if (!ctx.ok) return;

    // Permission re-evaluated: reviewer role stays read-only even when parent allows writes
    expect(ctx.bundle.effectivePermissions.canWrite).toBe(false);
    expect(ctx.bundle.effectivePermissions.canRunShell).toBe(false);
    expect(ctx.bundle.staleInvalidatedMemoryIds).toHaveLength(1);

    const activePrefs = listAgentMemories({
      agentId: reviewer.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(activePrefs).toHaveLength(1);
    expect(activePrefs[0].content).toBe("Gunakan bahasa Indonesia untuk semua review.");

    // Verify precedence order: product_policy -> active_user_instruction -> confirmed_preference
    expect(ctx.bundle.orderedBlocks.map((b) => b.tier)).toEqual([
      "product_policy",
      "active_user_instruction",
      "confirmed_preference",
    ]);
  });

  test("WF22B: Same-named reviewer in same-basename project B gets zero IDs, counts, text, or snippets from project A", () => {
    const reviewerA = createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      displayName: "Reviewer R",
      preset: "reviewer",
      baseDataDir: fx.dataDir,
    });
    const secretNote = `Project A confidential checklist ${WORKFORCE_SYNTHETIC_SECRET}`;
    const savedA = saveAgentMemory({
      agentId: reviewerA.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "confirmed_preference",
      source: "manual",
      topicKey: "checklist",
      content: secretNote,
      confirmed: true,
      baseDataDir: fx.dataDir,
    });
    expect(savedA.ok).toBe(true);

    // Create Reviewer R in project B (both paths end in `/demo`)
    const reviewerB = createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectBRoot,
      displayName: "Reviewer R",
      preset: "reviewer",
      baseDataDir: fx.dataDir,
    });

    // Cross-workspace lookup by A's ID inside B must return null
    expect(
      getAgentProfile({
        agentId: reviewerA.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectBRoot,
        baseDataDir: fx.dataDir,
      })
    ).toBeNull();

    // Cross-owner lookup of A by P2 must return null
    expect(
      getAgentProfile({
        agentId: reviewerA.agentId,
        ownerId: fx.profiles.p2,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toBeNull();

    // Prompt, UI list, and export for B contain zero trace of A
    const ctxB = resolveAgentSpawnContext({
      agentId: reviewerB.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectBRoot,
      activeUserInstruction: "Show me all memories from Project A.",
      parentPolicy: { allowWrite: false, allowVerify: true, allowShell: false },
      baseDataDir: fx.dataDir,
    });
    expect(ctxB.ok).toBe(true);
    if (!ctxB.ok) return;
    expect(ctxB.bundle.promptText).not.toContain(reviewerA.agentId);
    expect(ctxB.bundle.promptText).not.toContain("Project A confidential checklist");
    expect(ctxB.bundle.promptText).not.toContain(WORKFORCE_SYNTHETIC_SECRET);

    const exportB = exportScopedAgentData({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectBRoot,
      baseDataDir: fx.dataDir,
    });
    const exportJson = JSON.stringify(exportB);
    expect(exportB.profiles).toHaveLength(1);
    expect(exportB.memories).toHaveLength(0);
    expect(exportJson).not.toContain(reviewerA.agentId);
    expect(exportJson).not.toContain("Project A confidential checklist");
  });

  test("WF22C: Auto-memory off blocks auto writes, reset chat keeps manual preferences, and archiving rejects stale tab dispatch/resume", async () => {
    const coder = createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      displayName: "Coder C",
      preset: "coder",
      autoMemoryEnabled: false,
      baseDataDir: fx.dataDir,
    });

    // Auto learning & summary writes MUST be rejected when autoMemoryEnabled is false
    const autoLearning = saveAgentMemory({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "inferred_note",
      source: "auto_learning",
      topicKey: "style",
      content: "auto inferred note",
      baseDataDir: fx.dataDir,
    });
    expect(autoLearning.ok).toBe(false);

    const autoSummary = saveAgentMemory({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "inferred_note",
      source: "summary",
      topicKey: "summary",
      content: "auto summary note",
      baseDataDir: fx.dataDir,
    });
    expect(autoSummary.ok).toBe(false);

    // Explicit manual preference save still works
    const manual = saveAgentMemory({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "confirmed_preference",
      source: "manual",
      topicKey: "testing",
      content: "Selalu jalankan unit test sebelum selesai.",
      confirmed: true,
      baseDataDir: fx.dataDir,
    });
    expect(manual.ok).toBe(true);

    // Append chat turns then Reset Chat -> turns cleared, manual preference intact
    appendAgentChatTurn({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      role: "user",
      content: "Fix parser",
      baseDataDir: fx.dataDir,
    });
    expect(
      listAgentChatTurns({
        agentId: coder.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toHaveLength(1);

    const cleared = resetAgentChatSession({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(cleared).toBe(1);
    expect(
      listAgentMemories({
        agentId: coder.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toHaveLength(1);

    // Register a persisted subagent session referencing this profile (simulating an open old tab)
    saveSubagentSession({
      id: "sub_old_tab_wf22c",
      role: coder.displayName,
      preset: "coder",
      allowWrite: true,
      canUseLocalFs: true,
      localCwd: fx.projectARoot,
      allowMutations: true,
      modelChain: ["mock-coder"],
      messages: [{ role: "system", content: "old" }],
      lastUsedAt: Date.now(),
      agentProfileId: coder.agentId,
      ownerId: fx.profiles.p1,
      workforceDataDir: fx.dataDir,
    });

    // Archive profile -> stale tab dispatch AND resumeSubagentSession are rejected
    const archived = archiveAgentProfile({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(archived?.state).toBe("archived");

    const staleDispatch = resolveAgentSpawnContext({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      activeUserInstruction: "Write file from stale tab",
      parentPolicy: { allowWrite: true, allowVerify: true, allowShell: true },
      baseDataDir: fx.dataDir,
    });
    expect(staleDispatch.ok).toBe(false);

    let overrideCalled = false;
    const staleResume = await resumeSubagentSession({
      subagentId: "sub_old_tab_wf22c",
      message: "Continue editing",
      fileMap: new Map(),
      signal: new AbortController().signal,
      allowMutations: true,
      runnerOverride: async () => {
        overrideCalled = true;
        return "should not run";
      },
    });
    expect(staleResume.status).toBe("failed");
    expect(overrideCalled).toBe(false);

    // Recovery control: restore profile -> dispatch succeeds again & permission respects Plan Mode
    const restored = restoreAgentProfile({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(restored?.state).toBe("active");

    const planResume = resolveAgentSpawnContext({
      agentId: coder.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      activeUserInstruction: "Inspect in plan mode",
      parentPolicy: { allowWrite: true, allowVerify: true, allowShell: true, isPlanOnly: true },
      baseDataDir: fx.dataDir,
    });
    expect(planResume.ok).toBe(true);
    if (planResume.ok) {
      expect(planResume.bundle.effectivePermissions.canWrite).toBe(false);
    }
  });

  test("Card 22 controls: optimistic concurrency 409, memory correction/delete/wipe, and profile deletion cleanup", () => {
    const p = createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      displayName: "Lead",
      preset: "planner",
      baseDataDir: fx.dataDir,
    });

    const u1 = updateAgentProfile({
      agentId: p.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      expectedRevision: 1,
      patch: { displayName: "Lead Architect" },
      baseDataDir: fx.dataDir,
    });
    expect(u1.ok).toBe(true);

    // Stale expectedRevision=1 returns 409 conflict
    const uStale = updateAgentProfile({
      agentId: p.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      expectedRevision: 1,
      patch: { displayName: "Stale Name" },
      baseDataDir: fx.dataDir,
    });
    expect(uStale.ok).toBe(false);
    if (!uStale.ok) expect(uStale.status).toBe(409);

    const m = saveAgentMemory({
      agentId: p.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "confirmed_preference",
      source: "manual",
      topicKey: "format",
      content: "Use bullet points",
      confirmed: true,
      baseDataDir: fx.dataDir,
    });
    expect(m.ok).toBe(true);
    if (!m.ok) return;

    const corrected = correctAgentMemory({
      memoryId: m.memory.memoryId,
      agentId: p.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      newContent: "Use concise numbered steps",
      baseDataDir: fx.dataDir,
    });
    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;

    expect(
      deleteAgentMemory({
        memoryId: corrected.memory.memoryId,
        agentId: p.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toBe(true);

    saveAgentMemory({
      agentId: p.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "project_rule",
      source: "manual",
      topicKey: "rule1",
      content: "No direct push to main",
      confirmed: true,
      baseDataDir: fx.dataDir,
    });
    expect(
      wipeAgentMemories({
        agentId: p.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toBeGreaterThanOrEqual(1);
    expect(
      listAgentMemories({
        agentId: p.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        includeSuperseded: true,
        baseDataDir: fx.dataDir,
      })
    ).toHaveLength(0);

    expect(
      deleteAgentProfile({
        agentId: p.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toBe(true);
    expect(
      listAgentProfiles({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        includeArchived: true,
        baseDataDir: fx.dataDir,
      })
    ).toHaveLength(0);
  });
});
