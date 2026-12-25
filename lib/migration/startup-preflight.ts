import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  acquireMigrationWriterLock,
  CURRENT_PROFILE_SCHEMA_VERSION,
  migrateProfileStore,
  releaseMigrationWriterLock,
  type BackupManifest,
} from "@/lib/migration/scope-migration";
import {
  ACTUAL_STORAGE_TABLE,
  createVerifiedSqliteBackup,
  isSqliteFileHeader,
  loadNodeSqliteBuiltin,
  readSqliteUserVersion,
  type ActualStoreId,
  type SqliteBackupManifest,
  type SqliteDatabaseLike,
} from "@/lib/migration/sqlite-backup";

export type StoreMigrationStatus =
  | "migrated"
  | "already_current"
  | "resumed_skipped_already_done"
  | "absent"
  | "read_only_newer_schema"
  | "backup_failed"
  | "failed";

export interface StorePreflightOutcome {
  storeId: ActualStoreId;
  relativePath: string;
  status: StoreMigrationStatus;
  schemaVersionBefore: number | null;
  schemaVersionAfter: number | null;
  quarantinedCount: number;
  backup?: SqliteBackupManifest | BackupManifest;
  error?: string;
}

export interface StartupMigrationJournal {
  journalId: string;
  startedAt: number;
  updatedAt: number;
  status: "in_progress" | "completed" | "read_only_blocked" | "interrupted";
  completedStores: ActualStoreId[];
  pendingStores: ActualStoreId[];
  backups: Partial<Record<ActualStoreId, SqliteBackupManifest>>;
}

export interface StartupMigrationReport {
  ok: boolean;
  status:
    | "migrated"
    | "already_current"
    | "read_only_newer_schema"
    | "blocked_writer_lock"
    | "backup_failed"
    | "interrupted";
  readOnly: boolean;
  canWrite: boolean;
  resumedFromJournal: boolean;
  dataDir: string;
  totalQuarantinedCount: number;
  stores: StorePreflightOutcome[];
  sqliteBackups: SqliteBackupManifest[];
  uiNotice: string | null;
  restoreInstructions: string | null;
  completedAt: number;
}

export interface StartupMigrationOptions {
  baseDataDir?: string;
  backupDirOverride?: string;
  writerId?: string;
  nowMs?: number;
  forceRerun?: boolean;
  simulateInterruptAfterStore?: ActualStoreId;
}

const gStartupMigration = globalThis as typeof globalThis & {
  __bitterStartupMigrationPromises?: Map<string, Promise<StartupMigrationReport>>;
  __bitterStartupMigrationReports?: Map<string, StartupMigrationReport>;
};

function getCacheMaps() {
  if (!gStartupMigration.__bitterStartupMigrationPromises) {
    gStartupMigration.__bitterStartupMigrationPromises = new Map();
  }
  if (!gStartupMigration.__bitterStartupMigrationReports) {
    gStartupMigration.__bitterStartupMigrationReports = new Map();
  }
  return {
    promises: gStartupMigration.__bitterStartupMigrationPromises,
    reports: gStartupMigration.__bitterStartupMigrationReports,
  };
}

function writeAtomicJsonFile(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function readJournal(journalPath: string): StartupMigrationJournal | null {
  if (!fs.existsSync(journalPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(journalPath, "utf8").replace(/^\uFEFF/, "")) as StartupMigrationJournal;
  } catch {
    return null;
  }
}

function tableExists(db: SqliteDatabaseLike, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row?.name);
}

function columnExists(db: SqliteDatabaseLike, tableName: string, columnName: string): boolean {
  if (!tableExists(db, tableName)) return false;
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return cols.some((c) => String(c.name ?? "") === columnName);
}

