import { afterAll, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMemoryContent, writeMemoryContent } from "@/lib/agent-context";
import { closeMemoryIndexDb, openMemoryIndexDb } from "@/lib/memory/db";
import {
  buildEpisodicMemoryPromptBlock,
  listScopedEpisodicMemories,
  listScopedMemoriesByTopicPrefix,
  upsertEpisodicMemory,
} from "@/lib/memory/episodic";
import {
  listReviewableLegacyGlobalMemories,
  migrateLegacySqliteWorkspaceScope,
} from "@/lib/memory/legacy-migration";
import { getMemoryAndSkillStats } from "@/lib/memory/telemetry";
import {
  canonicalWorkspaceEpisodicScope as scopeFor,
  restoreLegacyBackup,
} from "@/lib/memory/workspace-identity";
import { buildRepoOperationalBrief, normalizeRepoRuleScope } from "@/lib/repo-learning";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";

const root = mkdtempSync(join(tmpdir(), "bitter-pr1-mem-"));
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => root }));
afterAll(() => {
  closeMemoryIndexDb(root);
  rmSync(root, { recursive: true, force: true });
});

function makeTrace(workspaceScope: string, turnId: string, userPrompt: string) {
  return {
    turnId,
    conversationId: workspaceScope,
    workspaceScope,
    turnMode: "coding" as const,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 50,
    userPrompt,
    modelPrimary: "mock",
    modelUsed: "mock",
    phaseReached: "done" as const,
    outcome: "success" as const,
    stepsCount: 1,
    assistantChars: 10,
    skillsActivated: [],
    memoriesRecalled: 0,
    guardsTriggered: [],
    failovers: [],
    tools: [],
    recoveredErrors: 0,
    unrecoveredErrors: 0,
  };
}

it("M1 keeps a project-only correction isolated from other projects across SQLite restart and USER.md", () => {
  const userMessage = "Di proyek ini saja, jangan pakai PrismaAtlas untuk migrasi.";
  const res = reflectAndLearnFromTurn(makeTrace(scopeFor("alpha"), "alpha-01", userMessage), {
    userMessage,
    assistantReply: "OK",
    baseDataDir: root,
    skillsDir: join(root, "skills"),
    autoMemoryEnabled: true,
  });
  expect(res.correctionSaved).toBe(true);

  const prompt = (id: string) => buildEpisodicMemoryPromptBlock("PrismaAtlas", scopeFor(id), root).block;
  expect(prompt("alpha")).toContain("PrismaAtlas");
  expect(prompt("beta")).not.toContain("PrismaAtlas");

  // Must not leak into global USER.md
  const userMdPath = join(root, "USER.md");
  const userMd = existsSync(userMdPath) ? readFileSync(userMdPath, "utf8") : "";
  expect(userMd).not.toContain("PrismaAtlas");

  // Survives SQLite close + reopen (simulated restart)
  closeMemoryIndexDb(root);
  expect(prompt("alpha")).toContain("PrismaAtlas");
  expect(prompt("beta")).not.toContain("PrismaAtlas");
});

it("M1 allows explicit cross-project global preference and lists legacy inferred global entries for review", () => {
  const globalMsg = "Di semua proyek, selalu pakai Vitest untuk unit test.";
  const res = reflectAndLearnFromTurn(makeTrace(scopeFor("alpha"), "alpha-02", globalMsg), {
    userMessage: globalMsg,
    assistantReply: "OK",
    baseDataDir: root,
    skillsDir: join(root, "skills"),
    autoMemoryEnabled: true,
  });
  expect(res.correctionSaved).toBe(true);
  expect(buildEpisodicMemoryPromptBlock("Vitest", scopeFor("beta"), root).block).toContain("Vitest");

  const reviewable = listReviewableLegacyGlobalMemories({ baseDataDir: root });
  expect(reviewable.some((m) => m.content.includes("Vitest"))).toBe(true);
});

it("M2 enforces identical TTL boundary (before, exact, after) across repo brief, prefix recall, and stats", () => {
  const scope = normalizeRepoRuleScope("expired-demo")!;
  const expiresAt = 2_000_000_000_000;
  const saved = upsertEpisodicMemory({
    scope,
    category: "fact",
    topicKey: "repo-rule-test-cmd",
    title: "Test command",
    content: "Run npm run test:oldfixture",
    baseDataDir: root,
    nowMs: expiresAt - 10_000,
    expiresAt,
  });
  expect(saved.ok).toBe(true);

  // Before expiry: included everywhere
  expect(listScopedEpisodicMemories(scope, { baseDataDir: root, nowMs: expiresAt - 1 })).toHaveLength(1);
  expect(listScopedMemoriesByTopicPrefix(scope, "repo-rule-", { baseDataDir: root, nowMs: expiresAt - 1 })).toHaveLength(1);
  expect(buildRepoOperationalBrief("expired-demo", { baseDataDir: root, nowMs: expiresAt - 1 }).block).toContain("oldfixture");

  // Exact expiry boundary: excluded everywhere
  expect(listScopedEpisodicMemories(scope, { baseDataDir: root, nowMs: expiresAt })).toEqual([]);
  expect(listScopedMemoriesByTopicPrefix(scope, "repo-rule-", { baseDataDir: root, nowMs: expiresAt })).toEqual([]);
  expect(buildRepoOperationalBrief("expired-demo", { baseDataDir: root, nowMs: expiresAt }).block).not.toContain("oldfixture");

  // After expiry (real wall-clock test)
  const pastScope = normalizeRepoRuleScope("expired-past")!;
  upsertEpisodicMemory({
    scope: pastScope,
    category: "fact",
    topicKey: "repo-rule-test-cmd",
    title: "Expired command",
    content: "Run npm run test:pastfixture",
    baseDataDir: root,
    expiresAt: Date.now() - 5_000,
  });
  expect(listScopedEpisodicMemories(pastScope, { baseDataDir: root })).toEqual([]);
  expect(buildRepoOperationalBrief("expired-past", { baseDataDir: root }).block).not.toContain("pastfixture");
  const stats = getMemoryAndSkillStats(root);
  expect(stats.recentMemories.some((m) => m.content.includes("pastfixture"))).toBe(false);
});

