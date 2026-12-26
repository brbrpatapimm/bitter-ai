import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  approvePendingLesson,
  evaluateHermesLessonSaveFilter,
  extractLessonWithSmallModel,
  listPendingLessons,
  parseStructuredLessonJson,
  rejectPendingLesson,
  stagePendingLesson,
} from "@/lib/learning/structured-lesson-extractor";
import { closeMemoryIndexDb, recallRelevantMemories } from "@/lib/memory-index";

describe("Hermes Round 1: structured small-model lesson extractor & approval gate", () => {
  it("extracts fixed-schema JSON lessons from a small model and rejects invalid/unverified/secret outputs", async () => {
    const valid = await extractLessonWithSmallModel({
      userMessage: "No, always run vitest run instead of jest.",
      assistantReply: "Got it, switching to vitest run.",
      verificationPassed: false,
      completer: async () =>
        '```json\n{"situation":"Running unit tests in repo","action":"Use vitest run","evidence":"User explicitly corrected test runner","scope":"repo","kind":"user_correction","topicKey":"test-runner","category":"preference"}\n```',
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.lesson?.action).toBe("Use vitest run");

    const nullRes = await extractLessonWithSmallModel({
      userMessage: "thanks!",
      assistantReply: "You are welcome.",
      verificationPassed: false,
      completer: async () => "null",
    });
    expect(nullRes).toEqual({ ok: true, lesson: null });

    const unverifiedFix = await extractLessonWithSmallModel({
      userMessage: "Fix bug",
      assistantReply: "Tried patching.",
      verificationPassed: false,
      completer: async () =>
        JSON.stringify({
          situation: "Broken parser",
          action: "Change regex flag",
          evidence: "Should probably work now",
          scope: "repo",
          kind: "verified_fix",
        }),
    });
    expect(unverifiedFix.ok).toBe(false);

    const badJson = parseStructuredLessonJson("{not json");
    expect(badJson.ok).toBe(false);

    const secretLesson = evaluateHermesLessonSaveFilter({
      lesson: {
        situation: "Auth setup",
        action: "Set API key to sk-1234567890abcdefghijklmnop",
        evidence: "User pasted token",
        scope: "global",
        kind: "user_correction",
      },
    });
    expect(secretLesson.ok).toBe(false);
  });

  it("stages pending_approval, deduplicates, supersedes conflicts, and gates recall on user approval", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-hermes-gate-"));
    try {
      const ws = "ws:hermes-gate-test";
      const first = stagePendingLesson({
        lesson: {
          situation: "Running unit tests",
          action: "Run jest for unit tests",
          evidence: "User preference",
          scope: "repo",
          kind: "user_correction",
          topicKey: "unit-test-runner",
        },
        workspaceScope: ws,
        baseDataDir: tmpDir,
      });
      expect(first.ok).toBe(true);
      expect(first.action).toBe("staged");

      // Duplicate merges cleanly
      const dup = stagePendingLesson({
        lesson: {
          situation: "Running unit tests",
          action: "Run jest for unit tests",
          evidence: "User confirmed again",
          scope: "repo",
          kind: "user_correction",
          topicKey: "unit-test-runner",
        },
        workspaceScope: ws,
        baseDataDir: tmpDir,
      });
      expect(dup.action).toBe("deduped");
      expect(dup.record?.id).toBe(first.record?.id);

      // Contradicting rule supersedes pending first rule
      const second = stagePendingLesson({
        lesson: {
          situation: "Running unit tests",
          action: "Use vitest run for unit tests",
          evidence: "User switched test runner",
          scope: "repo",
          kind: "user_correction",
          topicKey: "unit-test-runner",
        },
        workspaceScope: ws,
        baseDataDir: tmpDir,
      });
      expect(second.supersededIds).toContain(first.record?.id);
      expect(listPendingLessons({ workspaceScope: ws, baseDataDir: tmpDir })).toHaveLength(1);

      // Before approval, MUST NOT appear in recall
      const beforeRecall = recallRelevantMemories("unit tests vitest", {
        workspaceScope: ws,
        baseDataDir: tmpDir,
      });
      expect(beforeRecall).toHaveLength(0);

      // After user approval, MUST appear in recall
      const approved = approvePendingLesson({
        id: second.record!.id,
        baseDataDir: tmpDir,
      });
      expect(approved.ok).toBe(true);
      const afterRecall = recallRelevantMemories("unit tests vitest", {
        workspaceScope: ws,
        baseDataDir: tmpDir,
      });
      expect(afterRecall.length).toBeGreaterThanOrEqual(1);
      expect(afterRecall[0].content).toContain("vitest run");

      // Rejected lesson never enters memory
      const third = stagePendingLesson({
        lesson: {
          situation: "Formatting logs",
          action: "Use rainbow-logger-999",
          evidence: "User requested",
          scope: "global",
          kind: "user_correction",
          topicKey: "log-format",
        },
        workspaceScope: ws,
        baseDataDir: tmpDir,
      });
      const rejected = rejectPendingLesson({
        id: third.record!.id,
        reason: "Not needed",
        baseDataDir: tmpDir,
      });
      expect(rejected.ok).toBe(true);
      expect(
        recallRelevantMemories("rainbow-logger-999", { workspaceScope: ws, baseDataDir: tmpDir })
      ).toHaveLength(0);
    } finally {
      closeMemoryIndexDb(tmpDir);
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore Windows WAL delay
      }
    }
  });
});