function migrateWorkforceSqlite(db: SqliteDatabaseLike, nowMs: number): number {
  let quarantined = 0;
  db.exec(`
    CREATE TABLE IF NOT EXISTS workforce_quarantined_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_table TEXT NOT NULL,
      record_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      quarantined_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workforce_schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  if (tableExists(db, "agent_profiles")) {
    const ownerlessProfiles = db
      .prepare("SELECT * FROM agent_profiles WHERE owner_id IS NULL OR TRIM(owner_id) = ''")
      .all();
    for (const row of ownerlessProfiles) {
      db.prepare(
        `INSERT INTO workforce_quarantined_records (source_table, record_id, reason, payload_json, quarantined_at)
         VALUES ('agent_profiles', ?, 'missing_owner', ?, ?)`
      ).run(String(row.agent_id ?? "unknown"), JSON.stringify(row), nowMs);
      db.prepare("DELETE FROM agent_profiles WHERE agent_id = ?").run(row.agent_id);
      quarantined += 1;
    }
  }

  if (tableExists(db, "agent_memories")) {
    const ownerlessMemories = db
      .prepare("SELECT * FROM agent_memories WHERE owner_id IS NULL OR TRIM(owner_id) = ''")
      .all();
    for (const row of ownerlessMemories) {
      db.prepare(
        `INSERT INTO workforce_quarantined_records (source_table, record_id, reason, payload_json, quarantined_at)
         VALUES ('agent_memories', ?, 'missing_owner', ?, ?)`
      ).run(String(row.memory_id ?? "unknown"), JSON.stringify(row), nowMs);
      db.prepare("DELETE FROM agent_memories WHERE memory_id = ?").run(row.memory_id);
      quarantined += 1;
    }
  }

  db.prepare(
    "INSERT OR IGNORE INTO workforce_schema_migrations (version, applied_at) VALUES (2, ?)"
  ).run(nowMs);
  db.exec("PRAGMA user_version = 2;");
  return quarantined;
}

function migrateEngineeringSqlite(db: SqliteDatabaseLike, nowMs: number): number {
  let quarantined = 0;
  db.exec(`
    CREATE TABLE IF NOT EXISTS engineering_quarantined_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_table TEXT NOT NULL,
      record_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      quarantined_at INTEGER NOT NULL
    );
  `);

  if (tableExists(db, "workflow_runs")) {
    if (!columnExists(db, "workflow_runs", "model")) {
      db.exec("ALTER TABLE workflow_runs ADD COLUMN model TEXT");
    }
    if (!columnExists(db, "workflow_runs", "target_branch")) {
      db.exec("ALTER TABLE workflow_runs ADD COLUMN target_branch TEXT");
    }
    if (columnExists(db, "workflow_runs", "owner_id")) {
      const ownerlessRuns = db
        .prepare("SELECT * FROM workflow_runs WHERE owner_id IS NULL OR TRIM(owner_id) = ''")
        .all();
      for (const row of ownerlessRuns) {
        db.prepare(
          `INSERT INTO engineering_quarantined_records (source_table, record_id, reason, payload_json, quarantined_at)
           VALUES ('workflow_runs', ?, 'missing_owner', ?, ?)`
        ).run(String(row.id ?? "unknown"), JSON.stringify(row), nowMs);
        db.prepare("DELETE FROM workflow_runs WHERE id = ?").run(row.id);
        quarantined += 1;
      }
    }
  }

  db.exec("PRAGMA user_version = 2;");
  return quarantined;
}

function migrateMemorySqlite(db: SqliteDatabaseLike, nowMs: number): number {
  let quarantined = 0;
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_quarantined_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_table TEXT NOT NULL,
      record_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      quarantined_at INTEGER NOT NULL
    );
  `);

  if (tableExists(db, "episodic_memories")) {
    const orphanScopes = db
      .prepare("SELECT * FROM episodic_memories WHERE scope IS NULL OR TRIM(scope) = ''")
      .all();
    for (const row of orphanScopes) {
      db.prepare(
        `INSERT INTO memory_quarantined_records (source_table, record_id, reason, payload_json, quarantined_at)
         VALUES ('episodic_memories', ?, 'missing_scope_owner', ?, ?)`
      ).run(String(row.id ?? "unknown"), JSON.stringify(row), nowMs);
      db.prepare("DELETE FROM episodic_memories WHERE id = ?").run(row.id);
      quarantined += 1;
    }
  }

  db.exec("PRAGMA user_version = 2;");
  return quarantined;
}

function runAdditiveSqliteStoreMigration(
  storeId: ActualStoreId,
  dbPath: string,
  nowMs: number
): number {
  const sqlite = loadNodeSqliteBuiltin();
  if (!sqlite) throw new Error("node:sqlite unavailable");
  const db = new sqlite.DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 3000;");
    db.exec("BEGIN IMMEDIATE;");
    try {
      let quarantined = 0;
      if (storeId === "workforce_sqlite") quarantined = migrateWorkforceSqlite(db, nowMs);
      else if (storeId === "engineering_sqlite") quarantined = migrateEngineeringSqlite(db, nowMs);
      else if (storeId === "memory_sqlite") quarantined = migrateMemorySqlite(db, nowMs);
      db.exec("COMMIT;");
      return quarantined;
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  } finally {
    db.close();
  }
}

