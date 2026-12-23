import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { register as registerInstrumentation } from "@/instrumentation";
import { GET as healthGet } from "@/app/api/health/route";
import { acquireMigrationWriterLock, releaseMigrationWriterLock } from "@/lib/migration/scope-migration";
import {
  ACTUAL_STORAGE_TABLE,
  loadNodeSqliteBuiltin,
  readSqliteUserVersion,
  restoreVerifiedBackupsToSeparateDir,
} from "@/lib/migration/sqlite-backup";
import {
  ensureStartupMigrationPreflight,
  getStartupMigrationStatus,
  isStartupMigrationWriteBlocked,
  resetStartupMigrationCache,
  runStartupMigrationPreflight,
} from "@/lib/migration/startup-preflight";

const tmpDirs: string[] = [];
const prevEnv = {
  BITTER_DATA_DIR: process.env.BITTER_DATA_DIR,
  BITTER_LOCAL_MODE: process.env.BITTER_LOCAL_MODE,
  NEXT_RUNTIME: process.env.NEXT_RUNTIME,
};

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function seedLegacyProfile(dataDir: string, options?: { includeOwnerless?: boolean; userVersion?: number }) {
  const sqlite = loadNodeSqliteBuiltin();
  if (!sqlite) throw new Error("node:sqlite required for Card 79 tests");
  const ver = options?.userVersion ?? 1;

  // 1. Real workforce/workforce.db (WAL mode, 2 owners, 2 same-basename workspaces, opt-out preserved)
  const wfDir = path.join(dataDir, "workforce");
  fs.mkdirSync(wfDir, { recursive: true });
  const wfDbPath = path.join(wfDir, "workforce.db");
  const wfDb = new sqlite.DatabaseSync(wfDbPath);
  try {
    wfDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE agent_profiles (
        agent_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        workspace_root TEXT NOT NULL,
        display_name TEXT NOT NULL,
        preset TEXT NOT NULL,
        auto_memory_enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE resident_worker_config (
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        tray_resident_enabled INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, workspace_key)
      );
      CREATE TABLE usage_ledger_records (
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        request_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, workspace_key, request_id)
      );
    `);
    wfDb
      .prepare(
        `INSERT INTO agent_profiles VALUES ('ag-a', 'owner-a', 'ws:service:aaa', '/org-alpha/service', 'Alpha Coder', 'coder', 0, 1000, 1000)`
      )
      .run();
    wfDb
      .prepare(
        `INSERT INTO agent_profiles VALUES ('ag-b', 'owner-b', 'ws:service:bbb', '/org-beta/service', 'Beta Coder', 'coder', 1, 1000, 1000)`
      )
      .run();
    if (options?.includeOwnerless) {
      wfDb
        .prepare(
          `INSERT INTO agent_profiles VALUES ('ag-orphan', '', 'ws:service:aaa', '/org-alpha/service', 'Orphan Agent', 'coder', 1, 1000, 1000)`
        )
        .run();
    }
    wfDb
      .prepare(
        `INSERT INTO resident_worker_config VALUES ('owner-a', 'ws:service:aaa', 0, 1000)`
      )
      .run();
    wfDb
      .prepare(
        `INSERT INTO usage_ledger_records VALUES ('owner-a', 'ws:service:aaa', 'req-1', 1, '{"totalCostMicroUsd":42}', 1000)`
      )
      .run();
    wfDb.exec(`PRAGMA user_version = ${ver};`);
  } finally {
    wfDb.close();
  }

  // 2. Real engineering/agent-hub.db (missing legacy columns model/target_branch)
  const engDir = path.join(dataDir, "engineering");
  fs.mkdirSync(engDir, { recursive: true });
  const engDbPath = path.join(engDir, "agent-hub.db");
  const engDb = new sqlite.DatabaseSync(engDbPath);
  try {
    engDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    engDb
      .prepare(`INSERT INTO workflow_runs VALUES ('run-a1', 'owner-a', 'ws:service:aaa', 'completed', 1000)`)
      .run();
    engDb
      .prepare(`INSERT INTO workflow_runs VALUES ('run-b1', 'owner-b', 'ws:service:bbb', 'completed', 1000)`)
      .run();
    if (options?.includeOwnerless) {
      engDb
        .prepare(`INSERT INTO workflow_runs VALUES ('run-orphan', '   ', 'ws:service:aaa', 'completed', 1000)`)
        .run();
    }
    engDb.exec(`PRAGMA user_version = ${ver};`);
  } finally {
    engDb.close();
  }

  // 3. Real memory/index.db (with episodic memories, turn_lessons, deletion tombstones)
  const memDir = path.join(dataDir, "memory");
  fs.mkdirSync(memDir, { recursive: true });
  const memDbPath = path.join(memDir, "index.db");
  const memDb = new sqlite.DatabaseSync(memDbPath);
  try {
    memDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE episodic_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        category TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE TABLE turn_lessons (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_id TEXT UNIQUE,
        workspace_scope TEXT,
        summary TEXT NOT NULL,
        lesson TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE episodic_deletion_tombstones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        topic_hash TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        scope_generation INTEGER NOT NULL DEFAULT 1,
        deleted_at INTEGER NOT NULL
      );
    `);
    memDb
      .prepare(
        `INSERT INTO episodic_memories (scope, category, topic_key, title, content, created_at, last_used_at)
         VALUES ('ws:service:aaa', 'preference', 'indent', 'Spaces', 'Use 2 spaces', 1000, 1000)`
      )
      .run();
    if (options?.includeOwnerless) {
      memDb
        .prepare(
          `INSERT INTO episodic_memories (scope, category, topic_key, title, content, created_at, last_used_at)
           VALUES ('', 'fact', 'ghost', 'Unscoped', 'Orphan memory', 1000, 1000)`
        )
        .run();
    }
    memDb
      .prepare(
        `INSERT INTO turn_lessons (turn_id, workspace_scope, summary, lesson, created_at)
         VALUES ('t-1', 'ws:service:aaa', 'Checked build', 'Run typecheck first', 1000)`
      )
      .run();
    memDb
      .prepare(
        `INSERT INTO episodic_deletion_tombstones (scope, topic_hash, content_hash, scope_generation, deleted_at)
         VALUES ('ws:service:aaa', 'th-1', 'ch-1', 2, 1000)`
      )
      .run();
    memDb.exec(`PRAGMA user_version = ${ver};`);
  } finally {
    memDb.close();
  }

  return { wfDbPath, engDbPath, memDbPath };
}

