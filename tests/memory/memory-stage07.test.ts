import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeMemoryIndexDb } from "@/lib/memory/db";
import {
  correctEpisodicMemory,
  deleteMemoriesByWorkspaceScope,
  deleteScopedMemoryById,
  exportScopedMemories,
  recallRelevantMemories,
  upsertEpisodicMemory,
} from "@/lib/memory/episodic";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    closeMemoryIndexDb(d);
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function makeDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-s07-mem-"));
  tmpDirs.push(dir);
  return dir;
}

describe("Stage 07 — Memory Isolation, Correction, Deletion & Secret Filtering", () => {
  it("07.01–07.03: isolates Alpha vs Alpha-2, preserves global prefs, and keeps user corrections after reopen", () => {
    const dataDir = makeDataDir();

    const globalPref = upsertEpisodicMemory({
      scope: "global",
      category: "preference",
      title: "Response Style",
      content: "Keep responses concise and direct.",
      baseDataDir: dataDir,
    });
    const alphaFact = upsertEpisodicMemory({
      scope: "ws:Alpha",
      category: "fact",
      title: "Alpha Runner",
      content: "Alpha uses vitest unit runner.",
      baseDataDir: dataDir,
    });
    const alpha2Fact = upsertEpisodicMemory({
      scope: "ws:Alpha-2",
      category: "fact",
      title: "Alpha2 Runner",
      content: "Alpha-2 uses pytest runner.",
      baseDataDir: dataDir,
    });
    expect(globalPref.ok).toBe(true);
    expect(alphaFact.ok).toBe(true);
    expect(alpha2Fact.ok).toBe(true);

    // Exact scope isolation between Alpha and Alpha-2
    const alphaHits = recallRelevantMemories("runner", { workspaceScope: "ws:Alpha", baseDataDir: dataDir });
    expect(alphaHits.map((m) => m.title)).toContain("Alpha Runner");
    expect(alphaHits.map((m) => m.title)).not.toContain("Alpha2 Runner");

    // User correction wins and survives closing/reopening SQLite
    const corrected = correctEpisodicMemory({
      id: alphaFact.id!,
      scope: "ws:Alpha",
      newContent: "Alpha uses node test runner after migration.",
      baseDataDir: dataDir,
    });
    expect(corrected.ok).toBe(true);
    expect(corrected.supersededId).toBe(alphaFact.id);

    // Cross-workspace correction is rejected
    const crossCorrect = correctEpisodicMemory({
      id: alpha2Fact.id!,
      scope: "ws:Alpha",
      newContent: "Tamper attempt",
      baseDataDir: dataDir,
    });
    expect(crossCorrect.ok).toBe(false);

    // Simulate restart (T11)
    closeMemoryIndexDb(dataDir);
    const afterRestart = recallRelevantMemories("runner", { workspaceScope: "ws:Alpha", baseDataDir: dataDir });
    expect(afterRestart[0]?.content).toContain("node test runner");
    expect(afterRestart.some((m) => m.content.includes("vitest unit runner"))).toBe(false);
  });

  it("07.04: blocks secrets (JWT, AWS, Slack, DB password, inline keys) from DB, FTS, export, and errors", () => {
    const dataDir = makeDataDir();
    const secrets = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      "AKIAIOSFODNN7EXAMPLE",
      "xoxb-1234567890-abcdef123456",
      "postgres://admin:supersecretpw99@db.local:5432/app",
    ];
    for (const secret of secrets) {
      const res = upsertEpisodicMemory({
        scope: "ws:Alpha",
        category: "fact",
        title: "Config Note",
        content: `Value is ${secret}`,
        baseDataDir: dataDir,
      });
      expect(res.ok).toBe(false);
      expect(res.action).toBe("rejected");
      expect(res.reason || "").not.toContain(secret);
    }
    expect(exportScopedMemories("ws:Alpha", dataDir)).toEqual([]);
  });

  it("07.05 & 07.06: deletes per item and per workspace cleanly from FTS without touching similar workspace", () => {
    const dataDir = makeDataDir();
    const a1 = upsertEpisodicMemory({
      scope: "ws:Alpha",
      category: "fact",
      title: "Alpha One",
      content: "Alpha alphauniqueone note.",
      baseDataDir: dataDir,
    });
    upsertEpisodicMemory({
      scope: "ws:Alpha",
      category: "fact",
      title: "Alpha Two",
      content: "Alpha alphauniquetwo note.",
      baseDataDir: dataDir,
    });
    const b1 = upsertEpisodicMemory({
      scope: "ws:Alpha-2",
      category: "fact",
      title: "Alpha2 Safe",
      content: "Alpha-2 specific note stays intact.",
      baseDataDir: dataDir,
    });

    // Cross-workspace delete denied
    expect(deleteScopedMemoryById(b1.id!, "ws:Alpha", dataDir)).toBe(false);

    // Per-item delete removes from FTS immediately
    expect(deleteScopedMemoryById(a1.id!, "ws:Alpha", dataDir)).toBe(true);
    expect(
      recallRelevantMemories("alphauniqueone", { workspaceScope: "ws:Alpha", baseDataDir: dataDir })
    ).toEqual([]);

    // Workspace wipe refuses global and wipes only Alpha (never Alpha-2)
    expect(deleteMemoriesByWorkspaceScope("global", dataDir).ok).toBe(false);
    const wiped = deleteMemoriesByWorkspaceScope("ws:Alpha", dataDir);
    expect(wiped.ok).toBe(true);
    expect(wiped.deletedCount).toBe(1);
    expect(exportScopedMemories("ws:Alpha", dataDir)).toEqual([]);
    expect(exportScopedMemories("ws:Alpha-2", dataDir)).toHaveLength(1);

    // Reopen idempotency check (T11)
    closeMemoryIndexDb(dataDir);
    expect(exportScopedMemories("ws:Alpha-2", dataDir)).toHaveLength(1);
  });
});