function inspectSqliteVersionSafe(dbPath: string): { version: number; validSqlite: boolean } {
  if (!isSqliteFileHeader(dbPath)) {
    return { version: -1, validSqlite: false };
  }
  const sqlite = loadNodeSqliteBuiltin();
  if (!sqlite) return { version: 0, validSqlite: true };
  const db = new sqlite.DatabaseSync(dbPath);
  try {
    return { version: readSqliteUserVersion(db), validSqlite: true };
  } finally {
    db.close();
  }
}

export function runStartupMigrationPreflight(options?: StartupMigrationOptions): StartupMigrationReport {
  const dataDir = path.resolve(options?.baseDataDir ?? getBitterDataDir());
  const now = options?.nowMs ?? Date.now();
  const migrationDir = path.join(dataDir, "migration");
  const backupDir = options?.backupDirOverride ?? path.join(migrationDir, "backups");
  const lockFile = path.join(migrationDir, "startup-migration.lock");
  const journalFile = path.join(migrationDir, "migration-journal.json");
  const writerId = options?.writerId ?? `startup-${process.pid}-${now}`;

  const lock = acquireMigrationWriterLock(lockFile, writerId);
  if (!lock.acquired) {
    return {
      ok: false,
      status: "blocked_writer_lock",
      readOnly: true,
      canWrite: false,
      resumedFromJournal: false,
      dataDir,
      totalQuarantinedCount: 0,
      stores: [],
      sqliteBackups: [],
      uiNotice: `Profile is locked by another Bitter AI instance (${lock.holder ?? "unknown"}). Opened read-only to prevent concurrent corruption.`,
      restoreInstructions: "Close the other Bitter AI instance before making changes to this profile.",
      completedAt: now,
    };
  }

  try {
    const existingJournal = readJournal(journalFile);
    const resumedFromJournal = Boolean(
      existingJournal &&
        (existingJournal.status === "in_progress" || existingJournal.status === "interrupted")
    );
    const completedSet = new Set<ActualStoreId>(
      resumedFromJournal ? existingJournal!.completedStores : []
    );

    const sqliteEntries = ACTUAL_STORAGE_TABLE.filter((e) => e.format === "sqlite");
    const outcomes: StorePreflightOutcome[] = [];
    const sqliteBackups: SqliteBackupManifest[] = resumedFromJournal
      ? Object.values(existingJournal!.backups).filter((b): b is SqliteBackupManifest => Boolean(b))
      : [];

    // Phase 1: Inspect every present SQLite store for newer-schema read-only guard BEFORE mutating anything
    const pendingSqlite: Array<{
      entry: (typeof sqliteEntries)[number];
      absPath: string;
      versionBefore: number;
    }> = [];

    for (const entry of sqliteEntries) {
      const absPath = path.join(dataDir, entry.relativePath);
      if (!fs.existsSync(absPath)) {
        outcomes.push({
          storeId: entry.storeId,
          relativePath: entry.relativePath,
          status: "absent",
          schemaVersionBefore: null,
          schemaVersionAfter: null,
          quarantinedCount: 0,
        });
        continue;
      }

      const inspected = inspectSqliteVersionSafe(absPath);
      if (!inspected.validSqlite) {
        return {
          ok: false,
          status: "backup_failed",
          readOnly: true,
          canWrite: false,
          resumedFromJournal,
          dataDir,
          totalQuarantinedCount: 0,
          stores: [
            ...outcomes,
            {
              storeId: entry.storeId,
              relativePath: entry.relativePath,
              status: "backup_failed",
              schemaVersionBefore: null,
              schemaVersionAfter: null,
              quarantinedCount: 0,
              error: "Corrupt or unreadable SQLite header",
            },
          ],
          sqliteBackups,
          uiNotice: `Store ${entry.relativePath} failed integrity preflight. Writers are frozen in read-only mode.`,
          restoreInstructions: `Restore ${entry.relativePath} from a verified backup into a separate test copy first.`,
          completedAt: now,
        };
      }

      if (inspected.version > entry.supportedSchemaVersion) {
        return {
          ok: true,
          status: "read_only_newer_schema",
          readOnly: true,
          canWrite: false,
          resumedFromJournal,
          dataDir,
          totalQuarantinedCount: 0,
          stores: [
            ...outcomes,
            {
              storeId: entry.storeId,
              relativePath: entry.relativePath,
              status: "read_only_newer_schema",
              schemaVersionBefore: inspected.version,
              schemaVersionAfter: inspected.version,
              quarantinedCount: 0,
            },
          ],
          sqliteBackups,
          uiNotice: `Profile store ${entry.relativePath} uses schema v${inspected.version} (newer than supported v${entry.supportedSchemaVersion}). Opened read-only without destructive downgrade.`,
          restoreInstructions: `Upgrade Bitter AI to a version supporting schema v${inspected.version} or restore a verified v${entry.supportedSchemaVersion} backup into a separate directory.`,
          completedAt: now,
        };
      }

      if (completedSet.has(entry.storeId) && inspected.version === entry.supportedSchemaVersion) {
        outcomes.push({
          storeId: entry.storeId,
          relativePath: entry.relativePath,
          status: "resumed_skipped_already_done",
          schemaVersionBefore: inspected.version,
          schemaVersionAfter: inspected.version,
          quarantinedCount: 0,
        });
        continue;
      }

      if (inspected.version === entry.supportedSchemaVersion) {
        outcomes.push({
          storeId: entry.storeId,
          relativePath: entry.relativePath,
          status: "already_current",
          schemaVersionBefore: inspected.version,
          schemaVersionAfter: inspected.version,
          quarantinedCount: 0,
        });
        continue;
      }

      pendingSqlite.push({ entry, absPath, versionBefore: inspected.version });
    }

    // Phase 2: Journaled WAL-safe backup + additive migration for each pending SQLite store
    const journal: StartupMigrationJournal = {
      journalId: resumedFromJournal ? existingJournal!.journalId : `mig_${now}`,
      startedAt: resumedFromJournal ? existingJournal!.startedAt : now,
      updatedAt: now,
      status: "in_progress",
      completedStores: Array.from(completedSet),
      pendingStores: pendingSqlite.map((p) => p.entry.storeId),
      backups: resumedFromJournal ? { ...existingJournal!.backups } : {},
    };
    if (pendingSqlite.length > 0) {
      writeAtomicJsonFile(journalFile, journal);
    }

    let totalQuarantined = 0;
    let anyMigrated = false;

    for (const item of pendingSqlite) {
      let backup: SqliteBackupManifest;
      try {
        backup = createVerifiedSqliteBackup({
          storeId: item.entry.storeId,
          relativePath: item.entry.relativePath,
          dbPath: item.absPath,
          backupDir,
          nowMs: now,
        });
      } catch (err) {
        journal.status = "read_only_blocked";
        journal.updatedAt = now;
        writeAtomicJsonFile(journalFile, journal);
        return {
          ok: false,
          status: "backup_failed",
          readOnly: true,
          canWrite: false,
          resumedFromJournal,
          dataDir,
          totalQuarantinedCount: totalQuarantined,
          stores: [
            ...outcomes,
            {
              storeId: item.entry.storeId,
              relativePath: item.entry.relativePath,
              status: "backup_failed",
              schemaVersionBefore: item.versionBefore,
              schemaVersionAfter: item.versionBefore,
              quarantinedCount: 0,
              error: err instanceof Error ? err.message : String(err),
            },
          ],
          sqliteBackups,
          uiNotice: `Backup failed for ${item.entry.relativePath}. Profile opened read-only to protect existing data.`,
          restoreInstructions: "Ensure the backup directory is writable and verify disk health before retrying.",
          completedAt: now,
        };
      }

      sqliteBackups.push(backup);
      journal.backups[item.entry.storeId] = backup;

      const quarantinedCount = runAdditiveSqliteStoreMigration(item.entry.storeId, item.absPath, now);
      totalQuarantined += quarantinedCount;
      anyMigrated = true;

      outcomes.push({
        storeId: item.entry.storeId,
        relativePath: item.entry.relativePath,
        status: "migrated",
        schemaVersionBefore: item.versionBefore,
        schemaVersionAfter: item.entry.supportedSchemaVersion,
        quarantinedCount,
        backup,
      });

      journal.completedStores.push(item.entry.storeId);
      journal.pendingStores = journal.pendingStores.filter((id) => id !== item.entry.storeId);
      journal.updatedAt = now;

      if (options?.simulateInterruptAfterStore === item.entry.storeId) {
        journal.status = "interrupted";
        writeAtomicJsonFile(journalFile, journal);
        return {
          ok: false,
          status: "interrupted",
          readOnly: true,
          canWrite: false,
          resumedFromJournal,
          dataDir,
          totalQuarantinedCount: totalQuarantined,
          stores: outcomes,
          sqliteBackups,
          uiNotice: `Startup migration was interrupted after ${item.entry.relativePath}. Restart Bitter AI to resume safely.`,
          restoreInstructions: "Restart Bitter AI to resume from the migration journal, or restore verified backups into a separate directory.",
          completedAt: now,
        };
      }

      writeAtomicJsonFile(journalFile, journal);
    }

    // Phase 3: Optional legacy JSON profile-store.json ONLY if present and truly JSON (never SQLite)
    const jsonPath = path.join(dataDir, "profile-store.json");
    if (fs.existsSync(jsonPath) && !isSqliteFileHeader(jsonPath)) {
      const jsonLock = path.join(migrationDir, "profile-json.lock");
      const jsonRes = migrateProfileStore({
        storeFilePath: jsonPath,
        backupDir,
        lockFilePath: jsonLock,
        writerId: `${writerId}-json`,
        nowMs: now,
      });
      totalQuarantined += jsonRes.quarantinedCount;
      if (jsonRes.status === "read_only_newer_schema") {
        outcomes.push({
          storeId: "legacy_profile_json",
          relativePath: "profile-store.json",
          status: "read_only_newer_schema",
          schemaVersionBefore: jsonRes.schemaVersion,
          schemaVersionAfter: jsonRes.schemaVersion,
          quarantinedCount: jsonRes.quarantinedCount,
        });
        return {
          ok: true,
          status: "read_only_newer_schema",
          readOnly: true,
          canWrite: false,
          resumedFromJournal,
          dataDir,
          totalQuarantinedCount: totalQuarantined,
          stores: outcomes,
          sqliteBackups,
          uiNotice:
            jsonRes.restoreInstructions ??
            `profile-store.json uses schema v${jsonRes.schemaVersion} (newer than v${CURRENT_PROFILE_SCHEMA_VERSION}). Opened read-only.`,
          restoreInstructions: jsonRes.restoreInstructions ?? null,
          completedAt: now,
        };
      }
      if (jsonRes.status === "migrated") anyMigrated = true;
      outcomes.push({
        storeId: "legacy_profile_json",
        relativePath: "profile-store.json",
        status: jsonRes.status === "migrated" ? "migrated" : jsonRes.ok ? "already_current" : "failed",
        schemaVersionBefore: jsonRes.backup?.schemaVersion ?? jsonRes.schemaVersion,
        schemaVersionAfter: jsonRes.schemaVersion,
        quarantinedCount: jsonRes.quarantinedCount,
        backup: jsonRes.backup,
        error: jsonRes.error,
      });
    } else {
      outcomes.push({
        storeId: "legacy_profile_json",
        relativePath: "profile-store.json",
        status: "absent",
        schemaVersionBefore: null,
        schemaVersionAfter: null,
        quarantinedCount: 0,
      });
    }

    if (pendingSqlite.length > 0 || resumedFromJournal) {
      journal.status = "completed";
      journal.pendingStores = [];
      journal.updatedAt = now;
      writeAtomicJsonFile(journalFile, journal);
    }

    const uiNotice =
      totalQuarantined > 0
        ? `${totalQuarantined} unattributable record(s) were quarantined during startup migration to protect workspace isolation.`
        : null;

    return {
      ok: true,
      status: anyMigrated ? "migrated" : "already_current",
      readOnly: false,
      canWrite: true,
      resumedFromJournal,
      dataDir,
      totalQuarantinedCount: totalQuarantined,
      stores: outcomes,
      sqliteBackups,
      uiNotice,
      restoreInstructions: null,
      completedAt: now,
    };
  } finally {
    releaseMigrationWriterLock(lockFile, writerId);
  }
}