afterEach(() => {
  resetStartupMigrationCache();
  process.env.BITTER_DATA_DIR = prevEnv.BITTER_DATA_DIR;
  process.env.BITTER_LOCAL_MODE = prevEnv.BITTER_LOCAL_MODE;
  process.env.NEXT_RUNTIME = prevEnv.NEXT_RUNTIME;
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Card 79 · Startup data migration & real profile recovery (N79A–N79C / Q10, Q12)", () => {
  test("N79A: instrumentation.register() migrates real SQLite stores once, preserves opt-out settings & tombstones, does not fabricate JSON, and second reopen is idempotent", async () => {
    const dataDir = makeTmpDir("bitter-n79a-");
    const { wfDbPath, engDbPath, memDbPath } = seedLegacyProfile(dataDir);

    // Storage inventory table covers real SQLite stores + optional JSON
    expect(ACTUAL_STORAGE_TABLE.map((s) => s.storeId)).toEqual([
      "workforce_sqlite",
      "engineering_sqlite",
      "memory_sqlite",
      "legacy_profile_json",
    ]);

    // Trigger real Next.js Node startup instrumentation entrypoint
    process.env.BITTER_DATA_DIR = dataDir;
    process.env.BITTER_LOCAL_MODE = "1";
    process.env.NEXT_RUNTIME = "nodejs";
    await registerInstrumentation();

    const first = getStartupMigrationStatus(dataDir);
    expect(first).not.toBeNull();
    expect(first!.ok).toBe(true);
    expect(first!.status).toBe("migrated");
    expect(first!.readOnly).toBe(false);
    expect(first!.canWrite).toBe(true);
    expect(first!.sqliteBackups).toHaveLength(3);
    // Must NEVER fabricate a synthetic profile-store.json when absent
    expect(fs.existsSync(path.join(dataDir, "profile-store.json"))).toBe(false);
    expect(first!.stores.find((s) => s.storeId === "legacy_profile_json")?.status).toBe("absent");

    // Verify real SQLite DBs on disk: schema v2, opt-out preserved, tombstones & lessons preserved
    const sqlite = loadNodeSqliteBuiltin()!;
    const wfCheck = new sqlite.DatabaseSync(wfDbPath);
    try {
      expect(readSqliteUserVersion(wfCheck)).toBe(2);
      const alpha = wfCheck.prepare("SELECT auto_memory_enabled FROM agent_profiles WHERE agent_id = 'ag-a'").get();
      expect(Number(alpha?.auto_memory_enabled)).toBe(0); // opt-out preserved!
      const resident = wfCheck
        .prepare("SELECT tray_resident_enabled FROM resident_worker_config WHERE owner_id = 'owner-a'")
        .get();
      expect(Number(resident?.tray_resident_enabled)).toBe(0); // resident opt-out preserved!
      const ledger = wfCheck.prepare("SELECT COUNT(*) AS cnt FROM usage_ledger_records").get();
      expect(Number(ledger?.cnt)).toBe(1);
    } finally {
      wfCheck.close();
    }

    const engCheck = new sqlite.DatabaseSync(engDbPath);
    try {
      expect(readSqliteUserVersion(engCheck)).toBe(2);
      const cols = engCheck.prepare("PRAGMA table_info(workflow_runs)").all().map((c) => String(c.name));
      expect(cols).toContain("model");
      expect(cols).toContain("target_branch");
    } finally {
      engCheck.close();
    }

    const memCheck = new sqlite.DatabaseSync(memDbPath);
    try {
      expect(readSqliteUserVersion(memCheck)).toBe(2);
      expect(Number(memCheck.prepare("SELECT COUNT(*) AS cnt FROM turn_lessons").get()?.cnt)).toBe(1);
      expect(Number(memCheck.prepare("SELECT COUNT(*) AS cnt FROM episodic_deletion_tombstones").get()?.cnt)).toBe(1);
    } finally {
      memCheck.close();
    }

    // Second startup reopen (fresh cache) must be strictly idempotent with zero new backups
    resetStartupMigrationCache(dataDir);
    const second = await ensureStartupMigrationPreflight({ baseDataDir: dataDir, nowMs: 9000 });
    expect(second.ok).toBe(true);
    expect(second.status).toBe("already_current");
    expect(second.sqliteBackups).toHaveLength(0);
    expect(
      second.stores.filter((s) => s.storeId !== "legacy_profile_json").every((s) => s.status === "already_current")
    ).toBe(true);
  });

  test("N79B: Newer schema, unwritable backup target, ownerless quarantine, and second-instance writer lock freeze writes and surface clear /api/health UI notice", async () => {
    const sqlite = loadNodeSqliteBuiltin()!;

    // 1. Newer schema (user_version = 99) -> read-only, never destructive downgrade, /api/health reports notice
    const newerDir = makeTmpDir("bitter-n79b-newer-");
    const { wfDbPath: newerWf } = seedLegacyProfile(newerDir, { userVersion: 99 });
    process.env.BITTER_DATA_DIR = newerDir;
    process.env.BITTER_LOCAL_MODE = "1";
    process.env.NEXT_RUNTIME = "nodejs";
    resetStartupMigrationCache(newerDir);

    const healthRes = await healthGet();
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      startupMigration?: { status: string; readOnly: boolean; canWrite: boolean; uiNotice: string | null; restoreInstructions: string | null };
      checkpointRecovery?: unknown;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.startupMigration?.status).toBe("read_only_newer_schema");
    expect(healthJson.startupMigration?.readOnly).toBe(true);
    expect(healthJson.startupMigration?.canWrite).toBe(false);
    expect(healthJson.startupMigration?.uiNotice).toContain("read-only");
    expect(healthJson.startupMigration?.restoreInstructions).toBeTruthy();
    expect(healthJson.checkpointRecovery).toBeUndefined(); // checkpoint writer skipped when read-only!
    expect(isStartupMigrationWriteBlocked(newerDir)).toBe(true);

    // Confirm user_version was NOT destructively downgraded
    const verifyNewer = new sqlite.DatabaseSync(newerWf);
    try {
      expect(readSqliteUserVersion(verifyNewer)).toBe(99);
    } finally {
      verifyNewer.close();
    }

    // 2. Unwritable/corrupt backup path (regular file blocking backup directory) -> backup_failed, read-only
    const badBkpDir = makeTmpDir("bitter-n79b-badbkp-");
    seedLegacyProfile(badBkpDir, { userVersion: 1 });
    const blockingFile = path.join(badBkpDir, "not-a-directory");
    fs.writeFileSync(blockingFile, "blocker", "utf8");
    const badRes = runStartupMigrationPreflight({
      baseDataDir: badBkpDir,
      backupDirOverride: blockingFile,
      nowMs: 5000,
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.status).toBe("backup_failed");
    expect(badRes.readOnly).toBe(true);
    expect(badRes.canWrite).toBe(false);
    expect(badRes.uiNotice).toContain("read-only");

    // 3. Active second-instance writer lock -> blocked_writer_lock, read-only
    const lockDir = makeTmpDir("bitter-n79b-lock-");
    seedLegacyProfile(lockDir, { userVersion: 1 });
    const lockPath = path.join(lockDir, "migration", "startup-migration.lock");
    expect(acquireMigrationWriterLock(lockPath, "other-instance-pid-999").acquired).toBe(true);
    try {
      const blocked = runStartupMigrationPreflight({ baseDataDir: lockDir, writerId: "instance-2", nowMs: 6000 });
      expect(blocked.ok).toBe(false);
      expect(blocked.status).toBe("blocked_writer_lock");
      expect(blocked.readOnly).toBe(true);
      expect(blocked.canWrite).toBe(false);
      expect(blocked.uiNotice).toContain("other-instance-pid-999");
    } finally {
      releaseMigrationWriterLock(lockPath, "other-instance-pid-999");
    }

    // 4. Ownerless / unattributable records across all 3 SQLite stores are quarantined cleanly
    const orphanDir = makeTmpDir("bitter-n79b-orphan-");
    const { wfDbPath: orphanWf } = seedLegacyProfile(orphanDir, { includeOwnerless: true, userVersion: 1 });
    const qRes = runStartupMigrationPreflight({ baseDataDir: orphanDir, nowMs: 7000 });
    expect(qRes.ok).toBe(true);
    expect(qRes.totalQuarantinedCount).toBe(3); // 1 workforce + 1 engineering + 1 memory
    expect(qRes.uiNotice).toContain("3 unattributable record(s) were quarantined");

    const checkOrphan = new sqlite.DatabaseSync(orphanWf);
    try {
      expect(Number(checkOrphan.prepare("SELECT COUNT(*) AS cnt FROM agent_profiles").get()?.cnt)).toBe(2);
      expect(Number(checkOrphan.prepare("SELECT COUNT(*) AS cnt FROM workforce_quarantined_records").get()?.cnt)).toBe(1);
    } finally {
      checkOrphan.close();
    }
  });

  test("N79C: Mid-migration interruption resumes from journal without duplicating store #1, and backup restores & validates in a separate directory", () => {
    const dataDir = makeTmpDir("bitter-n79c-");
    seedLegacyProfile(dataDir, { userVersion: 1 });

    // 1. Interrupt immediately after workforce_sqlite completes
    const interrupted = runStartupMigrationPreflight({
      baseDataDir: dataDir,
      simulateInterruptAfterStore: "workforce_sqlite",
      nowMs: 10_000,
    });
    expect(interrupted.ok).toBe(false);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.readOnly).toBe(true);
    expect(interrupted.canWrite).toBe(false);
    expect(interrupted.stores.find((s) => s.storeId === "workforce_sqlite")?.status).toBe("migrated");
    expect(interrupted.sqliteBackups).toHaveLength(1);

    // 2. Restart resumes from migration-journal.json: skips store #1, finishes stores #2 and #3 cleanly
    const resumed = runStartupMigrationPreflight({
      baseDataDir: dataDir,
      nowMs: 11_000,
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.status).toBe("migrated");
    expect(resumed.resumedFromJournal).toBe(true);
    expect(resumed.canWrite).toBe(true);
    expect(resumed.stores.find((s) => s.storeId === "workforce_sqlite")?.status).toBe("resumed_skipped_already_done");
    expect(resumed.stores.find((s) => s.storeId === "engineering_sqlite")?.status).toBe("migrated");
    expect(resumed.stores.find((s) => s.storeId === "memory_sqlite")?.status).toBe("migrated");
    // All 3 backups carried across journal + resumed run
    expect(resumed.sqliteBackups).toHaveLength(3);

    // 3. Verified restore of all 3 SQLite backups into a SEPARATE directory copy (never mutating live dataDir)
    const restoreDir = makeTmpDir("bitter-n79c-restore-");
    const restored = restoreVerifiedBackupsToSeparateDir({
      manifests: resumed.sqliteBackups,
      targetDataDir: restoreDir,
    });
    expect(restored.ok).toBe(true);
    expect(restored.failedStores).toEqual([]);
    expect(restored.restoredStores).toHaveLength(3);
    expect(restored.restoredStores.every((s) => s.integrityCheck === "ok")).toBe(true);

    // Verify restored pre-migration copy still has original v1 schema and both owners intact
    const sqlite = loadNodeSqliteBuiltin()!;
    const restoredWf = new sqlite.DatabaseSync(path.join(restoreDir, "workforce", "workforce.db"));
    try {
      expect(readSqliteUserVersion(restoredWf)).toBe(1);
      expect(Number(restoredWf.prepare("SELECT COUNT(*) AS cnt FROM agent_profiles").get()?.cnt)).toBe(2);
    } finally {
      restoredWf.close();
    }
  });
});