it("M3 recovers unambiguous pre-upgrade note on normal read, creates backup, stays idempotent, and blocks ambiguous slugs", () => {
  const wsDir = join(root, "memory", "workspaces");
  const bakDir = join(root, "memory", "backups");
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(wsDir, "legacy-single.md"), "Unique old note", "utf8");

  // First read migrates unambiguously with backup
  expect(readMemoryContent("workspace", "legacy-single")).toContain("Unique old note");
  expect(existsSync(join(wsDir, "legacy-single.md"))).toBe(false);
  const backupsAfterFirst = readdirSync(bakDir).filter((f) => f.startsWith("legacy-single."));
  expect(backupsAfterFirst).toHaveLength(1);

  // Second read / startup is idempotent and does not duplicate backups
  expect(readMemoryContent("workspace", "legacy-single")).toContain("Unique old note");
  const backupsAfterSecond = readdirSync(bakDir).filter((f) => f.startsWith("legacy-single."));
  expect(backupsAfterSecond).toHaveLength(1);

  // Backup can be restored cleanly
  const restorePath = join(root, "restored-legacy-single.md");
  expect(restoreLegacyBackup(join(bakDir, backupsAfterFirst[0]), restorePath)).toBe(true);
  expect(readFileSync(restorePath, "utf8")).toContain("Unique old note");

  // Ambiguous legacy file is NOT auto-copied when colliding keys exist
  writeFileSync(join(wsDir, "shared-slug.md"), "Ambiguous legacy note", "utf8");
  expect(
    readMemoryContent("workspace", "shared.slug", { knownWorkspaceKeys: ["shared.slug", "shared-slug"] })
  ).toBe("");
  expect(existsSync(join(wsDir, "shared-slug.md"))).toBe(true);

  // Ambiguous when sibling hashed file already exists on disk
  writeMemoryContent("workspace", "Existing dot note", "sib.one");
  writeFileSync(join(wsDir, "sib-one.md"), "Unclaimed legacy sibling", "utf8");
  expect(readMemoryContent("workspace", "sib-one")).toBe("");
  expect(existsSync(join(wsDir, "sib-one.md"))).toBe(true);
});

it("M3 migrates legacy SQLite workspace scopes idempotently with backup and refuses ambiguous scopes", () => {
  const legacyKey = "legacy-sqlite-ws";
  const db = openMemoryIndexDb(root)!;
  const now = Date.now();
  db.prepare(
    `INSERT INTO episodic_memories
      (scope, category, memory_kind, source_kind, topic_key, title, content, confidence, hit_count, status, created_at, last_used_at)
     VALUES (?, 'fact', 'fact', 'inferred', 'legacy-note', 'Legacy DB', 'Pre-upgrade sqlite rule', 0.9, 1, 'active', ?, ?)`
  ).run(`ws:${legacyKey}`, now, now);

  const first = migrateLegacySqliteWorkspaceScope({
    workspaceKey: legacyKey,
    knownWorkspaceKeys: [legacyKey],
    baseDataDir: root,
  });
  expect(first.status).toBe("migrated");
  expect(first.migratedCount).toBe(1);
  expect(first.backupPath && existsSync(first.backupPath)).toBe(true);
  expect(listScopedEpisodicMemories(scopeFor(legacyKey), { baseDataDir: root })).toHaveLength(1);

  // Second startup is idempotent
  const second = migrateLegacySqliteWorkspaceScope({
    workspaceKey: legacyKey,
    knownWorkspaceKeys: [legacyKey],
    baseDataDir: root,
  });
  expect(second.status).toBe("already_migrated");
  expect(second.migratedCount).toBe(0);

  // Ambiguous SQLite scope refuses auto-migration
  db.prepare(
    `INSERT INTO episodic_memories
      (scope, category, memory_kind, source_kind, topic_key, title, content, confidence, hit_count, status, created_at, last_used_at)
     VALUES (?, 'fact', 'fact', 'inferred', 'ambig-note', 'Ambig DB', 'Ambiguous sqlite rule', 0.9, 1, 'active', ?, ?)`
  ).run("ws:ambig-sql", now, now);

  const ambig = migrateLegacySqliteWorkspaceScope({
    workspaceKey: "ambig.sql",
    knownWorkspaceKeys: ["ambig.sql", "ambig-sql"],
    baseDataDir: root,
  });
  expect(ambig.status).toBe("ambiguous");
  expect(ambig.migratedCount).toBe(0);
});