/**
 * Single-flight startup migration preflight executed BEFORE checkpoint recovery and runtime sweepers.
 */
export async function ensureStartupMigrationPreflight(
  options?: StartupMigrationOptions
): Promise<StartupMigrationReport> {
  const dataDir = path.resolve(options?.baseDataDir ?? getBitterDataDir());
  const { promises, reports } = getCacheMaps();

  if (!options?.forceRerun) {
    const existing = promises.get(dataDir);
    if (existing) return existing;
  }

  const runPromise = Promise.resolve().then(() => {
    const report = runStartupMigrationPreflight({ ...options, baseDataDir: dataDir });
    reports.set(dataDir, report);
    return report;
  });
  promises.set(dataDir, runPromise);
  return runPromise;
}

export function getStartupMigrationStatus(baseDataDir?: string): StartupMigrationReport | null {
  const dataDir = path.resolve(baseDataDir ?? getBitterDataDir());
  return getCacheMaps().reports.get(dataDir) ?? null;
}

export function isStartupMigrationWriteBlocked(baseDataDir?: string): boolean {
  const status = getStartupMigrationStatus(baseDataDir);
  return Boolean(status && (!status.canWrite || status.readOnly));
}

export function resetStartupMigrationCache(baseDataDir?: string): void {
  const { promises, reports } = getCacheMaps();
  if (!baseDataDir) {
    promises.clear();
    reports.clear();
    return;
  }
  const key = path.resolve(baseDataDir);
  promises.delete(key);
  reports.delete(key);
}
